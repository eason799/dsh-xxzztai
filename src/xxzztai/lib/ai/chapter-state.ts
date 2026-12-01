import type { ArchiveStatus, StoryArchive } from "@/lib/types"
import { isStateUsable } from "./state-quality"

/**
 * 「写作第 N 章时，这个角色的状态是什么」。
 *
 * 与 lib/ai/context.ts 第 4c 段同一口径：只看本章之前最近的、记到了他的那份档案；
 * 档案里没写他，就不给状态（角色卡上的 currentState 是全书终态，不能拿来顶替）。
 * 占位式（在场/被牵动）与抄自全书终态的行同样不顶用，会继续往前找最近一份真正写了状态的档案。
 * 过期（stale）档案整份跳过：正文改过，里面的状态可能已经不成立，
 * 拿它当「上一章结束时的样子」正是「改一章、烂全书」的入口。
 *
 * 界面回显也走这份口径，作者在角色卡上看到的才是提示词里真正会发生的事。
 */
export interface CharacterStateBeforeChapter {
  text: string
  /** 这份状态出自哪一章的档案 */
  chapterTitle: string
  orderIndex: number
}

type ArchiveSlice = Pick<StoryArchive, "chapterId" | "orderIndex" | "chapterTitle" | "characterStates"> & {
  status?: ArchiveStatus
}

export function stateBeforeChapter(
  archives: ArchiveSlice[],
  chapterOrderOf: (chapterId: string) => number | undefined,
  chapterTitleOf: (chapterId: string) => string,
  currentOrder: number | null,
  names: string[],
  currentState?: string,
): CharacterStateBeforeChapter | null {
  if (currentOrder === null) return null
  const probes = names.map((name) => name.trim()).filter(Boolean)
  if (!probes.length) return null
  const earlier = archives
    .flatMap((archive) => {
      if (archive.status === "stale") return []
      const order = archive.chapterId ? chapterOrderOf(archive.chapterId) : undefined
      return order !== undefined && order < currentOrder ? [{ archive, order }] : []
    })
    .sort((left, right) => right.order - left.order)
  for (const { archive, order } of earlier) {
    for (const item of archive.characterStates) {
      const name = item.name.trim()
      if (!name || !probes.includes(name)) continue
      // 空账不顶用：跳过占位式状态和抄自全书终态的那一行，继续往前找。
      if (!isStateUsable(item.state, currentState)) continue
      return {
        text: item.state.trim(),
        chapterTitle: (archive.chapterId && chapterTitleOf(archive.chapterId)) || archive.chapterTitle,
        orderIndex: order,
      }
    }
  }
  return null
}
