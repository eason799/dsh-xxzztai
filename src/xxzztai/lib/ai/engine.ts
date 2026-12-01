import { modelThinking, type ThinkingLevel } from "./thinking";
import type { CacheUsage } from "./cache-usage";
/**
 * AI 引擎（服务端）
 *
 * 对外只通过 SSE 暴露两类入口：
 * - runChatStream：右侧 AI 助手对话（支持单/多智能体、上下文装配、落库）
 * - runTaskStream：编辑器内的定点任务（续写/扩写/润色/改写/去 AI 味/体检/大纲），产出可应用的 AiAction
 * - runArchiveExtract：从本章正文抽取故事档案
 * - runEmergenceStream：涌现推演（世界公理 + 候选推演，供作者裁决）
 *
 * 事件协议见 lib/types.ts 的 AiStreamEvent。
 */
import type {
  AiAction,
  AiActionType,
  AiChatRequest,
  AiFeature,
  AiStreamEvent,
  AiTaskRequest,
  AiLogStatus,
  AiUsage,
  Character,
  ChatMessage,
  ContextConfig,
  EmergenceMode,
  EmergenceProposal,
  ID,
  ProviderConfig,
  StoryArchive,
} from "@/lib/types";
import {
  AXIOM_KIND_LABEL,
  CHARACTER_STATUS_LABEL,
  COGNITION_CERTAINTY_LABEL,
  EMERGENCE_DRIVER_LABEL,
  EMERGENCE_REACTION_LABEL,
  HOOK_KINDS,
  MEMORY_STATUS_LABEL,
  RELATIONSHIP_DEBT_KIND_LABEL,
  RELATIONSHIP_DEBT_STATUS_LABEL,
  type CognitionCertainty,
  type ChapterHook,
  type HookKind,
} from "@/lib/types";
import { historyLimitsFor, trimChatHistory } from "@/lib/ai/history";
import { isChapterWindowActive } from "@/lib/ai/chapter-window";
import {
  addAiLog,
  addMessage,
  createChatSession,
  createEmergenceRun,
  getBlueprint,
  getChapter,
  chapterOrderIndexMap,
  getChatSession,
  getNovel,
  getSettings,
  listAxioms,
  listArchives,
  listSettingAssertions,
  listItemLedger,
  listCharacters,
  listEmergenceEvents,
  listEmergenceRuns,
  listLocations,
  listForeshadows,
  listChatHistoryPage,
  listPresets,
  listProviders,
  listWorld,
  getArchiveByChapter,
  getTimeline,
  recordAiTokens,
  saveBlueprint,
  snapshotAt,
  timelineFacts,
  updateChapter,
  updateMessage,
  upsertArchive,
  upsertSnapshot,
} from "@/lib/repo";
import {
  EMERGENCE_AGGREGATE_RULES,
  EMERGENCE_AGENT_PROMPT,
  EMERGENCE_PROPOSAL_TRUNCATED_MESSAGE,
  EMERGENCE_REACTION_PROMPT,
  EMERGENCE_TRUNCATED_MESSAGE,
  applyEmergenceReaction,
  emergenceLengthRules,
  emergenceModeRules,
  emergenceOutputBudget,
  normalizeEmergence,
  normalizeEmergenceProposal,
  type EmergencePayload,
} from "@/lib/ai/emergence-extract";
import {
  ARCHIVE_ANCHOR_RULES,
  ARCHIVE_TRUNCATED_MESSAGE,
  KNOWLEDGE_LEDGER_RULES,
  MANUAL_ARCHIVE_RULES,
  archiveExcerpt,
  archiveLengthRules,
  archiveOutputBudget,
  manualArchiveBlock,
  mergeManualArchive,
  validateArchiveAnchors,
  validateKnowledgeEvidence,
  type ArchivePayload,
} from "@/lib/ai/archive-extract";
import { checkKnowledgeBoundary, projectKnowledgeLedger } from "@/lib/ai/knowledge-ledger";
import { checkAssertionsAgainstArchive } from "@/lib/ai/setting-assertions";
import { checkItemReacquisition, projectHeldItems } from "@/lib/ai/item-ledger";
import { ApiError } from "@/lib/api-utils";
import { estimateTokens, countChars, uid } from "@/lib/ui/cn";
import { markStateQuality } from "@/lib/ai/state-quality";
import { appendTaskConstraint, resolveTaskAuthorText } from "@/lib/ai/assist-brief";
import { assembleContext, isAiVisibleAtChapter, type AssembledContext } from "@/lib/ai/context";
import {
  agentPreamble,
  extractJson,
  getAgent,
  htmlToText,
  renderTemplate,
  resolvePreset,
  tailText,
  textToHtml,
  withLanguageDirective,
} from "@/lib/ai/prompts";
import { buildCodexUserPrompt, CODEX_SYSTEM, formatCodexCatalog, type CodexItem, type CodexTurn } from "@/lib/ai/codex";
import {
  ProviderError,
  isOutputLimitError,
  streamCompletion,
  type AiMessage,
  type ProviderChunk,
} from "@/lib/ai/provider";

/* ============================== 模型选择 ============================== */

export interface ResolvedTarget {
  provider: ProviderConfig;
  model: string;
  role: "chat" | "prose";
  thinkingLevel?: ThinkingLevel;
}

export function resolveTarget(role: "chat" | "prose"): ResolvedTarget {
  const settings = getSettings();
  const enabled = listProviders().filter((provider) => provider.enabled);
  if (enabled.length === 0) {
    throw new ApiError("还没有可用的 AI 模型：请到「设置 → 模型」添加一个 Provider，或启用离线演示模式。", 400);
  }
  // 对话和写作共用一个默认模型，存在 chat；prose 只是同一份拷贝。
  const wanted = settings.models.chat;
  let provider = wanted.providerId ? enabled.find((item) => item.id === wanted.providerId) : undefined;
  if (!provider) provider = enabled.find((item) => item.kind === "demo") ?? enabled[0];
  if (!provider) throw new ApiError("Provider 配置异常，请在设置页检查。", 400);

  const modelIds = provider.models.map((item) => item.id);
  let model = wanted.model && modelIds.includes(wanted.model) ? wanted.model : "";
  if (!model) model = modelIds[0] ?? (provider.kind === "demo" ? "xxzztai-demo" : "");
  if (!model) throw new ApiError(`Provider「${provider.name}」还没有配置模型。`, 400);
  return { provider, model, role,thinkingLevel:modelThinking(settings,provider,model) };
}

export function mergeContextConfig(partial?: Partial<ContextConfig>): ContextConfig {
  const defaults = getSettings().defaultContext;
  return { ...defaults, ...(partial ?? {}) };
}

function makeUsage(promptTokens: number, completionTokens: number, latencyMs: number): AiUsage {
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    latencyMs,
  };
}

/** 服务商若在流末尾带回 usage，用它覆盖本地估算。同一条流里后来的数字覆盖先前的。 */
type UsageBox = {prompt:number;completion:number;reportedCost?:AiUsage["reportedCost"]} & CacheUsage;
function absorbUsage(chunk: ProviderChunk, box: UsageBox): boolean {
  if (chunk.type !== "usage") return false;
  if (chunk.promptTokens > 0) box.prompt = chunk.promptTokens;
  if (chunk.completionTokens > 0) box.completion = chunk.completionTokens;
  if(chunk.cost)box.reportedCost={...chunk.cost,complete:true};
  box.cachedInputTokens=chunk.cachedInputTokens;
  box.cacheReportedInputTokens=chunk.cachedInputTokens===undefined?undefined:chunk.promptTokens;
  return true;
}

function settleUsage(
  estimatedPrompt: number,
  estimatedCompletion: number,
  reported: UsageBox,
  latencyMs: number,
): AiUsage {
  return {...makeUsage(
    reported.prompt > 0 ? reported.prompt : estimatedPrompt,
    reported.completion > 0 ? reported.completion : estimatedCompletion,
    latencyMs,
  ),cachedInputTokens:reported.cachedInputTokens,cacheReportedInputTokens:reported.cacheReportedInputTokens,reportedCost:reported.reportedCost};
}

function contextTokens(messages: AiMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateTokens(message.content) + 4, 0);
}

async function collectCompletion(
  target: ResolvedTarget,
  messages: AiMessage[],
  signal: AbortSignal | undefined,
  maxTokens: number,
): Promise<{text:string} & UsageBox> {
  const reported:UsageBox = { prompt: 0, completion: 0 };
  let text = "";
  for await (const chunk of streamCompletion({
    provider: target.provider,
    model: target.model, thinkingLevel: target.thinkingLevel,
    messages,
    temperature: 0.7,
    maxTokens,
    signal,
  })) {
    if (absorbUsage(chunk, reported)) continue;
    if (chunk.type === "delta") text += chunk.text;
  }
  return { text: text.trim(), ...reported };
}

/* ============================== 行动（Action）构造 ============================== */

function makeAction(type: AiActionType, label: string, payload: unknown, applied = false): AiAction {
  return { id: uid("act"), type, label, payload, applied, appliedAt: applied ? new Date().toISOString() : undefined };
}

/** 文本类任务 → 可应用的正文动作 */
function proseAction(feature: AiFeature, text: string, selection?: string): AiAction | null {
  const html = textToHtml(text);
  switch (feature) {
    case "continue":
      return makeAction("append", "在文末续写", { html, text });
    case "expand":
    case "polish":
    case "rewrite":
    case "deai": {
      const hasSelection = Boolean(selection?.trim());
      return makeAction(
        hasSelection ? "replace-selection" : "replace-chapter",
        hasSelection ? "替换选中片段" : "替换整章正文",
        { html, text, original: selection?.trim() ?? "" },
      );
    }
    default:
      return null;
  }
}

/* ============================== 对话 ============================== */

export interface ChatRunParams extends AiChatRequest {
  signal?: AbortSignal;
}

function historyMessages(sessionId: string): { messages: ChatMessage[]; trimmed: boolean } {
  const limits = historyLimitsFor(getSettings().defaultContext.contextBudget);
  const page = listChatHistoryPage(sessionId, limits.maxMessages);
  const { kept, trimmed } = trimChatHistory(page.items, limits);
  return { messages: kept, trimmed: page.hasMore || trimmed };
}

function toAiMessages(
  history: ChatMessage[],
  system: string,
  userContent: string,
  historyTrimmed = false,
): AiMessage[] {
  const effectiveSystem = historyTrimmed
    ? `${system}\n\n（更早的对话记录已省略，请以最近的消息与上下文为准；不要追问被省略的内容。）`
    : system;
  const messages: AiMessage[] = [{ role: "system", content: effectiveSystem }];
  for (const item of history) {
    messages.push({ role: item.role === "assistant" ? "assistant" : "user", content: item.content });
  }
  messages.push({ role: "user", content: userContent });
  return messages;
}

function buildContextBlock(context: AssembledContext): string {
  return context.text.trim() || "（暂无已保存的作品资料）";
}

