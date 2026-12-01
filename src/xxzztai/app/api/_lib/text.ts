/**
 * 导入相关的文本工具：按章节标题拆分、纯文本 ⇄ Tiptap HTML。
 */
import { ApiError } from "@/lib/api-utils";
import { countChars, stripHtml } from "@/lib/ui/cn";
import type { ImportChapterDraft } from "@/lib/types";

export { countChars, stripHtml };

/** 单次导入最多拆分的章节数 */
export const MAX_IMPORT_CHAPTERS = 2000;

/**
 * 默认章节切分正则：行首「第X章/回/节/卷/篇/集」或「1、」「1.」编号行。
 * 标题取整行文本，正文从标题行末尾切到下一个标题行之前。
 */
export const DEFAULT_SPLIT_REGEX =
  "^[ \\t　]*(?:第[零〇一二三四五六七八九十百千万两\\d]+[章回节卷篇集][^\\n]{0,40}|\\d{1,4}[、.．:：][^\\n]{0,40}|(?:chapter|volume|book|part)\\s+(?:\\d{1,4}|[ivxlcdm]{1,8}|[a-z]+(?:[- ][a-z]+){0,2})(?:\\s*[:.\\-–—]\\s*[^\\n]{0,80})?|(?:prologue|epilogue|interlude|afterword|foreword)\\b[^\\n]{0,80})[ \\t]*$";

const HTML_HINT = /<(?:p|div|br|span|strong|em|h[1-6]|ul|ol|li|blockquote)\b[^>]*>/i;

