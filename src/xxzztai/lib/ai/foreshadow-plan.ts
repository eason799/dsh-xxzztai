/**
 * 伏笔—章纲绑定与回收候选（P1-3）
 *
 * 纯规则、不调模型：
 * - 章纲绑定只存原文快照（目标 / 情节节点 / 分场 / 章末钩子），章纲改字后失配就提示重绑；
 * - 回收候选按「预期回收章 + 卷末/书末 + 章纲语义重合 + 悬念/转折强度 + 埋设后章距」打分，
 *   只给三个候选和理由，采不采纳由作者决定。
 */
import type { Chapter, ChapterBlueprint, Foreshadow } from "@/lib/types";

/** 只用到章节的排序与归属字段，列表接口可以省掉正文。 */
export type RecallChapter = Pick<Chapter, "id" | "title" | "orderIndex" | "volumeId">;

/** 章纲里可绑定的节拍类型 */
export type BeatKind = "goal" | "plot" | "scene" | "hook" | "conflict" | "arc";

export interface BeatOption {
  kind: BeatKind;
  /** 存进伏笔的原文快照 */
  value: string;
  /** 类型标签，界面自己翻译 */
  kindLabel: string;
  /** 同一类型内的序号（分场用） */
  index: number;
}

export const BEAT_KIND_LABEL: Record<BeatKind, string> = {
  goal: "章目标",
  plot: "情节节点",
  scene: "分场",
  hook: "章末钩子",
  conflict: "核心冲突",
  arc: "情绪曲线",
};

/** 章纲里所有可绑定节拍；空章纲只返回空列表。 */
export function beatOptions(blueprint: ChapterBlueprint | null | undefined): BeatOption[] {
  if (!blueprint) return [];
  const options: BeatOption[] = [];
  const push = (kind: BeatKind, value: string, index = 0) => {
    const text = (value ?? "").replace(/\s+/g, " ").trim();
    if (!text) return;
    // 同文只留第一条，避免作者在两个下拉里选到同一句却分不清来源
    if (options.some((item) => item.value === text)) return;
    options.push({ kind, value: text, kindLabel: BEAT_KIND_LABEL[kind], index });
  };
  push("goal", blueprint.goal);
  push("conflict", blueprint.conflict);
  push("arc", blueprint.emotionalArc);
  blueprint.plotPoints.forEach((point, index) => push("plot", point, index));
  blueprint.scenes.forEach((scene, index) =>
    push("scene", [scene.title, scene.summary, scene.purpose].filter(Boolean).join("｜"), index),
  );
  blueprint.hooks.forEach((hook, index) => push("hook", hook.text, index));
  return options;
}

export type RecallReasonCode = "expected" | "volumeEnd" | "bookEnd" | "semantic" | "tension" | "distance";

export interface RecallCandidate {
  chapterId: string;
  chapterNo: number;
  chapterTitle: string;
  score: number;
  reasons: { code: RecallReasonCode; params?: Record<string, string | number> }[];
}

export interface RecallInput {
  foreshadow: Foreshadow;
  chapters: RecallChapter[];
  blueprints: ChapterBlueprint[];
  /** 全书阅读序（1 起）：库里 order_index 是卷内序号，跨卷必须用这张表 */
  chapterNoById?: Map<string, number>;
  /** 最多返回几个候选，默认 3 */
  limit?: number;
}

