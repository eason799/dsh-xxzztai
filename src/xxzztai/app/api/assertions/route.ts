import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import {
  assertionInputError,
  findAssertionClashes,
  normalizeAssertionDraft,
  normalizeAssertionText,
} from "@/lib/ai/setting-assertions";
import { containsQuote } from "@/lib/ai/quote";
import { htmlToText } from "@/lib/ai/prompts";
import {
  ASSERTION_SUBJECT_KIND_LABEL,
  ASSERTION_PREDICATE_LABEL,
  assertionPredicateSpec,
  type AssertionSubjectKind,
  type SettingAssertion,
} from "@/lib/types";
import { isObject, queryParam, readBody, requireString } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUBJECT_KINDS = Object.keys(ASSERTION_SUBJECT_KIND_LABEL) as AssertionSubjectKind[];

/**
 * 主体闭集：角色 / 地点 / 设定卡必须真的存在（按名称或别名命中），
 * 自由主题不校验。返回卡片上的正式名字——断言的身份按名字比对，别名写法不同会把
 * 「张三」和「小张」当成两个主体，互斥就漏判了。
 */
function resolveSubject(novelId: string, kind: AssertionSubjectKind, raw: string): string | null {
  const name = raw.trim();
  if (!name) return null;
  if (kind === "custom") return name;
  const norm = normalizeAssertionText(name);
  if (kind === "character") {
    const hit = repo.listCharacters(novelId).find((item) =>
      normalizeAssertionText(item.name) === norm || item.aliases.some((alias) => normalizeAssertionText(alias) === norm));
    return hit?.name ?? null;
  }
  if (kind === "place") {
    const hit = repo.listLocations(novelId).find((item) =>
      normalizeAssertionText(item.name) === norm || item.aliases.some((alias) => normalizeAssertionText(alias) === norm));
    return hit?.name ?? null;
  }
  const hit = repo.listWorld(novelId).find((item) => normalizeAssertionText(item.title) === norm);
  return hit?.title ?? null;
}

export const GET = handle(async (request) => {
  const novelId = queryParam(request, "novelId");
  if (!novelId) return bad("缺少查询参数 novelId");
  if (!repo.getNovel(novelId)) return ok({ items: [] });
  return ok({
    items: repo.listSettingAssertions(novelId),
    predicates: assertionPredicateOptionsPayload(),
  });
});

function assertionPredicateOptionsPayload() {
  return Object.entries(ASSERTION_PREDICATE_LABEL).map(([id, label]) => ({
    id,
    label,
    subjectKinds: assertionPredicateSpec(id)?.subjectKinds ?? [],
  }));
}

export const POST = handle(async (request) => {
  const body = await readBody(request);
  if (!isObject(body)) return bad("请求体必须是 JSON 对象");
  const novelId = requireString(body, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");

  const subjectKind = String(body.subjectKind ?? "custom") as AssertionSubjectKind;
  if (!SUBJECT_KINDS.includes(subjectKind)) return bad("主体类型不在闭集里");

  const draft = normalizeAssertionDraft({
    subjectKind,
    subjectName: String(body.subjectName ?? ""),
    predicate: String(body.predicate ?? ""),
    value: String(body.value ?? ""),
    note: typeof body.note === "string" ? body.note : "",
  });
  const error = assertionInputError(draft);
  if (error) return bad(error);

  const canonical = resolveSubject(novelId, subjectKind, draft.subjectName);
  if (!canonical) {
    return bad(`主体「${draft.subjectName}」不在作品里：${ASSERTION_SUBJECT_KIND_LABEL[subjectKind]}断言必须落在已有的设定卡上（自由主题才允许自写名字）`);
  }

  let chapterId: string | null = null;
  let quote = "";
  if (body.chapterId != null && body.chapterId !== "") {
    const chapter = repo.getChapter(String(body.chapterId));
    if (!chapter || chapter.novelId !== novelId) return bad("章节不存在或不属于该作品");
    quote = String(body.quote ?? "").trim();
    if (!quote) return bad("锚定章节的断言必须带逐字引文（否则无法证明它不是编的）");
    if (!containsQuote(htmlToText(chapter.content), quote)) {
      return bad("引文在本章正文里找不到逐字对应，断言不能落库");
    }
    chapterId = chapter.id;
  } else if (String(body.quote ?? "").trim()) {
    return bad("引文必须锚定章节：没有章节就没有可核对的正文");
  }

  const existing = repo.listSettingAssertions(novelId);
  // 完全重复（同主体同谓词同归一值）不新建：断言是「一个当前值」，不是事件流
  const duplicate = existing.find((item) =>
    item.status === "confirmed"
    && normalizeAssertionText(item.subjectName) === normalizeAssertionText(canonical)
    && item.subjectKind === subjectKind
    && item.predicate === draft.predicate
    && normalizeAssertionText(item.value) === normalizeAssertionText(draft.value));
  if (duplicate) {
    return ok({ error: "已有一条完全相同的断言", assertion: duplicate }, { status: 409 });
  }

  const incoming: Pick<SettingAssertion, "id" | "subjectKind" | "subjectName" | "predicate" | "value"> = {
    id: "",
    subjectKind,
    subjectName: canonical,
    predicate: draft.predicate,
    value: draft.value,
  };
  const clashes = findAssertionClashes(incoming, existing);
  if (clashes.length) {
    // 硬闸门：两边都是作者亲手签的，同主体同谓词不同值不可能同时成立
    return ok({
      error: `与已有断言互斥：${canonical} · ${ASSERTION_PREDICATE_LABEL[draft.predicate] ?? draft.predicate}`,
      conflicts: clashes.map((item) => ({ id: item.id, value: item.value, note: item.note })),
      hint: "要么先停用旧断言（设定确实变了），要么把新值改到与旧断言一致；系统不替你选。",
    }, { status: 409 });
  }

  const saved = repo.upsertSettingAssertion({
    novelId,
    subjectKind,
    subjectName: canonical,
    predicate: draft.predicate,
    value: draft.value,
    note: draft.note,
    chapterId,
    quote,
    status: "confirmed",
  });
  return ok(saved, { status: 201 });
});
