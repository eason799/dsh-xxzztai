import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { queryParam } from "@/app/api/_lib/http";
import type { WritingRange } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 写作统计的历史视图：日（近 30 天）/ 周（近 12 周）/ 月（近 12 个月）/ 年（整年日历）。
 * 不传 novelId 时顺带给出「按作品切分」的近 7 天 / 近 30 天 / 累计。
 */
export const GET = handle(async (request) => {
  const rangeRaw = queryParam(request, "range");
  const range: WritingRange =
    rangeRaw === "week" || rangeRaw === "month" || rangeRaw === "year" ? rangeRaw : "day";
  const novelId = queryParam(request, "novelId");
  if (novelId && !repo.getNovel(novelId)) return notFound("作品不存在");
  const yearRaw = queryParam(request, "year");
  const year = yearRaw && Number.isFinite(Number(yearRaw)) ? Number(yearRaw) : undefined;
  return ok(repo.getWritingHistory({ range, novelId: novelId || undefined, year }));
});
