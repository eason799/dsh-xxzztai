import { bad, handle, notFound, ok } from "@/lib/api-utils";
import { tx } from "@/lib/db";
import * as repo from "@/lib/repo";
import type { Chapter } from "@/lib/types";
import { enqueueChapterArchiveJob } from "@/lib/ai/archive-queue";
import { removeIllustrationFile } from "@/lib/illustrations/storage";
import { countWords } from "@/app/api/_lib/text";
import { CHAPTER_STATUSES, pickEnum, pickFields, readBody, type FieldSpec } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CHAPTER_FIELDS: FieldSpec = {
  title: "str",
  content: "str",
  summary: "str",
  notes: "str",
  orderIndex: "num",
  wordCount: "num",
};

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const chapter = repo.getChapter(params.id);
  if (!chapter) return notFound("章节不存在");
  return ok(chapter);
});

export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const body = await readBody(request);
  const patch = pickFields<Chapter>(body, CHAPTER_FIELDS);
  const status = pickEnum(body, "status", CHAPTER_STATUSES, "章节状态");
  if (status) patch.status = status;
  if (typeof patch.title === "string") {
    patch.title = patch.title.trim();
    if (!patch.title) return bad("章节标题不能为空");
  }
  if (Object.keys(patch).length === 0) return bad("没有可更新的字段");
  if (typeof patch.content === "string") {
    // 正文变化时字数以服务端 countWords 为准，忽略客户端上报值
    patch.wordCount = countWords(patch.content);
  } else if (patch.wordCount !== undefined) {
    patch.wordCount = Math.max(0, Math.round(patch.wordCount));
  }
  // 先完成落库，再把「定稿 → 抽档案」排进队列：HTTP 立刻返回，抽取在宿主内后台跑。
  const outcome = tx(() => {
    const current = repo.getChapter(params.id);
    if (!current) return { kind: "missing" as const };
    if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== current.updatedAt) {
      return { kind: "conflict" as const };
    }
    const becameDone = patch.status === "done" && current.status !== "done";
    const next = repo.updateChapter(params.id, patch);
    if (typeof patch.content === "string" && patch.content !== current.content) {
      repo.markArchiveStale(params.id);
      // 传 chapterId：库里的 order_index 是卷内序号，跨卷比较会错标/漏标
      repo.markArchivesStaleAfter(current.novelId, params.id);
    } else if (typeof patch.title === "string" && patch.title !== current.title) {
      repo.syncArchiveTitle(params.id, patch.title);
    }
    return { kind: "ok" as const, chapter: next, becameDone };
  });
  if (outcome.kind === "missing") return notFound("章节不存在");
  if (outcome.kind === "conflict") {
    return bad("章节已有新修改。请复制需要保留的内容，再打开已保存版本合并。", 409);
  }
  let archiveJob: string | undefined;
  // 定稿即入队（P0-3）：空正文不排，抽出来也只会是一份空账。
  if (outcome.becameDone && outcome.chapter.wordCount > 0) {
    archiveJob = enqueueChapterArchiveJob(outcome.chapter.novelId, outcome.chapter.id).status;
  }
  return ok(archiveJob ? { ...outcome.chapter, archiveJob } : outcome.chapter);
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  const chapter = repo.getChapter(params.id);
  if (!chapter) return notFound("章节不存在");
  // 先记下这一章的插图，删行后把文件一并清掉，避免 illustrations/ 里留孤儿。
  const doomed = repo.listIllustrations(chapter.novelId, chapter.id);
  repo.deleteChapter(params.id);
  await Promise.allSettled(doomed.map((item) => removeIllustrationFile(item.fileName)));
  return ok({ ok: true });
});
