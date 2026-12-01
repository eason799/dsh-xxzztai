import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { Character } from "@/lib/types";
import { CHARACTER_ROLES, CHARACTER_STATUSES, invalidCognition, invalidDebts, invalidMemories, invalidSpeechProfile, isObject, pickEnum, pickFields, readBody, type FieldSpec } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CHARACTER_FIELDS: FieldSpec = {
  name: "str",
  aliases: "str[]",
  role: "str",
  gender: "str",
  age: "str",
  identity: "str",
  appearance: "str",
  personality: "str",
  redLines: "str[]",
  goals: "str",
  secrets: "str",
  arc: "str",
  speechStyle: "str",
  speechProfile: "json",
  relations: "json",
  currentState: "str",
  status: "str",
  location: "str",
  selfNarrative: "str",
  fear: "str",
  obsession: "str",
  bias: "str",
  hiddenDesire: "str",
  cognition: "json",
  memories: "json",
  debts: "json",
  emotion: "str",
  emotionWeight: "num",
  aiVisible: "bool",
  revealAtChapter: "num|null",
  tags: "str[]",
  pinned: "bool",
};

function invalidRelations(value: unknown): boolean {
  if (!Array.isArray(value)) return true;
  return value.some(
    (item) => !isObject(item) || typeof item.targetId !== "string" || typeof item.relation !== "string",
  );
}

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const character = repo.getCharacter(params.id);
  if (!character) return notFound("角色不存在");
  return ok(character);
});

export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const current=repo.getCharacter(params.id);
  if (!current) return notFound("角色不存在");
  const body = await readBody(request);
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== current.updatedAt) return bad("资料已有新修改，请重新打开并核对后保存", 409);
  const patch = pickFields<Character>(body, CHARACTER_FIELDS);
  const role = pickEnum(body, "role", CHARACTER_ROLES, "角色定位");
  if (role) patch.role = role;
  const status = pickEnum(body, "status", CHARACTER_STATUSES, "角色状态");
  if (status) patch.status = status;
  if (typeof patch.name === "string") {
    patch.name = patch.name.trim();
    if (!patch.name) return bad("角色名不能为空");
  }
  if (patch.relations !== undefined && invalidRelations(patch.relations)) return bad("relations 格式不正确");
  if (patch.speechProfile !== undefined && invalidSpeechProfile(patch.speechProfile)) {
    return bad("语言基因格式不正确：口头禅与禁说词必须是字符串数组");
  }
  if (patch.cognition !== undefined && invalidCognition(patch.cognition)) return bad("认知条目格式不正确：每条需要主题、内容与确信度（known/suspected/assumed）");
  if (patch.memories !== undefined && invalidMemories(patch.memories)) return bad("记忆条目格式不正确：每条需要内容、层级（fact/emotion/relation）与权重（1-5）");
  if (patch.debts !== undefined && invalidDebts(patch.debts)) return bad("关系债格式不正确：每条需要对象、类别、内容、权重（1-5）与状态（open/settled/broken）");
  if (patch.emotionWeight !== undefined && (!Number.isInteger(patch.emotionWeight) || patch.emotionWeight < 0 || patch.emotionWeight > 5)) {
    return bad("临时情绪权重必须是 0-5 的整数");
  }
  if (patch.emotion !== undefined) {
    if (!patch.emotion.trim()) {
      if (patch.emotionWeight === undefined) patch.emotionWeight = 0;
    } else if ((patch.emotionWeight ?? current.emotionWeight) === 0) {
      return bad("写了临时情绪就要给一个 1-5 的权重");
    }
  }
  if (Object.keys(patch).length === 0) return bad("没有可更新的字段");
  return ok(repo.updateCharacter(params.id, patch));
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  if (!repo.getCharacter(params.id)) return notFound("角色不存在");
  repo.deleteCharacter(params.id);
  return ok({ ok: true });
});