export async function* runChatStream(params: ChatRunParams): AsyncGenerator<AiStreamEvent> {
  const startedAt = Date.now();
  let target: ResolvedTarget | null = null;
  let assistantMessageId: string | null = null;
  let accumulated = "";
  let promptTokens = 0;
  let completionTokens = 0;
  const cacheUsage:CacheUsage & {reportedCost?:AiUsage["reportedCost"]}={};
  let sessionId = params.sessionId ?? null;
  const feature: AiFeature = "chat";

  try {
    let session = sessionId ? getChatSession(sessionId) : undefined;
    if (sessionId && !session) throw new ApiError("会话不存在", 404);
    if (session && session.novelId !== params.novelId) throw new ApiError("会话不属于该作品", 404);
    const chapterId = params.chapterId ?? session?.chapterId ?? null;
    if (chapterId) {
      const chapter = getChapter(chapterId);
      if (!chapter || chapter.novelId !== params.novelId) throw new ApiError("章节不属于该作品", 400);
    }
    if (!session) {
      session = createChatSession(params.novelId, {
        agentId: params.agentId ?? "supervisor",
        chapterId,
        mode: params.mode ?? "chat",
        title: params.message.trim().slice(0, 24) || "新对话",
      });
      sessionId = session.id;
    }
    const agentId = params.agentId ?? session.agentId;
    const agent = getAgent(agentId);
    const mode = params.mode ?? session.mode;

    // 历史消息要在写入本轮 user 消息之前读取；超出预算的旧消息会被压缩掉
    const history = historyMessages(session.id);
    addMessage(session.id, { role: "user", content: params.message });

    const config = mergeContextConfig(params.context);
    const context = assembleContext({
      novelId: params.novelId,
      chapterId,
      config,
      selection: params.selection,
      mentions: params.mentions,
    });
    const novel = getNovel(params.novelId);

    const preset = resolvePreset(feature, listPresets(params.novelId), params.presetId, params.locale);
    const chatTarget = resolveTarget("chat");
    target = chatTarget;

    yield {
      type: "meta",
      runId: uid("run"),
      feature,
      provider: chatTarget.provider.name,
      model: chatTarget.model,
    };

    const systemParts = [agentPreamble(agentId, getSettings()), preset.systemPrompt];
    if (context.sections.some((section) => section.included)) {
      systemParts.push("上下文按「只写正文里出现过的信息」原则提供；上下文没有的信息不要编造，不确定就写「待确认」。");
    }
    const system = systemParts.filter(Boolean).join("\n\n");
    const vars = {
      novelTitle: novel?.title ?? "",
      genre: novel?.genre ?? "",
      context: buildContextBlock(context),
      message: params.message,
      selection: params.selection ?? "",
    };
    const userContent = renderTemplate(preset.userTemplate || "{{message}}", vars);
    const messages = toAiMessages(history.messages, system, userContent, history.trimmed);
    promptTokens = contextTokens(messages);

    assistantMessageId = addMessage(session.id, {
      role: "assistant",
      content: "",
      status: "streaming",
      provider: chatTarget.provider.name,
      model: chatTarget.model,
    }).id;

    if (mode === "collaborate") {
      // 多智能体协作：策划先出方案（chat 模型），写作再落正文（prose 模型）
      const planTarget = resolveTarget("chat");
      const planSystem = withLanguageDirective(`${agentPreamble("blueprint", getSettings())}\n\n你是协作小组的策划。基于作品上下文与作者需求，写出一份简明的写作方案（${feature}）：目标、情绪走向、3–5 个关键节拍、要出现/避免的细节。不超过 400 字，不要写正文。`, params.locale ?? "zh");
      const planUser = `【上下文】\n${buildContextBlock(context)}\n\n【作者需求】\n${params.message}${params.selection ? `\n\n【选中片段】\n${params.selection}` : ""}`;
      const planResult = await collectCompletion(planTarget, [{ role: "system", content: planSystem }, { role: "user", content: planUser }], params.signal, 700);
      const plan = planResult.text;
      if (plan) yield { type: "reasoning", text: `【协作计划】\n${plan}` };

      const writeTarget = resolveTarget("prose");
      target = writeTarget;
      const writeSystem = withLanguageDirective(`${agentPreamble("writer", getSettings())}\n\n按策划方案直接产出最终答复。若作者要的是正文，只输出正文，不要解释；若作者要的是建议，给出具体可执行的方案。`, params.locale ?? "zh");
      const writeUser = `【作者需求】\n${params.message}\n\n【写作方案】\n${plan}\n\n【上下文】\n${buildContextBlock(context)}`;
      const writeMessages: AiMessage[] = [
        { role: "system", content: writeSystem },
        { role: "user", content: writeUser },
      ];
      promptTokens = contextTokens(messages) + contextTokens([{ role: "user", content: planUser }]) + contextTokens(writeMessages);
      const reported = { prompt: planResult.prompt, completion: planResult.completion };
      const writeReported:UsageBox = { prompt: 0, completion: 0 };
      for await (const chunk of streamCompletion({ provider: writeTarget.provider, model: writeTarget.model, thinkingLevel: writeTarget.thinkingLevel, messages: writeMessages, temperature: 0.85, maxTokens: config.maxTokens > 0 ? config.maxTokens : undefined, signal: params.signal })) {
        if (absorbUsage(chunk, writeReported)) continue;
        const handled = handleChunk(chunk, (text) => {
          accumulated += text;
        });
        if (handled) yield handled;
      }
      const firstCost=planResult.reportedCost,secondCost=writeReported.reportedCost;
      if(firstCost&&secondCost&&firstCost.currency===secondCost.currency)cacheUsage.reportedCost={...firstCost,amount:firstCost.amount+secondCost.amount,complete:true};
      else if(firstCost||secondCost)cacheUsage.reportedCost={...(firstCost||secondCost)!,complete:false};
      cacheUsage.cachedInputTokens=(planResult.cachedInputTokens??0)+(writeReported.cachedInputTokens??0);
      cacheUsage.cacheReportedInputTokens=(planResult.cacheReportedInputTokens??0)+(writeReported.cacheReportedInputTokens??0);
      reported.prompt += writeReported.prompt;
      reported.completion += writeReported.completion;
      completionTokens = reported.completion;
      promptTokens = reported.prompt > 0 ? reported.prompt : promptTokens;
    } else {
      const reported:UsageBox = { prompt: 0, completion: 0 };
      for await (const chunk of streamCompletion({
        provider: chatTarget.provider,
        model: chatTarget.model, thinkingLevel: chatTarget.thinkingLevel,
        messages,
        temperature: preset.temperature,
        maxTokens: config.maxTokens > 0 ? config.maxTokens : undefined,
        signal: params.signal,
      })) {
        if (absorbUsage(chunk, reported)) continue;
        const handled = handleChunk(chunk, (text) => {
          accumulated += text;
        });
        if (handled) yield handled;
      }
      Object.assign(cacheUsage,{cachedInputTokens:reported.cachedInputTokens,cacheReportedInputTokens:reported.cacheReportedInputTokens,reportedCost:reported.reportedCost});
      if (reported.prompt > 0) promptTokens = reported.prompt;
      completionTokens = reported.completion;
    }

    const usage = settleUsage(promptTokens, estimateTokens(accumulated), { prompt: promptTokens, completion: completionTokens,...cacheUsage }, Date.now() - startedAt);
    const actions: AiAction[] = [];
    updateMessage(assistantMessageId, { content: accumulated, status: "complete", usage, actions });
    addAiLog({
      novelId: params.novelId,
      chapterId: params.chapterId ?? null,
      feature,
      provider: target.provider.name,
      model: target.model,
      promptTokens: usage.promptTokens,
      cachedInputTokens:usage.cachedInputTokens,cacheReportedInputTokens:usage.cacheReportedInputTokens,
      completionTokens: usage.completionTokens,
      latencyMs: usage.latencyMs,
      status: "ok",
      promptPreview: (messages[messages.length - 1]?.content ?? "").slice(0, 600),
      responsePreview: accumulated.slice(0, 600),
    });
    recordAiTokens(usage.totalTokens);

    yield { type: "done", usage, messageId: assistantMessageId };
  } catch (error) {
    const message = errorMessage(error);
    if (assistantMessageId) {
      try {
        updateMessage(assistantMessageId, { content: accumulated, status: "error", error: message });
      } catch {
        /* 消息可能已被删除 */
      }
      addAiLog({
        novelId: params.novelId,
        chapterId: params.chapterId ?? null,
        feature,
        provider: target?.provider.name ?? "",
        model: target?.model ?? "",
        promptTokens,
        completionTokens: completionTokens || estimateTokens(accumulated),
        cachedInputTokens: cacheUsage.cachedInputTokens,
        cacheReportedInputTokens: cacheUsage.cacheReportedInputTokens,
        latencyMs: Date.now() - startedAt,
        status: "error",
        error: message,
      });
    }
    yield { type: "error", message, code: errorCode(error) };
  } finally {
    if (sessionId) {
      // 触发会话 updated_at 刷新：updateMessage 已在完成分支更新；无需额外操作
      void sessionId;
    }
  }
}

function handleChunk(chunk: ProviderChunk, onText: (text: string) => void): AiStreamEvent | null {
  switch (chunk.type) {
    case "delta":
      onText(chunk.text);
      return { type: "delta", text: chunk.text };
    case "reasoning":
      return { type: "reasoning", text: chunk.text };
    case "usage":
    case "done":
      return null;
    /**
     * 纯文本流（对话 / 定点任务）不请求工具，但部分 OpenAI 兼容服务在
     * 没有工具可用时仍会回一帧空 tool-calls。它不属于 AiStreamEvent 协议，
     * 直接吞掉，别把未知事件透给前端。
     */
    case "tool-calls":
      return null;
    default: {
      const exhaustive: never = chunk;
      return exhaustive;
    }
  }
}

/**
 * 错误转成可展示的文案。
 *
 * ProviderError / ApiError 的消息是给作者看的业务提示，原样返回；
 * 其它异常（SQLite 原文、ENOENT 带绝对路径、内部英文断言）不能直接进界面，
 * 既会泄漏本机信息，也会让英文界面出现未翻译的内部文案。
 */
export function errorMessage(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.name === "AbortError") return "已取消";
  return "服务器内部错误，请稍后重试";
}

function errorCode(error: unknown): string {
  if (error instanceof ProviderError) return "provider";
  if (error instanceof ApiError) return "request";
  if (error instanceof Error && error.name === "AbortError") return "aborted";
  return "unknown";
}

/* ============================== 资料助手 ============================== */

export interface CodexRunParams {
  novelId: string;
  message: string;
  history?: CodexTurn[];
  draft?: CodexItem[];
  /** 当前章节正文节选（可选，建议 ≤2000 字）；传空则提示词里不带正文段。 */
  contextText?: string;
  /** 界面语言：决定系统提示词的语言指令用中文还是英文 */
  locale?: "zh" | "en";
  signal?: AbortSignal;
}

export async function* runCodexStream(params: CodexRunParams): AsyncGenerator<AiStreamEvent> {
  const startedAt = Date.now();
  let target: ResolvedTarget | null = null;
  let accumulated = "";
  let promptTokens = 0;
  let completionTokens = 0;
  try {
    if (!getNovel(params.novelId)) throw new ApiError("作品不存在", 404);
    target = resolveTarget("chat");
    yield {
      type: "meta",
      runId: uid("run"),
      feature: "custom",
      provider: target.provider.name,
      model: target.model,
    };
    const catalog = formatCodexCatalog({
      worlds: listWorld(params.novelId).filter((item) => isAiVisibleAtChapter(item, null)),
      locations: listLocations(params.novelId).filter((item) => isAiVisibleAtChapter(item, null)),
      characters: listCharacters(params.novelId).filter((item) => isAiVisibleAtChapter(item, null)),
      foreshadows: listForeshadows(params.novelId),
    });
    const userContent = buildCodexUserPrompt({
      catalog,
      history: (params.history ?? []).slice(-6),
      draft: params.draft ?? [],
      message: params.message,
      contextText: params.contextText,
    });
    const messages: AiMessage[] = [
      { role: "system", content: withLanguageDirective(CODEX_SYSTEM, params.locale ?? "zh") },
      { role: "user", content: userContent },
    ];
    promptTokens = contextTokens(messages);
    const reported:UsageBox = { prompt: 0, completion: 0 };
    for await (const chunk of streamCompletion({
      provider: target.provider,
      model: target.model, thinkingLevel: target.thinkingLevel,
      messages,
      temperature: 0.2,
      maxTokens: 6000,
      signal: params.signal,
    })) {
      if (absorbUsage(chunk, reported)) continue;
      const handled = handleChunk(chunk, (text) => {
        accumulated += text;
      });
      if (handled) yield handled;
    }
    if (reported.prompt > 0) promptTokens = reported.prompt;
    completionTokens = reported.completion;
    const usage = settleUsage(
      promptTokens,
      estimateTokens(accumulated),
      reported,
      Date.now() - startedAt,
    );
    addAiLog({
      novelId: params.novelId,
      chapterId: null,
      feature: "custom",
      provider: target.provider.name,
      model: target.model,
      promptTokens: usage.promptTokens,
      cachedInputTokens:usage.cachedInputTokens,cacheReportedInputTokens:usage.cacheReportedInputTokens,
      completionTokens: usage.completionTokens,
      latencyMs: usage.latencyMs,
      status: "ok",
      promptPreview: params.message.slice(0, 600),
      responsePreview: accumulated.slice(0, 600),
    });
    recordAiTokens(usage.totalTokens);
    yield { type: "done", usage };
  } catch (error) {
    const message = errorMessage(error);
    if (target) {
      addAiLog({
        novelId: params.novelId,
        chapterId: null,
        feature: "custom",
        provider: target.provider.name,
        model: target.model,
        promptTokens,
        completionTokens: completionTokens || estimateTokens(accumulated),
        latencyMs: Date.now() - startedAt,
        status: "error",
        error: message,
      });
    }
    yield { type: "error", message, code: errorCode(error) };
  }
}

/* ============================== 定点任务 ============================== */

export interface TaskRunParams extends AiTaskRequest {
  signal?: AbortSignal;
}

function novelOutlineMarkdown(novelId: string): string {
  const context = assembleContext({
    novelId,
    config: {
      ...mergeContextConfig(),
      includeChapterSummaries: 0,
      includeArchives: false,
      includeCharacters: false,
      includeWorld: false,
      includeForeshadows: false,
      includeSelection: false,
      includeStyleGuide: true,
    },
  });
  return context.text;
}

