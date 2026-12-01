import { bad, handle, notFound, ok } from "@/lib/api-utils";
import { tx } from "@/lib/db";
import * as repo from "@/lib/repo";
import type { Chapter } from "@/lib/types";
import { enqueueChapterArchiveJob, scheduleArchiveRefresh } from "@/lib/ai/archive-queue";
import { blockingIssues, novelMemoryHealth } from "@/lib/ai/novel-health";
import { removeIllustrationFile } from "@/lib/illustrations/storage";
import { countChars } from "@/app/api/_lib/text";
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
  publishedAt: "str",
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
  if (typeof patch.publishedAt === "string") {
    // 发布台账只收日期；空串 = 撤销发布标记（还没上架）。
    patch.publishedAt = patch.publishedAt.trim().slice(0, 10);
    if (patch.publishedAt && !/^\d{4}-\d{2}-\d{2}$/.test(patch.publishedAt)) {
      return bad("发布日期格式应为 YYYY-MM-DD");
    }
  }
  if (Object.keys(patch).length === 0) return bad("没有可更新的字段");
  // 类型不对是请求问题，不能落进乐观锁比较里被一律报成「已有新修改」。
  // null 保留旧语义：表示「没有拿到版本号」，仍按冲突处理，逼客户端刷新后重试。
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== null && typeof body.expectedUpdatedAt !== "string") {
    return bad("expectedUpdatedAt 必须是字符串");
  }
  if (typeof patch.content === "string") {
    // 正文变化时字数以服务端 countChars 为准，忽略客户端上报值
    patch.wordCount = countChars(patch.content);
  } else if (patch.wordCount !== undefined) {
    patch.wordCount = Math.max(0, Math.round(patch.wordCount));
  }
  // P0 闸门：「定稿」不能只查字数。体检里的 block（死讯冲突、未成年人相关过审风险）
  // 就拒绝定稿——否则体检页写着 P0，定稿照样过，这套检查就只是注释。
  // 只拦「转成定稿」这一次，已定稿章节的日常保存不受影响（改稿后可去档案页补抽）。
  if (patch.status === "done") {
    const current = repo.getChapter(params.id);
    if (current && current.status !== "done") {
      const blocks = blockingIssues(novelMemoryHealth(current.novelId));
      if (blocks.length > 0) {
        return bad("定稿被拦下：还有致命项（设定冲突或未成年人相关内容）没处理，请先到记忆体检里处理红色项", 409);
      }
    }
  }
  // 先完成落库，再把「定稿 → 抽档案」排进队列：HTTP 立刻返回，抽取在宿主内后台跑。
  const outcome = tx(() => {
    const current = repo.getChapter(params.id);
    if (!current) return { kind: "missing" as const };
    if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== current.updatedAt) {
      return { kind: "conflict" as const };
    }
    const becameDone = patch.status === "done" && current.status !== "done";
    const contentChanged = typeof patch.content === "string" && patch.content !== current.content;
    const next = repo.updateChapter(params.id, patch);
    // 定稿是章节级的，完结是全书级的：最后一章定稿后作品自动推到「已完结」，
    // 章节被改回未定稿时再退回「连载中」。与归档等显式终态互不干扰。
    repo.syncNovelStatus(current.novelId);
    if (contentChanged) {
      repo.markArchiveStale(params.id);
      // 传 chapterId：库里的 order_index 是卷内序号，跨卷比较会错标/漏标
      repo.markArchivesStaleAfter(current.novelId, params.id);
    } else if (typeof patch.title === "string" && patch.title !== current.title) {
      repo.syncArchiveTitle(params.id, patch.title);
    }
    return { kind: "ok" as const, chapter: next, becameDone, contentChanged };
  });
  if (outcome.kind === "missing") return notFound("章节不存在");
  if (outcome.kind === "conflict") {
    return bad("章节已有新修改。请复制需要保留的内容，再打开已保存版本合并。", 409);
  }
  let archiveJob: string | undefined;
  // 定稿即入队（P0-3）：空正文不排，抽出来也只会是一份空账。
  if (outcome.becameDone && outcome.chapter.wordCount > 0) {
    archiveJob = enqueueChapterArchiveJob(outcome.chapter.novelId, outcome.chapter.id).status;
  } else if (outcome.contentChanged && outcome.chapter.wordCount > 0) {
    // 已定稿章节改稿（续写、润色、应用 AI 修订）也要重抽：
    // 档案只会被标过期，没有第二次入队的话，事实底稿会一直停在旧版本。
    const hasArchive = Boolean(repo.getArchiveByChapter(outcome.chapter.id));
    if (outcome.chapter.status === "done" || hasArchive) {
      scheduleArchiveRefresh(outcome.chapter.novelId, outcome.chapter.id);
    }
  }
  return ok(archiveJob ? { ...outcome.chapter, archiveJob } : outcome.chapter);
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  const chapter = repo.getChapter(params.id);
  if (!chapter) return notFound("章节不存在");
  // 先记下这一章的插图，删行后把文件一并清掉，避免 illustrations/ 里留孤儿。
  const doomed = repo.listIllustrations(chapter.novelId, chapter.id);
  repo.deleteChapter(params.id);
  // 删掉一章后剩余章节可能重新全定稿，作品状态要跟着回到完结。
  repo.syncNovelStatus(chapter.novelId);
  await Promise.allSettled(doomed.map((item) => removeIllustrationFile(item.fileName)));
  return ok({ ok: true });
});
