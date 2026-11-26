/**
 * Shared budget-brief algorithm. Kept as plain ESM so the TypeScript helper and
 * the offline annotation evaluator exercise the exact same code path.
 *
 * @typedef {{ id: string, title: string, text: string, tokens: number, priority: number, protected?: boolean }} BriefSection
 * @typedef {{ markdown: string, chars: number, tokens: number, budget: number, included: string[], dropped: string[], breakdown: { id: string, tokens: number }[], overBudget: boolean }} BriefResult
 */

/**
 * @param {BriefSection[]} sections
 * @param {number} budget 0 means unlimited.
 * @returns {BriefResult}
 */
export function buildBudgetBrief(sections, budget) {
  const protectedSections = sections.filter(section => section.protected)
  const optional = sections.filter(section => !section.protected)
    .sort((left, right) => left.priority - right.priority || right.tokens - left.tokens)
  const included = [...protectedSections]
  let used = protectedSections.reduce((sum, section) => sum + section.tokens, 0)
  const dropped = []
  if (budget > 0) {
    for (const section of optional) {
      if (used + section.tokens <= budget) {
        included.push(section)
        used += section.tokens
      } else dropped.push(section.id)
    }
  } else included.push(...optional)
  const order = new Map(sections.map((section, index) => [section.id, index]))
  included.sort((left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0))
  const markdown = included.filter(section => section.text.trim())
    .map(section => `【${section.title}】\n${section.text.trim()}`).join("\n\n")
  return {
    markdown,
    chars: [...markdown].length,
    tokens: included.reduce((sum, section) => sum + section.tokens, 0),
    budget,
    included: included.map(section => section.id),
    dropped,
    breakdown: included.map(section => ({ id: section.id, tokens: section.tokens })),
    overBudget: budget > 0 && used > budget,
  }
}