/** 不注入作品上下文的 feature：文风提炼/合并只依据正文与作者输入，避免模型顺着旧设定复述。 */
const CONTEXTLESS_FEATURES = new Set<string>(["style-extract", "style-merge"]);

/**
 * 文风提炼的正文样本：超长章节直接整章塞进去会把预算花在复述情节上，
 * 取开头与结尾（开篇定调、结尾收束最能看出笔法），中间省略。
 */
function styleSampleText(text: string, max = 6000): string {
  if (text.length <= max) return text;
  const head = text.slice(0, Math.round(max * 0.6));
  const tail = text.slice(-Math.round(max * 0.4));
  return `${head}\n\n……\n\n${tail}`;
}

export async function* runTaskStream(params: TaskRunParams): AsyncGenerator<AiStreamEvent> {
  const startedAt = Date.now();
  let target: ResolvedTarget | null = null;
  let accumulated = "";
  // 失败路径也要把已经烧掉的用量记进 ai_logs：拿不到就记 0，别让失败调用凭空免费。
  let promptTokens = 0;
  let completionTokens = 0;
  let cachedInputTokens: number | undefined;
  let cacheReportedInputTokens: number | undefined;

  try {
    const feature = params.feature;
    const chapter = params.chapterId ? getChapter(params.chapterId) : undefined;
    if (params.chapterId && (!chapter || chapter.novelId !== params.novelId)) {
      throw new ApiError("章节不属于该作品", 400);
    }
    const config = mergeContextConfig(params.context);
    // 文风类任务刻意不注入作品上下文：实测文风时若带上既有文风设定，模型会顺着旧措辞复述，测不出真实文风。
    const context = CONTEXTLESS_FEATURES.has(feature)
      ? null
      : assembleContext({
          novelId: params.novelId,
          chapterId: params.chapterId,
          config,
          selection: params.selection,
        });
    const preset = resolvePreset(feature, listPresets(params.novelId), params.presetId, params.locale);
    const role: "chat" | "prose" = preset.modelRole;
    target = resolveTarget(role);

    yield {
      type: "meta",
      runId: uid("run"),
      feature,
      provider: target.provider.name,
      model: target.model,
    };

    const chapterText = chapter ? htmlToText(chapter.content) : "";
    const blueprintGoal = chapter ? getBlueprintGoal(chapter.id) : "";
    const author = resolveTaskAuthorText(params.message, params.instruction);
    const vars = {
      novelTitle: "",
      genre: "",
      context: context?.text ?? "",
      message: author.message,
      words: params.targetWords ?? 600,
      ratio: 1.6,
      instruction: author.instruction,
      selection: params.selection ?? "",
      chapter: CONTEXTLESS_FEATURES.has(feature) ? styleSampleText(chapterText) : chapterText,
      chapterTitle: chapter?.title ?? "",
      chapterGoal: blueprintGoal,
      tail: tailText(chapterText, 1600),
      novelOutline: novelOutlineMarkdown(params.novelId),
      volumeOutline: "",
    };
    const userContent = renderTemplate(preset.userTemplate || "{{message}}", vars);
    const needsContext = context !== null && !preset.userTemplate.includes("{{context}}");
    const renderedUser = needsContext ? `【作品上下文】\n${context!.text}\n\n${userContent}` : userContent;
    const finalUser = appendTaskConstraint(renderedUser, author.instruction);
    const messages: AiMessage[] = [
      { role: "system", content: preset.systemPrompt },
      { role: "user", content: finalUser },
    ];
    promptTokens = contextTokens(messages);
    const reported:UsageBox = { prompt: 0, completion: 0 };

    for await (const chunk of streamCompletion({
      provider: target.provider,
      model: target.model, thinkingLevel: target.thinkingLevel,
      messages,
      temperature: preset.temperature,
      maxTokens: config.maxTokens > 0 ? config.maxTokens : undefined,
      signal: params.signal,
    })) {
      if (absorbUsage(chunk, reported)) continue;
      const handled = handleChunk(chunk, (text) => {
        accumulated += text;
      });
      if (handled) yield handled;
    }

    const usage = settleUsage(promptTokens, estimateTokens(accumulated), reported, Date.now() - startedAt);
    completionTokens = usage.completionTokens;
    cachedInputTokens = usage.cachedInputTokens;
    cacheReportedInputTokens = usage.cacheReportedInputTokens;
    const action = proseAction(feature, accumulated, params.selection);
    if (action) yield { type: "action", action };
    addAiLog({
      novelId: params.novelId,
      chapterId: params.chapterId ?? null,
      feature,
      provider: target.provider.name,
      model: target.model,
      promptTokens: usage.promptTokens,
      cachedInputTokens:usage.cachedInputTokens,cacheReportedInputTokens:usage.cacheReportedInputTokens,
      completionTokens: usage.completionTokens,
      latencyMs: usage.latencyMs,
      status: "ok",
      promptPreview: finalUser.slice(0, 600),
      responsePreview: accumulated.slice(0, 600),
    });
    recordAiTokens(usage.totalTokens);
    yield { type: "done", usage };
  } catch (error) {
    yield { type: "error", message: errorMessage(error), code: errorCode(error) };
    addAiLog({
      novelId: params.novelId,
      chapterId: params.chapterId ?? null,
      feature: params.feature,
      provider: target?.provider.name ?? "",
      model: target?.model ?? "",
      promptTokens,
      completionTokens: completionTokens || estimateTokens(accumulated),
      cachedInputTokens,
      cacheReportedInputTokens,
      latencyMs: Date.now() - startedAt,
      status: "error",
      error: errorMessage(error),
    });
  }
}

function getBlueprintGoal(chapterId: string): string {
  try {
    return getBlueprint(chapterId).goal;
  } catch {
    return "";
  }
}

/* ============================== 故事档案抽取 ============================== */

export interface ArchiveExtractParams {
  novelId: string;
  chapterId: string;
  /** 界面语言：决定预设体与语言指令用中文还是英文 */
  locale?: "zh" | "en";
  signal?: AbortSignal;
}

function sanitizeStringList(value: unknown, mapper: (item: Record<string, unknown>) => Record<string, string>): Record<string, string>[] {
  if (!Array.isArray(value)) return [];
  const result: Record<string, string>[] = [];
  for (const item of value.slice(0, 40)) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const mapped: Record<string, string> = {};
    for (const [key, mappedValue] of Object.entries(mapper(record))) {
      mapped[key] = typeof mappedValue === "string" ? mappedValue : String(mappedValue ?? "");
    }
    result.push(mapped);
  }
  return result;
}

function normalizeArchive(raw: unknown, fallbackSummary: string): {
  chapterSummary: string;
  characterStates: StoryArchive["characterStates"];
  settingStates: StoryArchive["settingStates"];
  ledger: StoryArchive["ledger"];
  timeline: StoryArchive["timeline"];
  foreshadows: StoryArchive["foreshadows"];
  knowledge: NonNullable<StoryArchive["knowledge"]>;
  knowledgeUse: NonNullable<StoryArchive["knowledgeUse"]>;
  conflicts: StoryArchive["conflicts"];
} {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const str = (value: unknown): string => (typeof value === "string" ? value : "");
  const chapterSummary = str(record.chapterSummary) || fallbackSummary;
  const characterStates = sanitizeStringList(record.characterStates, (item) => ({
    name: str(item.name),
    state: str(item.state),
    changes: str(item.changes),
  })).map((item) => ({ name: item.name ?? "", state: item.state ?? "", changes: item.changes ?? "" }));
  const settingStates = sanitizeStringList(record.settingStates, (item) => ({
    title: str(item.title),
    state: str(item.state),
  })).map((item) => ({ title: item.title ?? "", state: item.state ?? "" }));
  const ledger = sanitizeStringList(record.ledger, (item) => ({
    name: str(item.name),
    delta: str(item.delta),
    balance: str(item.balance),
    note: str(item.note),
  })).map((item) => ({ name: item.name ?? "", delta: item.delta ?? "", balance: item.balance ?? "", note: item.note ?? "" }));
  const timeline = sanitizeStringList(record.timeline, (item) => ({
    storyTime: str(item.storyTime),
    event: str(item.event),
  })).map((item) => ({ storyTime: item.storyTime ?? "", event: item.event ?? "" }));
  const foreshadows = sanitizeStringList(record.foreshadows, (item) => ({
    title: str(item.title),
    status: str(item.status) || "planted",
    note: str(item.note),
  })).map((item) => ({ title: item.title ?? "", status: item.status ?? "planted", note: item.note ?? "" }));
  const conflicts = Array.isArray(record.conflicts)
    ? record.conflicts
        .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
        .slice(0, 10)
        .map((item) => ({ topic: str(item.topic), detail: str(item.detail), status: "pending" as const }))
    : [];
  // 认知账本：动作只认四个闭集值，别的（模型自造的词）一律丢弃，
  // 否则「action: 猜到」这种条目会静默进库，投影时既不生效也不报错。
  const actions = ["learn", "mislearn", "forget", "correct"] as const;
  const knowledge = sanitizeStringList(record.knowledge, (item) => ({
    name: str(item.name),
    key: str(item.key),
    action: str(item.action),
    statement: str(item.statement),
    belief: str(item.belief),
    quote: str(item.quote),
  }))
    .map((item) => ({
      name: item.name ?? "",
      key: item.key ?? "",
      statement: item.statement ?? "",
      belief: item.belief ?? "",
      quote: item.quote ?? "",
      action: (actions.find((action) => action === item.action) ?? "learn"),
    }))
    .filter((item) => item.name.trim() !== "" && item.key.trim() !== "")
    .slice(0, 20);
  const knowledgeUse = sanitizeStringList(record.knowledgeUse, (item) => ({
    name: str(item.name),
    key: str(item.key),
    quote: str(item.quote),
  }))
    .map((item) => ({ name: item.name ?? "", key: item.key ?? "", quote: item.quote ?? "" }))
    .filter((item) => item.quote.trim() !== "")
    .slice(0, 20);
  return { chapterSummary, characterStates, settingStates, ledger, timeline, foreshadows, knowledge, knowledgeUse, conflicts };
}

