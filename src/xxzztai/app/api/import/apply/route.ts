import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { tx } from "@/lib/db";
import type { ImportChapterDraft } from "@/lib/types";
import { isObject, optionalString, readBody, requireString } from "@/app/api/_lib/http";
import { MAX_IMPORT_CHAPTERS, toContentHtml } from "@/app/api/_lib/text";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 校验并清洗前端提交的章节草稿；返回 string 表示校验错误 */
function normalizeDrafts(value: unknown): ImportChapterDraft[] | string {
  if (!Array.isArray(value) || value.length === 0) return "chapters 必须是非空数组";
  if (value.length > MAX_IMPORT_CHAPTERS) {
    return `章节数超过上限（${MAX_IMPORT_CHAPTERS}）`;
  }
  const drafts: ImportChapterDraft[] = [];
  for (const item of value) {
    if (!isObject(item)) return "章节格式不正确";
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const content = typeof item.content === "string" ? item.content : "";
    if (!title) return "章节标题不能为空";
    if (!content.trim()) continue;
    drafts.push({ title, content });
  }
  if (drafts.length === 0) return "没有可导入的章节内容";
  return drafts;
}

export const POST = handle(async (request) => {
  const body = await readBody(request);
  const novelId = requireString(body, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");

  const drafts = normalizeDrafts(body.chapters);
  if (typeof drafts === "string") return bad(drafts);

  // 与设置页文案一致：留空时创建「导入章节」卷
  const volumeTitle = optionalString(body, "volumeTitle")?.trim() || "导入章节";
  // 整批导入必须是一个事务：中途失败时只留下「空书 + 半截章节」，
  // 用户重试还会再写一份重复章节。
  const { volume, chapters } = tx(() => {
    const created = repo.createVolume(novelId, { title: volumeTitle });
    const list = drafts.map((draft) => {
      const content = toContentHtml(draft.content);
      // createChapter 已经算好 wordCount，不必再写一次（多一次写会顶起 updated_at，
      // 干扰并发编辑的 expectedUpdatedAt 校验）。
      return repo.createChapter(novelId, { title: draft.title, volumeId: created.id, content });
    });
    return { volume: created, chapters: list };
  });

  return ok({ volume, chapters }, { status: 201 });
});
