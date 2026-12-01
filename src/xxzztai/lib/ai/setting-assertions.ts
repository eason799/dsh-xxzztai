/**
 * 设定断言（作者钦定）——纯函数部分。
 *
 * 熔炉的 ④ 是「世界宪法 + 主体 / 谓词 / 来源三重闭集 + 冲突闸门」；插件这边没有事实账本表，
 * 只吸收其中真正能确定的部分：作者亲手签下的断言之间，同主体同谓词不同值必然互斥——
 * 这件事由字符串归一化就能判定，不需要模型。自由文本设定之间仍不比对（那是模型审校的活）。
 *
 * 两条边界，写在这里也写进文档：
 * 1. 互斥判定只认「归一化后完全相等」= 一致，「不相等」= 冲突。不做包含关系推断：
 *    「封港」与「封港已解除」既可能是一回事也可能是反义，机器没有资格替作者猜。
 * 2. 档案对账只覆盖有 archiveField 的两个谓词（角色状态 / 地点状态），其余谓词（世界规则、
 *    能力上限）在档案里没有结构化状态可对，不假装能对。
 */
import { ASSERTION_PREDICATES, ASSERTION_PREDICATE_LABEL, assertionPredicateSpec, type AssertionSubjectKind, type SettingAssertion, type StoryArchive } from "@/lib/types";

