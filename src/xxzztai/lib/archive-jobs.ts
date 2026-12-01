import { all, get, nowIso, run, tx } from "@/lib/db";
import { uid } from "@/lib/ui/cn";

/**
 * 档案抽取队列（P0-3「保存即入队」的数据层）。
 *
 * 为什么需要它：章节定稿后要不要抽档案，过去取决于作者记不记得点「提取」。
 * 断更一次就漏一章账，后文的状态、冲突、伏笔全跟着漂。现在定稿就把这一章
 * 写进队列，宿主内串行抽取；失败或中途退出留下 pending / failed 行，看得见、可重试。
 *
 * 一行 = 一章的当前队列状态（chapter_id 唯一），不保留历史：
 * - 同一章反复改回 done 不会堆出一串记录；
 * - 已经开始抽（running）时不重排，避免一次定稿触发两次模型调用。
 */
export type ArchiveJobStatus = "pending" | "running" | "done" | "failed";

export interface ArchiveJob {
  id: string;
  novelId: string;
  chapterId: string;
  chapterTitle: string;
  status: ArchiveJobStatus;
  attempts: number;
  error: string;
  createdAt: string;
  updatedAt: string;
}

interface JobRow {
  id: string;
  novel_id: string;
  chapter_id: string;
  chapter_title: string | null;
  status: string;
  attempts: number;
  error: string;
  created_at: string;
  updated_at: string;
}

function statusOf(value: string): ArchiveJobStatus {
  return value === "running" || value === "done" || value === "failed" ? value : "pending";
}

function toJob(row: JobRow): ArchiveJob {
  return {
    id: row.id,
    novelId: row.novel_id,
    chapterId: row.chapter_id,
    chapterTitle: row.chapter_title ?? "",
    status: statusOf(row.status),
    attempts: Number(row.attempts) || 0,
    error: row.error ?? "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const SELECT_JOB = `SELECT j.id, j.novel_id, j.chapter_id, j.status, j.attempts, j.error, j.created_at, j.updated_at,
  (SELECT title FROM chapters WHERE chapters.id = j.chapter_id) AS chapter_title
  FROM archive_jobs j`;

export function getArchiveJobByChapter(chapterId: string): ArchiveJob | undefined {
  const row = get<JobRow>(`${SELECT_JOB} WHERE j.chapter_id = ?`, [chapterId]);
  return row ? toJob(row) : undefined;
}

export function getArchiveJob(id: string): ArchiveJob | undefined {
  const row = get<JobRow>(`${SELECT_JOB} WHERE j.id = ?`, [id]);
  return row ? toJob(row) : undefined;
}

export function hasPendingArchiveJobs(): boolean {
  return Boolean(get<{ id: string }>("SELECT id FROM archive_jobs WHERE status = 'pending' LIMIT 1"));
}

export function listArchiveJobs(novelId: string, limit = 60): ArchiveJob[] {
  return all<JobRow>(
    `${SELECT_JOB} WHERE j.novel_id = ? ORDER BY j.updated_at DESC LIMIT ?`,
    [novelId, Math.max(1, Math.round(limit))],
  ).map(toJob);
}

/**
 * 定稿入队。已有 pending / running 的行直接返回（不重复抽取）；
 * done / failed 的行改成 pending 重新排队，attempts 保留，便于看出反复失败。
 */
export function enqueueArchiveJob(input: { novelId: string; chapterId: string }): ArchiveJob {
  return tx(() => {
    const existing = getArchiveJobByChapter(input.chapterId);
    const now = nowIso();
    if (existing && (existing.status === "pending" || existing.status === "running")) return existing;
    if (existing) {
      run("UPDATE archive_jobs SET status = 'pending', error = '', updated_at = ? WHERE id = ?", [now, existing.id]);
      return { ...existing, status: "pending", error: "", updatedAt: now };
    }
    const id = `job_${uid("archive")}`;
    run(
      `INSERT INTO archive_jobs (id, novel_id, chapter_id, status, attempts, error, created_at, updated_at)
       VALUES (?, ?, ?, 'pending', 0, '', ?, ?)`,
      [id, input.novelId, input.chapterId, now, now],
    );
    return {
      id,
      novelId: input.novelId,
      chapterId: input.chapterId,
      chapterTitle: "",
      status: "pending",
      attempts: 0,
      error: "",
      createdAt: now,
      updatedAt: now,
    };
  });
}

/** 取一条 pending 并原子地标成 running（单进程内串行，不需要额外锁）。 */
export function claimNextPendingArchiveJob(): ArchiveJob | undefined {
  return tx(() => {
    const row = get<JobRow>(`${SELECT_JOB} WHERE j.status = 'pending' ORDER BY j.created_at ASC LIMIT 1`);
    if (!row) return undefined;
    const now = nowIso();
    run("UPDATE archive_jobs SET status = 'running', attempts = attempts + 1, error = '', updated_at = ? WHERE id = ?", [
      now,
      row.id,
    ]);
    return { ...toJob(row), status: "running", attempts: Number(row.attempts) + 1, error: "", updatedAt: now };
  });
}

export function finishArchiveJob(id: string, status: "done" | "failed", error = ""): void {
  run("UPDATE archive_jobs SET status = ?, error = ?, updated_at = ? WHERE id = ?", [
    status,
    error.slice(0, 400),
    nowIso(),
    id,
  ]);
}

/** 宿主重启后，上一轮停在 running 的行退回 pending（抽取是幂等的，重跑一次比永久卡住好）。 */
export function resetInterruptedArchiveJobs(): number {
  const rows = all<{ id: string }>("SELECT id FROM archive_jobs WHERE status = 'running'");
  if (!rows.length) return 0;
  const now = nowIso();
  for (const row of rows) {
    run("UPDATE archive_jobs SET status = 'pending', updated_at = ? WHERE id = ?", [now, row.id]);
  }
  return rows.length;
}

/** 作者手动重试：只接 failed；running 不打断。 */
export function retryArchiveJob(id: string): ArchiveJob | undefined {
  const job = getArchiveJob(id);
  if (!job || job.status !== "failed") return job;
  const now = nowIso();
  run("UPDATE archive_jobs SET status = 'pending', error = '', updated_at = ? WHERE id = ?", [now, id]);
  return { ...job, status: "pending", error: "", updatedAt: now };
}
