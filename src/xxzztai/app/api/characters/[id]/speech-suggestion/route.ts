import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { suggestSpeechProfile } from "@/lib/ai/speech-backfill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/characters/:id/speech-suggestion — 语言基因卡回填候选（只读、非 AI）。
 *
 * 从正文里捞该角色的对白与名字附近反复出现的动作，返回可勾选的候选；
 * 不落库、不调用模型，作者确认后由角色 PATCH 写入。
 */
export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const character = repo.getCharacter(params.id);
  if (!character) return notFound("角色不存在");
  const chapters = repo.listChapters(character.novelId, true);
  if (chapters.length === 0) return bad("本书还没有章节，无法从正文回填");

  return ok(
    suggestSpeechProfile(
      character,
      chapters.map((chapter) => ({
        id: chapter.id,
        title: chapter.title,
        orderIndex: chapter.orderIndex,
        content: chapter.content,
      })),
    ),
  );
});
