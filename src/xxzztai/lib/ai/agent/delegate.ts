import type { z } from "zod"
import type { AiMessage } from "@/lib/ai/provider"
import type { Complete } from "./complete"
import { readSchema, type delegateSchema } from "./tools"
import { ENTITY_LABEL, type AgentRequest } from "./types"
import type { Workspace } from "./workspace"

export const DELEGATE_ROLES = ["world", "plot", "character", "prose", "review"] as const
export type DelegateRole = typeof DELEGATE_ROLES[number]
export type DelegateTask = z.infer<typeof delegateSchema>["tasks"][number]
export type DelegateOutcome = {
  role: DelegateRole
  question: string
  sources: string[]
  findings: string
  ok: boolean
  error?: string
}

const ROLE_INSTRUCTION: Record<DelegateRole, string> = {
  world: "只核对世界规则、地理、战力、势力与专有名词是否自洽。不要评价文笔。",
  plot: "只核对因果链、伏笔埋收、转折是否水到渠成。不要改写正文。",
  character: "只核对人物动机、认知边界、关系与说话风格是否一致。不要替作者决定剧情。",
  prose: "只核对正文表达、节奏、视角与重复啰嗦。不要改动资料卡。",
  review: "只挑错，不改写。先列致命问题，再列警告，最后列可通过之处；每项都要指出依据。",
}

function clip(text: string, max: number) {
  const value = text.trim()
  return value.length <= max ? value : `${value.slice(0, max)}…（已截断）`
}

function sourceLabel(kind: string, id: string) {
  return `${kind === "archive" ? "故事档案" : ENTITY_LABEL[kind as keyof typeof ENTITY_LABEL] ?? kind} ${id}`
}

function describeSource(workspace: Workspace, source: DelegateTask["sources"][number], sliceLimit: number) {
  const label = sourceLabel(source.kind, source.id)
  try {
    const page = workspace.readPage(readSchema.parse(source))
    if (page.missing) return { label, text: `${label}：未找到` }
    const { content, nextOffset, ...rest } = page
    const body = typeof content === "string" ? content : ""
    const metadata = clip(JSON.stringify(rest), 360)
    const text = `${metadata}\n${clip(body, sliceLimit)}`
    return { label, text: nextOffset ? `${text}\n（该资料未读完，仅有切片）` : text }
  } catch (error) {
    return { label, text: `${label}：读取失败（${error instanceof Error ? error.message : "未知错误"}）` }
  }
}

async function collect(generator: AsyncGenerator<{ type: string; text?: string }>) {
  let text = ""
  for await (const chunk of generator) {
    if ((chunk.type === "delta" || chunk.type === "reasoning") && typeof chunk.text === "string") text += chunk.text
  }
  return text
}

/** Read-only fan-out. Subagents never stage changes and never see the parent conversation. */
export async function runDelegates(input: {
  tasks: DelegateTask[]
  request: AgentRequest
  workspace: Workspace
  complete: Complete
  budget: number
  signal?: AbortSignal
}): Promise<DelegateOutcome[]> {
  const { tasks, request, workspace, complete, budget, signal } = input
  const compact = budget > 0 && budget < 12000
  const selected = compact ? tasks.slice(0, 2) : tasks
  const sliceLimit = compact ? 1200 : 2400
  const findingsLimit = compact ? 800 : 1200
  const outcomes = await Promise.all(selected.map(async (task) => {
    const digests = task.sources.map(source => describeSource(workspace, source, sliceLimit))
    const system: AiMessage = {
      role: "system",
      content: `你是一次独立调研，没有主对话记忆，只能依据下面给出的资料切片回答。${ROLE_INSTRUCTION[task.role]}只输出结论与依据，不写客套话，不调用任何工具，不虚构资料之外的信息。若资料不足，直接说明缺什么。`,
    }
    const user: AiMessage = {
      role: "user",
      content: JSON.stringify({
        authorRequest: request.message,
        role: task.role,
        question: task.question,
        materials: digests.map(digest => digest.text),
      }),
    }
    try {
      signal?.throwIfAborted()
      const text = await collect(complete([system, user], { shortWrite: true, temperature: 0.2 }))
      signal?.throwIfAborted()
      return {
        role: task.role,
        question: task.question,
        sources: digests.map(digest => digest.label),
        findings: clip(text || "没有给出结论。", findingsLimit),
        ok: true,
      }
    } catch (error) {
      if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw error
      return {
        role: task.role,
        question: task.question,
        sources: digests.map(digest => digest.label),
        findings: "",
        ok: false,
        error: error instanceof Error ? error.message : "子任务失败",
      }
    }
  }))
  let remaining = compact ? 3200 : 5400
  return outcomes.map((outcome, index) => {
    const allowance = Math.max(200, Math.floor(remaining / Math.max(1, outcomes.length - index)))
    remaining -= allowance
    return { ...outcome, findings: clip(outcome.findings, allowance) }
  })
}
