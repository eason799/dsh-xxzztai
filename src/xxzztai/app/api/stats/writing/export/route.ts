import { handle, notFound } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { csvResponse, type CsvCell } from "@/app/api/_lib/csv";
import { dateStamp, safeFileName } from "@/app/api/_lib/export";
import { queryParam } from "@/app/api/_lib/http";
import type { WritingRange } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RANGE_LABEL: Record<WritingRange, string> = { day: "按天", week: "按周", month: "按月", year: "按年" };

/**
 * 写作统计导出 CSV。
 * - `kind=buckets`（默认）：当前粒度（日/周/月）的每行字数，选某本书时只导出那本书。
 * - `kind=books`：按作品汇总（近 7 天 / 近 30 天 / 累计）。
 * 表头跟随 `locale`，文件名保持中文（和 Markdown / EPUB 导出一致的习惯）。
 */
export const GET = handle(async (request) => {
  const kind = queryParam(request, "kind") === "books" ? "books" : "buckets";
  const rangeRaw = queryParam(request, "range");
  const range: WritingRange = rangeRaw === "week" || rangeRaw === "month" || rangeRaw === "year" ? rangeRaw : "day";
  const novelId = queryParam(request, "novelId");
  if (novelId && !repo.getNovel(novelId)) return notFound("作品不存在");
  const en = queryParam(request, "locale") === "en";
  const yearRaw = queryParam(request, "year");
  const year = yearRaw ? Number(yearRaw) : undefined;
  const history = repo.getWritingHistory({
    range,
    novelId: kind === "books" ? undefined : novelId || undefined,
    year: year && Number.isFinite(year) ? year : undefined,
  });

  if (kind === "books") {
    const rows: CsvCell[][] = [[en ? "Book" : "作品", en ? "Last 7 days" : "近 7 天", en ? "Last 30 days" : "近 30 天", en ? "Total" : "累计"]];
    for (const item of history.byNovel) rows.push([item.title, item.words7, item.words30, item.wordsAll]);
    const sum = (pick: (item: (typeof history.byNovel)[number]) => number) => history.byNovel.reduce((total, item) => total + pick(item), 0);
    rows.push([en ? "Total" : "合计", sum((item) => item.words7), sum((item) => item.words30), sum((item) => item.wordsAll)]);
    return csvResponse(rows, `写作统计-按作品-${dateStamp()}.csv`, `xxzztai-writing-books-${dateStamp()}.csv`);
  }

  // 按年只导出真正写过的日子：整年 365 行里大半是 0，Excel 里翻页反而费劲
  const yearRows = range === "year" && history.days ? history.days.filter((day) => day.words !== 0) : null;
  const label = range === "year" || range === "day" ? (en ? "Date" : "日期") : range === "week" ? (en ? "Week starting" : "周起始") : en ? "Month" : "月份";
  const rows: CsvCell[][] = [[label, en ? "Words" : "字数"]];
  if (yearRows) {
    for (const day of yearRows) rows.push([day.date, day.words]);
  } else {
    for (const bucket of history.buckets) rows.push([bucket.key, bucket.words]);
  }
  rows.push([en ? "Total" : "合计", history.total]);
  // 只看某本书时把书名带上，否则一堆同名的 CSV 分不清是谁的
  const bookTitle = novelId ? repo.getNovel(novelId)?.title : "";
  const suffix = bookTitle ? `-${safeFileName(bookTitle)}` : "";
  const yearSuffix = range === "year" && history.review ? `-${history.review.year}年` : "";
  return csvResponse(
    rows,
    `写作统计-${RANGE_LABEL[range]}${yearSuffix}${suffix}-${dateStamp()}.csv`,
    `xxzztai-writing-${range}-${dateStamp()}.csv`,
  );
});
