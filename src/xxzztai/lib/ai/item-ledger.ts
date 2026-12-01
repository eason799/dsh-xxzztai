/**
 * 物品账本——纯函数部分（持有投影 + 重复获得检查）。
 *
 * 熔炉的做法是从「事实账本」里的 gain/lose 事件按章序投影，再看新正文里
 * 「物品名 + 获得类动词」是否撞上已持有的东西。插件没有事实账本，但有作者自己
 * 登记的持有记录（`item_ledger` 表），所以只吸收能确定性判定的那一段：
 *
 * 1. **持有投影**：按章序累加 acquired / lost，quantity > 0 才算「此刻还在手里」。
 *    不缓存总数——账本改一条，投影就得跟着变。
 * 2. **重复获得检查**：正文里出现「已持有的物品名」，且同一句前后 18/36 字内出现
 *    闭集里的获得类动词，就报一条待确认。触发词是闭集，不会漏它自己列的词，
 *    但改写（「那把断剑又回到他手里」）和近义（「顺走」「摸走」）会漏——这条边界写在文档里。
 * 3. **不猜归属**：句子里点了别的持有人就不报；没有持有人名字时按「可能就是这个人」处理，
 *    因为中文小说里主语省略是常态，硬要主语齐全等于不检测。
 */
import type { Chapter, ID, ItemLedgerEntry } from "@/lib/types";

/** 获得类触发词闭集：只收明确表示「从无到有」的说法，收起获/动用类（用/取出/带上）不报。 */
export const ITEM_GAIN_TRIGGERS = [
  "首次获得", "第一次获得", "又得到", "又捡到", "获得", "得到", "拿到", "捡到", "拾起", "取得", "收下", "夺回", "抢到", "捡回",
];

export interface HeldItem {
  itemName: string;
  holderName: string;
  quantity: number;
  /** 最近一次与这件物品有关的账本记录所在章；null = 未锚定章节 */
  lastChapterId: ID | null;
}

export interface ItemFinding {
  topic: string;
  detail: string;
  quote: string;
}

