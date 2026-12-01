/**
 * 物品账本数据层。
 *
 * 存的是「谁在第几章拿到 / 丢掉什么」，不存「他现在有几把剑」——持有量由
 * `lib/ai/item-ledger.ts` 按章序实时投影。一旦把总数落库，正文改章序、补录旧章、
 * 停用某条记录，三处都会和库里的数字打架，所以这里刻意没有 totals 列。
 */
import { s, patch } from "./shared"
import { all, get, nowIso, run } from "@/lib/db"
import { uid } from "@/lib/ui/cn"
import type { ID, ItemLedgerAction, ItemLedgerEntry } from "@/lib/types"

const ITEM_COLS: Record<string, string> = {
  itemName: "item_name", holderName: "holder_name", action: "action", quantity: "quantity",
  chapterId: "chapter_id", quote: "quote", note: "note",
};

const ACTIONS = new Set<string>(["acquired", "lost", "note"]);

function entryFromRow(r: Record<string, unknown>): ItemLedgerEntry {
  const action = s(r.action, "acquired");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    itemName: s(r.item_name),
    holderName: s(r.holder_name),
    action: (ACTIONS.has(action) ? action : "acquired") as ItemLedgerAction,
    quantity: Number(r.quantity ?? 1),
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    quote: s(r.quote),
    note: s(r.note),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listItemLedger(novelId: ID): ItemLedgerEntry[] {
  return all<Record<string, unknown>>(
    "SELECT * FROM item_ledger WHERE novel_id = ? ORDER BY created_at, id",
    [novelId],
  ).map(entryFromRow);
}

export function getItemEntry(id: ID): ItemLedgerEntry | undefined {
  const row = get<Record<string, unknown>>("SELECT * FROM item_ledger WHERE id = ?", [id]);
  return row ? entryFromRow(row) : undefined;
}

export function upsertItemEntry(
  input: Partial<ItemLedgerEntry> & { novelId: ID; itemName: string; holderName: string; action: ItemLedgerAction },
): ItemLedgerEntry {
  const existing = input.id ? getItemEntry(input.id) : undefined;
  const now = nowIso();
  if (existing && existing.novelId === input.novelId) {
    patch("item_ledger", existing.id, ITEM_COLS, {
      ...input,
      ...(input.chapterId === undefined ? {} : { chapterId: input.chapterId }),
    } as Record<string, unknown>);
    return getItemEntry(existing.id)!;
  }
  const data: ItemLedgerEntry = {
    id: uid("item"),
    novelId: input.novelId,
    itemName: input.itemName,
    holderName: input.holderName,
    action: input.action,
    quantity: input.action === "note" ? 0 : Math.max(1, Math.round(input.quantity ?? 1)),
    chapterId: input.chapterId ?? null,
    quote: input.quote ?? "",
    note: input.note ?? "",
    createdAt: now,
    updatedAt: now,
  };
  run(
    `INSERT INTO item_ledger (id,novel_id,item_name,holder_name,action,quantity,chapter_id,quote,note,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    [data.id, data.novelId, data.itemName, data.holderName, data.action, data.quantity, data.chapterId, data.quote, data.note, now, now],
  );
  return data;
}

export function deleteItemEntry(id: ID): void {
  run("DELETE FROM item_ledger WHERE id = ?", [id]);
}
