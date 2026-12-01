import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import {
  heldQuantity,
  projectHeldItems,
  normalizeItemName,
} from "@/lib/ai/item-ledger";
import { containsQuote } from "@/lib/ai/quote";
import { htmlToText } from "@/lib/ai/prompts";
import { ITEM_LEDGER_ACTION_LABEL, type ItemLedgerAction } from "@/lib/types";
import { isObject, queryParam, readBody, requireString } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ACTIONS = Object.keys(ITEM_LEDGER_ACTION_LABEL) as ItemLedgerAction[];

/** 持有人闭集是「软」的：命中角色卡就换成卡上正式名，没命中允许作者自写（龙套、路人）。 */
function canonicalHolder(novelId: string, raw: string): string {
  const norm = normalizeItemName(raw);
  const hit = repo.listCharacters(novelId).find((item) =>
    normalizeItemName(item.name) === norm || item.aliases.some((alias) => normalizeItemName(alias) === norm));
  return hit?.name ?? raw.trim();
}

export const GET = handle(async (request) => {
  const novelId = queryParam(request, "novelId");
  if (!novelId) return bad("缺少查询参数 novelId");
  if (!repo.getNovel(novelId)) return ok({ items: [], holdings: [] });
  const entries = repo.listItemLedger(novelId);
  const orderOf = repo.chapterOrderIndexMap(novelId);
  const chapterId = queryParam(request, "chapterId");
  // 带 chapterId 时给「写到这一章之前手里有什么」，界面用来核对；不带就是全书最新持有。
  const beforeIndex = chapterId ? orderOf.get(chapterId) ?? null : null;
  return ok({
    items: entries,
    holdings: projectHeldItems(entries, orderOf, beforeIndex),
    actions: ACTIONS.map((id) => ({ id, label: ITEM_LEDGER_ACTION_LABEL[id] })),
  });
});

export const POST = handle(async (request) => {
  const body = await readBody(request);
  if (!isObject(body)) return bad("请求体必须是 JSON 对象");
  const novelId = requireString(body, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");

  const itemName = String(body.itemName ?? "").trim();
  const holderName = String(body.holderName ?? "").trim();
  if (!itemName) return bad("物品名不能为空");
  if (!holderName) return bad("持有人不能为空");
  if (itemName.length > 40 || holderName.length > 40) return bad("物品名与持有人各限 40 字");

  const action = String(body.action ?? "acquired") as ItemLedgerAction;
  if (!ACTIONS.includes(action)) return bad("动作不在闭集里（获得 / 失去 / 备注）");

  const rawQuantity = Number(body.quantity ?? 1);
  if (action !== "note" && (!Number.isFinite(rawQuantity) || rawQuantity < 1 || rawQuantity > 99 || !Number.isInteger(rawQuantity))) {
    return bad("数量必须是 1–99 的整数");
  }

  let chapterId: string | null = null;
  let quote = "";
  if (body.chapterId != null && body.chapterId !== "") {
    const chapter = repo.getChapter(String(body.chapterId));
    if (!chapter || chapter.novelId !== novelId) return bad("章节不存在或不属于该作品");
    quote = String(body.quote ?? "").trim();
    if (!quote) return bad("锚定章节必须带逐字引文：持有变化要有出处");
    if (!containsQuote(htmlToText(chapter.content), quote)) return bad("引文在本章正文里找不到逐字对应，物品记录不能落库");
    chapterId = chapter.id;
  } else if (String(body.quote ?? "").trim()) {
    return bad("引文必须锚定章节：没有章节就没有可核对的正文");
  }

  const holder = canonicalHolder(novelId, holderName);
  const entries = repo.listItemLedger(novelId);
  const orderOf = repo.chapterOrderIndexMap(novelId);

  // 「丢掉 3 把」之前先看手里有没有 3 把：这是账本唯一能做硬的算术，不做就只能靠作者自觉。
  if (action === "lost" && chapterId) {
    const before = orderOf.get(chapterId) ?? null;
    const held = heldQuantity(entries, orderOf, holder, itemName, before);
    if (rawQuantity > held) {
      return ok({
        error: `手里没有这么多：${holder} 在本章之前只持有「${itemName}」×${held}`,
        held,
        hint: "先补一条获得记录（或把数量改到不超过持有量）；账本不会替你把负数抹平。",
      }, { status: 409 });
    }
  }

  const saved = repo.upsertItemEntry({
    novelId,
    itemName,
    holderName: holder,
    action,
    quantity: action === "note" ? 0 : rawQuantity,
    chapterId,
    quote,
    note: String(body.note ?? "").trim(),
  });
  return ok(saved, { status: 201 });
});
