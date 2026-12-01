/**
 * 书架列表的汇总字段：在 Novel 之上追加卷/章/字数统计。
 * 全部通过 repo.getNovelTree 汇总，不直接写 SQL。
 */
import * as repo from "@/lib/repo";
import { resolveNovelStatus } from "@/lib/novel-status";
import type { Novel } from "@/lib/types";

export type NovelSummary = Novel & {
  volumeCount: number;
  chapterCount: number;
  wordCount: number;
  doneChapters: number;
  lastChapterId: string | null;
};

/**
 * 截止日期归一化：只认 YYYY-MM-DD，且必须真实存在（2026-02-31 这种要挡）。
 * 创建与编辑共用一份，免得两边校验不一致。
 */
export function normalizeNovelDeadline(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof raw !== "string") return { ok: true, value: "" };
  const value = raw.trim();
  if (!value) return { ok: true, value: "" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return { ok: false, message: "截止日期格式应为 YYYY-MM-DD" };
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(year, month - 1, day);
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
    return { ok: false, message: "截止日期不是一个存在的日期" };
  }
  return { ok: true, value };
}

export function listNovelSummaries(): NovelSummary[] {
  return repo.listNovels().map((novel) => {
    const tree = repo.getNovelTree(novel.id);
    const volumes = tree?.volumes ?? [];
    const chapters = [...volumes.flatMap((volume) => volume.chapters), ...(tree?.looseChapters ?? [])];
    const doneChapters = chapters.filter((chapter) => chapter.status === "done").length;
    return {
      ...novel,
      // 状态按章节完成度推导：全书定稿即「已完结」，不依赖库里存的旧值。
      status: resolveNovelStatus(novel.status, chapters.length, doneChapters),
      volumeCount: volumes.length,
      chapterCount: chapters.length,
      wordCount: chapters.reduce((total, chapter) => total + chapter.wordCount, 0),
      doneChapters,
      lastChapterId: chapters.length > 0 ? chapters[chapters.length - 1].id : null,
    };
  });
}
