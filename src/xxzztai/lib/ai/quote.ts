/**
 * 逐字锚句校验（纯函数，禁止 node:sqlite / server 依赖，可进浏览器 bundle）
 *
 * 「逐字」不能靠裸 includes：全角/半角标点、多余空白、不同引号风格都会造成误判。
 * 这里把正文与引文都过一遍归一化（NFKC 折叠全角 → 小写 → 去空白与引号/破折号），
 * 再做 includes 匹配。归一只放宽「排版差异」，不放宽「改写」——
 * 模型把原句换了措辞仍然判为不匹配。
 */

/** 档案提取里的锚句标记：【原文：不超过 40 字的逐字引句】 */
export const QUOTE_ANCHOR_PATTERN = /【原文[:：]\s*([^】]{1,120})\s*】/g;

/** 归一化：折叠全半角、去空白、去引号与破折号差异。 */
export function normalizeQuoteText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[“”„‟«»「」『』"'‘’]/g, "")
    // 破折号 / 波浪号 / 间隔号是排版成分，整类去除。注意必须在 NFKC 之后
    // 按「折叠后还活着」的字符来写：全角 －/～ 已被 NFKC 折成半角 -/~，
    // 所以这里只留 NFKC 不折叠的 — (U+2014)、– (U+2013)、− (U+2212) 与半角 ~·。
    .replace(/[—–−~·]/g, "")
    // 省略号：… 已被 NFKC 折叠成 ASCII 点，只折叠连续 3 个以上的点
    // （「……」与「...」互通），不伤小数与普通句点。
    .replace(/\.{3,}/g, "")
    // 中文句号不在 NFKC 折叠范围，但锚句两端的「带不带句号」属排版差异，
    // 两侧对称去除，保证 containsQuote 正反向一致。
    .replace(/[。]/g, "")
    // 全角 －（U+FF0D）折叠出的半角连字符，最后统一去除。
    .replace(/-/g, "");
}

/**
 * 判断 quote 是否逐字出现在 text 中（标点/空白归一后）。
 * 调用方先把 HTML 正文过 htmlToText / stripHtml 一类的纯文本化再传入。
 */
export function containsQuote(text: string, quote: string): boolean {
  const needle = normalizeQuoteText(quote);
  if (!needle) return false;
  return normalizeQuoteText(text).includes(needle);
}

/** 提取一段档案文本里的全部锚句（【原文：…】），供提取校验与体检复验共用。 */
export function extractQuoteAnchors(value: string): string[] {
  if (!value) return [];
  const anchors: string[] = [];
  for (const match of value.matchAll(QUOTE_ANCHOR_PATTERN)) {
    const anchor = (match[1] ?? "").trim();
    if (anchor) anchors.push(anchor);
  }
  return anchors;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 只剥掉指定锚句的【原文：…】标记，保留其余文字。 */
export function stripQuoteAnchor(value: string, anchor: string): string {
  const pattern = new RegExp(`【原文[:：]\\s*${escapeRegExp(anchor)}\\s*】`, "g");
  return value
    .replace(pattern, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}
