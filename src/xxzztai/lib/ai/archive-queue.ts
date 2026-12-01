import { runArchiveExtract } from "./engine";
import { ApiError } from "@/lib/api-utils";
import { ProviderError } from "./provider";
import {
  claimNextPendingArchiveJob,
  enqueueArchiveJob,
  finishArchiveJob,
  getArchiveJobByChapter,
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

/**
 * 已定稿章节改正文后自动重抽档案。
 *
 * 定稿只发生一次；之后作者续改、或应用 AI 修订，档案只会被标成「已过期」。
 * 过去这里没有第二次入队，过期档案只能靠作者自己去档案页点「重新提取」，
 * 「写完这一章档案就自动更新」的承诺在改稿这一步断了。
 *
 * 自动保存会连续触发，所以这里先攒一段时间：同一章在 delayMs 内再改就重置计时，
 * 等作者停手再抽一次，避免按一次键盘就花一次模型调用。
 * 已有 pending / running 的不再排；刚失败的也压一会儿，防止反复失败时无限重试。
 */
const settleTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function scheduleArchiveRefresh(novelId: string, chapterId: string, delayMs = 5000): void {
  const pending = settleTimers.get(chapterId);
  if (pending) clearTimeout(pending);
  const job = getArchiveJobByChapter(chapterId);
  if (job && (job.status === "pending" || job.status === "running")) return;
  if (job?.status === "failed" && Date.now() - Date.parse(job.updatedAt) < 60_000) return;
  const timer = setTimeout(() => {
    settleTimers.delete(chapterId);
    try {
      // 5 秒里作者可能已经删了这一章或整本书：章不在了就别再入队（否则外键失败刷一屏日志）。
      if (!getChapter(chapterId)) return;
      enqueueChapterArchiveJob(novelId, chapterId);
    } catch (error) {
      console.error("[xxzztai] archive refresh failed:", error);
    }
  }, delayMs);
  timer.unref?.();
  settleTimers.set(chapterId, timer);
}

/**
 * 整库恢复前用：队列正在跑或还有待抽取任务时不能清库。
 *
 * 档案抽取走的是后台引擎、不经过 sseResponse，所以 activeStreams 看不到它；
 * 恢复会 DELETE 全部表，边跑边恢复会把旧作品的档案写进新库（跨书脏数据）。
 */
export function archiveQueueBusy(): boolean {
  return draining || hasPendingArchiveJobs();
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
    // 失败原因会存进 archive_jobs 并显示在「档案」页，不能是内部异常原文
    // （SQLite 报错、带绝对路径的 ENOENT、英文断言）。业务错误照发。
    failure = controller.signal.aborted
      ? "抽取超时（超过 2 分钟），可重试"
      : error instanceof ApiError || error instanceof ProviderError
        ? error.message
        : "抽取失败，请重试";
    if (!(error instanceof ApiError || error instanceof ProviderError)) {
      console.error("[xxzztai] archive job failed:", error);
    }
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