export async function* runArchiveExtract(params: ArchiveExtractParams): AsyncGenerator<AiStreamEvent> {
  const startedAt = Date.now();
  const chapter = getChapter(params.chapterId);
  if (!chapter || chapter.novelId !== params.novelId) throw new ApiError("章节不存在", 404);
  const target = resolveTarget("chat");
  yield { type: "meta", runId: uid("run"), feature: "archive-extract", provider: target.provider.name, model: target.model };
  const existing = getArchiveByChapter(chapter.id);
  const manual = existing?.generatedBy === "manual" ? existing : null;

  const plain = htmlToText(chapter.content).trim();
  if (!plain) {
    yield { type: "error", message: "本章还没有正文，无法抽取档案。", code: "empty" };
    return;
  }

  const fallbackSummary = plain.replace(/\s+/g, " ").slice(0, 160);
  let payload: ArchivePayload;
  let accumulated = "";
  let reported:UsageBox = { prompt: 0, completion: 0 };
  let estimatedPrompt = estimateTokens(plain);
  let spentPrompt = 0;
  let spentCompletion = 0;
  let spentCachedInputTokens = 0;
  let spentCacheReportedInputTokens = 0;
  let spentReportedCost: AiUsage["reportedCost"];
  let allAttemptsReportedCost = true;
  const accountAttempt = () => {
    spentPrompt += reported.prompt || estimatedPrompt;
    spentCompletion += reported.completion || estimateTokens(accumulated);
    spentCachedInputTokens += reported.cachedInputTokens ?? 0;
    spentCacheReportedInputTokens += reported.cacheReportedInputTokens ?? 0;
    const cost = reported.reportedCost;
    if (!cost) {
      allAttemptsReportedCost = false;
    } else if (spentReportedCost && spentReportedCost.currency === cost.currency) {
      spentReportedCost = {
        ...cost,
        amount: spentReportedCost.amount + cost.amount,
        complete: spentReportedCost.complete && cost.complete,
      };
    } else if (spentReportedCost) {
      spentReportedCost = { ...spentReportedCost, complete: false };
    } else {
      spentReportedCost = cost;
    }
  };

  if (target.provider.kind === "demo") {
    payload = normalizeArchive(buildDemoArchive(chapter.id), fallbackSummary);
    accumulated = JSON.stringify(payload);
    yield { type: "delta", text: accumulated };
  } else {
    const presets = listPresets(params.novelId);
    const preset = resolvePreset("archive-extract", presets, undefined, params.locale);
    const config = mergeContextConfig({ includeChapterBlueprint: true, includeArchives: true });
    const context = assembleContext({
      novelId: params.novelId,
      chapterId: chapter.id,
      config,
    });
    const modelId = target.model;
    const declaredMax = target.provider.models.find((item) => item.id === modelId)?.maxOutputTokens;
    let parsed: unknown = null;
    for (let attempt = 0; ; attempt += 1) {
      const system = [
        preset.systemPrompt,
        archiveLengthRules(attempt > 0),
        ARCHIVE_ANCHOR_RULES,
        KNOWLEDGE_LEDGER_RULES,
        manual ? MANUAL_ARCHIVE_RULES : "",
        "只输出 JSON，不要输出 Markdown 代码块以外的任何文字。",
      ].filter(Boolean).join("\n\n");
      const user = [
        `【已有事实】\n${context.text}`,
        manual ? manualArchiveBlock(manual) : "",
        `【本章正文】\n${archiveExcerpt(plain)}`,
      ].filter(Boolean).join("\n\n");
      const messages: AiMessage[] = [
        { role: "system", content: system },
        { role: "user", content: user },
      ];
      estimatedPrompt = estimateTokens(messages.map((item) => item.content).join("\n"));
      accumulated = "";
      reported = { prompt: 0, completion: 0 };
      try {
        for await (const chunk of streamCompletion({
          provider: target.provider,
          model: target.model,
          thinkingLevel: target.thinkingLevel === "default" ? "off" : target.thinkingLevel,
          disableThinking: true,
          messages,
          temperature: 0.2,
          maxTokens: archiveOutputBudget(declaredMax, attempt, config.maxTokens),
          signal: params.signal,
        })) {
          if (absorbUsage(chunk, reported)) continue;
          if (chunk.type === "delta") accumulated += chunk.text;
        }
      } catch (error) {
        if (!isOutputLimitError(error) || params.signal?.aborted) throw error;
        accountAttempt();
        if (attempt >= 1) {
          yield { type: "error", message: ARCHIVE_TRUNCATED_MESSAGE, code: "length" };
          return;
        }
        continue;
      }
      parsed = extractJson(accumulated);
      if (parsed !== null) break;
      accountAttempt();
      if (attempt >= 1) {
        yield {
          type: "error",
          message: "档案解析失败：模型连续两次没有返回完整 JSON。请重试或换用更稳定的模型。",
          code: "parse",
        };
        return;
      }
    }
    payload = normalizeArchive(parsed, fallbackSummary);
  }

  let newConflicts = 0;
  // 锚句校验（F3）：提取结果里的【原文：…】逐字核对正文，失败的剥掉标记并落冲突
  // 交作者裁决；校验通过则保留锚句，供档案过期后的体检复验（QUOTE_NOT_FOUND）。
  payload = validateArchiveAnchors(payload, plain);

  // 认知账本（v0.19）：先逐字校验 knowledge 的引文（找不到的只清引文、不丢命题），
  // 再拿「第 1..N-1 章」的投影核对本章 knowledgeUse——角色开天眼在这里被硬判，不经过模型。
  // 命中写成 pending 冲突，复用现有体检的 CONFLICT_PENDING 与档案面板，不新增体检 code。
  const knowledgeCheck = validateKnowledgeEvidence(payload, plain);
  payload = knowledgeCheck.payload;
  const chapterIndex = chapterOrderIndexMap(params.novelId);
  const ledgerBefore = projectKnowledgeLedger({
    archives: listArchives(params.novelId),
    chapterIndexById: chapterIndex,
    // 序号解析不到（章节不在树里）时退回「全部档案」，宁可多放几条已知，也不把全书当他未知
    beforeChapterIndex: chapterIndex.get(chapter.id) ?? Number.MAX_SAFE_INTEGER,
  });
  const boundary = checkKnowledgeBoundary(plain, payload.knowledgeUse ?? [], ledgerBefore, payload.knowledge ?? []);
  let boundaryConflicts = 0;
  if (boundary.findings.length) {
    const extra: ArchivePayload["conflicts"] = boundary.findings.slice(0, 10).map((finding) => ({
      topic: finding.kind === "unlearned"
        ? `知情权越界：${finding.name} 未获知「${finding.key}」`
        : `误信未纠正：${finding.name} 仍误信「${finding.key}」`,
      detail: `${finding.reason}\n正文原句：「${finding.quote}」\n处理建议：要么在前面补一场他真正获知这件事的戏（并同步重抽那一章档案），要么把这句改成他此刻该有的认知。`,
      status: "pending" as const,
    }));
    boundaryConflicts = extra.length;
    payload = { ...payload, conflicts: [...payload.conflicts, ...extra].slice(0, 20) };
  }

  if (manual) {
    const merged = mergeManualArchive(manual, payload);
    payload = merged.payload;
    newConflicts = merged.newConflicts + boundaryConflicts;
  } else {
    newConflicts = boundaryConflicts;
  }

  // 设定断言对账（v0.21）：作者钦定的「某主体在某属性上是什么」，和这一章档案抽出来的状态
  // 摆在一起看。只覆盖能映射的两类（角色状态 / 地点状态），不一致写成待确认冲突交作者裁决——
  // 档案状态是模型抽的，给它拦截定稿的权力等于让抽取质量决定成败。
  {
    const mismatches = checkAssertionsAgainstArchive(listSettingAssertions(params.novelId), payload);
    if (mismatches.length) {
      const extra: ArchivePayload["conflicts"] = mismatches.slice(0, 10).map((item) => ({
        topic: item.topic,
        detail: item.detail,
        status: "pending" as const,
      }));
      payload = { ...payload, conflicts: [...payload.conflicts, ...extra].slice(0, 20) };
      newConflicts += extra.length;
    }
  }

  // 物品重复获得（v0.22）：账本投影出「本章之前谁手里有什么」，再看正文有没有把
  // 已持有的东西又写成刚得到。触发词是闭集，改写与近义会漏；报出来的只是待确认，
  // 不拦定稿——作者最清楚这一句是「同一把剑」还是「另一把同名剑」。
  {
    const orderOf = chapterOrderIndexMap(params.novelId);
    const chapterIndex = orderOf.get(chapter.id) ?? null;
    const held = projectHeldItems(listItemLedger(params.novelId), orderOf, chapterIndex);
    const hits = checkItemReacquisition(plain, held, { limit: 10 });
    if (hits.length) {
      const extra: ArchivePayload["conflicts"] = hits.map((item) => ({
        topic: item.topic,
        detail: `${item.detail}（原文「${item.quote}」）`,
        status: "pending" as const,
      }));
      payload = { ...payload, conflicts: [...payload.conflicts, ...extra].slice(0, 20) };
      newConflicts += extra.length;
    }
  }

  // 状态行质量闸：占位式（在场/被牵动）与抄自角色卡全书终态的行标成 weak，
  // 留在档案里给作者看见，但不进上下文（否则 AI 会把「已故」当成第 N 章的事实）。
  const characters = listCharacters(params.novelId);
  const currentStateOf = (name: string): string | undefined => {
    const probe = name.trim();
    if (!probe) return undefined;
    const hit = characters.find((character) => character.name.trim() === probe || character.aliases.some((alias) => alias.trim() === probe));
    return hit?.currentState;
  };
  payload = { ...payload, characterStates: markStateQuality(payload.characterStates, currentStateOf).states };

  const archive = upsertArchive({
    novelId: params.novelId,
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    chapterSummary: payload.chapterSummary,
    characterStates: payload.characterStates,
    settingStates: payload.settingStates,
    ledger: payload.ledger,
    timeline: payload.timeline,
    foreshadows: payload.foreshadows,
    knowledge: payload.knowledge ?? [],
    knowledgeUse: payload.knowledgeUse ?? [],
    conflicts: payload.conflicts,
    status: "fresh",
    sourceWordCount: chapter.wordCount,
    // 保持 manual，下次重新提取仍会保护作者的校订
    generatedBy: manual ? "manual" : "ai",
    model: target.model,
  });

  const usage = settleUsage(estimatedPrompt, estimateTokens(accumulated), reported, Date.now() - startedAt);
  usage.promptTokens += spentPrompt;
  usage.completionTokens += spentCompletion;
  usage.totalTokens = usage.promptTokens + usage.completionTokens;
  usage.cachedInputTokens = (usage.cachedInputTokens ?? 0) + spentCachedInputTokens || undefined;
  usage.cacheReportedInputTokens = (usage.cacheReportedInputTokens ?? 0) + spentCacheReportedInputTokens || undefined;
  if (spentReportedCost) {
    if (usage.reportedCost && usage.reportedCost.currency === spentReportedCost.currency) {
      usage.reportedCost = {
        ...usage.reportedCost,
        amount: usage.reportedCost.amount + spentReportedCost.amount,
        complete: usage.reportedCost.complete && spentReportedCost.complete && allAttemptsReportedCost,
      };
    } else if (usage.reportedCost) {
      usage.reportedCost = { ...usage.reportedCost, complete: false };
    } else {
      usage.reportedCost = { ...spentReportedCost, complete: false };
    }
  } else if (usage.reportedCost && !allAttemptsReportedCost) {
    usage.reportedCost = { ...usage.reportedCost, complete: false };
  }
  addAiLog({
    novelId: params.novelId,
    chapterId: chapter.id,
    feature: "archive-extract",
    provider: target.provider.name,
    model: target.model,
    promptTokens: usage.promptTokens,
      cachedInputTokens:usage.cachedInputTokens,cacheReportedInputTokens:usage.cacheReportedInputTokens,
    completionTokens: usage.completionTokens,
    latencyMs: usage.latencyMs,
    status: "ok",
    responsePreview: accumulated.slice(0, 600),
  });
  recordAiTokens(usage.totalTokens);

  yield { type: "action", action: makeAction("save-archive", "写入第" + archive.orderIndex + "章档案", { archive, preservedManual: Boolean(manual), newConflicts }, true) };
  yield { type: "done", usage };
}

/* ============================== 章纲校准 ============================== */

export interface ChapterSyncParams {
  novelId: string;
  chapterId: string;
  locale?: "zh" | "en";
  signal?: AbortSignal;
}

/**
 * 按正文校准章纲：读已保存的正文，重算本章摘要、章纲目标与目标字数。
 * 正文、标题与分场计划都不动；正文不足 200 字时拒绝（依据太少只能靠猜）。
 */
