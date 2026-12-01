import { bad, handle, notFound, ok } from "@/lib/api-utils";
import { getArchiveJob } from "@/lib/archive-jobs";
import { retryChapterArchiveJob } from "@/lib/ai/archive-queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/archive-jobs/:id/retry — 手动重试一条失败的档案抽取。
 * 只接受 failed；正在抽取（running）的不打断，排队中的不重复排。
 */
export const POST = handle<{ id: string }>(async (_request, { params }) => {
  const current = getArchiveJob(params.id);
  if (!current) return notFound("任务不存在");
  if (current.status !== "failed") return bad("只有失败的抽取可以重试");
  const job = retryChapterArchiveJob(params.id);
  return ok(job ?? current);
});
