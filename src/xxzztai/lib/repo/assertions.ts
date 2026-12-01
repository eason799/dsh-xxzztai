/**
 * 设定断言数据层。
 *
 * 断言是作者亲手签的事实，同一主体同一谓词只该有一个「当前值」；互斥判定不在这里做——
 * 那是 `/api/assertions` 的职责（保存前拿全量 confirmed 比一次，命中回 409），
 * 这里只负责存取与状态切换，免得数据层偷偷改语义。
 */
import { s, patch } from "./shared"
import { all, get, nowIso, run } from "@/lib/db"
import { uid } from "@/lib/ui/cn"
import type { AssertionSubjectKind, ID, SettingAssertion } from "@/lib/types"

const ASSERTION_COLS: Record<string, string> = {
  subjectKind: "subject_kind", subjectName: "subject_name", predicate: "predicate",
  value: "value", note: "note", chapterId: "chapter_id", quote: "quote", status: "status",
};

const SUBJECT_KINDS = new Set<string>(["character", "place", "world", "custom"]);

function assertionFromRow(r: Record<string, unknown>): SettingAssertion {
  const kind = s(r.subject_kind, "custom");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    subjectKind: (SUBJECT_KINDS.has(kind) ? kind : "custom") as AssertionSubjectKind,
    subjectName: s(r.subject_name),
    predicate: s(r.predicate),
    value: s(r.value),
    note: s(r.note),
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    quote: s(r.quote),
    status: s(r.status, "confirmed") === "retired" ? "retired" : "confirmed",
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listSettingAssertions(novelId: ID): SettingAssertion[] {
  return all<Record<string, unknown>>(
    "SELECT * FROM setting_assertions WHERE novel_id = ? ORDER BY created_at, id",
    [novelId],
  ).map(assertionFromRow);
}

export function getSettingAssertion(id: ID): SettingAssertion | undefined {
  const row = get<Record<string, unknown>>("SELECT * FROM setting_assertions WHERE id = ?", [id]);
  return row ? assertionFromRow(row) : undefined;
}

export function upsertSettingAssertion(
  input: Partial<SettingAssertion> & { novelId: ID; subjectName: string; predicate: string; value: string },
): SettingAssertion {
  const existing = input.id ? getSettingAssertion(input.id) : undefined;
  const now = nowIso();
  if (existing && existing.novelId === input.novelId) {
    patch("setting_assertions", existing.id, ASSERTION_COLS, {
      ...input,
      // chapterId 显式给 null 才算解绑；没提就保持原样，避免补丁保存把引文锚点洗掉
      ...(input.chapterId === undefined ? {} : { chapterId: input.chapterId }),
    } as Record<string, unknown>);
    return getSettingAssertion(existing.id)!;
  }
  const data: SettingAssertion = {
    id: uid("asrt"),
    novelId: input.novelId,
    subjectKind: input.subjectKind ?? "custom",
    subjectName: input.subjectName,
    predicate: input.predicate,
    value: input.value,
    note: input.note ?? "",
    chapterId: input.chapterId ?? null,
    quote: input.quote ?? "",
    status: input.status ?? "confirmed",
    createdAt: now,
    updatedAt: now,
  };
  run(
    `INSERT INTO setting_assertions (id,novel_id,subject_kind,subject_name,predicate,value,note,chapter_id,quote,status,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [data.id, data.novelId, data.subjectKind, data.subjectName, data.predicate, data.value, data.note, data.chapterId, data.quote, data.status, now, now],
  );
  return data;
}

export function deleteSettingAssertion(id: ID): void {
  run("DELETE FROM setting_assertions WHERE id = ?", [id]);
}