export async function* runChapterSync(params: ChapterSyncParams): AsyncGenerator<AiStreamEvent> {
  const startedAt = Date.now();
  let target: ResolvedTarget | null = null;
  let accumulated = "";

  try {
    const chapter = getChapter(params.chapterId);
    if (!chapter || chapter.novelId !== params.novelId) throw new ApiError("章节不属于该作品", 400);
    const plain = htmlToText(chapter.content).trim();
    const words = countChars(plain);
    if (words < 200) throw new ApiError("正文不足 200 字，先写满再校准章纲", 400);

    target = resolveTarget("chat");
    yield { type: "meta", runId: uid("run"), feature: "chapter-sync", provider: target.provider.name, model: target.model };
    yield { type: "stage", label: "正在按正文校准章纲" };

    const preset = resolvePreset("chapter-sync", listPresets(params.novelId), undefined, params.locale);
    const blueprint = getBlueprint(chapter.id, false);
    const messages: AiMessage[] = [
      { role: "system", content: preset.systemPrompt },
      {
        role: "user",
        content: renderTemplate(preset.userTemplate || "{{chapter}}\n\n{{message}}", {
          chapter: plain.slice(0, 12000),
          message: blueprint.goal || "（暂无）",
        }),
      },
    ];
    const modelId = target.model;
    const declaredMax = target.provider.models.find((item) => item.id === modelId)?.maxOutputTokens;
    const promptTokens = estimateTokens(messages.map((item) => item.content).join("\n"));
    let reported: UsageBox = { prompt: 0, completion: 0 };
    let parsed: Record<string, unknown> | null = null;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      accumulated = "";
      reported = { prompt: 0, completion: 0 };
      for await (const chunk of streamCompletion({
        provider: target.provider,
        model: target.model,
        thinkingLevel: target.thinkingLevel === "default" ? "off" : target.thinkingLevel,
        disableThinking: true,
        messages,
        temperature: preset.temperature,
        maxTokens: Math.min(declaredMax ?? 4000, 4000),
        signal: params.signal,
      })) {
        if (absorbUsage(chunk, reported)) continue;
        if (chunk.type === "delta") accumulated += chunk.text;
      }
      const json = extractJson(accumulated);
      if (json && typeof json === "object" && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>;
        break;
      }
    }

    if (!parsed) {
      yield { type: "error", message: "章纲校准失败：模型没有返回可解析的 JSON。请重试或换用更稳定的模型。", code: "parse" };
      return;
    }

    const summary = typeof parsed.summary === "string" ? parsed.summary.trim().slice(0, 300) : "";
    const goal = typeof parsed.goal === "string" ? parsed.goal.trim().slice(0, 60) : "";
    const rawTarget = Number(parsed.targetWords);
    const targetWords = Number.isFinite(rawTarget) && rawTarget > 0 ? Math.min(20000, Math.round(rawTarget / 100) * 100) : words;

    // 结尾钩子也要按正文回写：正文跑偏之后，章纲留着旧钩子就成了「假数据」，
    // 下一次写作会照着那个已经不存在的结尾去接，越接越偏。
    const hooks: ChapterHook[] = (Array.isArray(parsed.hooks) ? parsed.hooks : [])
      .flatMap((item): ChapterHook[] => {
        if (typeof item === "string") {
          const text = item.trim();
          return text ? [{ kind: "", text: text.slice(0, 80) }] : [];
        }
        if (!item || typeof item !== "object") return [];
        const record = item as { kind?: unknown; text?: unknown };
        const text = typeof record.text === "string" ? record.text.trim() : "";
        if (!text) return [];
        const kind = typeof record.kind === "string" && (HOOK_KINDS as string[]).includes(record.kind)
          ? (record.kind as HookKind)
          : "";
        return [{ kind, text: text.slice(0, 80) }];
      })
      .slice(0, 3);

    const updated = updateChapter(chapter.id, { summary: summary || chapter.summary });
    const bpPatch: { goal?: string; targetWords?: number; hooks?: ChapterHook[] } = {};
    if (goal) bpPatch.goal = goal;
    if (targetWords > 0) bpPatch.targetWords = targetWords;
    if (hooks.length > 0) bpPatch.hooks = hooks;
    if (Object.keys(bpPatch).length > 0) saveBlueprint(chapter.id, bpPatch);

    const usage = settleUsage(promptTokens, estimateTokens(accumulated), reported, Date.now() - startedAt);
    addAiLog({
      novelId: params.novelId,
      chapterId: chapter.id,
      feature: "chapter-sync",
      provider: target.provider.name,
      model: target.model,
      promptTokens: usage.promptTokens,
      cachedInputTokens: usage.cachedInputTokens,
      cacheReportedInputTokens: usage.cacheReportedInputTokens,
      completionTokens: usage.completionTokens,
      latencyMs: usage.latencyMs,
      status: "ok",
      promptPreview: messages[1]?.content.slice(0, 600),
      responsePreview: accumulated.slice(0, 600),
    });
    recordAiTokens(usage.totalTokens);

    yield {
      type: "stage",
      label: `已按正文更新摘要${hooks.length > 0 ? "与结尾钩子" : ""}：${(updated.summary || "").slice(0, 40)}`,
    };
    yield { type: "done", usage };
  } catch (error) {
    yield { type: "error", message: errorMessage(error), code: errorCode(error) };
    addAiLog({
      novelId: params.novelId,
      chapterId: params.chapterId,
      feature: "chapter-sync",
      provider: target?.provider.name ?? "",
      model: target?.model ?? "",
      latencyMs: Date.now() - startedAt,
      status: "error",
      error: errorMessage(error),
    });
  }
}

/* ============================== 世界快照 ============================== */

export interface SnapshotRunParams {
  novelId: string;
  /** 目标落点（故事天数）；留空则取已写章节走到的那一格 */
  targetDay?: number;
  locale?: "zh" | "en";
  signal?: AbortSignal;
}

/** 把上一版快照压成提示词里的一段（与上下文里的写法保持一致，但事件不截断到 12 条）。 */
function snapshotPromptBlock(snapshot: {
  day: number;
  world: string;
  characters: { name: string; desc: string }[];
  factions: { name: string; desc: string }[];
  relations: string[];
  items: { name: string; desc: string }[];
  events: { day: number | null; title: string; desc: string }[];
}): string {
  const lines = [`【时间】第 ${snapshot.day} 天`];
  if (snapshot.world) lines.push(`【世界观】${snapshot.world}`);
  const brief = (label: string, items: { name: string; desc: string }[]) => {
    if (!items.length) return;
    lines.push(`【${label}】`);
    for (const item of items) lines.push(`- ${item.name}${item.desc ? `：${item.desc}` : ""}`);
  };
  brief("角色", snapshot.characters);
  brief("势力", snapshot.factions);
  if (snapshot.relations.length) {
    lines.push("【关系】");
    for (const relation of snapshot.relations) lines.push(`- ${relation}`);
  }
  brief("物品", snapshot.items);
  if (snapshot.events.length) {
    lines.push("【事件】");
    for (const event of snapshot.events) {
      lines.push(`- ${event.day === null ? "时间不详" : `第 ${event.day} 天`} ${event.title}${event.desc ? `：${event.desc}` : ""}`);
    }
  }
  return lines.join("\n");
}

interface NormalizedSnapshot {
  world: string;
  characters: { name: string; desc: string }[];
  factions: { name: string; desc: string }[];
  relations: string[];
  items: { name: string; desc: string }[];
  events: { day: number | null; title: string; desc: string }[];
  summary: string;
}

/** 模型返回的 JSON 收敛成可落库的形状：丢空名条目、截断超长描述、事件天数夹到 [0, point]。 */
function normalizeSnapshotPayload(parsed: Record<string, unknown>, pointDay: number): NormalizedSnapshot {
  const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  const entities = (value: unknown): { name: string; desc: string }[] => {
    if (!Array.isArray(value)) return [];
    return value
      .map((item) => {
        if (typeof item === "string") return { name: item.trim(), desc: "" };
        const row = (item ?? {}) as Record<string, unknown>;
        return { name: text(row.name).slice(0, 40), desc: text(row.desc ?? row.description).slice(0, 200) };
      })
      .filter((item) => item.name !== "");
  };
  const events = (value: unknown): { day: number | null; title: string; desc: string }[] => {
    if (!Array.isArray(value)) return [];
    return value
      .map((item) => {
        const row = (item ?? {}) as Record<string, unknown>;
        const rawDay = Number(row.day);
        const day = Number.isFinite(rawDay) ? Math.min(pointDay, Math.max(0, Math.round(rawDay))) : null;
        return { day, title: text(row.title).slice(0, 60), desc: text(row.desc).slice(0, 240) };
      })
      .filter((item) => item.title !== "")
      .sort((left, right) => (right.day === null ? -1 : right.day) - (left.day === null ? -1 : left.day));
  };
  return {
    world: text(parsed.world).slice(0, 1200),
    characters: entities(parsed.characters),
    factions: entities(parsed.factions),
    relations: Array.isArray(parsed.relations) ? parsed.relations.map(text).filter(Boolean).slice(0, 40) : [],
    items: entities(parsed.items),
    events: events(parsed.events),
    summary: text(parsed.summary).slice(0, 400),
  };
}

/**
 * 生成世界快照：从最新一份往目标落点逐格补齐。
 * - 一格之内没有已写章节 → 直接沿用上一版（source=carry），不调模型，避免凭空编设定；
 * - 有章节 → 上一版快照 + 这段章节梗概 → JSON → 落库；
 * - 章节边界自动补进事件列表（模型漏写也有事实可循）。
 */
export async function* runWorldSnapshot(params: SnapshotRunParams): AsyncGenerator<AiStreamEvent> {
  const startedAt = Date.now();
  let target: ResolvedTarget | null = null;
  const totals: AiUsage = { promptTokens: 0, completionTokens: 0, cachedInputTokens: 0, cacheReportedInputTokens: 0, totalTokens: 0, latencyMs: 0 };
  const made: number[] = [];

  try {
    const timeline = getTimeline(params.novelId);
    const unit = Math.max(1, timeline.unitDays);
    const facts = timelineFacts(params.novelId);
    if (!facts.schedule.some((entry) => entry.placed)) {
      throw new ApiError("还没有章节排到时间线上，先在时间线里排布章节", 400);
    }
    const storyEnd = facts.storyEnd;
    const latest = facts.latestSnapshotDay;
    const requested = params.targetDay === undefined ? null : Math.round(params.targetDay);
    const targetDay = requested === null
      ? Math.floor(storyEnd / unit) * unit
      : Math.min(storyEnd, Math.floor(Math.max(1, requested) / unit) * unit);
    if (targetDay < unit) throw new ApiError("故事还不到一个快照间隔，没有可生成的世界快照", 400);
    if (targetDay < latest) {
      throw new ApiError("目标时间早于最新快照：先把后面的快照清掉再重建", 400);
    }

    const first = Math.min(targetDay, latest + unit);
    const points: number[] = [];
    for (let point = first; point <= targetDay; point += unit) points.push(point);

    target = resolveTarget("chat");
    yield { type: "meta", runId: uid("run"), feature: "world-snapshot", provider: target.provider.name, model: target.model };
    yield { type: "stage", label: `准备生成 ${points.length} 份世界快照（到第 ${targetDay} 天）` };

    for (const point of points) {
      const base = snapshotAt(params.novelId, point - 1);
      const fromDay = base?.day ?? 0;
      const chapters = facts.schedule
        .filter((entry) => entry.placed && entry.endDay < point && entry.endDay >= fromDay && entry.hasMaterial)
        .sort((left, right) => left.startDay - right.startDay);

      // 这一格没有已写章节：沿用上一版，不花模型调用，也不让模型凭空补世界观。
      if (chapters.length === 0) {
        upsertSnapshot({
          novelId: params.novelId,
          day: point,
          unitDays: unit,
          world: base?.world ?? "",
          characters: base?.characters ?? [],
          factions: base?.factions ?? [],
          relations: base?.relations ?? [],
          items: base?.items ?? [],
          events: base?.events ?? [],
          summary: base ? `第 ${base.day} 天至第 ${point} 天之间没有已写章节，沿用上一版设定。` : `第 ${point} 天之前还没有已写章节。`,
          source: "carry",
        });
        made.push(point);
        yield { type: "stage", label: `第 ${point} 天没有新章节，已沿用上一版快照` };
        continue;
      }

      const digest = chapters.map((entry) => {
        const chapter = getChapter(entry.chapterId);
        if (!chapter) return "";
        const synopsis = chapter.summary.trim();
        const body = synopsis ? "" : htmlToText(chapter.content).slice(0, 2000);
        return [
          `--- 第 ${entry.index} 章 ${chapter.title}（第 ${entry.startDay} → ${entry.endDay} 天）---`,
          synopsis ? `梗概：${synopsis}` : `梗概：（无摘要，以下为正文节选）\n${body}`,
        ].join("\n");
      }).filter(Boolean).join("\n\n");

      const preset = resolvePreset("world-snapshot", listPresets(params.novelId), undefined, params.locale);
      const userContent = renderTemplate(preset.userTemplate || "{{snapshot}}\n{{chapters}}", {
        day: String(point),
        snapshot: base ? snapshotPromptBlock(base) : "（还没有上一版快照，这是第一份。）",
        chapters: digest,
      });
      const messages: AiMessage[] = [
        { role: "system", content: preset.systemPrompt },
        { role: "user", content: userContent },
      ];
      const modelId = target.model;
    const declaredMax = target.provider.models.find((item) => item.id === modelId)?.maxOutputTokens;
      const promptTokens = estimateTokens(messages.map((item) => item.content).join("\n"));
      let reported: UsageBox = { prompt: 0, completion: 0 };
      let accumulated = "";
      let parsed: Record<string, unknown> | null = null;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        accumulated = "";
        reported = { prompt: 0, completion: 0 };
        for await (const chunk of streamCompletion({
          provider: target.provider,
          model: target.model,
          thinkingLevel: target.thinkingLevel === "default" ? "off" : target.thinkingLevel,
          disableThinking: true,
          messages,
          temperature: preset.temperature,
          maxTokens: Math.min(declaredMax ?? 4000, 4000),
          signal: params.signal,
        })) {
          if (absorbUsage(chunk, reported)) continue;
          if (chunk.type === "delta") accumulated += chunk.text;
        }
        const json = extractJson(accumulated);
        if (json && typeof json === "object" && !Array.isArray(json)) {
          parsed = json as Record<string, unknown>;
          break;
        }
      }

      if (!parsed) {
        yield { type: "error", message: "世界快照生成失败：模型没有返回可解析的 JSON", code: "parse" };
        return;
      }

      const normalized = normalizeSnapshotPayload(parsed, point);
      if (normalized.world === "" && normalized.characters.length === 0 && normalized.factions.length === 0) {
        yield { type: "error", message: "世界快照生成失败：模型没有给出世界观或角色", code: "empty" };
        return;
      }
      // 章节边界是作品里的事实：模型漏写时也补进事件列表，后文才有可对的时间锚点。
      const known = new Set(normalized.events.map((event) => event.title));
      for (const entry of chapters) {
        const chapter = getChapter(entry.chapterId);
        if (!chapter) continue;
        const title = `第 ${entry.index} 章 ${chapter.title}`;
        if (known.has(title)) continue;
        normalized.events.push({ day: entry.endDay, title, desc: chapter.summary.slice(0, 120) });
        known.add(title);
      }
      normalized.events.sort((left, right) => (right.day === null ? -1 : right.day) - (left.day === null ? -1 : left.day));

      upsertSnapshot({
        novelId: params.novelId,
        day: point,
        unitDays: unit,
        ...normalized,
        source: "ai",
      });

      const usage = settleUsage(promptTokens, estimateTokens(accumulated), reported, Date.now() - startedAt);
      totals.promptTokens += usage.promptTokens;
      totals.completionTokens += usage.completionTokens;
      totals.cachedInputTokens = (totals.cachedInputTokens ?? 0) + (usage.cachedInputTokens ?? 0);
      totals.cacheReportedInputTokens = (totals.cacheReportedInputTokens ?? 0) + (usage.cacheReportedInputTokens ?? 0);
      totals.totalTokens += usage.totalTokens;
      totals.latencyMs = Math.max(totals.latencyMs, usage.latencyMs);

      addAiLog({
        novelId: params.novelId,
        feature: "world-snapshot",
        provider: target.provider.name,
        model: target.model,
        promptTokens: usage.promptTokens,
        cachedInputTokens: usage.cachedInputTokens,
        cacheReportedInputTokens: usage.cacheReportedInputTokens,
        completionTokens: usage.completionTokens,
        latencyMs: usage.latencyMs,
        status: "ok",
        promptPreview: userContent.slice(0, 600),
        responsePreview: accumulated.slice(0, 600),
      });
      recordAiTokens(usage.totalTokens);

      made.push(point);
      yield { type: "stage", label: `已生成第 ${point} 天的世界快照（${normalized.characters.length} 个角色）` };
    }

    yield { type: "done", usage: totals };
  } catch (error) {
    yield { type: "error", message: errorMessage(error), code: errorCode(error) };
    addAiLog({
      novelId: params.novelId,
      feature: "world-snapshot",
      provider: target?.provider.name ?? "",
      model: target?.model ?? "",
      latencyMs: Date.now() - startedAt,
      status: "error",
      error: errorMessage(error),
    });
  }
}

