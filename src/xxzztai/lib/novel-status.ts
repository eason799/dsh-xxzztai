/**
 * 作品状态的实际口径（纯函数，浏览器与服务端共用，不依赖 node:sqlite）。
 *
 * 「已完结」不是作者手点的开关，而是全书章节完成度的事实推导：
 * 只要每章都定稿了，作品就是完结的。存储的 status 只表达作者的显式意图
 * （草稿 / 连载中 / 已归档）；读出来展示时要按完成度推导，否则示例书
 * 这类已完本的书会一直显示「连载中」。
 */
import type { NovelStatus } from "@/lib/types";

export function resolveNovelStatus(
  stored: NovelStatus,
  chapterCount: number,
  doneChapters: number,
): NovelStatus {
  // 作者显式「归档」是终态，优先于完成度推导。
  if (stored === "archived") return "archived";
  // 有章节、且每章都定稿 → 已完结。没有章节时保持原值，空书谈不上完结。
  if (chapterCount > 0 && doneChapters === chapterCount) return "completed";
  // 「已完结」是完成度推导出的事实：一旦某章改回未定稿，事实不再成立，
  // 必须退回连载中，否则会显示已完结却仍有未定稿章节。
  if (stored === "completed") return "serializing";
  return stored;
}
