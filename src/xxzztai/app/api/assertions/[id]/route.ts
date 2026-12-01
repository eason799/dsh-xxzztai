import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { containsQuote } from "@/lib/ai/quote";
import { htmlToText } from "@/lib/ai/prompts";
import {
  assertionInputError,
  findAssertionClashes,
  normalizeAssertionDraft,
} from "@/lib/ai/setting-assertions";
import { ASSERTION_PREDICATE_LABEL } from "@/lib/types";
import { isObject, readBody } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const assertion = repo.getSettingAssertion(params.id);
  if (!assertion) return notFound("断言不存在");
  return ok(assertion);
});

/** 定向修补：停用 / 改值 / 改备注。改值时重新跑一遍互斥判定，别让补丁绕过闸门。 */
export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const existing = repo.getSettingAssertion(params.id);
  if (!existing) return notFound("断言不存在");
  const body = await readBody(request);
  if (!isObject(body)) return bad("请求体必须是 JSON 对象");

  const next = normalizeAssertionDraft({
    subjectKind: existing.subjectKind,
    subjectName: typeof body.subjectName === "string" ? body.subjectName : existing.subjectName,
    predicate: typeof body.predicate === "string" ? body.predicate : existing.predicate,
    value: typeof body.value === "string" ? body.value : existing.value,
    note: typeof body.note === "string" ? body.note : existing.note,
  });
  const status = body.status === "retired" ? "retired" as const
    : body.status === "confirmed" ? "confirmed" as const
    : existing.status;
  const error = assertionInputError(next);
  if (error) return bad(error);

  // 改了值而这条断言锚着正文：旧引文证明的是旧值，必须给一条能在原章正文里找到的新引文，
  // 否则断言就从「有出处的钦定」退回成「作者自说自话」——那就不该还挂着章节锚点。
  const valueChanged = next.value !== existing.value;
  let quote = existing.quote;
  if (valueChanged && existing.chapterId) {
    const chapter = repo.getChapter(existing.chapterId);
    if (!chapter) return bad("断言锚定的章节已不存在，请改值前先解绑章节锚点");
    quote = String(body.quote ?? "").trim();
    if (!quote) return bad("改值必须同时给新的逐字引文（旧引文只证明旧值）");
    if (!containsQuote(htmlToText(chapter.content), quote)) return bad("新引文在本章正文里找不到逐字对应");
  }

  // 改成 confirmed（重新启用）或改了值：都要拿全量断言再比一次，排除自己
  if (status === "confirmed") {
    const clashes = findAssertionClashes(
      { id: existing.id, subjectKind: next.subjectKind, subjectName: next.subjectName, predicate: next.predicate, value: next.value },
      repo.listSettingAssertions(existing.novelId),
      existing.id,
    );
    if (clashes.length) {
      return ok({
        error: `与已有断言互斥：${next.subjectName} · ${ASSERTION_PREDICATE_LABEL[next.predicate] ?? next.predicate}`,
        conflicts: clashes.map((item) => ({ id: item.id, value: item.value, note: item.note })),
        hint: "要么先停用旧断言（设定确实变了），要么把新值改到与旧断言一致；系统不替你选。",
      }, { status: 409 });
    }
  }

  const saved = repo.upsertSettingAssertion({
    id: existing.id,
    novelId: existing.novelId,
    ...next,
    quote,
    status,
  });
  return ok(saved);
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  const existing = repo.getSettingAssertion(params.id);
  if (!existing) return notFound("断言不存在");
  repo.deleteSettingAssertion(params.id);
  return ok({ deleted: params.id });
});
