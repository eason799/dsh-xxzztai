import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { containsQuote } from "@/lib/ai/quote";
import { htmlToText } from "@/lib/ai/prompts";
import { heldQuantity, normalizeItemName } from "@/lib/ai/item-ledger";
import { ITEM_LEDGER_ACTION_LABEL, type ItemLedgerAction } from "@/lib/types";
import { isObject, readBody } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACTIONS = Object.keys(ITEM_LEDGER_ACTION_LABEL) as ItemLedgerAction[];

function canonicalHolder(novelId: string, raw: string): string {
  const norm = normalizeItemName(raw);
  const hit = repo.listCharacters(novelId).find((item) =>
    normalizeItemName(item.name) === norm || item.aliases.some((alias) => normalizeItemName(alias) === norm));
  return hit?.name ?? raw.trim();
}

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const entry = repo.getItemEntry(params.id);
  if (!entry) return notFound("物品记录不存在");
  return ok(entry);
});

/** 补丁式修补：改了数量 / 章节 / 动作都要重跑「丢掉的数量不能超过持有量」。 */
export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const existing = repo.getItemEntry(params.id);
  if (!existing) return notFound("物品记录不存在");
  const body = await readBody(request);
  if (!isObject(body)) return bad("请求体必须是 JSON 对象");

  const itemName = typeof body.itemName === "string" ? body.itemName.trim() : existing.itemName;
  if (!itemName) return bad("物品名不能为空");
  const holderName = typeof body.holderName === "string"
    ? canonicalHolder(existing.novelId, body.holderName)
    : existing.holderName;
  if (!holderName) return bad("持有人不能为空");

  const action = (typeof body.action === "string" ? body.action : existing.action) as ItemLedgerAction;
  if (!ACTIONS.includes(action)) return bad("动作不在闭集里（获得 / 失去 / 备注）");

  const quantity = action === "note"
    ? 0
    : Number(body.quantity ?? existing.quantity ?? 1);
  if (action !== "note" && (!Number.isInteger(quantity) || quantity < 1 || quantity > 99)) {
    return bad("数量必须是 1–99 的整数");
  }

  // chapterId 显式给 null 才解绑；没提就保持原锚点
  let chapterId: string | null = existing.chapterId;
  let quote = existing.quote;
  if (body.chapterId === null || body.chapterId === "") {
    chapterId = null;
    quote = "";
  } else if (typeof body.chapterId === "string" && body.chapterId !== existing.chapterId) {
    const chapter = repo.getChapter(body.chapterId);
    if (!chapter || chapter.novelId !== existing.novelId) return bad("章节不存在或不属于该作品");
    chapterId = chapter.id;
    quote = String(body.quote ?? "").trim();
    if (!quote) return bad("换章节锚点必须带新章节的逐字引文");
    if (!containsQuote(htmlToText(chapter.content), quote)) return bad("引文在本章正文里找不到逐字对应");
  }

  const entries = repo.listItemLedger(existing.novelId);
  const orderOf = repo.chapterOrderIndexMap(existing.novelId);
  if (action === "lost" && chapterId) {
    const before = orderOf.get(chapterId) ?? null;
    // 排除自己：这是一条补丁，不是新增一条「又丢了一次」
    const others = entries.filter((entry) => entry.id !== existing.id);
    const held = heldQuantity(others, orderOf, holderName, itemName, before);
    if (quantity > held) {
      return ok({
        error: `手里没有这么多：${holderName} 在该章之前只持有「${itemName}」×${held}`,
        held,
        hint: "先补获得记录，或把数量改到不超过持有量。",
      }, { status: 409 });
    }
  }

  const saved = repo.upsertItemEntry({
    id: existing.id,
    novelId: existing.novelId,
    itemName,
    holderName,
    action,
    quantity,
    chapterId,
    quote,
    note: typeof body.note === "string" ? body.note.trim() : existing.note,
  });
  return ok(saved);
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  const existing = repo.getItemEntry(params.id);
  if (!existing) return notFound("物品记录不存在");
  repo.deleteItemEntry(params.id);
  return ok({ deleted: params.id });
});
