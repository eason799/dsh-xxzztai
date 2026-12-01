import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { EmergenceEvent } from "@/lib/types";
import {
  EMERGENCE_EVENT_SOURCES,
  invalidEffects,
  pickEnum,
  pickFields,
  readBody,
  type FieldSpec,
} from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EVENT_FIELDS: FieldSpec = {
  runId: "str|null",
  chapterId: "str|null",
  parentEventId: "str|null",
  title: "str",
  actors: "str[]",
  description: "str",
  causality: "str",
  worldDelta: "str",
  place: "str",
  storyTime: "str",
  consequences: "str[]",
  effects: "json",
  source: "str",
};

function belongsToNovel(chapterId: string | null | undefined, novelId: string): boolean {
  if (!chapterId) return true;
  const chapter = repo.getChapter(chapterId);
  return chapter !== undefined && chapter.novelId === novelId;
}

function runBelongsToNovel(runId: string | null | undefined, novelId: string): boolean {
  if (!runId) return true;
  const run = repo.getEmergenceRun(runId);
  return run !== undefined && run.novelId === novelId;
}

function parentBelongsToNovel(
  parentEventId: string | null | undefined,
  novelId: string,
  selfId: string,
): boolean {
  if (!parentEventId) return true;
  // 沿父链走一圈：如果从 parentEventId 往上能回到 selfId，这次修改会形成因果环。
  // 只判 parentEventId === selfId 挡不住 B→A 之后再把 A 指向 B 的两步成环。
  const seen = new Set<string>([selfId]);
  let cursor: string | null | undefined = parentEventId;
  while (cursor) {
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    const parent = repo.getEmergenceEvent(cursor);
    if (!parent || parent.novelId !== novelId) return false;
    cursor = parent.parentEventId;
  }
  return true;
}

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const event = repo.getEmergenceEvent(params.id);
  if (!event) return notFound("事件不存在");
  return ok(event);
});

export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const current = repo.getEmergenceEvent(params.id);
  if (!current) return notFound("事件不存在");
  const body = await readBody(request);
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== current.updatedAt) {
    return bad("事件已有新修改，请重新打开并核对后保存", 409);
  }
  const patch = pickFields<EmergenceEvent>(body, EVENT_FIELDS);
  if (patch.effects !== undefined && invalidEffects(patch.effects)) {
    return bad("回写清单格式不正确：每项需要角色名，以及状态 / 认知 / 记忆中的至少一项");
  }
  // 改过回写清单就必须重新回写：effectsAppliedAt 不重置的话，apply 会因戳非空直接短路，
  // 面板也不再显示「回写到角色」按钮——作者修正清单后永远落不到角色卡，且无任何提示。
  if (
    patch.effects !== undefined &&
    JSON.stringify(patch.effects) !== JSON.stringify(current.effects)
  ) {
    patch.effectsAppliedAt = null;
  }
  const source = pickEnum(body, "source", EMERGENCE_EVENT_SOURCES, "事件来源");
  if (source) patch.source = source;
  if (typeof patch.title === "string") {
    patch.title = patch.title.trim();
    if (!patch.title) return bad("事件标题不能为空");
  }
  if (!belongsToNovel(patch.chapterId, current.novelId)) return bad("章节不存在或不属于该作品");
  if (!runBelongsToNovel(patch.runId, current.novelId)) return bad("推演不存在或不属于该作品");
  if (!parentBelongsToNovel(patch.parentEventId, current.novelId, current.id)) {
    return bad("父事件不存在、不属于该作品，或指向了自己");
  }
  if (Object.keys(patch).length === 0) return bad("没有可更新的字段");
  return ok(repo.updateEmergenceEvent(params.id, patch));
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  if (!repo.getEmergenceEvent(params.id)) return notFound("事件不存在");
  repo.deleteEmergenceEvent(params.id);
  return ok({ ok: true });
});
