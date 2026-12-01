import type { ContextConfig, ID } from "@/lib/types"
import { assembleContext } from "./context"
import { mergeContextConfig } from "./engine"
import { buildBudgetBrief } from "../../../../scripts/lib/brief-budget.mjs"

/** Hard contracts survive budget trimming; everything else is optional evidence. */
const HARD_SECTIONS = new Set(["work-info", "instruction", "selection", "mentions", "chapter-blueprint", "canon-events", "hard-contracts"])

export function buildChapterBrief(input: {
  novelId: ID
  chapterId?: ID | null
  config?: Partial<ContextConfig>
  selection?: string
  mentions?: { type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: ID; label: string }[]
  budget?: number
}) {
  const config = mergeContextConfig(input.config ?? {})
  const assembled = assembleContext({
    novelId: input.novelId,
    chapterId: input.chapterId,
    config,
    selection: input.selection,
    mentions: input.mentions,
  })
  const sections = assembled.sections.map(section => ({
    id: section.id,
    title: section.label,
    text: section.text,
    tokens: section.tokens,
    priority: section.priority,
    protected: HARD_SECTIONS.has(section.id),
  }))
  const budget = input.budget && input.budget > 0 ? input.budget : assembled.budget
  const brief = buildBudgetBrief(sections, budget)
  return {
    ...brief,
    mode: "chapter",
    chapterIndex: assembled.chapterIndex,
    sources: assembled.sections
      .filter(section => brief.included.includes(section.id))
      .map(section => ({ id: section.id, label: section.label, tokens: section.tokens, priority: section.priority })),
  }
}
