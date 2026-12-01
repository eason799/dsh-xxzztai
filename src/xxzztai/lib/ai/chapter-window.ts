/**
 * 章号窗（纯函数，禁止 node:sqlite / server 依赖，可进浏览器 bundle）
 *
 * 「角色的认知 / 记忆 / 关系债」不是全书单值：他第几章才知道、到第几章就被推翻，
 * 决定了写作某一章时能不能让他说出来。这里只定义时间窗的判定口径，供上下文装配与
 * L0 硬契约共用，避免两处各写一套。
 */
export type ChapterWindowed = { fromChapter?: number | null; untilChapter?: number | null };

/**
 * 这条资料在「写第 chapterIndex 章」时是否成立。
 * fromChapter 是获知 / 生效的章（含），untilChapter 是失效的章（不含）——
 * 「到第 N 章为止」写成 untilChapter = N，写第 N 章时它已经被推翻。
 * chapterIndex 为 null（没绑定章节）时一律不过滤，避免没选章的对话突然丢资料。
 */
export function isChapterWindowActive(entry: ChapterWindowed, chapterIndex: number | null): boolean {
  if (chapterIndex === null) return true;
  if (entry.fromChapter != null && chapterIndex < entry.fromChapter) return false;
  if (entry.untilChapter != null && chapterIndex >= entry.untilChapter) return false;
  return true;
}