/** 离线演示：根据已存资料拼一份合理的档案，保证无 API Key 也能完整体验 */
function buildDemoArchive(chapterId: string): Record<string, unknown> {
  const chapter = getChapter(chapterId);
  const novelId = chapter?.novelId ?? "";
  const blueprint = chapter ? getBlueprint(chapter.id) : undefined;
  const characters = listCharacters(novelId).slice(0, 3);
  const world = listWorld(novelId).slice(0, 2);
  const foreshadows = listForeshadows(novelId).slice(0, 2);
  const plain = chapter ? htmlToText(chapter.content).replace(/\s+/g, " ").trim() : "";
  const summary = blueprint?.goal || plain.slice(0, 120) || "本章推进了主线冲突。";
  return {
    chapterSummary: summary,
    // 演示档案只写「本章在场，状态未抽取」：绝不能把角色卡上的 currentState 抄进来——
    // 那张卡记的是全书终态，抄进第 17 章的档案，第 20 章写作时就会把结局当现状注入。
    characterStates: characters.map((character) => ({
      name: character.name,
      state: character.currentState ? "本章在场，具体状态未抽取（演示档案）" : "本章在场（演示档案）",
      changes: "本章参与主线推进（演示档案）",
    })),
    settingStates: world.map((setting) => ({ title: setting.title, state: "本章补充了一条使用限制" })),
    ledger: [],
    timeline: [{ storyTime: "本章当夜", event: summary }],
    foreshadows: foreshadows.map((foreshadow) => ({ title: foreshadow.title, status: foreshadow.status, note: "本章有推进" })),
    conflicts: [],
  };
}

/* ============================== 涌现推演 ============================== */

export interface EmergenceRunParams {
  novelId: ID;
  /** 绑定的章节（可选）：为空表示全书级推演 */
  chapterId?: ID | null;
  /** 作者催化指令：想把推演往哪个方向引（留空表示完全放开让世界自己长） */
  catalyst: string;
  /** 本轮干预档位；缺省读设置里的 emergenceMode */
  mode?: EmergenceMode;
  /** 本轮上场的角色 id（作者勾选）：为空则按角色权重自动挑选 */
  agentIds?: string[];
  /** 从这个正典事件节点重新推演：只用该事件及之前的事实做初始条件 */
  fromEventId?: ID | null;
  /** 界面语言：决定预设体与语言指令用中文还是英文 */
  locale?: "zh" | "en";
  signal?: AbortSignal;
}

function formatAxioms(novelId: ID): string {
  const axioms = listAxioms(novelId);
  if (!axioms.length) return "（还没有登记世界公理）";
  return axioms
    .map((axiom) => {
      const precision = axiom.precision === "edge" ? "（边缘，可被打破）" : "";
      return `- 〔${AXIOM_KIND_LABEL[axiom.kind]}〕${axiom.title}${precision}：${axiom.content || "（无正文）"}`;
    })
    .join("\n");
}

function formatCanonEvents(events: ReturnType<typeof listEmergenceEvents>): string {
  if (!events.length) return "（还没有正典事件：世界还处于初始状态）";
  // 只给最近的 8 条，控制篇幅；旧的由档案与上下文承担。
  return events
    .slice(0, 8)
    .reverse()
    .map((event) => {
      const actors = event.actors.length ? `（涉及：${event.actors.join("、")}）` : "";
      const delta = event.worldDelta ? ` 世界变化：${event.worldDelta}` : "";
      return `- ${event.title}${actors}：${event.description}${delta}`;
    })
    .join("\n");
}

/** 认知档位展示顺序：确知 → 存疑 → 误信。 */
const COGNITION_ORDER: CognitionCertainty[] = ["known", "suspected", "assumed"];

/**
 * 「谁知道什么」：给推演模型的信息不对称底牌。
 * 误信（assumed）条目未必是事实——它们正是误会、错位行动与戏剧反转的燃料。
 */
function formatCognition(novelId: ID): string {
  const lines: string[] = [];
  for (const character of listCharacters(novelId)) {
    if (!character.aiVisible) continue;
    const cognition = COGNITION_ORDER
      .map((certainty) => {
        const items = character.cognition.filter((entry) => entry.certainty === certainty);
        if (!items.length) return "";
        return `${COGNITION_CERTAINTY_LABEL[certainty]}：${items.map((entry) => `${entry.topic}——${entry.content}`).join("；")}`;
      })
      .filter(Boolean)
      .join("；");
    const traits = [
      character.selfNarrative ? `自我叙事「${character.selfNarrative}」` : "",
      character.obsession ? `核心执念「${character.obsession}」` : "",
      character.hiddenDesire ? `隐性欲望「${character.hiddenDesire}」` : "",
      character.emotion && character.emotionWeight > 0 ? `临时情绪「${character.emotion}」（短周期）` : "",
      character.fear ? `恐惧「${character.fear}」` : "",
    ].filter(Boolean).join("，");
    const debts = character.debts
      .filter((debt) => debt.status !== "settled")
      .slice(0, 4)
      .map((debt) => `${debt.target}（${RELATIONSHIP_DEBT_KIND_LABEL[debt.kind]}）：${debt.content}`);
    const parts = [
      traits,
      debts.length ? `关系债——${debts.join("；")}` : "",
      cognition ? `认知——${cognition}` : "",
    ].filter(Boolean).join("；");
    if (parts) lines.push(`- ${character.name}：${parts}`);
  }
  if (!lines.length) return "（角色还没有登记认知状态：推演将只基于公开信息展开）";
  return lines.join("\n");
}

/** 单个角色的提议底牌：只给他自己知道的那一份。 */
function formatAgentCard(character: Character, roster: Character[], prior?: EmergenceProposal, chapterIndex: number | null = null): string {
  // 认知/记忆/债都有章号窗：写第 N 章的提议时，角色不该记得第 20 章才知道的事，
  // 也不该背着第 20 章才欠下的债。与 context.ts 的角色装配口径保持一致。
  const cognition = COGNITION_ORDER
    .map((certainty) => {
      const items = character.cognition.filter((entry) => entry.certainty === certainty && isChapterWindowActive(entry, chapterIndex));
      if (!items.length) return "";
      return `${COGNITION_CERTAINTY_LABEL[certainty]}：${items.map((entry) => `${entry.topic}——${entry.content}`).join("；")}`;
    })
    .filter(Boolean)
    .join("；");
  const memories = character.memories.filter((entry) => entry.weight >= 3 && isChapterWindowActive(entry, chapterIndex));
  // 关系只写这个角色自己的视角，不写对方怎么看他——那属于对方的认知。
  const relations = character.relations
    .map((relation) => {
      const target = roster.find((item) => item.id === relation.targetId || item.name === relation.targetId);
      if (!target) return "";
      const note = relation.note ? `（${relation.note}）` : "";
      return `${target.name}：${relation.relation}${note}`;
    })
    .filter(Boolean);
  const debts = character.debts
    .filter((debt) => debt.status !== "settled" && isChapterWindowActive(debt, chapterIndex))
    .slice()
    .sort((left, right) => right.weight - left.weight)
    .slice(0, 8)
    .map((debt) => `${debt.target}（${RELATIONSHIP_DEBT_KIND_LABEL[debt.kind]}·${RELATIONSHIP_DEBT_STATUS_LABEL[debt.status]}·w${debt.weight}）：${debt.content}`);
  const lines = [
    `姓名：${character.name}`,
    character.aliases.length ? `别名：${character.aliases.join("、")}` : "",
    `身份：${character.identity || "（未登记）"}`,
    `当前处境：${character.currentState || "（未登记）"}`,
    // 时空锚点：事件发生在哪儿、这个人此刻在哪儿，是「死了又出席」的第一道闸。
    character.status !== "active" ? `状态：${CHARACTER_STATUS_LABEL[character.status]}（不能凭空出现在场景里，要写到场必须写明怎么来的）` : "",
    character.location ? `当前位置：${character.location}` : "",
    character.personality ? `性格与行事逻辑：${character.personality}` : "",
    character.goals ? `当前目标（可随事件调整）：${character.goals}` : "",
    character.obsession ? `核心执念（硬约束：不能无声违背，只能为它付代价）：${character.obsession}` : "",
    character.hiddenDesire ? `隐性欲望（你不一定承认，但它推着你走）：${character.hiddenDesire}` : "",
    character.emotion && character.emotionWeight > 0
      ? `临时情绪（短周期，会随事件衰减，别把它当核心执念）：${character.emotion}（还剩 ${character.emotionWeight} 格）`
      : "",
    character.selfNarrative ? `自我叙事：${character.selfNarrative}` : "",
    character.fear ? `恐惧：${character.fear}` : "",
    character.bias ? `认知偏差：${character.bias}` : "",
    character.secrets ? `秘密（只有你知道）：${character.secrets}` : "",
    relations.length ? `你的关系：${relations.join("；")}` : "",
    debts.length ? `你的关系债：${debts.join("；")}` : "",
    prior ? `上轮你提出的行动：想${prior.intent}；打算${prior.action}${prior.driver ? `（驱动：${EMERGENCE_DRIVER_LABEL[prior.driver]}）` : ""}${prior.stance ? `；当时你觉得：${prior.stance}` : ""}` : "",
    cognition ? `你的认知：${cognition}` : "你的认知：（还没登记任何认知，你只凭公开信息判断）",
    memories.length ? `重记忆：${memories.map((entry) => `${entry.status && entry.status !== "active" ? `〔${MEMORY_STATUS_LABEL[entry.status]}〕` : ""}${entry.content}`).join("；")}` : "",
  ].filter(Boolean);
  return lines.join("\n");
}

const AGENT_ROLE_RANK: Record<string, number> = {
  protagonist: 0, antagonist: 1, supporting: 2, mentor: 3, ensemble: 4, other: 5,
};

/** 本轮让哪些角色独立提议：主角优先、其次反派与配角；最多 4 人，控制调用成本。 */
function pickAgents(characters: Character[], limit: number, chapterIndex: number | null = null): Character[] {
  return characters
    // 未登场（revealAtChapter 还没到）的角色不能提前提议——那会剧透作者自己都没写出来的事。
    .filter((character) => isAiVisibleAtChapter(character, chapterIndex))
    // 已死亡的角色不能提议、不能被事件「拉起来干活」；留在候选里只会写出吃书场景。
    .filter((character) => character.status !== "dead")
    .slice()
    .sort((a, b) => {
      if (Number(b.pinned) !== Number(a.pinned)) return Number(b.pinned) - Number(a.pinned);
      const rank = (AGENT_ROLE_RANK[a.role] ?? 5) - (AGENT_ROLE_RANK[b.role] ?? 5);
      if (rank !== 0) return rank;
      return a.createdAt.localeCompare(b.createdAt);
    })
    .slice(0, limit);
}