/** 归一化只做字符级归一：Unicode、大小写、空白、常见标点。「玄铁剑」与「玄铁 剑」是同一件。 */
export function normalizeItemName(value: string): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase("zh-CN")
    .replace(/[\s\u3000]+/g, "")
    .replace(/[，。！？；：、,.!?;:'"“”‘’（）()《》〈〉【】[\]{}—–\-_/\\×]/g, "");
}

/** 一条账本记录的章序；未锚定章节按最早（0）计入，章序未知（章节已删）返回 null 表示跳过。 */
export function entryChapterIndex(entry: Pick<ItemLedgerEntry, "chapterId">, orderOf: ReadonlyMap<ID, number>): number | null {
  if (!entry.chapterId) return 0;
  return orderOf.get(entry.chapterId) ?? null;
}

/**
 * 截止到 `beforeIndex`（不含）的持有投影。
 * beforeIndex 为 null 时投影「到目前全部账本为止」，供界面列表使用；
 * 写作与抽取一律传当前章序，避免后文才拿到的物品提前出现在前文。
 */
export function projectHeldItems(
  entries: readonly ItemLedgerEntry[],
  orderOf: ReadonlyMap<ID, number>,
  beforeIndex: number | null = null,
): HeldItem[] {
  const buckets = new Map<string, HeldItem>();
  for (const entry of entries) {
    if (entry.action === "note") continue;
    const index = entryChapterIndex(entry, orderOf);
    if (index === null) continue;
    if (beforeIndex !== null && index >= beforeIndex) continue;
    const itemKey = normalizeItemName(entry.itemName);
    const holderKey = normalizeItemName(entry.holderName);
    if (!itemKey || !holderKey) continue;
    const key = `${holderKey}|${itemKey}`;
    const bucket = buckets.get(key) ?? {
      itemName: entry.itemName.trim(),
      holderName: entry.holderName.trim(),
      quantity: 0,
      lastChapterId: null,
    };
    const delta = entry.action === "acquired" ? Math.abs(entry.quantity) : -Math.abs(entry.quantity);
    bucket.quantity += delta;
    // 最近证据：取章序最大的一条（未锚定章节的补录不抢位置）
    const currentLast = bucket.lastChapterId ? orderOf.get(bucket.lastChapterId) ?? -1 : -1;
    if (entry.chapterId && index >= currentLast) bucket.lastChapterId = entry.chapterId;
    buckets.set(key, bucket);
  }
  return [...buckets.values()]
    .filter((item) => item.quantity > 0)
    .sort((left, right) => right.quantity - left.quantity || left.itemName.localeCompare(right.itemName, "zh-Hans-CN"));
}

/** 某个持有人此刻手里的某件物品数量的投影查询（保存 lost 记录时校验「有没有这么多」）。 */
export function heldQuantity(
  entries: readonly ItemLedgerEntry[],
  orderOf: ReadonlyMap<ID, number>,
  holderName: string,
  itemName: string,
  beforeIndex: number | null,
): number {
  const holderKey = normalizeItemName(holderName);
  const itemKey = normalizeItemName(itemName);
  return projectHeldItems(entries, orderOf, beforeIndex)
    .filter((item) => normalizeItemName(item.holderName) === holderKey && normalizeItemName(item.itemName) === itemKey)
    .reduce((sum, item) => sum + item.quantity, 0);
}

/** 上下文行：标题由 context 的分节负责，这里只产出行。 */
export function formatHeldItemsContext(
  items: readonly HeldItem[],
  orderOf: ReadonlyMap<ID, number>,
  limit = 60,
): string {
  if (!items.length) return "";
  const lines = items.slice(0, limit).map((item) => {
    const chapter = item.lastChapterId ? orderOf.get(item.lastChapterId) : undefined;
    const where = chapter ? `第 ${chapter} 章` : "未锚定章节";
    return `- ${item.holderName}：${item.itemName} ×${item.quantity}（最近记录：${where}）`;
  });
  if (items.length > limit) lines.push(`其余 ${items.length - limit} 件已按上下文预算省略`);
  return lines.join("\n");
}

function sentenceAround(text: string, index: number): string {
  const marks = ["。", "！", "？", "；", "\n"];
  let start = 0;
  for (let i = index - 1; i >= 0; i -= 1) {
    if (marks.includes(text[i])) {
      start = i + 1;
      break;
    }
  }
  let end = text.length;
  for (let i = index; i < text.length; i += 1) {
    if (marks.includes(text[i])) {
      end = i + 1;
      break;
    }
  }
  return text.slice(start, end).trim();
}

function hasGainTrigger(text: string, index: number, nameLength: number): string | null {
  const from = Math.max(0, index - 18);
  const to = Math.min(text.length, index + nameLength + 36);
  const window = text.slice(from, to);
  return ITEM_GAIN_TRIGGERS.find((trigger) => window.includes(trigger)) ?? null;
}

/**
 * 「他手里已经有了，正文却写成刚得到」检查。
 * 只对已持有（quantity > 0）的物品报，同一句只报一次，最多 10 条。
 */
export function checkItemReacquisition(
  text: string,
  heldItems: readonly HeldItem[],
  options: { limit?: number } = {},
): ItemFinding[] {
  const limit = options.limit ?? 10;
  const plain = String(text ?? "");
  if (!plain.trim()) return [];
  const holderNames = [...new Set(heldItems.map((item) => item.holderName.trim()).filter(Boolean))];
  const findings: ItemFinding[] = [];
  const seen = new Set<string>();

  for (const item of heldItems) {
    const probe = item.itemName.trim();
    if (probe.length < 2) continue;
    let index = plain.indexOf(probe);
    while (index >= 0) {
      const trigger = hasGainTrigger(plain, index, probe.length);
      if (trigger) {
        const quote = sentenceAround(plain, index);
        const holdersInQuote = holderNames.filter((name) => quote.includes(name));
        // 同一句里点了别人的名字，就说明这可能是别人的物品——不报，避免把「A 捡了 B 的剑」当冲突
        const otherHolder = holdersInQuote.length > 0
          && !holdersInQuote.some((name) => normalizeItemName(name) === normalizeItemName(item.holderName));
        if (!otherHolder && quote && !seen.has(`${probe}|${quote}`)) {
          seen.add(`${probe}|${quote}`);
          findings.push({
            topic: `物品可能重复获得：${item.itemName}`,
            detail: `截止本章之前，${item.holderName} 已持有「${item.itemName}」×${item.quantity}；正文用「${trigger}」又写成刚得到。如果这是同一件东西，改成使用、取出或交代来源；如果确实是新的，请在物品账本里补一条获得记录。`,
            quote,
          });
          if (findings.length >= limit) return findings;
        }
      }
      index = plain.indexOf(probe, index + probe.length);
    }
  }
  return findings;
}

/** 章节标题 → 章序映射：写作与抽取里都用它把「第几章」落到具体 id 上。 */
export function chapterOrderIndexMapFromChapters(chapters: readonly Chapter[]): Map<ID, number> {
  const map = new Map<ID, number>();
  chapters.forEach((chapter, index) => map.set(chapter.id, index + 1));
  return map;
}
