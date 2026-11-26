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
import { BLUEPRINT_TENSION_LABEL, AXIOM_KIND_LABEL, AXIOM_PRECISION_LABEL, COGNITION_CERTAINTY_LABEL, FORESHADOW_CLEANUP_THRESHOLD, FORESHADOW_PRIORITY_LABEL, LOCATION_KIND_LABEL, MEMORY_STATUS_LABEL, RELATIONSHIP_DEBT_KIND_LABEL, type Chapter, type Character, type CognitionCertainty, type ContextConfig, type EmergenceEvent, type Foreshadow, type ID, type Location, type MemoryEntry, type WorldSetting, type WorldSnapshot } from "@/lib/types";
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
  listWorld,
  listForeshadows,
  getTimeline,
  snapshotAt,
} from "@/lib/repo";
import { estimateTokens } from "@/lib/ui/cn";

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
  | "characters"
  | "locations"
  | "world"
  | "axioms"
  | "canon-events"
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
  if (outline.arcGoal) lines.push(`本卷目标：${outline.arcGoal}`);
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
  if (blueprint.hooks.length) lines.push(`章末钩子：${blueprint.hooks.join("；")}`);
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

function memoryScores(entry: MemoryEntry) {
  const familiarity = clamp01(0.12 + entry.weight * 0.16);
  const accessibility = clamp01((entry.status === "active" ? 0.72 : entry.status === "unresolved" ? 0.58 : 0.42) + entry.weight * 0.03);
  const fidelity = clamp01(0.26 + (entry.note?.trim() ? 0.18 : 0) + (entry.content.length >= 24 ? 0.1 : 0));
  return { familiarity, accessibility, fidelity };
}

function foreshadowScores(foreshadow: Foreshadow) {
  const familiarity = clamp01(0.25 + (foreshadow.priority === "high" ? 0.3 : foreshadow.priority === "normal" ? 0.2 : 0.1) +
    (foreshadow.status === "advanced" ? 0.15 : 0));
  const accessibility = clamp01((foreshadow.status === "advanced" ? 0.82 : 0.68) + (foreshadow.expectedPayoff.trim() ? 0.05 : 0));
  const fidelity = clamp01(0.24 + (foreshadow.description.length >= 24 ? 0.16 : 0) +
    (foreshadow.notes.trim() ? 0.16 : 0) + (foreshadow.expectedPayoff.trim() ? 0.1 : 0));
  return { familiarity, accessibility, fidelity };
}

function canonScores(event: EmergenceEvent) {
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
  characters: Character[];
  chapterIndex: number | null;
  relevanceText: string;
  explicitCharacterIds: Set<string>;
}): string {
  const { novelId, characters, chapterIndex, relevanceText, explicitCharacterIds } = input;
  type Candidate = Parameters<typeof recallLine>[0] & { score: number };
  const candidates: Candidate[] = [];
  const push = (candidate: Omit<Candidate, "score">, values: string[]) => {
    const score = relevanceScore(values, relevanceText) +
      candidate.fidelity * 50 + candidate.accessibility * 30 + candidate.familiarity * 20;
    candidates.push({ ...candidate, score });
  };

  for (const character of filterAiVisible(characters)
    .filter((entry) => isAiVisibleAtChapter(entry, chapterIndex) || explicitCharacterIds.has(entry.id))) {
    for (const memory of character.memories.filter((entry) => entry.weight >= 3).slice(0, 3)) {
      const scores = memoryScores(memory);
      push({ label: `角色记忆`, title: character.name,
        detail: `${memory.content}${memory.note ? `（注：${memory.note}）` : ""}${memory.status ? `［${MEMORY_STATUS_LABEL[memory.status]}］` : ""}`,
        ...scores }, [character.name, memory.content]);
    }
  }
  for (const foreshadow of listForeshadows(novelId)
    .filter((entry) => entry.status === "planted" || entry.status === "advanced").slice(0, 8)) {
    const scores = foreshadowScores(foreshadow);
    push({ label: "伏笔旧账", title: foreshadow.title,
      detail: `${foreshadow.description}${foreshadow.expectedPayoff ? `，预期回收：${foreshadow.expectedPayoff}` : ""}`,
      ...scores }, [foreshadow.title, foreshadow.description]);
  }
  for (const event of listEmergenceEvents(novelId).slice(0, 6)) {
    const scores = canonScores(event);
    push({ label: "正典事件", title: event.title,
      detail: `${event.description}${event.worldDelta ? ` → ${event.worldDelta}` : ""}${event.consequences.length ? `；后果：${event.consequences.join("、")}` : ""}`,
      ...scores }, [event.title, event.description, ...event.actors]);
  }

  return candidates.sort((left, right) => right.score - left.score).slice(0, 12).map(recallLine).join("\n");
}

/** 认知档位展示顺序：确知 → 存疑 → 误信。 */
const CERTAINTY_ORDER: CognitionCertainty[] = ["known", "suspected", "assumed"];