export function looksLikeHtml(text: string): boolean {
  return HTML_HINT.test(text);
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 纯文本 → Tiptap 兼容 HTML（空行分段，段内单换行用 <br />） */
export function textToHtml(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  return normalized
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

/** 正文里只允许本地插图接口的 src；外部地址会在作者打开章节时静默外联（与 illustration-node 同一口径）。 */
const LOCAL_IMAGE_SRC = /^\/(?:xxzztai\/)?api\/illustrations\/[^"'\s/?#]+\/image(?:\?[^"'\s#]*)?$/i;

/** 章节正文入库前统一转 HTML：已是 HTML 则清掉危险标签/内联事件 */
export function toContentHtml(content: string): string {
  if (!looksLikeHtml(content)) return textToHtml(content);
  return content
    .replace(/<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (match: string, double: string, single: string) =>
      LOCAL_IMAGE_SRC.test(double ?? single) ? match : "");
}

function cleanTitle(line: string): string {
  return line
    .replace(/^[\s　#*\-—=]+/, "")
    .replace(/[\s　]+$/, "")
    .trim();
}

/** 自定义切分正则的长度上限 */
const MAX_CUSTOM_REGEX_LENGTH = 200;
/** 单条正则里的量词个数上限（多个量词叠加会产生多项式回溯） */
const MAX_REGEX_QUANTIFIERS = 12;

/** 去掉字符类与转义，避免把 `[+]` 里的字符误当成量词 */
function stripCharacterClasses(pattern: string): string {
  return pattern.replace(/\[[^\]]*\]/g, "").replace(/\\./g, "");
}

/**
 * 拒绝容易指数回溯的自定义切分正则。
 *
 * `guard` 只限制匹配次数，限制不了单次 `exec` 的耗时：`(a+)+$` 这类嵌套量词
 * 在长正文上会让一次 exec 永远回不来。而 node:sqlite 与正则都是同步的 ——
 * 事件循环被占住，整个 DSH（包括界面）都没响应，只能杀进程。
 *
 * 这里做静态拦截：嵌套量词、被量词套住的多选分支、量词过多的模式。
 * 这是缓解手段而非证明，但能挡住现实中最常见的自伤写法。
 */
export function assertSafeSplitRegex(pattern: string): void {
  if (pattern.length > MAX_CUSTOM_REGEX_LENGTH) {
    throw new ApiError(`章节分割正则过长（最多 ${MAX_CUSTOM_REGEX_LENGTH} 个字符）`, 400);
  }
  const quantifiers = stripCharacterClasses(pattern).match(/[+*]|\{\d+(,\d*)?\}/g) ?? [];
  if (quantifiers.length > MAX_REGEX_QUANTIFIERS) {
    throw new ApiError("章节分割正则过于复杂，请简化后再试", 400);
  }
  // 逐层扫描括号组：组内含量词、且组后跟量词 → 嵌套量词
  const openStack: number[] = [];
  let groupStart = -1;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[") {
      const close = pattern.indexOf("]", i + 1);
      if (close < 0) break;
      i = close;
      continue;
    }
    if (ch === "(") {
      openStack.push(groupStart);
      groupStart = i;
      continue;
    }
    if (ch !== ")") continue;
    const body = stripCharacterClasses(pattern.slice(groupStart + 1, i));
    const after = pattern.slice(i + 1);
    const groupIsQuantified = /^[+*]/.test(after) || /^\{\d+(,\d*)?\}/.test(after);
    if (groupIsQuantified && /[+*]|\{\d+(,\d*)?\}/.test(body)) {
      throw new ApiError("章节分割正则过于复杂，请避免嵌套量词（例如 (a+)+）", 400);
    }
    if (groupIsQuantified && body.includes("|")) {
      throw new ApiError("章节分割正则过于复杂，请避免给多选分支整体加量词（例如 (a|a)+）", 400);
    }
    groupStart = openStack.pop() ?? -1;
  }
}

/**
 * 按章节标题拆分纯文本。
 * @param text 原始文本
 * @param customRegex 自定义切分正则（用户提供，可无捕获组；无效时抛 400）
 * @param fallbackTitle 未识别到任何标题时使用的章名
 */
export function splitChapters(text: string, customRegex?: string, fallbackTitle = "正文"): ImportChapterDraft[] {
  const source = text.replace(/\r\n?/g, "\n").trim();
  if (!source) return [];

  let regex: RegExp;
  try {
    regex = new RegExp(customRegex?.trim() || DEFAULT_SPLIT_REGEX, customRegex?.trim() ? "gm" : "gmi");
  } catch {
    throw new ApiError("章节分割正则无效", 400);
  }

  const headings: { index: number; end: number; title: string }[] = [];
  let guard = 0;
  while (true) {
    const match = regex.exec(source);
    if (!match) break;
    guard += 1;
    if (guard > 20000) throw new ApiError("章节分割次数过多，请检查分割正则", 400);
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    let end = match.index + match[0].length;
    while (end < source.length && source[end] !== "\n") end += 1;
    headings.push({ index: match.index, end, title: cleanTitle(source.slice(match.index, end)) });
    if (headings.length > MAX_IMPORT_CHAPTERS) {
      throw new ApiError(`章节数超过上限（${MAX_IMPORT_CHAPTERS}），请拆分文件后导入`, 400);
    }
  }

  const latinSource = !/[\u3400-\u4e00\u9fff]/.test(source);
  if (headings.length === 0) return [{ title: latinSource ? "Body" : fallbackTitle, content: source }];

  const drafts: ImportChapterDraft[] = [];
  const prelude = source.slice(0, headings[0].index).trim();
  if (prelude) drafts.push({ title: latinSource ? "Front matter" : "前言", content: prelude });

  headings.forEach((heading, index) => {
    const nextIndex = index + 1 < headings.length ? headings[index + 1].index : source.length;
    const content = source.slice(heading.end, nextIndex).trim();
    if (!content) return;
    drafts.push({ title: heading.title || (latinSource ? `Chapter ${drafts.length + 1}` : `第 ${drafts.length + 1} 章`), content });
  });

  if (drafts.length === 0) return [{ title: latinSource ? "Body" : fallbackTitle, content: source }];
  if (drafts.length > MAX_IMPORT_CHAPTERS) {
    throw new ApiError(`章节数超过上限（${MAX_IMPORT_CHAPTERS}，含前言），请拆分文件后导入`, 400);
  }
  return drafts;
}
