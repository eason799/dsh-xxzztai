import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { requireQueryParam } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 一次取回推演运行与正典事件流，面板只需要一个请求 */
export const GET = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");
  return ok({
    runs: repo.listEmergenceRuns(novelId),
    events: repo.listEmergenceEvents(novelId),
  });
});
