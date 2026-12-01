import { assembleContext, type ContextSectionId } from "@/lib/ai/context"
import { estimateTokens } from "@/lib/ui/cn"
import type { ContextConfig } from "@/lib/types"

/**
 * 写手侧的「本章写前提醒」。
 *
 * 写作其实有两条路：
 * - 定点任务（engine.ts）走 assembleContext：L0 硬契约、正典事件、前情摘要、档案都拿得到；
 * - 对话路径的写手（agent/prose.ts）只拿本轮 read 过的对象（workspace.ts 的 materials）：
 *   模型没主动读过旧账，它就不会知道旧账。
 * 同一份稿子，用快捷任务写和用对话写，一致性保障是两套——这是最容易漏的吃书口子。
 *
 * 这里按 assembleContext 的分节口径补一份精简版：只挑「不读就一定写错」的三节，
 * 并按 token 上限截断，避免把写作预算吃光；真超预算时由调用方整段退回（prose.ts）。
 */
const RECALL_SECTIONS: ContextSectionId[] = ["hard-contracts", "canon-events", "chapter-summaries"]
const RECALL_TOKEN_CAP = 900

export function chapterRecall(input: { novelId: string; chapterId: string; config: ContextConfig }): string {
  const assembled = assembleContext(input)
  const blocks: string[] = []
  let used = 0
  for (const id of RECALL_SECTIONS) {
    const section = assembled.sections.find((item) => item.id === id && item.included && item.text.trim())
    if (!section) continue
    const tokens = section.tokens || estimateTokens(section.text)
    if (used + tokens > RECALL_TOKEN_CAP) continue
    blocks.push(section.text.trim())
    used += tokens
  }
  if (!blocks.length) return ""
  return `【本章写前提醒：以下事实按「不读就会写错」排序，写到与其中一条冲突就停笔回查】\n${blocks.join("\n\n")}`
}
