import { runArchiveExtract } from "./engine";
import {
  claimNextPendingArchiveJob,
  enqueueArchiveJob,
  finishArchiveJob,
  hasPendingArchiveJobs,
  retryArchiveJob,
  type ArchiveJob,
} from "@/lib/archive-jobs";
import { getArchiveByChapter, getChapter } from "@/lib/repo";

/**
 * 档案抽取队列的宿主内执行器（P0-3）。
 *
 * 定稿 → 写一行 pending → 这里串行地把 pending 抽成档案。
 * 只有一条抽取在跑：档案抽取会读「已有事实」当上下文，并行抽相邻章会互相看不到对方的新档案。
 *
 * 生命周期只覆盖宿主进程；进程退出时停在 running 的行会在下次启动被退回 pending，
 * 抽取是幂等的（重复抽同一章只覆盖档案），所以宁可重跑一次，也不留下永久占位的空账。
 */

/** 单章抽取上限：正常 5–20 秒，两分钟还不出结果就判超时，避免队列卡死。 */
const JOB_TIMEOUT_MS = 120_000;

let draining = false;

export function requestArchiveDrain(): void {
  void drainArchiveQueue();
}

/** 定稿入队（幂等：同一章已有 pending/running 时不会再排一次）。 */
export function enqueueChapterArchiveJob(novelId: string, chapterId: string): ArchiveJob {
  const job = enqueueArchiveJob({ novelId, chapterId });
  requestArchiveDrain();
  return job;
}

/** 作者在「档案」页手动重试失败条目。 */
export function retryChapterArchiveJob(id: string): ArchiveJob | undefined {
  const job = retryArchiveJob(id);
  if (job?.status === "pending") requestArchiveDrain();
  return job;
}

export async function drainArchiveQueue(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    // 串行：一次只认领一条，抽完再取下一批。
    while (true) {
      const job = claimNextPendingArchiveJob();
      if (!job) break;
      await runJob(job);
    }
  } catch (error) {
    console.error("[xxzztai] archive queue drained with error:", error);
  } finally {
    draining = false;
    // 抽的过程中可能又有章节定稿：收尾再看一眼，避免队列停在 pending。
    if (hasPendingArchiveJobs()) queueMicrotask(() => requestArchiveDrain());
  }
}

async function runJob(job: ArchiveJob): Promise<void> {
  const chapter = getChapter(job.chapterId);
  if (!chapter || chapter.novelId !== job.novelId) {
    finishArchiveJob(job.id, "failed", "章节已不存在");
    return;
  }
  const before = getArchiveByChapter(job.chapterId)?.updatedAt ?? "";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), JOB_TIMEOUT_MS);
  let failure = "";
  let saveAction = false;
  try {
    for await (const event of runArchiveExtract({
      novelId: job.novelId,
      chapterId: job.chapterId,
      signal: controller.signal,
    })) {
      if (event.type === "error") failure = event.message || "抽取失败";
      if (event.type === "action" && event.action.type === "save-archive") saveAction = true;
    }
  } catch (error) {
    failure = controller.signal.aborted
      ? "抽取超时（超过 2 分钟），可重试"
      : error instanceof Error
        ? error.message
        : String(error);
  } finally {
    clearTimeout(timer);
  }
  if (!failure && !saveAction) {
    // 没有失败也没有落库：不能记成 done，否则这一章会永远缺账。
    const after = getArchiveByChapter(job.chapterId)?.updatedAt ?? "";
    if (!after || after === before) failure = "抽取结束但没有产出档案";
  }
  if (failure) finishArchiveJob(job.id, "failed", failure);
  else finishArchiveJob(job.id, "done", "");
}
