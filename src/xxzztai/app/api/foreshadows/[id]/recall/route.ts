import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { Foreshadow } from "@/lib/types";
import { recallCandidates } from "@/lib/ai/foreshadow-plan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function findForeshadow(id: string): Foreshadow | undefined {
  for (const novel of repo.listNovels()) {
    const found = repo.listForeshadows(novel.id).find((item) => item.id === id);
    if (found) return found;
  }
  return undefined;
}

/** GET /api/foreshadows/:id/recall —— 三个回收章候选，附理由；只读。 */
export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const foreshadow = findForeshadow(params.id);
  if (!foreshadow) return notFound("伏笔不存在");
  const chapters = repo.listChapters(foreshadow.novelId, false);
  const blueprints = repo.listBlueprints(foreshadow.novelId);
  const chapterNoById = repo.chapterOrderIndexMap(foreshadow.novelId);
  return ok({
    candidates: recallCandidates({ foreshadow, chapters, blueprints, chapterNoById }),
    chapterCount: chapters.length,
    blueprintCount: blueprints.length,
  });
});
