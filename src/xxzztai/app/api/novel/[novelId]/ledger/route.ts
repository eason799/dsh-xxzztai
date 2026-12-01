import { bad, handle, notFound, ok, searchParams } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { buildChapterLedger } from "@/lib/ai/chapter-ledger";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/novel/:novelId/ledger?chapterId=... — 开写前对账卡（只读）。
 *
 * 返回「写这一章之前该核对的东西」：角色状态取自哪份档案、被抑制的卡、
 * 到期伏笔、未决冲突、认知边界、以及本章之前不进提示词的空账。
 * 口径与上下文装配 / 记忆体检一致，不改任何数据。
 */
export const GET = handle<{ novelId: string }>(async (request, { params }) => {
  const novel = repo.getNovel(params.novelId);
  if (!novel) return notFound("作品不存在");

  const chapters = repo.listChapters(params.novelId);
  const chapterId = searchParams(request).get("chapterId")?.trim() ?? "";
  if (!chapterId) return bad("缺少 chapterId");
  const chapter = chapters.find((item) => item.id === chapterId);
  if (!chapter) return notFound("章节不存在");

  return ok(
    buildChapterLedger({
      chapter,
      chapters,
      archives: repo.listArchives(params.novelId),
      characters: repo.listCharacters(params.novelId),
      foreshadows: repo.listForeshadows(params.novelId),
      // 只读：不 persist 空蓝图，避免对账接口顺手写库。
      blueprint: repo.getBlueprint(chapter.id, false),
    }),
  );
});
