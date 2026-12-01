import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { buildCognitionCandidates } from "@/lib/ai/cognition-candidates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/novel/:novelId/cognition-candidates?chapterId=...
 * 从当章档案推导「谁该新增认知 / 记忆」，只读、纯规则。
 */
export const GET = handle<{ novelId: string }>(async (request, { params }) => {
  const url = new URL(request.url);
  const chapterId = url.searchParams.get("chapterId");
  if (!chapterId) return bad("缺少 chapterId");
  const chapter = repo.getChapter(chapterId);
  if (!chapter || chapter.novelId !== params.novelId) return notFound("章节不存在或不属于该作品");

  const chapterNo = Math.max(1, repo.chapterOrderIndexMap(params.novelId).get(chapter.id) ?? chapter.orderIndex + 1);
  const archive = repo.getArchiveByChapter(chapter.id);
  const characters = repo.listCharacters(params.novelId);
  return ok({
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    chapterNo,
    ...buildCognitionCandidates({ chapterId: chapter.id, chapterNo, archive, characters }),
  });
});
