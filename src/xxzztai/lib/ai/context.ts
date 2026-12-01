/**
 * 上下文装配器（服务端）
 *
 * 目标：把「作品大纲 / 卷纲 / 章纲 / 前文章节摘要 / 故事档案 / 角色 / 世界观 / 伏笔 / 文风」
 * 装配成一段给模型看的上下文，并满足两件事：
 * 1. 可见性：aiVisible 关闭或当前章节尚未揭示的卡不自动进入上下文；
 * 2. 预算裁剪：按 token 预算给每块打分，超预算时先丢低优先级块，再截断最长的块。
 *
 * UI 的「上下文抽屉」直接消费 ContextSectionMeta[]，做到所见即所发。
 */
import { BLUEPRINT_TENSION_LABEL, AXIOM_KIND_LABEL, AXIOM_PRECISION_LABEL, CHARACTER_STATUS_LABEL, COGNITION_CERTAINTY_LABEL, FORESHADOW_ADVANCE_LIMITS, FORESHADOW_CLEANUP_THRESHOLD, FORESHADOW_PRIORITY_LABEL, HOOK_KIND_LABEL, LOCATION_KIND_LABEL, MEMORY_STATUS_LABEL, RELATIONSHIP_DEBT_KIND_LABEL, type ArchiveClaim, type Chapter, type Character, type CognitionCertainty, type ContextConfig, type EmergenceEvent, type Foreshadow, type ID, type Location, type MemoryEntry, type MemoryKind, type WorldSetting, type WorldSnapshot } from "@/lib/types";
import {
  claimIsEstablished,
  collectHardContracts,
  countHardContractTypes,
  formatHardContractLine,
  selectHardContracts,
} from "./hard-contract";
import { isChapterWindowActive } from "./chapter-window";
import { isStateUsable } from "./state-quality";
import { formatKnowledgeLedger, projectKnowledgeLedger } from "./knowledge-ledger";
import { formatSettingAssertions } from "./setting-assertions";
import { formatHeldItemsContext, projectHeldItems } from "./item-ledger";
import type { TranslateParams } from "@/lib/i18n/core";
import type { RuntimeKey } from "@/lib/i18n/runtime-keys";
import {
  getNovel,
  getChapter,
  getVolume,
  getNovelOutline,
  getNovelTree,
  getVolumeOutline,
  getBlueprint,
  listAxioms,
  listAnchors,
  listArchives,
  listCharacters,
  listEmergenceEvents,
  listLocations,
  listSettingAssertions,
  listItemLedger,
  chapterOrderIndexMap,
  listWorld,
  listForeshadows,
  getTimeline,
  snapshotAt,
} from "@/lib/repo";
import { estimateTokens } from "@/lib/ui/cn";

/**
 * 档案条目的依据标注。只给「还没成立」的两类加尾巴：
 * 推测与计划进上下文时不能读起来像已发生的事实，否则模型会把猜测当设定写下去。
 */
function claimTag(claim?: ArchiveClaim): string {
  if (claim === "speculation") return "（推测，未证实）";
  if (claim === "plan") return "（计划，尚未发生）";
  return "";
}

export interface ChapterRef {
  chapter: Chapter;
  volumeTitle: string;
  /** 全书 1-based 序号 */
  index: number;
}

export type ContextSectionId =
  | "work-info"
  | "instruction"
  | "style"
  | "novel-outline"
  | "volume-outline"
  | "chapter-blueprint"
  | "chapter-summaries"
  | "archives"
  | "world-snapshot"
  | "knowledge-ledger"
  | "assertions"
  | "items"
  | "characters"
  | "locations"
  | "world"
  | "axioms"
  | "canon-events"
  | "hard-contracts"
  | "foreshadows"
  | "recall"
  | "selection"
  | "mentions";

export interface ContextSectionMeta {
  id: ContextSectionId;
  label: string;
  /** 英文字典键；带作者内容（如卷名）时用它加占位符，别把内容写进键里 */
  labelKey?: string;
  labelParams?: TranslateParams;
  text: string;
  tokens: number;
  included: boolean;
  truncated: boolean;
  /** 越小越先被丢弃 */
  priority: number;
}

export interface AssembledContext {
  text: string;
  sections: ContextSectionMeta[];
  tokens: number;
  budget: number;
  chapterIndex: number | null;
  dropped: ContextSectionId[];
}

export interface AssembledContextInput {
  novelId: ID;
  chapterId?: ID | null;
  config: ContextConfig;
  selection?: string;
  mentions?: { type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: ID; label: string }[];
}

export const DEFAULT_CONTEXT_BUDGET = 6000;

/** 把卷章树拍平成全书顺序的章节列表 */
export function flattenChapters(novelId: ID, includeContent = true): ChapterRef[] {
  const tree = getNovelTree(novelId, includeContent);
  if (!tree) return [];
  const result: ChapterRef[] = [];
  let index = 0;
  for (const volume of tree.volumes) {
    for (const chapter of volume.chapters) {
      index += 1;
      result.push({ chapter, volumeTitle: volume.title, index });
    }
  }
  for (const chapter of tree.looseChapters) {
    index += 1;
    result.push({ chapter, volumeTitle: "", index });
  }
  return result;
}