/** 离线演示：根据公理与角色拼一组候选推演，保证无 API Key 也能体验完整裁决流 */
function buildDemoCandidates(novelId: ID, catalyst: string): Record<string, unknown> {
  const axioms = listAxioms(novelId);
  const characters = pickAgents(listCharacters(novelId), 3);
  const gravities = axioms.filter((axiom) => axiom.kind === "gravity");
  const edges = axioms.filter((axiom) => axiom.precision === "edge");
  const nameOf = (index: number): string => characters[index]?.name ?? "主角";
  const lead = nameOf(0);
  const second = nameOf(1);
  const pull = gravities[0]?.title ?? "悬而未决的旧事";
  const edge = edges[0]?.title ?? "一条边缘规矩";
  const hint = catalyst.trim() ? `（催化：${catalyst.trim().slice(0, 30)}）` : "";
  const leadEffect = characters[0] ? [{ character: characters[0].name, state: `被「${pull}」逼到必须表态的位置` }] : [];
  return {
    candidates: [
      {
        title: `${pull}浮出水面`,
        trigger: `下一章${lead}接触与旧事有关的人或物${hint}`,
        description: `${lead}在例行事务里撞见与「${pull}」直接相关的痕迹，不得不在人前装作没有看见。`,
        causality: `因为「${pull}」一直在拉所有人 → ${lead}被迫第一次主动靠近它`,
        worldDelta: `「${pull}」从背景张力变成桌上明牌，相关人物开始站队`,
        consequences: [`${second}察觉${lead}的异常，两人之间出现信息差`, "知情人被迫提前行动"],
        actors: [lead, second],
        outlook: { short: "信息差当天成立", mid: "站队开始固化", long: "旧事被推上台面，成为下一卷的主轴" },
        salience: 4,
        effects: leadEffect,
      },
      {
        title: `${edge}被打破`,
        trigger: `${lead}在压力最大的一天没有别的选择`,
        description: `${lead}当众打破了「${edge}」，围观者还没有决定怎么反应，先记录下来的是那个被波及的人。`,
        causality: `因为「${edge}」是边缘公理、本来就可能被打破 → 打破本身成了剧情事件`,
        worldDelta: `这条规矩的约束力被公开削弱，之后的人可以用「上次也有人破例」来为自己开脱`,
        consequences: ["守规矩的人开始重新评估立场", "打破规矩的代价在下一章兑现"],
        actors: [lead],
        outlook: { short: "当场失序", mid: "规矩的约束力下滑", long: "破坏规矩成为后来者的先例" },
        salience: 5,
        effects: leadEffect,
      },
      {
        title: `${lead}与${second}互相试探`,
        trigger: `两人手里的信息各缺一半`,
        description: `${second}用一句半真半假的话试探${lead}，${lead}用登记簿上的一个数字把话接了回去。`,
        causality: "因为两人各持有对方不知道的信息 → 对话变成试探，关系从搭档转向博弈",
        worldDelta: "两人关系从信任滑向互相戒备，但没有摊牌",
        consequences: ["下一次合作会带条件", "第三方可能利用这个裂缝"],
        actors: [lead, second],
        outlook: { short: "对话变成试探", mid: "合作开始带条件", long: "裂缝被第三方利用" },
        salience: 3,
        effects: characters[1] ? [{ character: characters[1].name, cognition: {
          topic: `${lead}的底牌`, content: `${lead}知道的不止登记簿上的那些`, certainty: "suspected" as const,
        } }] : [],
      },
    ],
  };
}

function buildDemoProposals(novelId: ID): EmergenceProposal[] {
  const characters = pickAgents(listCharacters(novelId), 3);
  return characters.map((character) => ({
    character: character.name,
    intent: character.goals || "先保住自己现在的位置",
    action: `在下一章先动一步，试探「${
      listAxioms(novelId).find((axiom) => axiom.kind === "gravity")?.title ?? "那件旧事"
    }」的边界`,
    cost: "暴露一部分底牌",
    blindSpot: "以为对方还不知道自己在做什么",
  }));
}

/**
 * 涌现推演：世界公理 + 候选推演 + 作者裁决。
 *
 * 服务端只产出候选并落库（emergence_runs）；是否采纳进正典事件流（emergence_events）
 * 由作者在推演面板逐条裁决，AI 不替作者做取舍。
 *
 * 干预档位决定生成方式：谨慎 / 均衡走「逐角色独立提议 → 聚合裁决」，
 * 放开走单次推演（省掉逐角色调用的成本）。
 */
