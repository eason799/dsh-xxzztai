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
  if (parentEventId === selfId) return false;
  const parent = repo.getEmergenceEvent(parentEventId);
  return parent !== undefined && parent.novelId === novelId;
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
