/**
 * 涌现筛选器 v1（规则版，纯函数）
 *
 * 不做模型评分，只回答一个产品问题：事件流里哪些节点「值得展开」、
 * 哪些伏笔已经欠了太久的账、最近是不是一直在原地打转。
 * 规则可解释、可调整，作者看到的每条判断都能追溯到具体字段。
 */
import type { EmergenceEvent, Foreshadow } from "@/lib/types";

export type SiftSignalKind = "causal" | "arc" | "promise" | "stall";

export interface SiftSignal {
  kind: SiftSignalKind;
  /** 判断依据：作者点开就能核对 */
  evidence: string;
}

export interface SiftedNode {
  event: EmergenceEvent;
  score: number;
  signals: SiftSignal[];
  /** 可继续展开的方向，来自事件自己的连锁后果 */
  directions: string[];
}

export interface ForeshadowGap {
  foreshadow: Foreshadow;
  /** 埋设章在全书的序号（0 起）；未绑定章节时为 null */
  plantedIndex: number | null;
  /** 当前最新章的序号；没有章节时为 null */
  currentIndex: number | null;
  gap: number;
  limit: number;
}

export interface SiftResult {
  nodes: SiftedNode[];
  /** 所有够分的节点 id（不截断）：「只看张力节点」要用它过滤，否则第 9 名之后的事件会被吞掉。 */
  nodeIds: Set<string>;
  gaps: ForeshadowGap[];
  /** 最近连续的事件都没有改变任何角色，也没有足够后果 */
  stalled: boolean;
  latestIndex: number | null;
}

const GAP_LIMITS: Record<Foreshadow["priority"], number> = { high: 10, normal: 15, low: 30 };

/**
 * 章节 id → 全书序号（0 起）。
 *
 * 不能按 orderIndex 排序：那是「卷内序号」，多卷书里第 2 卷第 1 章的 orderIndex
 * 与第 1 卷第 1 章相同，排完会错位，伏笔欠账的「N 章」就不可信。
 * 调用方给的是已经按全书顺序铺开的数组（卷依次 + 散章），按数组顺序编号即可。
 */
function chapterIndexMap(chapters: { id: string }[]): Map<string, number> {
  const map = new Map<string, number>();
  chapters.forEach((chapter, index) => map.set(chapter.id, index));
  return map;
}

function scoreEvent(event: EmergenceEvent): { score: number; signals: SiftSignal[] } {
  const signals: SiftSignal[] = [];
  let score = 0;
  if (event.worldDelta.trim().length >= 16) {
    score += 2;
    signals.push({ kind: "causal", evidence: "世界变化写出了具体后果" });
  }
  if (event.effects.length > 0) {
    score += 2;
    signals.push({ kind: "arc", evidence: "事件回写了角色的状态 / 认知 / 记忆" });
  }
  if (event.actors.length >= 2) {
    score += 1;
    signals.push({ kind: "causal", evidence: "多个角色被卷入" });
  }
  if (event.consequences.length >= 2) {
    score += 1;
    signals.push({ kind: "causal", evidence: "留下两条以上待兑现的后果" });
  }
  if (event.effects.some((effect) => effect.cognition?.certainty === "known")) {
    score += 1;
    signals.push({ kind: "arc", evidence: "有角色的误信 / 存疑被确认或戳破" });
  }
  if (event.effects.some((effect) => effect.goal)) {
    score += 1;
    signals.push({ kind: "arc", evidence: "有角色的当前目标被事件改写" });
  }
  const debts = event.effects.filter((effect) => effect.debt);
  if (debts.length > 0) {
    const heavy = debts.some((effect) => (effect.debt?.weight ?? 1) >= 4);
    score += heavy ? 2 : 1;
    signals.push({ kind: "promise", evidence: heavy ? "重债被兑现或被加码" : "关系债被触碰" });
  }
  if (event.parentEventId) {
    signals.push({ kind: "causal", evidence: "接在一条正典事件之后，因果链可追溯" });
  }
  return { score, signals };
}

function directionsOf(event: EmergenceEvent): string[] {
  const fromConsequences = event.consequences.filter((line) => line.trim() !== "").slice(0, 3);
  if (fromConsequences.length) return fromConsequences;
  if (event.worldDelta.trim()) return [event.worldDelta.trim()];
  return [];
}

export function siftEmergence(
  events: EmergenceEvent[],
  foreshadows: Foreshadow[],
  chapters: { id: string; orderIndex: number }[],
): SiftResult {
  const indexOf = chapterIndexMap(chapters);
  const latestIndex = chapters.length
    ? chapters.reduce((max, chapter) => Math.max(max, indexOf.get(chapter.id) ?? 0), 0)
    : null;

  const scored = events
    .map((event) => {
      const result = scoreEvent(event);
      return { event, score: result.score, signals: result.signals, directions: directionsOf(event) };
    })
    .filter((node) => node.score >= 3);
  // nodeIds 不截断：筛选视图据此保留所有够分事件；nodes 只截前 8 条用于「节点」视图排序展示。
  const nodeIds = new Set(scored.map((node) => node.event.id));
  const nodes: SiftedNode[] = scored
    .sort((left, right) => right.score - left.score || right.event.createdAt.localeCompare(left.event.createdAt))
    .slice(0, 8);

  const gaps: ForeshadowGap[] = [];
  for (const foreshadow of foreshadows) {
    if (foreshadow.status !== "planted" && foreshadow.status !== "advanced") continue;
    const plantedIndex = foreshadow.plantedChapterId ? indexOf.get(foreshadow.plantedChapterId) ?? null : null;
    if (plantedIndex === null || latestIndex === null) continue;
    const gap = latestIndex - plantedIndex;
    const limit = GAP_LIMITS[foreshadow.priority];
    if (gap >= limit) gaps.push({ foreshadow, plantedIndex, currentIndex: latestIndex, gap, limit });
  }
  gaps.sort((left, right) => (right.gap - right.limit) - (left.gap - left.limit));

  const recent = events.slice(0, 3);
  const stalled =
    recent.length === 3 &&
    recent.every(
      (event) =>
        event.effects.length === 0 &&
        event.consequences.length <= 1 &&
        event.worldDelta.trim().length < 12,
    );

  return { nodes, nodeIds, gaps, stalled, latestIndex };
}
