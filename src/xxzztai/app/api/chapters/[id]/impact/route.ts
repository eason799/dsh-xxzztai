import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { computeEditImpact } from "@/lib/ai/edit-impact";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 改稿影响面：改了某一章之后，谁还停在旧正文上（本章档案 / 后续章档案 / 伏笔 / 正典事件 / 已发布章数）。
 * 只读投影，不写库、不触发模型——重抽哪些章由作者在这份清单上决定。
 */
export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const chapter = repo.getChapter(params.id);
  if (!chapter) return notFound("章节不存在");
  // 摘要视图：影响面只需要状态 / 字数 / 发布日，不把整本书稿拉进内存
  const chapters = repo.listChapters(chapter.novelId, false);
  const impact = computeEditImpact({
    chapterId: chapter.id,
    chapters,
    archives: repo.listArchives(chapter.novelId),
    foreshadows: repo.listForeshadows(chapter.novelId),
    events: repo.listEmergenceEvents(chapter.novelId),
    chapterIndexById: repo.chapterOrderIndexMap(chapter.novelId),
  });
  return ok(impact);
});
