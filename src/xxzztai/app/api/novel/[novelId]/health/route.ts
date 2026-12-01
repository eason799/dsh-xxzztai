import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { listArchiveJobs } from "@/lib/archive-jobs";
import { computeMemoryHealth } from "@/lib/ai/memory-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/novel/:novelId/health — 记忆体检（只读）。
 * 汇总章节 / 档案 / 伏笔 / 角色 / 正典事件，产出 F4 的结构化体检报告；不改任何数据。
 */
export const GET = handle<{ novelId: string }>(async (_request, { params }) => {
  const novel = repo.getNovel(params.novelId);
  if (!novel) return notFound("作品不存在");

  const chapters = repo.listChapters(params.novelId);
  const chapterIndexById = new Map(chapters.map((chapter, index) => [chapter.id, index + 1]));
  const chapterContentById = new Map(chapters.map((chapter) => [chapter.id, chapter.content]));
  // 作品级体检没有「当前章」，按最新已写章计算伏笔的章距（与档案上下文的口径一致）。
  const currentChapterIndex = chapters.length > 0 ? chapters.length : null;

  const report = computeMemoryHealth({
    chapters,
    archives: repo.listArchives(params.novelId),
    foreshadows: repo.listForeshadows(params.novelId),
    events: repo.listEmergenceEvents(params.novelId),
    characters: repo.listCharacters(params.novelId),
    chapterIndexById,
    chapterContentById,
    currentChapterIndex,
    archiveJobs: listArchiveJobs(params.novelId),
  });
  return ok(report);
});
