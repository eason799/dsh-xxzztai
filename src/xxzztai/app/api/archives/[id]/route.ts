import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { StoryArchive } from "@/lib/types";
import { pickFields, readBody, type FieldSpec } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ARCHIVE_FIELDS: FieldSpec = {
  chapterId: "str|null",
  chapterTitle: "str",
  chapterSummary: "str",
  characterStates: "json",
  settingStates: "json",
  ledger: "json",
  timeline: "json",
  foreshadows: "json",
  conflicts: "json",
  status: "str",
  generatedBy: "str",
  model: "str",
};

const LIST_KEYS = ["characterStates", "settingStates", "ledger", "timeline", "foreshadows", "conflicts"] as const;

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const archive = repo.getArchive(params.id);
  if (!archive) return notFound("档案不存在");
  return ok(archive);
});

/** 定向修补：冲突裁决、重新挂章、状态修正。整份覆盖请走 POST /api/archives。 */
export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const existing = repo.getArchive(params.id);
  if (!existing) return notFound("档案不存在");
  const body = await readBody(request);
  const input = pickFields<StoryArchive>(body, ARCHIVE_FIELDS);
  for (const key of LIST_KEYS) {
    const value = input[key];
    if (value !== undefined && !Array.isArray(value)) return bad(`${key} 必须是数组`);
  }
  if (typeof input.chapterId === "string") {
    const chapter = repo.getChapter(input.chapterId);
    if (!chapter || chapter.novelId !== existing.novelId) return bad("章节不存在或不属于该作品");
    input.chapterTitle = chapter.title;
  }
  if (Object.keys(input).length === 0) return bad("没有可更新的字段");
  const next = repo.patchArchive(params.id, input);
  return ok(next);
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  if (!repo.getArchive(params.id)) return notFound("档案不存在");
  repo.deleteArchive(params.id);
  return ok({ ok: true });
});
