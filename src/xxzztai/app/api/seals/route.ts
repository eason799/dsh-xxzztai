import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { countSealWords, hashSealContent, sealSummary, verifySealIntegrity } from "@/lib/ai/seals";
import { htmlToText } from "@/lib/ai/prompts";
import { isObject, queryParam, readBody, requireString } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 列表：只给摘要（哈希 + 字数 + 完整性），不给正文。
 * 一章可能封好几版，界面要能一眼看出「最新那份是不是和当前正文一致」。
 */
export const GET = handle(async (request) => {
  const novelId = queryParam(request, "novelId");
  if (!novelId) return bad("缺少查询参数 novelId");
  if (!repo.getNovel(novelId)) return ok({ items: [] });
  return ok({ items: repo.listChapterSeals(novelId).map(sealSummary) });
});

/**
 * 封存：追加一份快照。没有 PATCH / DELETE —— 封存一旦写进去就只增不改，
 * 这一层是「不可变」的执行点，不是文档里的形容词。
 */
export const POST = handle(async (request) => {
  const body = await readBody(request);
  if (!isObject(body)) return bad("请求体必须是 JSON 对象");
  const novelId = requireString(body, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");

  const chapterId = requireString(body, "chapterId", "chapterId");
  const chapter = repo.getChapter(chapterId);
  if (!chapter || chapter.novelId !== novelId) return bad("章节不存在或不属于该作品");

  const plain = htmlToText(chapter.content).trim();
  if (!plain) return bad("本章还没有正文，没有可封存的内容");

  const contentHash = hashSealContent(chapter.content);
  const latest = repo.latestSealForChapter(chapter.id);
  if (latest && latest.contentHash === contentHash) {
    return ok({
      error: "本章内容自上次封存后没有变化，最近一次封存仍然有效",
      seal: sealSummary(latest),
    }, { status: 409 });
  }

  const seal = repo.insertChapterSeal({
    novelId,
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    content: chapter.content,
    contentHash,
    wordCount: countSealWords(chapter.content),
    note: String(body.note ?? "").trim(),
  });
  return ok({
    seal: sealSummary(seal),
    supersedes: latest ? { id: latest.id, contentHash: latest.contentHash, sealedAt: latest.sealedAt } : null,
  }, { status: 201 });
});
