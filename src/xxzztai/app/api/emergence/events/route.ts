import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { EmergenceEvent } from "@/lib/types";
import {
  EMERGENCE_EVENT_SOURCES,
  invalidEffects,
  pickEnum,
  pickFields,
  readBody,
  requireQueryParam,
  requireString,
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

function parentBelongsToNovel(parentEventId: string | null | undefined, novelId: string, selfId?: string): boolean {
  if (!parentEventId) return true;
  if (parentEventId === selfId) return false;
  const parent = repo.getEmergenceEvent(parentEventId);
  return parent !== undefined && parent.novelId === novelId;
}

export const GET = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return ok({ items: [] });
  return ok({ items: repo.listEmergenceEvents(novelId) });
});

/** 登记正典事件：来源可以是推演采纳（带 runId）或作者手动登记 */
export const POST = handle(async (request) => {
  const body = await readBody(request);
  const novelId = requireString(body, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");
  const title = requireString(body, "title", "事件标题");
  const input = pickFields<EmergenceEvent>(body, EVENT_FIELDS);
  if (input.effects !== undefined && invalidEffects(input.effects)) {
    return bad("回写清单格式不正确：每项需要角色名，以及状态 / 认知 / 记忆中的至少一项");
  }
  const source = pickEnum(body, "source", EMERGENCE_EVENT_SOURCES, "事件来源");
  if (source) input.source = source;
  if (!belongsToNovel(input.chapterId, novelId)) return bad("章节不存在或不属于该作品");
  if (!runBelongsToNovel(input.runId, novelId)) return bad("推演不存在或不属于该作品");
  if (!parentBelongsToNovel(input.parentEventId, novelId)) return bad("父事件不存在或不属于该作品");
  return ok(repo.createEmergenceEvent(novelId, { ...input, title }), { status: 201 });
});
