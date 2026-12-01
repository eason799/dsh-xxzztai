import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { isObject, readBody, requireQueryParam, requireString } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 读者数据（手动录入的后台数字）。
 *
 * GET  /api/reader-metrics?novelId= → 每章一行 + 弃书点曲线
 * PUT  /api/reader-metrics           → 录一章（同章覆盖）
 * DELETE /api/reader-metrics?novelId=&chapterId= → 撤掉一章的录入
 *
 * 「弃书点」= 相邻两章的追读差：前一章还有 1000 人，这一章只剩 620 人，
 * 那 380 人就是在这一章走的。平台后台只给单调下降的曲线，不给原因，
 * 所以这一层只负责把「哪一章掉得最狠」摆到作者面前。
 */

function readCount(value: unknown, label: string, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${label}必须是数字`);
  const rounded = Math.round(value);
  if (rounded < 0 || rounded > max) throw new Error(`${label}必须在 0–${max} 之间`);
  return rounded;
}

export const GET = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");
  const chapters = repo.listChapters(novelId);
  const snapshots = repo.listReaderSnapshots(novelId);
  const byChapter = new Map(snapshots.map((snapshot) => [snapshot.chapterId, snapshot]));

  let previous: { readers: number } | null = null;
  const points = chapters.map((chapter, index) => {
    const snapshot = byChapter.get(chapter.id);
    const readers = snapshot?.readers ?? null;
    // 只和**紧邻的上一章**比：中间缺一章，差值就没有意义（不能拿更早的章硬算）。
    const dropCount = previous && readers !== null ? previous.readers - readers : null;
    const dropRate =
      previous && dropCount !== null && previous.readers > 0
        ? Math.round((dropCount / previous.readers) * 1000) / 10
        : null;
    previous = readers !== null ? { readers } : null;
    return {
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      chapterIndex: index + 1,
      wordCount: chapter.wordCount,
      publishedAt: chapter.publishedAt,
      readers,
      completionRate: snapshot?.completionRate ?? null,
      favorites: snapshot?.favorites ?? null,
      recordedAt: snapshot?.recordedAt ?? "",
      dropCount,
      dropRate,
    };
  });

  const tracked = points.filter((point) => point.readers !== null);
  const worst = tracked
    .filter((point) => point.dropRate !== null)
    .sort((left, right) => (right.dropRate ?? 0) - (left.dropRate ?? 0))[0];
  const avgCompletion = tracked.length
    ? Math.round((tracked.reduce((sum, point) => sum + (point.completionRate ?? 0), 0) / tracked.length) * 10) / 10
    : null;

  return ok({
    items: snapshots,
    points,
    summary: {
      chapters: chapters.length,
      tracked: tracked.length,
      latestReaders: tracked.length ? tracked[tracked.length - 1].readers : null,
      avgCompletion,
      worstChapterId: worst?.chapterId ?? "",
      worstChapterTitle: worst?.chapterTitle ?? "",
      worstDropRate: worst?.dropRate ?? null,
    },
  });
});

export const PUT = handle(async (request) => {
  const body = await readBody(request);
  if (!isObject(body)) return bad("请求体必须是对象");
  const novelId = requireString(body, "novelId", "novelId");
  const chapterId = requireString(body, "chapterId", "chapterId");
  const chapter = repo.getChapter(chapterId);
  if (!chapter || chapter.novelId !== novelId) return notFound("章节不存在");
  let readers: number;
  let completionRate: number;
  let favorites: number;
  try {
    readers = readCount(body.readers, "追读人数", 100_000_000);
    completionRate = readCount(body.completionRate, "完读率", 100);
    favorites = readCount(body.favorites, "收藏数", 100_000_000);
  } catch (cause) {
    return bad(cause instanceof Error ? cause.message : "读者数据不合法");
  }
  return ok(repo.upsertReaderSnapshot({ novelId, chapterId, readers, completionRate, favorites }));
});

export const DELETE = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "novelId");
  const chapterId = requireQueryParam(request, "chapterId", "chapterId");
  const chapter = repo.getChapter(chapterId);
  if (!chapter || chapter.novelId !== novelId) return notFound("章节不存在");
  repo.deleteReaderSnapshot(chapterId);
  return ok({ ok: true });
});