function characterLine(
  character: Character,
  detail: "brief" | "standard" | "full",
  nameOf: (targetId: string) => string,
): string {
  if (detail === "brief") {
    return `- ${character.name}${character.identity ? `（${character.identity}）` : ""}：${preview(character.currentState || character.personality, 60)}`;
  }
  const parts: string[] = [];
  if (character.identity) parts.push(character.identity);
  if (character.personality) parts.push(`性格：${preview(character.personality, 80)}`);
  if (character.currentState) parts.push(`当前：${preview(character.currentState, 100)}`);
  // 六层结构（standard 档起）：执念 / 目标 / 隐性欲望 / 恐惧直接影响压力下的选择。
  if (character.goals) parts.push(`当前目标：${preview(character.goals, 70)}`);
  if (character.obsession) parts.push(`核心执念（硬约束，违背要付代价）：${preview(character.obsession, 50)}`);
  if (character.hiddenDesire) parts.push(`隐性欲望：${preview(character.hiddenDesire, 50)}`);
  if (character.emotion && character.emotionWeight > 0) parts.push(`临时情绪（会衰减）：${preview(character.emotion, 40)}`);
  if (character.fear) parts.push(`恐惧：${preview(character.fear, 50)}`);
  if (detail === "full") {
    if (character.appearance) parts.push(`外貌：${preview(character.appearance, 70)}`);
    if (character.speechStyle) parts.push(`说话风格：${preview(character.speechStyle, 60)}`);
    if (character.secrets) parts.push(`秘密（仅作者知晓）：${preview(character.secrets, 80)}`);
    if (character.arc) parts.push(`弧光：${preview(character.arc, 80)}`);
    if (character.selfNarrative) parts.push(`自我叙事（他会为此辩护）：${preview(character.selfNarrative, 70)}`);
    if (character.bias) parts.push(`认知偏差（习惯性看错）：${preview(character.bias, 60)}`);
    // 未结关系债：推着他行动的那几笔账。
    const debts = character.debts
      .filter((debt) => debt.status !== "settled")
      .sort((left, right) => right.weight - left.weight)
      .slice(0, 3);
    if (debts.length) {
      parts.push(`关系债（未结）：${debts.map((debt) => `${debt.target}（${RELATIONSHIP_DEBT_KIND_LABEL[debt.kind]}·w${debt.weight}）：${preview(debt.content, 40)}`).join("；")}`);
    }
    // 「谁知道什么」：按确知 / 存疑 / 误信分档。误信条目未必是事实，是误会之源。
    if (character.cognition.length) {
      const cognition = CERTAINTY_ORDER
        .map((certainty) => {
          const items = character.cognition.filter((entry) => entry.certainty === certainty);
          if (!items.length) return "";
          return `${COGNITION_CERTAINTY_LABEL[certainty]}：${items.map((entry) => preview(`${entry.topic}——${entry.content}`, 50)).join("；")}`;
        })
        .filter(Boolean)
        .join("；");
      if (cognition) parts.push(`认知（谁知道什么，写作时按此口径而非作者全知视角）：${cognition}`);
    }
    // 重记忆：权重 ≥4 的记忆摘要，是行为惯性。
    if (character.memories.length) {
      const heavy = [...character.memories]
        .filter((entry) => entry.weight >= 4)
        .sort((left, right) => right.weight - left.weight)
        .slice(0, 3);
      if (heavy.length) parts.push(`重记忆（权重高的行为惯性）：${heavy.map((entry) => `${entry.status && entry.status !== "active" ? `〔${MEMORY_STATUS_LABEL[entry.status]}〕` : ""}${preview(entry.content, 40)}`).join("；")}`);
    }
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
    const chapterIndexById = new Map(chapters.map((ref) => [ref.chapter.id, ref.index]));
    const archives = listArchives(novelId)
      .flatMap((archive) => {
        const index = archive.chapterId ? chapterIndexById.get(archive.chapterId) : undefined;
        return index !== undefined && index < chapterIndex ? [{ archive, index }] : [];
      })
      .sort((left, right) => left.index - right.index)
      .slice(-Math.max(1, config.archiveDepth));
    const blocks = archives.map(({ archive, index }) => {
      const lines: string[] = [`【第${index}章《${archive.chapterTitle}》档案】`];
      if (archive.chapterSummary) lines.push(archive.chapterSummary);
      if (archive.characterStates.length) {
        lines.push(`角色状态：${archive.characterStates.map((item) => `${item.name}—${item.state}${item.changes ? `（${item.changes}）` : ""}`).join("；")}`);
      }
      if (archive.settingStates.length) {
        lines.push(`设定状态：${archive.settingStates.map((item) => `${item.title}—${item.state}`).join("；")}`);
      }
      if (archive.ledger.length) {
        lines.push(`总账：${archive.ledger.map((item) => `${item.name} ${item.delta}（结余 ${item.balance}）`).join("；")}`);
      }
      if (archive.timeline.length) {
        lines.push(`时间线：${archive.timeline.map((item) => `${item.storyTime} ${item.event}`).join("；")}`);
      }
      return lines.join("\n");
    });
    relevanceParts.push(...blocks);
    sections.push(buildSection("archives", "故事档案", blocks.join("\n\n"), 40));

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
      .map(({ character }) => characterLine(character, config.characterDetail, nameOf));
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
    const canonEvents = listEmergenceEvents(novelId).slice(0, 10);
    if (canonEvents.length) {
      const lines = canonEvents.map((event) => {
        const chapter = event.chapterId ? getChapter(event.chapterId) : undefined;
        const tag = chapter ? `〔${chapter.title}〕` : "";
        const actors = event.actors.length ? `（${event.actors.join("、")}）` : "";
        const delta = event.worldDelta ? ` → ${preview(event.worldDelta, 100)}` : "";
        return `- ${tag}${event.title}${actors}${delta}`;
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

  // 5b. 翻旧账：按保真度给出写权限，避免把模糊旧事当作可逐字引用的细节。
  const recallText = buildRecallSection({ novelId, characters, chapterIndex, relevanceText, explicitCharacterIds });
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
      archives: new Map(listArchives(novelId).map((item) => [item.id, item])),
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

