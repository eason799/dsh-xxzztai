import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { removeIllustrationFile } from "@/lib/illustrations/storage";
import { resolveNovelStatus } from "@/lib/novel-status";
import { isValidNovelWordGoal, MAX_NOVEL_WORD_GOAL } from "@/lib/novel-goal";
import type { Novel } from "@/lib/types";
import { normalizeNovelDeadline } from "@/app/api/_lib/novels";
import { NOVEL_STATUSES, pickEnum, pickFields, readBody, type FieldSpec } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NOVEL_FIELDS: FieldSpec = {
  title: "str",
  subtitle: "str",
  author: "str",
  genre: "str",
  tags: "str[]",
  synopsis: "str",
  coverKey: "str",
  wordGoal: "num",
  deadline: "str",
  targetChapters: "num",
  platform: "str",
  targetReader: "str",
  benchmarkBooks: "str[]",
  updateFreq: "str",
  complianceWords: "str[]",
  styleGuide: "str",
  illustrationStyle: "str",
  pov: "str",
  forbiddenWords: "str[]",
};

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const novel = repo.getNovel(params.id);
  if (!novel) return notFound("作品不存在");
  // 状态按章节完成度推导后展示：全书定稿即「已完结」。
  const { chapterCount, doneChapters } = repo.countNovelChapters(params.id);
  return ok({ ...novel, status: resolveNovelStatus(novel.status, chapterCount, doneChapters) });
});

export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  if (!repo.getNovel(params.id)) return notFound("作品不存在");
  const body = await readBody(request);
  const patch = pickFields<Novel>(body, NOVEL_FIELDS);
  if (patch.wordGoal !== undefined && !isValidNovelWordGoal(patch.wordGoal)) {
    return bad(`全书目标字数必须是 0 至 ${MAX_NOVEL_WORD_GOAL.toLocaleString("zh-CN")} 之间的整数`);
  }
  const status = pickEnum(body, "status", NOVEL_STATUSES, "作品状态");
  if (status) patch.status = status;
  if (typeof patch.title === "string") {
    patch.title = patch.title.trim();
    if (!patch.title) return bad("作品标题不能为空");
  }
  if (typeof patch.deadline === "string") {
    // 2026-02-31 这类「格式对但日期不存在」的也要挡掉
    const deadline = normalizeNovelDeadline(patch.deadline);
    if (!deadline.ok) return bad(deadline.message);
    patch.deadline = deadline.value;
  }
  if (Object.keys(patch).length === 0) return bad("没有可更新的字段");
  const saved = repo.updateNovel(params.id, patch);
  // 存下的状态要与完成度一致：把完本书改回连载时会被推回已完结。
  // 否则库里存「连载中」、界面读出来又是「已完结」，编辑框再打开又显示连载中。
  repo.syncNovelStatus(params.id);
  return ok(repo.getNovel(params.id) ?? saved);
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  if (!repo.getNovel(params.id)) return notFound("作品不存在");
  const doomed = repo.listIllustrations(params.id);
  repo.deleteNovel(params.id);
  await Promise.allSettled(doomed.map((item) => removeIllustrationFile(item.fileName)));
  return ok({ ok: true });
});
