/**
 * 字数口径（全书唯一权威实现）。
 *
 * 界面上所有「字数」都是 `countChars`：正文剥掉 HTML 后去掉空白，按 Unicode 码点逐个计，
 * **标点算 1 个字**。理由很实际——平台后台的「字数」就是这么算的，作者拿本书的数字去对
 * 平台的「还差 2000 字」，两边口径必须一致，否则一章永远差那 8%。
 *
 * 旧口径（汉字 + 西文词 + 数字串，不含标点）保留为 `countWords`，只给「需要词数」的场景用
 * （例如按词数估 token）。别在计数展示上用它：那一版把 3000 字的成稿读成 2750。
 *
 * 本文件刻意零依赖：`lib/db/index.ts` 的 v34 迁移要 import 它重算存量，而 cn.ts 依赖 i18n，
 * 数据库层不能顺着那条链把词典拉起来。
 */

/** 剥掉 HTML 标签并把块级边界换成换行；实体按 `&amp;` 最后解，否则 `&amp;lt;` 会被吃成 `<` */
function flatten(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|blockquote|li|tr|hr)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/**
 * 字数：含标点的字符数。
 * 空白（含全角空格、换行、缩进）不计；emoji 按码点计 1，组合 emoji（如 👨‍👩‍👧）按组成码点计。
 */
export function countChars(text: string): number {
  if (!text) return 0;
  return Array.from(flatten(text).replace(/\s+/g, "")).length;
}

/**
 * 纯文字数（旧口径）：汉字 + 西文单词 + 数字串，不含标点。
 * 只用于「词」语义的场合（token 估算、按词数提示），不要拿它当章节字数。
 */
export function countWords(text: string): number {
  if (!text) return 0;
  const cleaned = flatten(text);
  const cjk = cleaned.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g)?.length ?? 0;
  const latin = cleaned.match(/[A-Za-z0-9]+/g)?.length ?? 0;
  return cjk + latin;
}