/** 从「第 42 章 / 第一卷末」这类排期里尽量解析章号；解析不到返回 null。 */
export function parseExpectedChapter(expected: string): number | null {
  const match = expected.match(/第\s*(\d{1,4})\s*章/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** 中日文取 2 字词片，英文按单词；用来算伏笔描述与章纲的语义重合。 */
function keywords(text: string): string[] {
  const clean = (text ?? "").replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, " ");
  const words = clean.split(/\s+/).filter((word) => word.length >= 2);
  const grams: string[] = [];
  for (const word of words) {
    if (/^[A-Za-z0-9]+$/.test(word)) {
      if (word.length >= 3) grams.push(word.toLowerCase());
      continue;
    }
    for (let index = 0; index + 2 <= word.length; index += 1) grams.push(word.slice(index, index + 2));
  }
  return [...new Set(grams)];
}

function overlapScore(foreshadow: Foreshadow, blueprint: ChapterBlueprint): number {
  const source = keywords(`${foreshadow.title} ${foreshadow.description} ${foreshadow.expectedPayoff}`);
  if (!source.length) return 0;
  const target = keywords(
    [
      blueprint.goal,
      blueprint.conflict,
      blueprint.emotionalArc,
      ...blueprint.plotPoints,
      ...blueprint.hooks.map((hook) => hook.text),
      ...blueprint.scenes.map((scene) => `${scene.title} ${scene.summary} ${scene.purpose}`),
    ].join(" "),
  );
  const targetSet = new Set(target);
  const hits = source.filter((gram) => targetSet.has(gram));
  return hits.length;
}

export function recallCandidates(input: RecallInput): RecallCandidate[] {
  const { foreshadow, chapters, blueprints } = input;
  const limit = Math.max(1, Math.min(5, input.limit ?? 3));
  const ordered = chapters.slice().sort((left, right) => {
    if (input.chapterNoById) {
      return (input.chapterNoById.get(left.id) ?? 0) - (input.chapterNoById.get(right.id) ?? 0);
    }
    return left.orderIndex - right.orderIndex;
  });
  const noOf = (chapter: RecallChapter, fallback: number) =>
    input.chapterNoById?.get(chapter.id) ?? fallback;
  const chapterNo = new Map(ordered.map((chapter, index) => [chapter.id, noOf(chapter, index + 1)]));
  const blueprintOf = new Map(blueprints.map((blueprint) => [blueprint.chapterId, blueprint]));
  const plantedNo = foreshadow.plantedChapterId ? chapterNo.get(foreshadow.plantedChapterId) ?? null : null;
  const expectedNo = parseExpectedChapter(foreshadow.expectedPayoff);
  const lastInVolume = new Map<string, number>();
  for (const chapter of ordered) {
    if (!chapter.volumeId) continue;
    lastInVolume.set(chapter.volumeId, Math.max(lastInVolume.get(chapter.volumeId) ?? 0, chapterNo.get(chapter.id) ?? 0));
  }

  const candidates: RecallCandidate[] = [];
  for (const chapter of ordered) {
    const no = chapterNo.get(chapter.id) ?? chapter.orderIndex + 1;
    // 不能回收在埋设章之前，也不能回收在埋设章同一章（同一章里埋完立刻收，通常不算回收）
    if (plantedNo !== null && no <= plantedNo) continue;
    const blueprint = blueprintOf.get(chapter.id) ?? null;
    let score = 0;
    const reasons: RecallCandidate["reasons"] = [];

    if (expectedNo !== null && no === expectedNo) {
      score += 100;
      reasons.push({ code: "expected", params: { n: expectedNo } });
    } else if (expectedNo !== null) {
      // 越接近预期回收章越优先，但不要盖过明确的章号命中
      score += Math.max(0, 24 - Math.abs(no - expectedNo));
    }

    const isVolumeEnd = chapter.volumeId ? lastInVolume.get(chapter.volumeId) === no : false;
    const isBookEnd = no === ordered.length;
    if (isBookEnd) {
      score += 34;
      reasons.push({ code: "bookEnd" });
    } else if (isVolumeEnd) {
      score += 24;
      reasons.push({ code: "volumeEnd" });
    }

    if (blueprint) {
      const overlap = overlapScore(foreshadow, blueprint);
      if (overlap > 0) {
        score += Math.min(30, overlap * 3);
        reasons.push({ code: "semantic", params: { hits: overlap } });
      }
      if (blueprint.suspense === "high" || blueprint.twist === "high") {
        score += 8;
        reasons.push({ code: "tension" });
      }
    }

    // 没有预期章时，默认在埋设后 8–20 章之间最像回收位置；太近显得草率，太远读者已忘
    if (expectedNo === null && plantedNo !== null) {
      const distance = no - plantedNo;
      if (distance >= 8 && distance <= 20) {
        score += 10;
        reasons.push({ code: "distance", params: { distance } });
      }
    }

    if (score <= 0) continue;
    candidates.push({
      chapterId: chapter.id,
      chapterNo: no,
      chapterTitle: chapter.title,
      score,
      reasons,
    });
  }

  // 已明确设了回收章时把它顶到第一，避免候选把作者已经做过的决定盖掉
  const currentPayoff = foreshadow.payoffChapterId;
  candidates.sort((left, right) => {
    if (currentPayoff) {
      if (left.chapterId === currentPayoff) return -1;
      if (right.chapterId === currentPayoff) return 1;
    }
    return right.score - left.score;
  });
  return candidates.slice(0, limit);
}
