import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { Character } from "@/lib/types";
import {
  CHARACTER_ROLES,
  CHARACTER_STATUSES,
  invalidCognition,
  invalidDebts,
  invalidMemories,
  invalidSpeechProfile,
  isObject,
  pickEnum,
  pickFields,
  readBody,
  requireQueryParam,
  requireString,
  type FieldSpec,
} from "@/app/api/_lib/http";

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

export const GET = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "novelId");
  // 列表端点对父资源缺失保持宽松：级联删除后的陈旧请求返回空列表而不是 404
  if (!repo.getNovel(novelId)) return ok({ items: [] });
  return ok({ items: repo.listCharacters(novelId) });
});

export const POST = handle(async (request) => {
  const body = await readBody(request);
  const novelId = requireString(body, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");
  const name = requireString(body, "name", "角色名");
  const input = pickFields<Character>(body, CHARACTER_FIELDS);
  const role = pickEnum(body, "role", CHARACTER_ROLES, "角色定位");
  if (role) input.role = role;
  const status = pickEnum(body, "status", CHARACTER_STATUSES, "角色状态");
  if (status) input.status = status;
  if (input.relations !== undefined && invalidRelations(input.relations)) return bad("relations 格式不正确");
  if (input.speechProfile !== undefined && invalidSpeechProfile(input.speechProfile)) {
    return bad("语言基因格式不正确：口头禅与禁说词必须是字符串数组");
  }
  if (input.cognition !== undefined && invalidCognition(input.cognition)) return bad("认知条目格式不正确：每条需要主题、内容与确信度（known/suspected/assumed）");
  if (input.memories !== undefined && invalidMemories(input.memories)) return bad("记忆条目格式不正确：每条需要内容、层级（fact/emotion/relation）与权重（1-5）");
  if (input.debts !== undefined && invalidDebts(input.debts)) return bad("关系债格式不正确：每条需要对象、类别、内容、权重（1-5）与状态（open/settled/broken）");
  if (input.emotionWeight !== undefined && (!Number.isInteger(input.emotionWeight) || input.emotionWeight < 0 || input.emotionWeight > 5)) {
    return bad("临时情绪权重必须是 0-5 的整数");
  }
  if (input.emotion !== undefined && input.emotion.trim() && (input.emotionWeight ?? 0) === 0) {
    return bad("写了临时情绪就要给一个 1-5 的权重");
  }
  return ok(repo.createCharacter(novelId, { ...input, name }), { status: 201 });
});