/** 归一化只做确定性的字符级归一：Unicode、大小写、空白与常见标点。不做语义相似度。 */
export function normalizeAssertionText(value: string): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN")
    .replace(/[\s\u3000]+/g, "")
    .replace(/[，。！？；：、,.!?;:'"“”‘’（）()《》〈〉【】[\]{}—–\-_/\\]/g, "");
}

export function assertionSubjectKey(assertion: Pick<SettingAssertion, "subjectKind" | "subjectName">): string {
  return `${assertion.subjectKind}:${normalizeAssertionText(assertion.subjectName)}`;
}

/** 主体 + 谓词 = 一条断言的身份；同身份不同值就是互斥。 */
export function assertionIdentity(assertion: Pick<SettingAssertion, "subjectKind" | "subjectName" | "predicate">): string {
  return `${assertionSubjectKey(assertion)}|${assertion.predicate}`;
}

/**
 * 找出与新断言互斥的既有断言（两边都必须是 confirmed）。
 * 自己改自己时用 excludeId 排除原记录，否则「保存同一条」会被自己拦下。
 */
export function findAssertionClashes(
  incoming: Pick<SettingAssertion, "id" | "subjectKind" | "subjectName" | "predicate" | "value">,
  existing: readonly SettingAssertion[],
  excludeId?: string | null,
): SettingAssertion[] {
  const identity = assertionIdentity(incoming);
  const value = normalizeAssertionText(incoming.value);
  if (!value) return [];
  return existing.filter((assertion) => {
    if (assertion.status !== "confirmed") return false;
    if (assertion.id === incoming.id || (excludeId && assertion.id === excludeId)) return false;
    if (assertionIdentity(assertion) !== identity) return false;
    return normalizeAssertionText(assertion.value) !== value;
  });
}

/** 去掉空值、裁掉首尾空白；返回可直接落库的一段。 */
export function normalizeAssertionDraft(input: {
  subjectKind: AssertionSubjectKind;
  subjectName: string;
  predicate: string;
  value: string;
  note?: string;
}): { subjectKind: AssertionSubjectKind; subjectName: string; predicate: string; value: string; note: string } {
  return {
    subjectKind: input.subjectKind,
    subjectName: input.subjectName.trim(),
    predicate: input.predicate.trim(),
    value: input.value.trim(),
    note: (input.note ?? "").trim(),
  };
}

/** 谓词是否属于闭集、是否允许挂在这种主体上。 */
export function assertionInputError(input: {
  subjectKind: AssertionSubjectKind;
  subjectName: string;
  predicate: string;
  value: string;
}): string | null {
  const spec = assertionPredicateSpec(input.predicate);
  if (!spec) return "谓词不在闭集里（只收世界规则 / 角色状态 / 能力上限 / 地点状态）";
  if (!spec.subjectKinds.includes(input.subjectKind)) {
    return `「${ASSERTION_PREDICATE_LABEL[spec.id]}」不能挂在这个主体类型上`;
  }
  if (!input.subjectName.trim()) return "请先写明断言的主体（角色名 / 地点名 / 设定名）";
  if (!input.value.trim()) return "断言的值不能为空";
  return null;
}

/** 写作上下文里的一节：作者钦定，生成内容不得与之矛盾。 */
export function formatSettingAssertions(assertions: readonly SettingAssertion[], limit = 40): string {
  const all = assertions.filter((assertion) => assertion.status === "confirmed" && assertion.value.trim());
  if (!all.length) return "";
  const confirmed = all.slice(0, Math.max(0, limit));
  const lines = confirmed.map((assertion) => {
    const predicate = ASSERTION_PREDICATE_LABEL[assertion.predicate] ?? assertion.predicate;
    const quote = assertion.quote ? `（原文「${assertion.quote}」）` : "";
    return `- ${assertion.subjectName} · ${predicate}：${assertion.value}${quote}`;
  });
  const rest = all.length - confirmed.length;
  if (rest > 0) lines.push(`…（其余 ${rest} 条已按上下文预算省略）`);
  return lines.join("\n");
}

export interface AssertionArchiveMismatch {
  assertion: SettingAssertion;
  /** 档案里被判定为对立的那一条（角色状态或设定状态） */
  archived: { subject: string; value: string };
  topic: string;
  detail: string;
}

/**
 * 档案对账：本章档案里登记的状态，是否被作者钦定的断言否掉。
 * 只比对能映射的两类；不一致只产出一条待确认冲突（作者裁决），不拦定稿——
 * 归档状态是模型抽出来的，给它 409 的权力等于让抽取质量决定成败。
 */
export function checkAssertionsAgainstArchive(
  assertions: readonly SettingAssertion[],
  archive: Pick<StoryArchive, "characterStates" | "settingStates">,
): AssertionArchiveMismatch[] {
  const confirmed = assertions.filter((assertion) => assertion.status === "confirmed" && assertion.value.trim());
  if (!confirmed.length) return [];
  const mismatches: AssertionArchiveMismatch[] = [];
  for (const assertion of confirmed) {
    const spec = assertionPredicateSpec(assertion.predicate);
    if (!spec?.archiveField) continue;
    const subject = normalizeAssertionText(assertion.subjectName);
    if (!subject) continue;
    const expected = normalizeAssertionText(assertion.value);
    const rows = spec.archiveField === "characterStates"
      ? archive.characterStates.map((item) => ({ subject: item.name, value: item.state }))
      : archive.settingStates.map((item) => ({ subject: item.title, value: item.state }));
    for (const row of rows) {
      if (normalizeAssertionText(row.subject) !== subject) continue;
      const actual = normalizeAssertionText(row.value);
      if (!actual || actual === expected) continue;
      const predicateLabel = ASSERTION_PREDICATE_LABEL[assertion.predicate] ?? assertion.predicate;
      mismatches.push({
        assertion,
        archived: { subject: row.subject, value: row.value },
        topic: `设定断言与本章档案冲突：${assertion.subjectName} · ${predicateLabel}`,
        detail: [
          `作者钦定：${assertion.value}${assertion.quote ? `（原文「${assertion.quote}」）` : ""}`,
          `本章档案：${row.value}`,
          "处理建议：要么正文与这张档案都按断言改正（改完重抽这一章档案），要么承认设定已变、把这条断言标成停用并补一条新的。",
        ].join("\n"),
      });
    }
  }
  return mismatches;
}

/** 给客户端的谓词清单（含允许的主体类型），避免前端再抄一份闭集。 */
export function assertionPredicateOptions(): { id: string; label: string; subjectKinds: AssertionSubjectKind[] }[] {
  return ASSERTION_PREDICATES.map((item) => ({ id: item.id, label: item.label, subjectKinds: item.subjectKinds }));
}
