/**
 * 连载台账（纯函数）
 *
 * 定稿不等于发布：定稿是「这一章我认可了」，发布是「读者已经能看到了」。
 * 这两个状态混在一起，就永远算不出「手里还有几天存稿」和「是不是该更新了」——
 * 而断更是连载掉读者最快的原因，靠脑子记不住。
 *
 * 更新节奏从作品信息的「更新节奏」文本里解析（日更 / 隔日 / 周更 / 一周三更 / 月更）；
 * 解析不出节奏就不提醒，不猜。
 */
import type { Chapter } from "@/lib/types";

export interface PublishLedger {
  /** 已发布章数 */
  published: number;
  /** 已定稿但还没发布（真正的存稿） */
  unpublished: number;
  /** 最近一次发布的日期（YYYY-MM-DD）；没有发布过为空串 */
  lastPublishedAt: string;
  /** 距上次发布多少天；从未发布为 null */
  daysSincePublish: number | null;
  /** 按更新节奏，存稿还能撑几天；节奏未知为 null */
  bufferDays: number | null;
  /** 解析出的更新间隔（天）；0 = 没解析出节奏 */
  cadenceDays: number;
  /** 是否已经超过一个更新周期没发新章 */
  overdue: boolean;
}

/** 从自由文本的更新节奏里取「几天一更」。取不出就返回 0（不提醒）。 */
export function parseCadenceDays(updateFreq: string): number {
  const text = updateFreq.trim();
  if (!text) return 0;
  const perWeek = /一周\s*([0-9一二三四五六七])\s*更/.exec(text);
  if (perWeek) {
    const map: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7 };
    const times = Number(perWeek[1]) || map[perWeek[1]] || 0;
    if (times > 0) return Math.max(1, Math.round(7 / times));
  }
  if (/隔日|两天一更|双日更/.test(text)) return 2;
  if (/日更|每天|每日/.test(text)) return 1;
  if (/周更|每周|一周一更/.test(text)) return 7;
  if (/月更|每月/.test(text)) return 30;
  return 0;
}

function dateKeyOf(iso: string): string {
  // 库里存的是 YYYY-MM-DD；万一混进完整 ISO，也只取日期部分。
  return iso.slice(0, 10);
}

function dayDiff(fromKey: string, toKey: string): number | null {
  const from = Date.parse(`${fromKey}T00:00:00`);
  const to = Date.parse(`${toKey}T00:00:00`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.round((to - from) / 86_400_000);
}

export function computePublishLedger(
  chapters: Pick<Chapter, "status" | "publishedAt" | "wordCount">[],
  updateFreq: string,
  todayKey: string,
): PublishLedger {
  const cadenceDays = parseCadenceDays(updateFreq);
  const publishedChapters = chapters.filter((chapter) => chapter.publishedAt.trim().length > 0);
  const unpublished = chapters.filter(
    (chapter) => chapter.status === "done" && !chapter.publishedAt.trim() && chapter.wordCount > 0,
  ).length;
  const lastPublishedAt = publishedChapters
    .map((chapter) => dateKeyOf(chapter.publishedAt))
    .sort()
    .pop() ?? "";
  const daysSincePublish = lastPublishedAt ? dayDiff(lastPublishedAt, todayKey) : null;
  return {
    published: publishedChapters.length,
    unpublished,
    lastPublishedAt,
    daysSincePublish,
    bufferDays: cadenceDays > 0 ? unpublished * cadenceDays : null,
    cadenceDays,
    overdue: cadenceDays > 0 && daysSincePublish !== null && daysSincePublish > cadenceDays,
  };
}