export async function* runEmergenceStream(params: EmergenceRunParams): AsyncGenerator<AiStreamEvent> {
  const startedAt = Date.now();
  const target = resolveTarget("chat");
  // meta.runId 与最终落库的 run.id 用同一个值：按 runId 关联日志 / 追踪时才不会断。
  const runId = uid("emrun");
  yield { type: "meta", runId, feature: "emergence", provider: target.provider.name, model: target.model };

  const novel = getNovel(params.novelId);
  if (!novel) throw new ApiError("作品不存在", 404);
  const chapter = params.chapterId ? getChapter(params.chapterId) : undefined;
  if (params.chapterId && (!chapter || chapter.novelId !== params.novelId)) {
    throw new ApiError("章节不存在或不属于该作品", 404);
  }

  const axioms = listAxioms(params.novelId);
  if (target.provider.kind !== "demo" && axioms.length === 0) {
    yield {
      type: "error",
      message: "还没有世界公理：请先在「推演 → 公理」里登记至少一条核心公理，推演才有约束基座。",
      code: "no-axioms",
    };
    return;
  }

  const mode: EmergenceMode = params.mode ?? getSettings().emergenceMode ?? "balanced";

  // 「从此节点重推」：只保留该事件及之前的世界状态，之后的已发生事实不参与。
  let events = listEmergenceEvents(params.novelId);
  if (params.fromEventId) {
    const node = events.find((event) => event.id === params.fromEventId);
    if (!node) throw new ApiError("起点事件不存在或不属于该作品", 404);
    events = events.filter((event) => event.id === node.id || event.createdAt < node.createdAt);
  }

  // 推演需要「初始条件」：大纲 + 档案 + 公理，不需要章纲与前文正文。
  const config = mergeContextConfig({ includeAxioms: true, includeChapterBlueprint: false, includeChapterSummaries: 0, includeSelection: false });
  const context = assembleContext({
    novelId: params.novelId,
    chapterId: chapter?.id ?? null,
    config,
  });
  // 逐角色提议时，公开事实里不能再出现其他角色的隐性层与认知。
  // 只关 includeCharacters 不够：L0 硬契约（关系债，含共同秘密/仇恨）与「翻旧账」
  // （角色的重记忆）仍会按全量角色生成，于是 A 能看到 B 的私事。publicFactsOnly
  // 把这两段也收窄到公开条目，信息不对称才真的成立。
  const publicContext = assembleContext({
    novelId: params.novelId,
    chapterId: chapter?.id ?? null,
    config: mergeContextConfig({
      ...config,
      includeCharacters: false,
      includeAxioms: false,
      includeWorldSnapshot: false,
      publicFactsOnly: true,
    }),
  });

  const characters = listCharacters(params.novelId);
  const knownNames = new Set(characters.map((character) => character.name));
  // 角色底牌按章号窗过滤：还没获知的认知/记忆、还没欠下的债都不带。
  // 绑定章节就用那一章；全书级推演（不绑章）用「全书最后一章」当参照——
  // 传 null 会让 isChapterWindowActive 一律放行，角色就带着后文的认知来提议了。
  const orderIndex = chapterOrderIndexMap(params.novelId);
  const chapterIndex = chapter?.id
    ? orderIndex.get(chapter.id) ?? null
    : (orderIndex.size ? Math.max(...orderIndex.values()) : null);
  const axiomsBlock = formatAxioms(params.novelId);
  const eventsBlock = formatCanonEvents(events);
  const cognitionBlock = formatCognition(params.novelId);
  const catalyst = params.catalyst.trim();

  // 智能体的连续性：把每个角色上一轮自己提过的行动带回底牌，让它记得自己昨天想做什么。
  // 但这份「上轮记忆」也有章号窗：写第 5 章时不能带着第 40 章那轮提议里打算做的事上场。
  // 未绑章的 run 是全书级，按最后一章处理——推第 5 章时它也属于「后文」，不进底牌。
  const lastChapterIndex = orderIndex.size ? Math.max(...orderIndex.values()) : null;
  const priorProposals = new Map<string, EmergenceProposal>();
  for (const run of listEmergenceRuns(params.novelId).slice().sort((left, right) => left.createdAt.localeCompare(right.createdAt))) {
    const runIndex = run.chapterId ? orderIndex.get(run.chapterId) ?? null : lastChapterIndex;
    if (run.chapterId && runIndex === null) continue; // 绑的章已被删，无法判定时间窗，宁可不带
    if (chapterIndex !== null && runIndex !== null && runIndex > chapterIndex) continue;
    for (const proposal of run.proposals ?? []) priorProposals.set(proposal.character, proposal);
  }

  let payload: EmergencePayload;
  let proposals: EmergenceProposal[] = [];
  let accumulated = "";
  let reported: UsageBox = { prompt: 0, completion: 0 };
  let estimatedPrompt = estimateTokens(`${axiomsBlock}\n${context.text}\n${eventsBlock}\n${cognitionBlock}\n${catalyst}`);
  // 这一轮会发多次模型调用（逐角色提议 + 反应回合 + 聚合裁决），
  // 所以每次调用的用量都要单独累计：以前只在「截断」分支累加，
  // 成功的提议/反应调用被下一次 callJson 重置掉，ai_logs 只记得最后一次聚合。
  let spentPrompt = 0;
  let spentCompletion = 0;
  let spentCachedInputTokens = 0;
  let spentCacheReportedInputTokens = 0;
  const accountAttempt = () => {
    spentPrompt += reported.prompt || estimatedPrompt;
    spentCompletion += reported.completion || estimateTokens(accumulated);
    spentCachedInputTokens += reported.cachedInputTokens ?? 0;
    spentCacheReportedInputTokens += reported.cacheReportedInputTokens ?? 0;
  };

  // 失败 / 中止路径也要结算用量、写 ai_logs：以前这三条提前 return 和作者中止
  // 都发生在 addAiLog 之前，已经烧掉的 token 在账单和统计里凭空消失。
  // finishUsage 幂等，放 try/finally 里兜住所有出口（成功、提前 return、抛异常）。
  let outcomeStatus: AiLogStatus = "ok";
  let outcomeError = "";
  let settled = false;
  const finishUsage = (): AiUsage => {
    const usage = settleUsage(estimatedPrompt, estimateTokens(accumulated), reported, Date.now() - startedAt);
    usage.promptTokens += spentPrompt;
    usage.completionTokens += spentCompletion;
    usage.totalTokens = usage.promptTokens + usage.completionTokens;
    usage.cachedInputTokens = (usage.cachedInputTokens ?? 0) + spentCachedInputTokens || undefined;
    usage.cacheReportedInputTokens = (usage.cacheReportedInputTokens ?? 0) + spentCacheReportedInputTokens || undefined;
    if (!settled) {
      settled = true;
      addAiLog({
        novelId: params.novelId,
        chapterId: chapter?.id ?? null,
        feature: "emergence",
        provider: target.provider.name,
        model: target.model,
        promptTokens: usage.promptTokens,
        cachedInputTokens: usage.cachedInputTokens,
        cacheReportedInputTokens: usage.cacheReportedInputTokens,
        completionTokens: usage.completionTokens,
        latencyMs: usage.latencyMs,
        status: outcomeStatus,
        error: outcomeError,
        responsePreview: accumulated.slice(0, 600),
      });
      recordAiTokens(usage.totalTokens);
    }
    return usage;
  };

  try {
  const declaredMax = target.provider.models.find((item) => item.id === target.model)?.maxOutputTokens;
  const callJson = async (system: string, user: string, temperature: number, budgetAttempt: number) => {
    const messages: AiMessage[] = [
      { role: "system", content: system },
      { role: "user", content: user },
    ];
    estimatedPrompt = estimateTokens(messages.map((item) => item.content).join("\n"));
    accumulated = "";
    reported = { prompt: 0, completion: 0 };
    try {
      for await (const chunk of streamCompletion({
        provider: target.provider,
        model: target.model,
        thinkingLevel: target.thinkingLevel === "default" ? "off" : target.thinkingLevel,
        disableThinking: true,
        messages,
        temperature,
        maxTokens: emergenceOutputBudget(declaredMax, budgetAttempt, config.maxTokens),
        signal: params.signal,
      })) {
        if (absorbUsage(chunk, reported)) continue;
        if (chunk.type === "delta") accumulated += chunk.text;
      }
    } catch (error) {
      if (!isOutputLimitError(error) || params.signal?.aborted) throw error;
      accountAttempt();
      return { parsed: null, truncated: true };
    }
    // 每次调用（无论成败）都要计入本轮用量，否则逐角色提议的消耗会凭空消失。
    accountAttempt();
    return { parsed: extractJson(accumulated), truncated: false };
  };

  if (target.provider.kind === "demo") {
    proposals = buildDemoProposals(params.novelId);
    payload = normalizeEmergence(buildDemoCandidates(params.novelId, catalyst), knownNames);
    accumulated = JSON.stringify(payload);
    yield { type: "delta", text: accumulated };
  } else {
    const presets = listPresets(params.novelId);
    const preset = resolvePreset("emergence", presets, undefined, params.locale);

    // 逐角色独立提议：每个角色只带自己的底牌，避免「一个全知模型替所有人想」。
    // 作者勾选的上场角色优先；没勾选时按角色权重自动挑选。
    const agentLimit = mode === "cautious" ? 4 : 3;
    /** 一次推演最多发几次角色调用：手选的人比档位默认多时，以手选为准，但不破硬上限。 */
    const MAX_AGENT_CALLS = 4;
    const requestedAgents = (params.agentIds ?? []).filter((id) => typeof id === "string" && id.trim());
    const agents = mode === "autonomous"
      ? []
      : requestedAgents.length
        // 手选也要过「未登场」过滤，并设硬上限：route 允许传 12 个，
        // 但一次推演发 12 次调用既烧钱又容易被限流。
        // 作者明确勾了 4 个人时按 4 个跑——按档位砍成 3 个会静默丢掉他没同意丢掉的人。
        ? pickAgents(
          characters.filter((character) => requestedAgents.includes(character.id) && character.aiVisible),
          Math.min(MAX_AGENT_CALLS, Math.max(agentLimit, requestedAgents.length)),
          chapterIndex,
        )
        : pickAgents(characters, agentLimit, chapterIndex);
    if (agents.length >= 1) {
      const agentUserBase = [
        `【作品】${novel.title}${novel.genre ? `（${novel.genre}）` : ""}`,
        `【世界公理】\n${axiomsBlock}`,
        `【公开事实】\n${publicContext.text}`,
        `【正典事件流】\n${eventsBlock}`,
        catalyst ? `【作者催化指令】\n${catalyst}` : "",
      ].filter(Boolean).join("\n\n");
      for (const [index, agent] of agents.entries()) {
        yield { type: "stage", label: "角色提议：{name}", detailValues: { name: agent.name }, detail: `${index + 1}/${agents.length}` };
        let result: Awaited<ReturnType<typeof callJson>>;
        try {
          result = await callJson(
            withLanguageDirective(EMERGENCE_AGENT_PROMPT, params.locale ?? "zh"),
            `${agentUserBase}\n\n【你的角色】\n${formatAgentCard(agent, characters, priorProposals.get(agent.name), chapterIndex)}`,
            0.8,
            0,
          );
        } catch (error) {
          // 单个角色的调用失败（网络/服务端）不该让整轮报废：
          // 前面已经成功的提议仍然有效，用它们继续聚合。
          params.signal?.throwIfAborted();
          yield { type: "stage", label: "已跳过 {name} 的提议", detail: errorMessage(error), detailValues: { name: agent.name } };
          continue;
        }
        if (result.truncated || result.parsed === null) {
          yield { type: "stage", label: "已跳过 {name} 的提议", detail: EMERGENCE_PROPOSAL_TRUNCATED_MESSAGE, detailValues: { name: agent.name } };
          continue;
        }
        const proposal = normalizeEmergenceProposal(result.parsed, agent.name, knownNames);
        if (proposal) proposals.push(proposal);
      }
      if (proposals.length === 0) {
        yield { type: "stage", label: "角色提议全部失败，退回单次推演" };
      }

      // 反应回合（谨慎档）：每个角色只看到别人「做了什么」，再决定按原计划 / 调整 / 加码 / 收手。
      // 只有公开动作互相可见；意图、代价、盲点始终私有。
      if (mode === "cautious" && proposals.length >= 2) {
        // 「别人已经做出的公开动作」不该包含自己那条——自己的动作在另一个段落里给。
        // 关键：必须在循环外取快照。循环里 proposals[index] 会被 applyEmergenceReaction
        // 原地改写 action，若实时读，后反应的角色会看到前一个角色「反应后」的动作，
        // 而不是大家基于同一份原始提议同时反应。
        const publicSnapshots = proposals.map((item) => ({ character: item.character, action: item.action }));
        const publicMovesFor = (self: string) => publicSnapshots
          .filter((item) => item.character !== self)
          .map((item) => `- ${item.character}：${item.action}`)
          .join("\n");
        for (const [index, proposal] of proposals.entries()) {
          const agent = agents.find((item) => item.name === proposal.character);
          if (!agent) continue;
          yield { type: "stage", label: "反应回合：{name}", detailValues: { name: agent.name }, detail: `${index + 1}/${proposals.length}` };
          let result: Awaited<ReturnType<typeof callJson>>;
          try {
            result = await callJson(
              withLanguageDirective(EMERGENCE_REACTION_PROMPT, params.locale ?? "zh"),
              [
                agentUserBase,
                `【你的角色】\n${formatAgentCard(agent, characters, priorProposals.get(agent.name), chapterIndex)}`,
                `【你刚才定下的行动】\n想${proposal.intent}；打算${proposal.action}；愿付出${proposal.cost || "未说明"}`,
                `【别人已经做出的公开动作】\n${publicMovesFor(proposal.character)}`,
                "【边界】你只看到这些动作，看不到他们的意图、代价和盲点；不要假装知道。",
              ].join("\n\n"),
              0.6,
              0,
            );
          } catch (error) {
            // 反应回合失败就保留原提议（按原计划），不影响整轮。
            params.signal?.throwIfAborted();
            yield { type: "stage", label: "已跳过 {name} 的反应", detail: errorMessage(error), detailValues: { name: agent.name } };
            continue;
          }
          if (result.truncated || result.parsed === null) {
            yield { type: "stage", label: "已跳过 {name} 的反应", detail: EMERGENCE_PROPOSAL_TRUNCATED_MESSAGE, detailValues: { name: agent.name } };
            continue;
          }
          proposals[index] = applyEmergenceReaction(proposal, result.parsed);
        }
      }
    }

    const proposalBlock = proposals.length
      ? proposals.map((proposal) => {
        const stance = proposal.stance ? `；局面判断：${proposal.stance}` : "";
        const reaction = proposal.reaction
          ? `；反应：${EMERGENCE_REACTION_LABEL[proposal.reaction]}${proposal.revision ? `（${proposal.revision}）` : ""}`
          : "";
        return `- ${proposal.character}：想${proposal.intent}；打算${proposal.action}；愿付出${proposal.cost || "未说明"}；盲点：${proposal.blindSpot || "未说明"}${stance}${reaction}`;
      }).join("\n")
      : "";
    const ruleBlock = proposals.length
      ? `${preset.systemPrompt}\n\n${EMERGENCE_AGGREGATE_RULES}`
      : preset.systemPrompt;
    // 作者在设置里改的涌现预设 userTemplate / temperature 此前是死代码：
    // user 永远是这里手拼的那一版，温度写死 0.7。现在尊重模板；
    // 模板没写 {{proposals}} 时把独立提议补在末尾（这是裁决的输入，缺了就没法碰撞）。
    const presetVars = {
      novelTitle: novel.title,
      genre: novel.genre,
      axioms: axiomsBlock,
      context: context.text,
      cognition: cognitionBlock,
      events: eventsBlock,
      catalyst,
      proposals: proposalBlock,
    };
    const baseUser = preset.userTemplate
      ? renderTemplate(preset.userTemplate, presetVars)
      : [
        `【作品】${novel.title}${novel.genre ? `（${novel.genre}）` : ""}`,
        `【世界公理】\n${axiomsBlock}`,
        `【已有事实】\n${context.text}`,
        `【各角色认知（谁知道什么）】\n${cognitionBlock}`,
        `【正典事件流】\n${eventsBlock}`,
      ].filter(Boolean).join("\n\n");
    // 模板漏了关键段落时补回去：没有公理就没有约束基座，没有正典事件就失去初始条件，
    // 没有提议就无法「让它们碰撞」——这些都是推演的定义，不该因为改模板而静默消失。
    // 只在作者真的用了自定义模板时才补段：系统默认分支的 baseUser 里已经含这些段。
    const has = (token: string) => Boolean(preset.userTemplate?.includes(token));
    const missingBlocks = preset.userTemplate ? [
      has("{{axioms}}") ? "" : `【世界公理】\n${axiomsBlock}`,
      has("{{context}}") ? "" : `【已有事实】\n${context.text}`,
      has("{{events}}") ? "" : `【正典事件流】\n${eventsBlock}`,
      has("{{proposals}}") || !proposalBlock ? "" : `【各角色独立提议（未经你调和）】\n${proposalBlock}`,
    ].filter(Boolean) : [];
    const userWithProposals = missingBlocks.length ? `${baseUser}\n\n${missingBlocks.join("\n\n")}` : baseUser;

    let parsed: unknown = null;
    for (let attempt = 0; ; attempt += 1) {
      if (attempt === 0 && proposals.length) yield { type: "stage", label: "聚合裁决：让提议互相碰撞" };
      const system = withLanguageDirective([
        ruleBlock,
        emergenceModeRules(mode),
        emergenceLengthRules(attempt > 0),
        "只输出 JSON，不要输出 Markdown 代码块以外的任何文字。",
      ].filter(Boolean).join("\n\n"), params.locale ?? "zh");
      const user = attempt === 0
        ? userWithProposals
        : `${userWithProposals}\n\n上一次输出过长或不是合法 JSON，这次精简字段、只留 2 条候选。`;
      const result = await callJson(system, user, preset.temperature, attempt);
      if (result.truncated) {
        if (attempt >= 1) {
          outcomeStatus = "error";
          outcomeError = EMERGENCE_TRUNCATED_MESSAGE;
          yield { type: "error", message: EMERGENCE_TRUNCATED_MESSAGE, code: "length" };
          return;
        }
        continue;
      }
      parsed = result.parsed;
      if (parsed !== null) break;
      if (attempt >= 1) {
        outcomeStatus = "error";
        outcomeError = "推演解析失败：模型连续两次没有返回完整 JSON。请重试或换用更稳定的模型。";
        yield {
          type: "error",
          message: outcomeError,
          code: "parse",
        };
        return;
      }
    }
    payload = normalizeEmergence(parsed, knownNames);
    if (payload.candidates.length === 0) {
      outcomeStatus = "error";
      outcomeError = "模型没有给出有效的候选推演（缺标题或事件经过）。请补充催化指令或公理内容后重试。";
      yield {
        type: "error",
        message: outcomeError,
        code: "empty",
      };
      return;
    }
  }

  const run = createEmergenceRun(params.novelId, {
    // 用 meta 里发出的同一个 id，runId 关联不断。
    id: runId,
    chapterId: chapter?.id ?? null,
    // 起点落库：采纳时靠它写 parentEventId，而不是靠会被清空的面板组件状态。
    fromEventId: params.fromEventId ?? null,
    catalyst,
    candidates: payload.candidates,
    proposals,
    mode,
    status: "open",
    provider: target.provider.name,
    model: target.model,
  });

  const usage = finishUsage();

  yield {
    type: "action",
    action: makeAction(
      "save-emergence",
      proposals.length
        ? `${proposals.length} 个角色独立提议，汇聚成 ${payload.candidates.length} 条候选`
        : `生成 ${payload.candidates.length} 条候选推演`,
      { run },
      true,
    ),
  };
  yield { type: "done", usage };
  } finally {
    // 抛异常 / 作者中止（客户端断开）时，把已烧掉的用量补记到 ai_logs。
    // 三条 error 提前 return 已设好 outcomeStatus/outcomeError，这里不能覆盖它们；
    // 只有走到这里仍是 "ok"（说明是异常或中止退出）时才补一个兜底状态。
    if (!settled) {
      if (outcomeStatus === "ok") {
        if (params.signal?.aborted) {
          outcomeStatus = "aborted";
          outcomeError = "已取消";
        } else {
          outcomeStatus = "error";
          outcomeError = "推演中断";
        }
      }
      finishUsage();
    }
  }
}
