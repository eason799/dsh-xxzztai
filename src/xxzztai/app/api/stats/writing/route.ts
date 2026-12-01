import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { queryParam } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 写作统计：日/周更新量、连续天数、每卷预估完成时间。
 * 不传 novelId 时只回全库节奏（书架用），传了再加一段本作品的预估（概览页用）。
 */
export const GET = handle(async (request) => {
  const novelId = queryParam(request, "novelId");
  if (novelId && !repo.getNovel(novelId)) return notFound("作品不存在");
  return ok(repo.getWritingStats(novelId || undefined));
});
