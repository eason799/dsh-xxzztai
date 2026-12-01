import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { listArchiveJobs } from "@/lib/archive-jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/novel/:novelId/archive-jobs — 档案抽取队列（只读）。
 *
 * 定稿会自动入队，这里给「档案」页的队列条看进度：排队 / 抽取中 / 失败（带原因）/ 已完成。
 * 客户端在还有活跃任务时轮询；没有活跃任务时停止轮询。
 */
export const GET = handle<{ novelId: string }>(async (_request, { params }) => {
  if (!repo.getNovel(params.novelId)) return notFound("作品不存在");
  const items = listArchiveJobs(params.novelId);
  const counts = { pending: 0, running: 0, failed: 0, done: 0 };
  for (const job of items) counts[job.status] += 1;
  return ok({ items, counts });
});
