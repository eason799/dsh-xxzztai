/**
 * 读者数据快照（服务端仓储）。
 *
 * 数据来自平台后台，只能手动录：一本书每章一条，重录覆盖。
 * 「追读 / 完读 / 收藏」三项足够算弃书点——相邻两章的追读差就是这一章掉的人。
 */
import { all, get, nowIso, run, type Row } from "@/lib/db";
import { s, n } from "./shared";
import { uid } from "@/lib/ui/cn";
import type { ID, ReaderSnapshot } from "@/lib/types";

const SNAPSHOT_COLS: Record<string, string> = {
  readers: "readers",
  completionRate: "completion_rate",
  favorites: "favorites",
  recordedAt: "recorded_at",
};

function snapshotFromRow(r: Row): ReaderSnapshot {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    chapterId: s(r.chapter_id),
    readers: n(r.readers),
    completionRate: n(r.completion_rate),
    favorites: n(r.favorites),
    recordedAt: s(r.recorded_at),
    updatedAt: s(r.updated_at),
  };
}

export function listReaderSnapshots(novelId: ID): ReaderSnapshot[] {
  return all<Row>("SELECT * FROM reader_snapshots WHERE novel_id = ?", [novelId]).map(snapshotFromRow);
}

export function getReaderSnapshot(chapterId: ID): ReaderSnapshot | undefined {
  const row = get<Row>("SELECT * FROM reader_snapshots WHERE chapter_id = ?", [chapterId]);
  return row ? snapshotFromRow(row) : undefined;
}

export interface ReaderSnapshotInput {
  novelId: ID;
  chapterId: ID;
  readers: number;
  completionRate: number;
  favorites: number;
  recordedAt?: string;
}

/** 录一次就覆盖（同一章只留最新一次后台数据）。 */
export function upsertReaderSnapshot(input: ReaderSnapshotInput): ReaderSnapshot {
  const now = nowIso();
  const existing = getReaderSnapshot(input.chapterId);
  const recordedAt = input.recordedAt?.trim() || existing?.recordedAt || now.slice(0, 10);
  if (existing) {
    const fields = Object.entries(SNAPSHOT_COLS).map(([, column]) => `${column} = ?`).join(", ");
    run(`UPDATE reader_snapshots SET ${fields}, updated_at = ? WHERE id = ?`, [
      input.readers,
      input.completionRate,
      input.favorites,
      recordedAt,
      now,
      existing.id,
    ]);
    return { ...existing, ...input, recordedAt, updatedAt: now };
  }
  const snapshot: ReaderSnapshot = {
    id: uid("read"),
    novelId: input.novelId,
    chapterId: input.chapterId,
    readers: input.readers,
    completionRate: input.completionRate,
    favorites: input.favorites,
    recordedAt,
    updatedAt: now,
  };
  run(
    `INSERT INTO reader_snapshots (id,novel_id,chapter_id,readers,completion_rate,favorites,recorded_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    [snapshot.id, snapshot.novelId, snapshot.chapterId, snapshot.readers, snapshot.completionRate, snapshot.favorites, snapshot.recordedAt, snapshot.updatedAt],
  );
  return snapshot;
}

export function deleteReaderSnapshot(chapterId: ID): void {
  run("DELETE FROM reader_snapshots WHERE chapter_id = ?", [chapterId]);
}
