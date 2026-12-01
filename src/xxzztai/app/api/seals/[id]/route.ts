import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { sealDrift, verifySealIntegrity } from "@/lib/ai/seals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 读一份封存：整份正文 + 两项校验。
 * - `integrity`：封存行自己有没有被改过（重算哈希）
 * - `drift`：封存的这版与当前正文是否一致（改过稿就是 drifted，合法但要看得见）
 * 只读接口，没有写入口——封存不可改，这条在这里也成立。
 */
export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const seal = repo.getChapterSeal(params.id);
  if (!seal) return notFound("封存不存在");

  const chapter = seal.chapterId ? repo.getChapter(seal.chapterId) : undefined;
  const current = chapter && chapter.novelId === seal.novelId ? chapter.content : null;

  return ok({
    seal,
    integrity: verifySealIntegrity(seal),
    drift: sealDrift(seal, current),
    chapterStatus: chapter?.status ?? null,
    chapterUpdatedAt: chapter?.updatedAt ?? null,
  });
});
