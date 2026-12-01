import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { buildNovelTextMetrics } from "@/lib/ai/text-metrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/novel/:novelId/metrics — 全书文本度量（只读、非 AI）。
 *
 * 每章六项节奏/注水指标 + 全书分布 + ±2σ 离群章，口径见 lib/ai/text-metrics.ts。
 */
export const GET = handle<{ novelId: string }>(async (_request, { params }) => {
  const novel = repo.getNovel(params.novelId);
  if (!novel) return notFound("作品不存在");

  const chapters = repo.listChapters(params.novelId, true);
  return ok(
    buildNovelTextMetrics({
      chapters: chapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        orderIndex: chapter.orderIndex,
        status: chapter.status,
        wordCount: chapter.wordCount,
        content: chapter.content,
      })),
    }),
  );
});
