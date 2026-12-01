/**
 * 写作流水：所有「今天写了多少字」的账都记在这张表（word_snapshots）。
 *
 * 单独成模块是为了避开 import 环：`repo/novels.ts`（章节写入）要记账，
 * 而 `repo/stats.ts`（统计）又要读章节，两边都只能依赖这一层。
 */
import { all, run, type Row } from "@/lib/db"
import { n, s } from "./shared"

/** 写作统计按「本地日」归账。`toISOString()` 是 UTC：东八区半夜写的字会被记到前一天。 */
export function dayKey(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 本地零点，避免跨夏令时用毫秒相减算错天数 */
export function dayStart(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function shiftDays(date: Date, delta: number): Date {
  const next = dayStart(date);
  next.setDate(next.getDate() + delta);
  return next;
}

export function parseDay(value: string): Date {
  const [year, month, day] = value.split("-").map((part) => Number(part));
  return new Date(year, (month || 1) - 1, day || 1);
}

export function isNextDay(previous: string, next: string): boolean {
  return dayKey(shiftDays(parseDay(previous), 1)) === next;
}

/** 周一为一周的第一天：「本周」在中文语境里默认是周一到周日 */
export function startOfWeek(date: Date): Date {
  return shiftDays(date, -((date.getDay() + 6) % 7));
}

export interface WordRow {
  date: string;
  words: number;
  aiTokens: number;
}

export function wordRows(): WordRow[] {
  return all<Row>("SELECT date, words, ai_tokens FROM word_snapshots ORDER BY date").map((row) => ({
    date: s(row.date),
    words: n(row.words),
    aiTokens: n(row.ai_tokens),
  }));
}

function bumpWordSnapshot(delta: number, tokens: number): void {
  if (!delta && !tokens) return;
  run(
    `INSERT INTO word_snapshots (date, words, ai_tokens) VALUES (?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET words = words + excluded.words, ai_tokens = ai_tokens + excluded.ai_tokens`,
    [dayKey(), delta, tokens],
  );
}

/** 同一笔改动同时记到作品名下：历史视图「按作品切分」只看这张表 */
function bumpNovelWordSnapshot(novelId: string, delta: number): void {
  run(
    `INSERT INTO novel_word_snapshots (date, novel_id, words) VALUES (?, ?, ?)
     ON CONFLICT(date, novel_id) DO UPDATE SET words = words + excluded.words`,
    [dayKey(), novelId, delta],
  );
}

export interface NovelWordRow {
  date: string;
  novelId: string;
  words: number;
}

/** 按作品的字数流水；不传 novelId 就取全库 */
export function novelWordRows(novelId?: string): NovelWordRow[] {
  const rows = novelId
    ? all<Row>("SELECT date, novel_id, words FROM novel_word_snapshots WHERE novel_id = ? ORDER BY date", [novelId])
    : all<Row>("SELECT date, novel_id, words FROM novel_word_snapshots ORDER BY date");
  return rows.map((row) => ({ date: s(row.date), novelId: s(row.novel_id), words: n(row.words) }));
}

/**
 * 记一笔正文字数变化。
 *
 * 只在章节正文真的改了（wordCount 变化）时调用：新建空章、导入整本、恢复备份
 * 都不该算成「今天写的字」。传负数表示这一天净删了字，图上看得出「越改越短」。
 */
export function recordWordDelta(delta: number, novelId?: string | null): void {
  if (!delta) return;
  bumpWordSnapshot(delta, 0);
  if (novelId) bumpNovelWordSnapshot(novelId, delta);
}

export function recordAiTokens(tokens: number): void {
  if (!tokens) return;
  bumpWordSnapshot(0, tokens);
}
