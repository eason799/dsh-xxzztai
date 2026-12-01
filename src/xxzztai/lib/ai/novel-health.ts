/**
 * 作品级记忆体检（服务端装配，纯读）。
 *
 * computeMemoryHealth 是纯函数，只吃数组；这里负责从 repo 把数据取齐、算好全书序号，
 * 让「体检页」与「定稿闸门」用同一份口径——否则页面上写着 P0，定稿却不看，等于没有。
 */
import * as repo from "@/lib/repo";
import { listArchiveJobs } from "@/lib/archive-jobs";
import type { ID } from "@/lib/types";
import { computeMemoryHealth, type HealthIssue, type MemoryHealthReport } from "./memory-health";

/** 把 issue 的中文源串按参数渲染成一句可读文本（服务端错误提示用，不走 i18n）。 */
export function formatHealthIssue(issue: HealthIssue): string {
  return issue.message.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = issue.messageParams?.[name];
    return value === undefined ? whole : String(value);
  });
}

export interface NovelHealthOptions {
  /** 当前写作章序号；不传按「最后一章」算伏笔章距 */
  currentChapterIndex?: number | null;
}

export function novelMemoryHealth(novelId: ID, options: NovelHealthOptions = {}): MemoryHealthReport {
  const chapters = repo.listChapters(novelId);
  const chapterIndexById = new Map(chapters.map((chapter, index) => [chapter.id, index + 1]));
  const chapterContentById = new Map(chapters.map((chapter) => [chapter.id, chapter.content]));
  const currentChapterIndex =
    options.currentChapterIndex !== undefined ? options.currentChapterIndex : chapters.length > 0 ? chapters.length : null;
  const novel = repo.getNovel(novelId);

  return computeMemoryHealth({
    chapters,
    archives: repo.listArchives(novelId),
    foreshadows: repo.listForeshadows(novelId),
    events: repo.listEmergenceEvents(novelId),
    characters: repo.listCharacters(novelId),
    chapterIndexById,
    chapterContentById,
    currentChapterIndex,
    archiveJobs: listArchiveJobs(novelId),
    blueprints: repo.listBlueprints(novelId),
    // 平台回传的退稿词：与内置词表一起扫，否则「这家平台特有的雷」永远回不到检查里。
    complianceWords: novel?.complianceWords ?? [],
    updateFreq: novel?.updateFreq ?? "",
  });
}

/** 致命冲突（block）：定稿前必须清零的那一类。 */
export function blockingIssues(report: MemoryHealthReport): HealthIssue[] {
  return report.issues.filter((issue) => issue.severity === "block");
}