function preview(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function bulletList(lines: string[]): string {
  return lines.filter(Boolean).map((line) => `- ${line}`).join("\n");
}

function formatNovelOutline(novelId: ID): string {
  const outline = getNovelOutline(novelId);
  const lines: string[] = [];
  if (outline.premise) lines.push(`一句话故事：${outline.premise}`);
  if (outline.theme) lines.push(`主题：${outline.theme}`);
  if (outline.tone) lines.push(`基调：${outline.tone}`);
  if (outline.mainPlot) lines.push(`主线：${outline.mainPlot}`);
  if (outline.subplots.length) lines.push(`支线：${outline.subplots.join("；")}`);
  if (outline.characterArcs.length) {
    lines.push(`人物弧光：${outline.characterArcs.map((item) => `${item.character}→${item.arc}`).join("；")}`);
  }
  if (outline.worldRules.length) lines.push(`世界硬规则：${outline.worldRules.join("；")}`);
  if (outline.ending) lines.push(`结局构想：${outline.ending}`);
  if (outline.hooks.length) lines.push(`核心钩子：${outline.hooks.join("；")}`);
  return lines.length ? bulletList(lines) : "";
}

function formatVolumeOutline(volumeId: ID): string {
  const outline = getVolumeOutline(volumeId);
  const lines: string[] = [];
  if (outline.summary) lines.push(`本卷简介：${outline.summary}`);
  if (outline.theme) lines.push(`卷主题：${outline.theme}`);
  if (outline.arcGoal) lines.push(`本卷目标：${outline.arcGoal}`);
  if (outline.gain) lines.push(`本卷收获：${outline.gain}`);
  // 实力上限是本卷的硬刻度：不是「不许强」，而是「强到这个位置要付代价」。
  if (outline.powerCeiling) lines.push(`实力上限（越级要付代价）：${outline.powerCeiling}`);
  if (outline.mapChange) lines.push(`换地图：${outline.mapChange}`);
  if (outline.keyEvents.length) lines.push(`关键事件：${outline.keyEvents.join("；")}`);
  if (outline.foreshadowPlan.length) lines.push(`伏笔计划：${outline.foreshadowPlan.join("；")}`);
  return lines.length ? bulletList(lines) : "";
}

function formatBlueprint(chapterId: ID): string {
  const blueprint = getBlueprint(chapterId);
  // 空白章纲（只有默认值）不占上下文，也不冒充「已规划」。
  const authored = Boolean(
    blueprint.goal || blueprint.pov || blueprint.conflict || blueprint.emotionalArc ||
    blueprint.plotPoints.length || blueprint.hooks.length || blueprint.scenes.length || blueprint.notes,
  );
  if (!authored) return "";
  const lines: string[] = [];
  if (blueprint.goal) lines.push(`本章目标：${blueprint.goal}`);
  if (blueprint.pov) lines.push(`视角：${blueprint.pov}`);
  if (blueprint.conflict) lines.push(`核心冲突：${blueprint.conflict}`);
  if (blueprint.emotionalArc) lines.push(`情绪曲线：${blueprint.emotionalArc}`);
  if (blueprint.plotPoints.length) lines.push(`关键节点：${blueprint.plotPoints.join("；")}`);
  if (blueprint.hooks.length) {
    // 带类型才有用：写第 N 章时要知道「上一章已经是悬念了」，这一章别再给同型钩子。
    lines.push(`章末钩子：${blueprint.hooks.map((hook) => `${hook.kind ? `${HOOK_KIND_LABEL[hook.kind]}·` : ""}${hook.text}`).join("；")}`);
  }
  if (blueprint.scenes.length) {
    const scenes = blueprint.scenes
      .map((scene, sceneIndex) => `  场景${sceneIndex + 1}「${scene.title}」${scene.summary}${scene.emotion ? `（${scene.emotion}）` : ""}`)
      .join("\n");
    lines.push(`分场计划：\n${scenes}`);
  }
  if (blueprint.notes) lines.push(`备注：${blueprint.notes}`);
  if (blueprint.targetWords) lines.push(`目标字数：${blueprint.targetWords}`);
  lines.push(`悬念强度：${BLUEPRINT_TENSION_LABEL[blueprint.suspense]}；转折强度：${BLUEPRINT_TENSION_LABEL[blueprint.twist]}`);
  return lines.join("\n");
}

function firstSentences(text: string, count: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const sentences = flat.match(/[^。！？!?…]+[。！？!?…]?/g) ?? [flat];
  return sentences.slice(0, count).join("").slice(0, 220);
}

function relevanceScore(values: string[], relevanceText: string, pinned = false, explicit = false): number {
  const score = (explicit ? 1000 : 0) + (pinned ? 10 : 0);
  return score + values.reduce((total, value) => {
    const needle = value.trim().toLocaleLowerCase();
    return needle.length > 1 && relevanceText.includes(needle) ? total + 50 : total;
  }, 0);
}

type RecallPermission = "precise" | "recall" | "gist" | "feeling";

const RECALL_PERMISSION_LABEL: Record<RecallPermission, string> = {
  precise: "可写细节",
  recall: "细节在库，先翻再写",
  gist: "只写大意与情绪",
  feeling: "只写感觉",
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** 没有逐字引文就不能声称保真；作者登记与较长原文描述只提高可信度，不伪造 quote。 */
function recallPermission(accessibility: number, fidelity: number): RecallPermission {
  if (fidelity >= 0.7 && accessibility >= 0.55) return "precise";
  if (fidelity >= 0.7) return "recall";
  if (fidelity >= 0.3) return "gist";
  return "feeling";
}

/**
 * 记忆可及性的章距衰减（F2，纯计算不落库）：
 * accessibility = clamp01(0.10 + 0.85 * exp(-age / tau))，tau 按记忆层级取值。
 * 记忆条目本身没有章号锚点，age 由调用方从「角色最后一次在档案里露面的章」反推；
 * 反推不出锚点（age=null）时回退到旧的权重基线，不假装「刚发生」。
 */
const MEMORY_TAU: Record<MemoryKind, number> = { fact: 40, emotion: 12, relation: 12 };

function memoryScores(entry: MemoryEntry, age: number | null) {
  const familiarity = clamp01(0.12 + entry.weight * 0.16);
  const accessibility = age === null
    ? clamp01((entry.status === "active" ? 0.72 : entry.status === "unresolved" ? 0.58 : 0.42) + entry.weight * 0.03)
    : clamp01(
      0.10 + 0.85 * Math.exp(-Math.max(0, age) / MEMORY_TAU[entry.kind]) *
        (entry.status === "reinterpreted" ? 0.8 : entry.status === "unresolved" ? 0.9 : 1),
    );
  const fidelity = clamp01(0.26 + (entry.note?.trim() ? 0.18 : 0) + (entry.content.length >= 24 ? 0.1 : 0));
  return { familiarity, accessibility, fidelity };
}

/** 伏笔衰减：tau 取各优先级的推进间隔上限（high 10 / normal 15 / low 30 章）。 */
function foreshadowScores(foreshadow: Foreshadow, age: number | null) {
  const familiarity = clamp01(0.25 + (foreshadow.priority === "high" ? 0.3 : foreshadow.priority === "normal" ? 0.2 : 0.1) +
    (foreshadow.status === "advanced" ? 0.15 : 0));
  const payoffBonus = foreshadow.expectedPayoff.trim() ? 0.05 : 0;
  const accessibility = age === null
    ? clamp01((foreshadow.status === "advanced" ? 0.82 : 0.68) + payoffBonus)
    : clamp01(0.10 + 0.85 * Math.exp(-Math.max(0, age) / FORESHADOW_ADVANCE_LIMITS[foreshadow.priority]) + payoffBonus);
  const fidelity = clamp01(0.24 + (foreshadow.description.length >= 24 ? 0.16 : 0) +
    (foreshadow.notes.trim() ? 0.16 : 0) + (foreshadow.expectedPayoff.trim() ? 0.1 : 0));
  return { familiarity, accessibility, fidelity };
}

/** 正典事件与 L0 硬契约不衰减：已成立的事实不因章距变旧。参数只为签名统一。 */
function canonScores(event: EmergenceEvent, _chapterIndex: number | null) {
  const familiarity = clamp01(0.55 + (event.actors.length ? 0.1 : 0) + (event.parentEventId ? 0.1 : 0));
  const accessibility = 0.9;
  const fidelity = clamp01(0.24 + (event.source === "manual" ? 0.26 : 0) +
    (event.worldDelta.length >= 24 ? 0.16 : 0) + (event.causality.length >= 24 ? 0.14 : 0) +
    (event.consequences.length ? 0.08 : 0));
  return { familiarity, accessibility, fidelity };
}

function recallLine(candidate: {
  label: string; title: string; detail: string;
  familiarity: number; accessibility: number; fidelity: number;
}): string {
  const permission = recallPermission(candidate.accessibility, candidate.fidelity);
  const scores = `熟 ${candidate.familiarity.toFixed(1)} / 可及 ${candidate.accessibility.toFixed(1)} / 保真 ${candidate.fidelity.toFixed(1)}`;
  return `- [翻旧账] ${candidate.label}《${candidate.title}》：${preview(candidate.detail, 72)}［${scores} → ${RECALL_PERMISSION_LABEL[permission]}］`;
}

function buildRecallSection(input: {
  novelId: ID;
  chapters: ChapterRef[];
  characters: Character[];
  chapterIndex: number | null;
  relevanceText: string;
  explicitCharacterIds: Set<string>;
  /** 逐角色提议：记忆是角色的私有层，不能进别的角色的「公开事实」。 */
  publicFactsOnly?: boolean;
}): string {
  const { novelId, chapters, characters, chapterIndex, relevanceText, explicitCharacterIds, publicFactsOnly } = input;
  type Candidate = Parameters<typeof recallLine>[0] & { score: number };
  const candidates: Candidate[] = [];
  const push = (candidate: Omit<Candidate, "score">, values: string[]) => {
    const score = relevanceScore(values, relevanceText) +
      candidate.fidelity * 50 + candidate.accessibility * 30 + candidate.familiarity * 20;
    candidates.push({ ...candidate, score });
  };

  // 章距锚点（F2）：角色最后一次「在档案里露面」的章。记忆没有章号，可及性衰减
  // 只能从这张在场表反推；没有档案佐证的角色记 null（回退旧基线，见 memoryScores）。
  const chapterIndexById = new Map(chapters.map((ref) => [ref.chapter.id, ref.index]));
  const lastSeenByName = new Map<string, number>();
  if (chapterIndex !== null) {
    for (const archive of listArchives(novelId)) {
      // 过期档案不算「他露过面」的凭据：改稿后这一幕可能已经不在了。
      if (archive.status === "stale") continue;
      const index = archive.chapterId ? chapterIndexById.get(archive.chapterId) : undefined;
      if (index === undefined || index >= chapterIndex) continue;
      for (const state of archive.characterStates) {
        const name = state.name.trim();
        if (name && (lastSeenByName.get(name) ?? -1) < index) lastSeenByName.set(name, index);
      }
    }
  }
  const memoryAgeOf = (character: Character): number | null => {
    if (chapterIndex === null) return null;
    const anchors = [character.name, ...character.aliases]
      .map((name) => lastSeenByName.get(name))
      .filter((value): value is number => value !== undefined);
    if (!anchors.length) return null;
    return Math.max(0, chapterIndex - Math.max(...anchors));
  };
  const foreshadowAgeOf = (foreshadow: Foreshadow): number | null => {
    if (chapterIndex === null || !foreshadow.plantedChapterId) return null;
    const planted = chapterIndexById.get(foreshadow.plantedChapterId);
    return planted === undefined ? null : Math.max(0, chapterIndex - planted);
  };

  for (const character of publicFactsOnly ? [] : filterAiVisible(characters)
    .filter((entry) => isAiVisibleAtChapter(entry, chapterIndex) || explicitCharacterIds.has(entry.id))) {
    // 「翻旧账」也只能翻到第 N 章为止：还没发生的、已经被推翻的，都不该出现在候选里。
    for (const memory of character.memories
      .filter((entry) => entry.weight >= 3 && isChapterWindowActive(entry, chapterIndex))
      .slice(0, 3)) {
      const scores = memoryScores(memory, memoryAgeOf(character));
      push({ label: `角色记忆`, title: character.name,
        detail: `${memory.content}${memory.note ? `（注：${memory.note}）` : ""}${memory.status ? `［${MEMORY_STATUS_LABEL[memory.status]}］` : ""}`,
        ...scores }, [character.name, memory.content]);
    }
  }
  for (const foreshadow of listForeshadows(novelId)
    .filter((entry) => entry.status === "planted" || entry.status === "advanced").slice(0, 8)) {
    const scores = foreshadowScores(foreshadow, foreshadowAgeOf(foreshadow));
    push({ label: "伏笔旧账", title: foreshadow.title,
      detail: `${foreshadow.description}${foreshadow.expectedPayoff ? `，预期回收：${foreshadow.expectedPayoff}` : ""}`,
      ...scores }, [foreshadow.title, foreshadow.description]);
  }
  for (const event of listEmergenceEvents(novelId, 6)) {
    const scores = canonScores(event, chapterIndex);
    push({ label: "正典事件", title: event.title,
      detail: `${event.place ? `（${event.place}${event.storyTime ? ` · ${event.storyTime}` : ""}）` : ""}${event.description}${event.worldDelta ? ` → ${event.worldDelta}` : ""}${event.consequences.length ? `；后果：${event.consequences.join("、")}` : ""}`,
      ...scores }, [event.title, event.description, ...event.actors]);
  }

  return candidates.sort((left, right) => right.score - left.score).slice(0, 12).map(recallLine).join("\n");
}

/** 认知档位展示顺序：确知 → 存疑 → 误信。 */
const CERTAINTY_ORDER: CognitionCertainty[] = ["known", "suspected", "assumed"];

/** 角色卡的「章级视角」：当前章序号 + 该角色在上一章结束时的状态（取自最近一份含它的档案）。 */
export interface CharacterChapterView {
  chapterIndex: number | null;
  /** 本章之前最近一份含该角色的档案状态；null = 档案没覆盖他 */
  state: { text: string; chapterIndex: number } | null;
  /**
   * 这本书是否已经在用档案（i.e. 作者已经写过带档案的章）。
   * 用档案的书里，角色卡的 currentState 是「全书终态」，不能拿来顶替本章状态——
   * 示例小说里就出现过把「已故」写进第一章的情况。
   */
  novelHasArchives?: boolean;
}

function characterLine(
  character: Character,
  detail: "brief" | "standard" | "full",
  nameOf: (targetId: string) => string,
  view?: CharacterChapterView,
): string {
  const speech = character.speechProfile;
  const chapterIndex = view?.chapterIndex ?? null;
  // 有档案的书里，档案是唯一可信的本章状态来源；没有档案佐证就不给状态，避免把终态提前。
  const stateSuppressed = Boolean(view && chapterIndex !== null && view.novelHasArchives && !view.state);
  const stateText = view?.state?.text ?? (stateSuppressed ? "" : character.currentState);
  if (detail === "brief") {
    // brief 档只带口头禅：一行之内也要让对话有辨识度。
    const phrases = speech?.catchphrases?.length
      ? `（口头禅：${speech.catchphrases.slice(0, 3).join("、")}）`
      : "";
    return `- ${character.name}${character.identity ? `（${character.identity}）` : ""}：${preview(stateText || character.personality, 60)}${phrases}`;
  }
  const parts: string[] = [];
  if (character.identity) parts.push(character.identity);
  if (character.personality) parts.push(`性格：${preview(character.personality, 80)}`);
  // 状态按章对齐：优先用「上一章结束时的状态」，没有档案才回退到角色卡上的初始状态并标明。
  if (stateText) {
    parts.push(`${view?.state ? `当前（第${view.state.chapterIndex}章末）` : "当前"}：${preview(stateText, 100)}`);
  } else if (stateSuppressed) {
    // 有档案、但他在这之前的档案里没露过面：宁可说「没登记」，也不拿终态冒充本章状态。
    parts.push("当前状态：本章之前的档案里没有他的状态记录（角色卡上记的是全书终态，不要当成这一章的事实）");
  }
  // 六层结构（standard 档起）：执念 / 目标 / 隐性欲望 / 恐惧直接影响压力下的选择。
  if (character.status !== "active") parts.push(`角色状态：${CHARACTER_STATUS_LABEL[character.status]}（不要写成正在场上行动的人）`);
  if (character.location) parts.push(`当前位置：${preview(character.location, 40)}`);
  if (character.goals) parts.push(`当前目标：${preview(character.goals, 70)}`);
  if (character.obsession) parts.push(`核心执念（硬约束，违背要付代价）：${preview(character.obsession, 50)}`);
  if (character.hiddenDesire) parts.push(`隐性欲望：${preview(character.hiddenDesire, 50)}`);
  if (character.emotion && character.emotionWeight > 0) parts.push(`临时情绪（会衰减）：${preview(character.emotion, 40)}`);
  if (character.fear) parts.push(`恐惧：${preview(character.fear, 50)}`);
  // 行为红线：审校写着「红线逐条对照，越线即 P0」，这一行是它唯一的对照物。
  if (character.redLines.length) {
    parts.push(`行为红线（绝不会做，越线即人设崩坏）：${character.redLines.slice(0, 5).map((line) => preview(line, 40)).join("；")}`);
  }
  if (detail === "full") {
    if (character.appearance) parts.push(`外貌：${preview(character.appearance, 70)}`);
    if (character.speechStyle) parts.push(`说话风格：${preview(character.speechStyle, 60)}`);
    // 语言基因卡（F5）：full 档整行注入，对话要守住句式节奏、口头禅、禁说词与小动作。
    if (speech) {
      const gene = [
        speech.rhythm ? `句式节奏 ${preview(speech.rhythm, 40)}` : "",
        speech.catchphrases.length ? `口头禅 ${speech.catchphrases.slice(0, 5).join("、")}` : "",
        speech.forbidden.length ? `禁说 ${speech.forbidden.slice(0, 5).join("、")}` : "",
        speech.signatureAction ? `标志性小动作 ${preview(speech.signatureAction, 40)}` : "",
      ].filter(Boolean).join("；");
      if (gene) parts.push(`语言基因（对话要守住）：${gene}`);
    }
    if (character.secrets) parts.push(`秘密（仅作者知晓）：${preview(character.secrets, 80)}`);
    if (character.arc) parts.push(`弧光：${preview(character.arc, 80)}`);
    if (character.selfNarrative) parts.push(`自我叙事（他会为此辩护）：${preview(character.selfNarrative, 70)}`);
    if (character.bias) parts.push(`认知偏差（习惯性看错）：${preview(character.bias, 60)}`);
  }
  // 下面三层是「按谁知道什么写」的卖点，不能只在 full 档才生效：
  // 默认档是 standard，若这三层全锁在 full，作者不手动调档就等于信息差写作没开。
  // 债 / 认知 / 重记忆条数少、信息密度最高，放进 standard 的增量远小于它们防的崩坏。
  // 未结关系债：推着他行动的那几笔账。第 N 章时，untilChapter 已过的债不再算「还挂着」。
  const debts = character.debts
    .filter((debt) => debt.status !== "settled" && isChapterWindowActive(debt, chapterIndex))
    .sort((left, right) => right.weight - left.weight)
    .slice(0, 3);
  if (debts.length) {
    parts.push(`关系债（未结）：${debts.map((debt) => `${debt.target}（${RELATIONSHIP_DEBT_KIND_LABEL[debt.kind]}·w${debt.weight}）：${preview(debt.content, 40)}`).join("；")}`);
  }
  // 「谁知道什么」：按确知 / 存疑 / 误信分档。误信条目未必是事实，是误会之源。
  // 这一层必须按章过滤：他第 3 章还不知道的事，不能在第 3 章的稿子里被他说出来。
  const cognitionEntries = character.cognition.filter((entry) => isChapterWindowActive(entry, chapterIndex));
  if (cognitionEntries.length) {
    const cognition = CERTAINTY_ORDER
      .map((certainty) => {
        const items = cognitionEntries.filter((entry) => entry.certainty === certainty);
        if (!items.length) return "";
        return `${COGNITION_CERTAINTY_LABEL[certainty]}：${items.map((entry) => `${entry.fromChapter != null ? `〔第${entry.fromChapter}章获知〕` : ""}${preview(`${entry.topic}——${entry.content}`, 50)}`).join("；")}`;
      })
      .filter(Boolean)
      .join("；");
    if (cognition) parts.push(`认知（谁知道什么，写作时按此口径而非作者全知视角）：${cognition}`);
  }
  // 重记忆：权重 ≥4 的记忆摘要，是行为惯性。
  const activeMemories = character.memories.filter((entry) => isChapterWindowActive(entry, chapterIndex));
  if (activeMemories.length) {
    const heavy = [...activeMemories]
      .filter((entry) => entry.weight >= 4)
      .sort((left, right) => right.weight - left.weight)
      .slice(0, 3);
    if (heavy.length) parts.push(`重记忆（权重高的行为惯性）：${heavy.map((entry) => `${entry.status && entry.status !== "active" ? `〔${MEMORY_STATUS_LABEL[entry.status]}〕` : ""}${preview(entry.content, 40)}`).join("；")}`);
  }
  if (character.relations.length) {
    const relations = character.relations
      .map((relation) => {
        const target = nameOf(relation.targetId) || "未知对象";
        return `${target}（${relation.relation}${relation.note ? `，${relation.note}` : ""}）`;
      })
      .join("；");
    parts.push(`关系：${relations}`);
  }
  return `- ${character.name}：${parts.join("；")}`;
}

function locationLine(place: Location, detail: "brief" | "standard" | "full"): string {
  const mark = place.importance === "high" ? "（重要）" : place.importance === "low" ? "（次要）" : "";
  const kind = LOCATION_KIND_LABEL[place.kind];
  if (detail === "brief") return `- ${place.name}${mark}：${preview(place.summary || place.sensory, 60)}`;
  const parts: string[] = [];
  if (place.summary) parts.push(place.summary);
  if (place.sensory) parts.push(`感官：${preview(place.sensory, detail === "full" ? 120 : 70)}`);
  if (place.currentState) parts.push(`此刻：${preview(place.currentState, 80)}`);
  if (detail === "full") {
    if (place.layout) parts.push(`空间：${preview(place.layout, 80)}`);
    if (place.occupants) parts.push(`常驻：${preview(place.occupants, 60)}`);
    if (place.rules) parts.push(`规矩：${preview(place.rules, 80)}`);
    if (place.storyRole) parts.push(`作用：${preview(place.storyRole, 60)}`);
  }
  return `- ${place.name}〔${kind}〕${mark}：${parts.join("；")}`;
}

function worldLine(setting: WorldSetting, detail: "brief" | "standard" | "full"): string {
  const content = setting.content.replace(/\s+/g, " ").trim();
  const limit = detail === "brief" ? 60 : detail === "standard" ? 140 : 260;
  const body = content || setting.summary;
  const mark = setting.importance === "high" ? "（重要）" : setting.importance === "low" ? "（次要）" : "";
  return `- ${setting.title}${mark}：${preview(body, limit)}`;
}

/** High-importance settings survive budget trimming longer; low ones are dropped first. */
const IMPORTANCE_SCORE: Record<WorldSetting["importance"], number> = { high: 20, medium: 0, low: -20 };

/**
 * `labelKey` 只接受登记表里的键（见 `lib/i18n/runtime-keys.ts`）：
 * 它走的是 `tr(变量, 参数)` 这条路，字面量扫描看不见，靠类型 + check-i18n 双重把关。
 */
function buildSection(
  id: ContextSectionId,
  label: string,
  text: string,
  priority: number,
  labelKey?: RuntimeKey,
  labelParams?: TranslateParams,
): ContextSectionMeta {
  const tokens = estimateTokens(`【${label}】\n${text.trim()}`);
  return { id, label, ...(labelKey ? { labelKey } : {}), ...(labelParams ? { labelParams } : {}), text, tokens, included: text.trim().length > 0, truncated: false, priority };
}

function renderContextSections(sections: ContextSectionMeta[]): string {
  return sections
    .filter((section) => section.included && section.text.trim())
    .map((section) => `【${section.label}】\n${section.text.trim()}`)
    .join("\n\n");
}

function removeLeastRelevantItem(section: ContextSectionMeta): boolean {
  const removableSections: ContextSectionId[] = [
    "archives",
    "chapter-summaries",
    "characters",
    "locations",
    "world",
    "axioms",
    "canon-events",
    "foreshadows",
  ];
  if (!removableSections.includes(section.id)) return false;

  const separator = section.id === "archives" ? "\n\n" : "\n";
  const marker = "\n…（其余资料已按相关性省略）";
  const content = section.text.replace(/\n…（其余资料已按相关性省略）$/, "");
  const items = content.split(separator).filter(Boolean);
  if (items.length <= 1) return false;

  const removeIndex = section.id === "archives" || section.id === "chapter-summaries" ? 0 : items.length - 1;
  items.splice(removeIndex, 1);
  section.text = `${items.join(separator)}${marker}`;
  section.tokens = estimateTokens(`【${section.label}】\n${section.text.trim()}`);
  section.truncated = true;
  return true;
}

export function trimContextSections(
  sections: ContextSectionMeta[],
  budget: number,
): { tokens: number; dropped: ContextSectionId[] } {
  const dropped: ContextSectionId[] = [];
  const measure = () => estimateTokens(renderContextSections(sections));
  let total = measure();

  if (budget <= 0 || total <= budget) return { tokens: total, dropped };

  const droppable = sections
    .filter((section) => section.included && section.priority < 90)
    .sort((left, right) => left.priority - right.priority);
  for (const section of droppable) {
    if (total <= budget) break;
    while (total > budget && removeLeastRelevantItem(section)) total = measure();
    if (total <= budget) break;
    section.included = false;
    total = measure();
    dropped.push(section.id);
  }

  const toTrim = sections
    .filter((section) => section.included)
    .sort((left, right) => left.priority - right.priority || right.tokens - left.tokens);
  for (const section of toTrim) {
    if (total <= budget) break;
    const original = section.text;
    const marker = "\n…（已按上下文预算截断）";
    let low = 0;
    let high = Math.max(0, original.length - 1);
    let best = -1;

    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      section.text = `${original.slice(0, middle).trimEnd()}${marker}`;
      if (measure() <= budget) {
        best = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }

    if (best >= 0) {
      section.text = `${original.slice(0, best).trimEnd()}${marker}`;
      section.tokens = estimateTokens(`【${section.label}】\n${section.text.trim()}`);
      section.truncated = true;
      total = measure();
    } else {
      section.text = original;
      section.included = false;
      dropped.push(section.id);
      total = measure();
    }
  }

  return { tokens: total, dropped };
}

/** The card-level visibility toggle is applied before chapter-aware filtering. */
export function filterAiVisible<T extends { aiVisible: boolean }>(items: T[]): T[] {
  return items.filter((item) => item.aiVisible);
}

export function isAiVisibleAtChapter(
  item: { aiVisible: boolean; revealAtChapter: number | null },
  chapterIndex: number | null,
  explicitlyReferenced = false,
): boolean {
  return item.aiVisible && (
    item.revealAtChapter === null ||
    (chapterIndex !== null && item.revealAtChapter <= chapterIndex) ||
    explicitlyReferenced
  );
}

/**
 * 世界快照压成一段给模型看的状态说明：单条描述截断，事件最多 12 条。
 * 快照落后当前时间点超过一个间隔时补一句提醒，让模型知道时间跨度。
 */
function snapshotSectionText(snapshot: WorldSnapshot, gapDays: number, unitDays: number): string {
  const lines: string[] = [];
  const brief = (items: { name: string; desc: string }[]): string =>
    items.map((item) => `${item.name}${item.desc ? `：${preview(item.desc, 90)}` : ""}`).join("；");
  if (snapshot.world.trim()) lines.push(`世界观：${preview(snapshot.world, 400)}`);
  if (snapshot.characters.length) lines.push(`角色：${brief(snapshot.characters)}`);
  if (snapshot.factions.length) lines.push(`势力：${brief(snapshot.factions)}`);
  if (snapshot.relations.length) lines.push(`关系：${snapshot.relations.slice(0, 20).join("；")}`);
  if (snapshot.items.length) lines.push(`物品：${brief(snapshot.items)}`);
  if (snapshot.events.length) {
    lines.push("事件：");
    for (const event of snapshot.events.slice(0, 12)) {
      const day = event.day === null ? "时间不详" : `第 ${event.day} 天`;
      lines.push(`- ${day} ${event.title}${event.desc ? `：${preview(event.desc, 80)}` : ""}`);
    }
  }
  if (lines.length === 0) return "";
  if (gapDays > unitDays) {
    lines.push(`（快照停在第 ${snapshot.day} 天，本章开始时已过去 ${gapDays} 天，快照间隔是 ${unitDays} 天；写时间推进时要能自圆其说，或者先更新世界快照。）`);
  }
  return lines.join("\n");
}

/**
 * 组装上下文。
 * @throws Error("作品不存在")
 */
export function assembleContext(input: AssembledContextInput): AssembledContext {
  const { novelId, chapterId, config } = input;
  const novel = getNovel(novelId);
  if (!novel) throw new Error("作品不存在");

  const chapters = flattenChapters(novelId, false);
  const currentRef = chapterId ? chapters.find((ref) => ref.chapter.id === chapterId) : undefined;
  const chapterIndex = currentRef ? currentRef.index : null;
  const currentChapter = currentRef?.chapter ?? null;
  const volume = currentChapter?.volumeId ? getVolume(currentChapter.volumeId) : undefined;
  const chapterBlueprint = currentChapter && config.includeChapterBlueprint
    ? formatBlueprint(currentChapter.id)
    : "";
  const currentTail = currentChapter
    ? stripTags(getChapter(currentChapter.id)?.content ?? "").slice(-4000)
    : "";
  const relevanceParts = [
    input.selection ?? "",
    currentChapter?.title ?? "",
    currentChapter?.summary ?? "",
    chapterBlueprint,
    currentTail,
  ];

  const sections: ContextSectionMeta[] = [];

  // 1. 作者指令 / 文风
  if (config.customInstruction.trim()) {
    sections.push(buildSection("instruction", "作者补充指令", config.customInstruction.trim(), 80));
  }
  if (config.includeStyleGuide) {
    const styleLines: string[] = [];
    if (novel.pov) styleLines.push(`叙述视角：${novel.pov}`);
    if (novel.forbiddenWords.length) styleLines.push(`禁用词：${novel.forbiddenWords.join("、")}`);
    const guide = novel.styleGuide.trim();
    let styleText = styleLines.length ? bulletList(styleLines) : "";
    if (guide) {
      // 多行风格基准（段落式约定）整块注入；单行保持原来的「文风要求：」一条目。
      styleText = styleText
        ? `${styleText}\n\n写作风格基准：\n${guide}`
        : guide.includes("\n") ? guide : `文风要求：${guide}`;
    }
    if (styleText) sections.push(buildSection("style", "文风指南", styleText, 35));
  }

  // 全书序号表：档案、正典事件、角色状态都按它对齐（档案里的 order_index 只是写入时快照）。
  const chapterIndexById = new Map(chapters.map((ref) => [ref.chapter.id, ref.index]));
  // 档案只读一次，下面「故事档案 / 角色状态对齐 / L0 硬契约 / 翻旧账」都复用，避免反复扫库。
  const allArchives = listArchives(novelId);

  // 2. 三级大纲
  if (config.includeNovelOutline) {
    sections.push(buildSection("novel-outline", "作品总纲", formatNovelOutline(novelId), 50));
  }
  if (config.includeVolumeOutline && volume) {
    sections.push(buildSection("volume-outline", `卷纲（${volume.title}）`, formatVolumeOutline(volume.id), 55, "卷纲（{title}）", { title: volume.title }));
  }
  if (config.includeChapterBlueprint && currentChapter) {
    sections.push(buildSection("chapter-blueprint", "本章章纲", chapterBlueprint, 95));
  }

  // 3. 前文章节摘要
  if (config.includeChapterSummaries > 0 && chapterIndex !== null && chapterIndex > 1) {
    const previous = chapters.slice(0, chapterIndex - 1).slice(-config.includeChapterSummaries);
    const lines = previous.map((ref) => {
      const content = config.chapterSummaryMode === "tail" || !ref.chapter.summary
        ? getChapter(ref.chapter.id)?.content ?? "" : "";
      const chapterText = config.chapterSummaryMode === "tail"
        ? firstSentences(stripTags(content).slice(-320), 2)
        : ref.chapter.summary || firstSentences(stripTags(content), 3);
      return `第${ref.index}章《${ref.chapter.title}》：${chapterText || "（暂无摘要）"}`;
    });
    relevanceParts.push(...lines);
    sections.push(buildSection("chapter-summaries", "前情摘要", lines.join("\n"), 30));
  }

  // 4. 故事档案（按章抽取的事实）
  //    过滤一律按 chapterId 反解全书序号：档案里存的 order_index 只是写入时的快照，
  //    插章/移动/拆卷之后会和真实阅读序脱节（漏掉最近几章，或把本章自己的档案也塞进来）。
  if (config.includeArchives && chapterIndex !== null) {
    const earlier = allArchives
      .flatMap((archive) => {
        const index = archive.chapterId ? chapterIndexById.get(archive.chapterId) : undefined;
        return index !== undefined && index < chapterIndex ? [{ archive, index }] : [];
      })
      .sort((left, right) => left.index - right.index);
    // P0：过期档案（正文改过、还没重抽）不能当「本章事实」注入。
    // 回改第 3 章把某人写死，第 4–60 章档案全会变 stale，第 61 章仍在被告知「他活着」——
    // 这不是可能，是确定性行为。fresh 正常进事实区，stale 只进末尾「待核对」区并明示作废。
    const archives = earlier
      .filter(({ archive }) => archive.status !== "stale")
      .slice(-Math.max(1, config.archiveDepth));
    const staleArchives = earlier
      .filter(({ archive }) => archive.status === "stale")
      .slice(-3);
    const blocks = archives.map(({ archive, index }) => {
      const lines: string[] = [`【第${index}章《${archive.chapterTitle}》档案】`];
      if (archive.chapterSummary) lines.push(archive.chapterSummary);
      if (archive.characterStates.length) {
        lines.push(`角色状态：${archive.characterStates.map((item) => `${item.name}—${item.state}${item.changes ? `（${item.changes}）` : ""}${claimTag(item.claim)}`).join("；")}`);
      }
      if (archive.settingStates.length) {
        lines.push(`设定状态：${archive.settingStates.map((item) => `${item.title}—${item.state}${claimTag(item.claim)}`).join("；")}`);
      }
      if (archive.ledger.length) {
        lines.push(`总账：${archive.ledger.map((item) => `${item.name} ${item.delta}（结余 ${item.balance}）`).join("；")}`);
      }
      if (archive.timeline.length) {
        lines.push(`时间线：${archive.timeline.map((item) => `${item.storyTime} ${item.event}`).join("；")}`);
      }
      return lines.join("\n");
    });
    if (staleArchives.length) {
      // 过期档案不是事实，但也不能一声不响地消失：写前面那几章「说过什么」仍是线索，
      // 只是必须标明「正文已改，以下可能与现行正文不符」，让模型只当参考、不当依据。
      const staleBlocks = staleArchives.map(({ archive, index }) => {
        const lines: string[] = [`【第${index}章《${archive.chapterTitle}》档案 · 已过期，正文此后改过，不得当作本章事实】`];
        if (archive.chapterSummary) lines.push(archive.chapterSummary);
        if (archive.characterStates.length) {
          lines.push(`角色状态（待核对）：${archive.characterStates.map((item) => `${item.name}—${item.state}`).join("；")}`);
        }
        return lines.join("\n");
      });
      blocks.push(
        "（下列档案已过期：对应章节的正文在档案生成后被改过，内容可能与现行正文冲突。只作线索，不要据此写「他还在／他还活着／关系没变」这类结论；需要时先用检索工具核对正文。）",
        ...staleBlocks,
      );
    }
    relevanceParts.push(...blocks);
    sections.push(buildSection("archives", "故事档案", blocks.join("\n\n"), 40));

    // 4a2. 角色认知账本：把第 1..N-1 章的 knowledge 事件按章投影成「本章之前谁该知道什么 / 谁还信着错的」。
    // 档案只记事实，这一节记的是「谁知道」，两者缺一个就会写成全员开天眼。
    // 跟档案同一个开关：账本是从档案推出来的，关掉档案就没账可推。
    const ledgerText = formatKnowledgeLedger(
      projectKnowledgeLedger({ archives: allArchives, chapterIndexById, beforeChapterIndex: chapterIndex }),
      80,
    );
    if (ledgerText) sections.push(buildSection("knowledge-ledger", "角色认知账本（截至本章之前）", ledgerText, 18));

    // 4b. 世界快照：覆盖到本章时间点的网格状态（角色/势力/物品/事件）。没排时间线的章节取最新一份。
    if (config.includeWorldSnapshot && currentChapter) {
      const timeline = getTimeline(novelId);
      const startDay = currentChapter.startDay >= 0 ? currentChapter.startDay : null;
      const snapshot = snapshotAt(novelId, startDay ?? Number.MAX_SAFE_INTEGER);
      if (snapshot) {
        const gap = startDay === null ? 0 : Math.max(0, startDay - snapshot.day);
        const text = snapshotSectionText(snapshot, gap, timeline.unitDays);
        if (text) {
          relevanceParts.push(text);
          sections.push(
            buildSection("world-snapshot", `世界快照 · 第 ${snapshot.day} 天`, text, 45, "世界快照 · 第 {day} 天", { day: snapshot.day }),
          );
        }
      }
    }
  }

  // 4a3. 作者钦定设定断言：自由文本设定没法逐条比对，但作者亲手签的「某主体在某属性上是什么」
  // 可以。它跟档案不是同一种东西（不靠抽取、不按章投影），所以放在档案开关之外：
  // 关掉档案也照样注入，否则作者会以为关了档案就能随便写。优先级 60，预算不够时最后才截它。
  // 停用（retired）的断言不注入：设定确实变了，别让旧断言继续堵住写法。
  {
    const assertionText = formatSettingAssertions(listSettingAssertions(novelId), 40);
    if (assertionText) sections.push(buildSection("assertions", "作者钦定（不得与之矛盾）", assertionText, 60));
  }

  // 4a4. 物品账本：把「写到这一章之前谁手里有什么」投影出来，避免把已持有的东西又写成刚得到。
  // 只按账本记的东西算——没登记的物品等于不在账上，这里不会假装知道。
  // 没有当前章（对话、自由问答）就不投影：那时没有「写到第几章」这个锚点，硬塞全部持有会提前剧透。
  if (chapterIndex !== null) {
    const held = projectHeldItems(listItemLedger(novelId), chapterOrderIndexMap(novelId), chapterIndex);
    const itemText = formatHeldItemsContext(held, chapterOrderIndexMap(novelId), 60);
    if (itemText) sections.push(buildSection("items", "已持有物品（勿再写首次获得）", itemText, 30));
  }

  // 4c. 角色状态对齐到章节：每个角色取「本章之前」最近一份档案里的状态（即上一章结束时的样子）。
  //     角色卡上的 currentState 是全书单值（最新/初始），直接塞进第 3 章会提前剧透，所以这里用档案兜住。
  //     同一个角色可能被多份档案记到，按章倒序收成候选；占位式（在场/被牵动）与抄自终态的行跳过，
  //     让「上一份真正写了状态」的档案兜住，而不是被一条空账顶掉。
  const stateCandidates = new Map<string, { text: string; chapterIndex: number }[]>();
  if (chapterIndex !== null) {
    const earlier = allArchives
      // 过期档案里的状态不能当「上一章结束时的样子」：正文改过，那个状态可能已经不存在了。
      .filter((archive) => archive.status !== "stale")
      .flatMap((archive) => {
        const index = archive.chapterId ? chapterIndexById.get(archive.chapterId) : undefined;
        return index !== undefined && index < chapterIndex ? [{ archive, index }] : [];
      })
      .sort((left, right) => right.index - left.index);
    for (const { archive, index } of earlier) {
      for (const item of archive.characterStates) {
        if (!claimIsEstablished(item.claim)) continue;
        const name = item.name.trim();
        const text = item.state.trim();
        if (!name || !text) continue;
        const list = stateCandidates.get(name) ?? [];
        list.push({ text, chapterIndex: index });
        stateCandidates.set(name, list);
      }
    }
  }
  const chapterStateOf = (character: Character): { text: string; chapterIndex: number } | null => {
    const probes = [character.name, ...character.aliases].map((name) => name.trim()).filter(Boolean);
    for (const probe of probes) {
      for (const hit of stateCandidates.get(probe) ?? []) {
        if (!isStateUsable(hit.text, character.currentState)) continue;
        return hit;
      }
    }
    return null;
  };

  // 5. 角色 / 世界观 / 伏笔；先给当前剧情相关的资料留预算。
  const characters = listCharacters(novelId);
  const nameOf = (targetId: string): string => characters.find((character) => character.id === targetId)?.name ?? "";
  const relevanceText = relevanceParts.join("\n").toLocaleLowerCase();
  const explicitCharacterIds = new Set(input.mentions?.filter((item) => item.type === "character").map((item) => item.id) ?? []);
  const explicitWorldIds = new Set(input.mentions?.filter((item) => item.type === "world").map((item) => item.id) ?? []);
  const explicitLocationIds = new Set(input.mentions?.filter((item) => item.type === "location").map((item) => item.id) ?? []);
  if (config.includeCharacters) {
    const visible = filterAiVisible(characters)
      .filter((character) => isAiVisibleAtChapter(character, chapterIndex) || explicitCharacterIds.has(character.id))
      .map((character, index) => ({
        character,
        index,
        score: relevanceScore(
          [character.name, ...character.aliases],
          relevanceText,
          character.pinned,
          explicitCharacterIds.has(character.id),
        ),
      }))
      .sort((left, right) => right.score - left.score || left.index - right.index)
      .map(({ character }) => characterLine(character, config.characterDetail, nameOf, {
        chapterIndex,
        state: chapterStateOf(character),
        novelHasArchives: allArchives.length > 0,
      }));
    sections.push(buildSection("characters", "角色资料", visible.join("\n"), 25));
  }
  if (config.includeWorld) {
    const places = filterAiVisible(listLocations(novelId))
      .filter((place) => isAiVisibleAtChapter(place, chapterIndex) || explicitLocationIds.has(place.id))
      .map((place) => ({
        place,
        score: relevanceScore(
          [place.name, ...place.aliases, ...place.tags],
          relevanceText,
          place.pinned,
          explicitLocationIds.has(place.id),
        ) + (IMPORTANCE_SCORE[place.importance] ?? 0),
      }))
      .sort((left, right) => right.score - left.score)
      .map(({ place }) => locationLine(place, config.characterDetail));
    sections.push(buildSection("locations", "地点", places.join("\n"), 22));
  }
  if (config.includeWorld) {
    const settings = filterAiVisible(listWorld(novelId))
      .filter((setting) => isAiVisibleAtChapter(setting, chapterIndex) || explicitWorldIds.has(setting.id))
      .map((setting) => ({
        setting,
        score: relevanceScore(
          [setting.title, ...setting.tags],
          relevanceText,
          setting.pinned,
          explicitWorldIds.has(setting.id),
        ) + (IMPORTANCE_SCORE[setting.importance] ?? 0),
      }))
      .sort((left, right) => right.score - left.score || left.setting.orderIndex - right.setting.orderIndex)
      .map(({ setting }) => worldLine(setting, config.characterDetail));
    sections.push(buildSection("world", "世界观设定", settings.join("\n"), 20));
  }
  if (config.includeAxioms) {
    // 世界公理是涌现推演的约束基座：核心公理排前面且不受相关性裁剪影响太重。
    const axiomLines = listAxioms(novelId).map((axiom) => {
      const precision = axiom.precision === "edge" ? "（边缘，可被打破）" : "";
      return `- 〔${AXIOM_KIND_LABEL[axiom.kind]}〕${axiom.title}${precision}：${preview(axiom.content || axiom.title, 140)}`;
    });
    // 叙事重力锚点是作者对走向的软约束：角色可以绕路、付代价，但不能当它不存在。
    const anchorLines = listAnchors(novelId)
      .filter((anchor) => anchor.active && anchor.constraint.trim())
      .map((anchor) => `- ${anchor.title}：${preview(anchor.constraint, 120)}`);
    if (anchorLines.length) {
      axiomLines.push("", "叙事重力锚点（软约束，不是结局；可以绕路、付代价，但不能无声跳过）：", ...anchorLines);
    }
    sections.push(buildSection("axioms", "世界公理", axiomLines.join("\n"), 27));

    // 正典事件是「已经发生过、不能再改」的事实：正文写作与后续推演都以它为准。
    // 但「已发生」是相对当前章而言：排在当前章之后的事件还没发生，不应当成既成事实塞进来。
    // P0：这里不能再按「最新 N 条」取——写第 100 章时，第 5 章的死讯会被新事件挤出窗口，
    // 系统还以为一切正常。全量取（本地单用户、几百行量级），先按章过滤再取最近 10 条。
    const canonEvents = listEmergenceEvents(novelId)
      .filter((event) => {
        if (chapterIndex === null || !event.chapterId) return true;
        const index = chapterIndexById.get(event.chapterId);
        return index === undefined || index <= chapterIndex;
      })
      .slice(0, 10);
    if (canonEvents.length) {
      const lines = canonEvents.map((event) => {
        const chapter = event.chapterId ? getChapter(event.chapterId) : undefined;
        const tag = chapter ? `〔${chapter.title}〕` : "";
        const actors = event.actors.length ? `（${event.actors.join("、")}）` : "";
        const delta = event.worldDelta ? ` → ${preview(event.worldDelta, 100)}` : "";
        const when = event.place || event.storyTime ? `〔${[event.place, event.storyTime].filter(Boolean).join(" · ")}〕` : "";
        return `- ${tag}${when}${event.title}${actors}${delta}`;
      });
      sections.push(buildSection("canon-events", "正典事件（已成立的事实）", lines.join("\n"), 24));
    }
  }
  if (config.includeForeshadows) {
    const foreshadows = listForeshadows(novelId)
      .filter((foreshadow) => foreshadow.status === "planted" || foreshadow.status === "advanced")
      .map((foreshadow, index) => ({
        foreshadow,
        index,
        score: relevanceScore(
          [foreshadow.title, foreshadow.description],
          relevanceText,
        ),
      }))
      .sort((left, right) => right.score - left.score || left.index - right.index)
      .map(({ foreshadow }) => foreshadow);
    const lines = foreshadows.map((foreshadow) => {
      const payoff = foreshadow.payoffChapterId ? chapters.find((ref) => ref.chapter.id === foreshadow.payoffChapterId) : undefined;
      const expected = foreshadow.expectedPayoff
        ? `，预期回收：${foreshadow.expectedPayoff}`
        : payoff ? `（计划第${payoff.index}章回收）` : "";
      return `- ${foreshadow.title}：${foreshadow.description}${expected}［${foreshadow.status}·${FORESHADOW_PRIORITY_LABEL[foreshadow.priority]}］`;
    });
    if (foreshadows.length > FORESHADOW_CLEANUP_THRESHOLD) {
      lines.push(`（提醒：当前活跃伏笔 ${foreshadows.length} 条，已超过 ${FORESHADOW_CLEANUP_THRESHOLD} 条的清理阈值，建议优先回收或合并。）`);
    }
    sections.push(buildSection("foreshadows", "伏笔清单", lines.join("\n"), 10));
  }

  // 5b-1. L0 硬契约：已经成立、写时不能无声违背的事实。只收结构化数据
  //       （正典事件 / 未清关系债 / 主线级伏笔）；档案里命中正则的「未登记硬事实」
  //       只进体检（memory-health），不进 agent loop——是否登记成卡由作者裁决。
  //       正典事件与硬契约不衰减、不参与预算裁剪（见 brief.ts 的 HARD_SECTIONS）。
  if (config.includeAxioms || config.includeCharacters || config.includeForeshadows) {
    const allContracts = collectHardContracts({
      // 同上：硬契约不能只认最近 60 条。第 5 章的死讯掉出窗口，就等于允许第 100 章把死人写活。
      // 事件全量进池，再由 selectHardContracts 按类配额挑 12 条注入，被挤掉的会点名提示。
      events: listEmergenceEvents(novelId),
      characters,
      foreshadows: listForeshadows(novelId),
      archives: allArchives,
      chapterIndexById,
      atChapter: chapterIndex,
    });
    // publicFactsOnly：逐角色提议时，债是「谁欠谁」的私事（含共同秘密与仇恨），
    // 不能出现在别的角色的公开事实里。只留事件与伏笔这两类公开条目。
    const visibleContracts = config.publicFactsOnly
      ? allContracts.filter((item) => item.sourceType !== "debt")
      : allContracts;
    // 按类配额取（债 / 伏笔有保底），不是按收集顺序截前 12 条——否则历史事件会把旧账挤掉。
    const { kept, dropped } = selectHardContracts(visibleContracts);
    const contractLines = kept.map(formatHardContractLine);
    if (dropped.length) {
      const byType = countHardContractTypes(dropped);
      const parts: string[] = [];
      if (byType.debt) parts.push(`关系债 ${byType.debt}`);
      if (byType.foreshadow) parts.push(`主线伏笔 ${byType.foreshadow}`);
      if (byType.canon) parts.push(`正典事件 ${byType.canon}`);
      // 点名被挤掉的非事件类（债 / 伏笔），AI 才知道写前该翻谁的旧账；事件本身可全文检索。
      const named = dropped
        .filter((item) => item.sourceType !== "canon")
        .slice(0, 3)
        .map((item) => item.topic);
      contractLines.push(
        `另有 ${dropped.length} 条未列入（${parts.join("、")}）${named.length ? `：${named.join("；")}` : ""}，写前按在场人物翻旧账。`,
      );
    }
    if (contractLines.length) {
      sections.push(buildSection("hard-contracts", "L0 硬契约", contractLines.join("\n"), 24, "L0 硬契约"));
    }
  }

  // 5b-2. 翻旧账：按保真度给出写权限，避免把模糊旧事当作可逐字引用的细节。
  const recallText = buildRecallSection({ novelId, chapters, characters, chapterIndex, relevanceText, explicitCharacterIds, publicFactsOnly: config.publicFactsOnly });
  if (recallText) sections.push(buildSection("recall", "翻旧账（按写权限）", recallText, 12, "翻旧账（按写权限）"));

  // 6. 选中片段 / @ 引用（最高优先级：这是用户明确要求处理的内容）
  if (config.includeSelection && input.selection?.trim()) {
    sections.push(buildSection("selection", "选中片段", input.selection.trim(), 100));
  }
  if (input.mentions?.length) {
    const mentionLookups: MentionLookups = {
      characters: new Map(listCharacters(novelId).map((item) => [item.id, item])),
      locations: new Map(listLocations(novelId).map((item) => [item.id, item])),
      worlds: new Map(listWorld(novelId).map((item) => [item.id, item])),
      archives: new Map(allArchives.map((item) => [item.id, item])),
      foreshadows: new Map(listForeshadows(novelId).map((item) => [item.id, item])),
      chapterContents: new Map(),
    };
    const mentionLines: string[] = [];
    for (const mention of input.mentions) {
      const resolved = resolveMention(mention, chapters, mentionLookups, chapterIndex);
      if (resolved) mentionLines.push(resolved);
    }
    if (mentionLines.length) sections.push(buildSection("mentions", "引用资料", mentionLines.join("\n"), 100));
  }

  // 预算裁剪：contextBudget 是显式的上下文预算；0 = 不限制（不裁剪）。
  // 兼容旧数据：没有 contextBudget 时回退到旧的 maxTokens，再回退到内置默认 6000。
  const configured = config.contextBudget;
  const budget = configured === 0
    ? 0
    : configured && configured > 0
      ? configured
      : config.maxTokens > 0
        ? config.maxTokens
        : DEFAULT_CONTEXT_BUDGET;
  const headerLines: string[] = [`【作品】${novel.title}${novel.genre ? `（${novel.genre}）` : ""}`];
  if (novel.synopsis) headerLines.push(`【简介】${preview(novel.synopsis, 200)}`);
  // 投稿口径：写在哪里、写给谁、对标什么、多久更一次。这些决定了「这一章该给多少爽点、留多长的钩子」，
  // 不注入的话，模型只能按通用网文手感写，平台的合格线永远对不上。
  if (novel.platform) headerLines.push(`【投稿平台】${preview(novel.platform, 40)}`);
  if (novel.targetReader) headerLines.push(`【目标读者】${preview(novel.targetReader, 120)}`);
  if (novel.benchmarkBooks.length) {
    headerLines.push(`【对标作品】${novel.benchmarkBooks.slice(0, 8).map((item) => preview(item, 40)).join("、")}`);
  }
  if (novel.updateFreq) headerLines.push(`【更新节奏】${preview(novel.updateFreq, 40)}`);
  if (currentChapter) {
    headerLines.push(`【当前章节】第${chapterIndex ?? "?"}章《${currentChapter.title}》${volume ? `（${volume.title}）` : ""}`);
    if (currentChapter.summary) headerLines.push(`【本章已有摘要】${currentChapter.summary}`);
  }
  sections.unshift(buildSection("work-info", "作品信息", headerLines.join("\n"), 91));
  const { tokens, dropped } = trimContextSections(sections, budget);
  const text = renderContextSections(sections);

  return {
    text,
    sections,
    tokens,
    budget,
    chapterIndex,
    dropped,
  };
}

function stripTags(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h[1-6]|blockquote|li|div)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

type MentionLookups = {
  characters: Map<ID, ReturnType<typeof listCharacters>[number]>;
  locations: Map<ID, ReturnType<typeof listLocations>[number]>;
  worlds: Map<ID, ReturnType<typeof listWorld>[number]>;
  archives: Map<ID, ReturnType<typeof listArchives>[number]>;
  foreshadows: Map<ID, ReturnType<typeof listForeshadows>[number]>;
  chapterContents: Map<ID, string>;
};

function resolveMention(
  mention: { type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: ID; label: string },
  chapters: ChapterRef[],
  lookups: MentionLookups,
  chapterIndex: number | null,
): string {
  switch (mention.type) {
    case "character": {
      const character = lookups.characters.get(mention.id);
      if (!character || !isAiVisibleAtChapter(character, chapterIndex, true)) return "";
      return `- 角色「${character.name}」：${character.identity} ${preview(character.personality, 100)} ${character.currentState ? `当前：${preview(character.currentState, 100)}` : ""}`.trim();
    }
    case "world": {
      const setting = lookups.worlds.get(mention.id);
      if (!setting || !isAiVisibleAtChapter(setting, chapterIndex, true)) return "";
      return `- 设定「${setting.title}」：${preview(setting.content || setting.summary, 200)}`;
    }
    case "location": {
      const place = lookups.locations.get(mention.id);
      if (!place || !isAiVisibleAtChapter(place, chapterIndex, true)) return "";
      return `- 地点「${place.name}」：${preview([place.summary, place.sensory, place.currentState].filter(Boolean).join(" "), 200)}`;
    }
    case "chapter": {
      const ref = chapters.find((item) => item.chapter.id === mention.id);
      if (!ref) return "";
      if (!lookups.chapterContents.has(ref.chapter.id)) {
        lookups.chapterContents.set(ref.chapter.id, getChapter(ref.chapter.id)?.content ?? "");
      }
      return `- 第${ref.index}章《${ref.chapter.title}》：${ref.chapter.summary || preview(stripTags(lookups.chapterContents.get(ref.chapter.id) ?? ""), 200)}`;
    }
    case "archive": {
      const archive = lookups.archives.get(mention.id);
      if (!archive) return "";
      const index = archive.chapterId
        ? chapters.find((ref) => ref.chapter.id === archive.chapterId)?.index ?? archive.orderIndex
        : archive.orderIndex;
      return `- 第${index}章《${archive.chapterTitle}》档案：${preview(archive.chapterSummary, 200)}`;
    }
    case "foreshadow": {
      const foreshadow = lookups.foreshadows.get(mention.id);
      if (!foreshadow) return "";
      return `- 伏笔「${foreshadow.title}」：${foreshadow.description}［${foreshadow.status}］`;
    }
    default:
      return "";
  }
}

