import type { AiFeature, AiStage } from "@/lib/types";

/**
 * feature → stage：feature 是「哪个按钮按下的」，stage 是「这笔钱花在生产流程的哪一步」。
 *
 * 为什么要两张表而不是一张：同一个 feature 在不同流程里可能是不同阶段（比如
 * `diagnose` 可能是写前自检，也可能是定稿前审查），但绝大多数情况下映射是稳定的；
 * 需要精确区分的调用方可以显式传 stage 覆盖，历史数据按 feature 回填。
 */
const FEATURE_STAGE: Record<AiFeature, AiStage> = {
  // 规划：还没落笔，产出的是结构
  "outline-novel": "planning",
  "outline-volume": "planning",
  "outline-chapter": "planning",
  imitate: "planning",
  titles: "planning",
  synopsis: "planning",
  emergence: "planning",

  // 起草：直接产出正文
  continue: "draft",
  expand: "draft",

  // 打磨：已有正文上改写
  polish: "polish",
  rewrite: "polish",
  deai: "polish",
  "style-extract": "polish",
  "style-merge": "polish",

  // 审查：只读诊断
  diagnose: "review",
  "consistency-check": "review",
  pacing: "review",
  "cliche-check": "review",

  // 记忆：把已写内容压成可复用的摘要 / 校准 / 快照
  "chapter-summary": "memory",
  "chapter-sync": "memory",
  "world-snapshot": "memory",

  // 设定同步：成卡 / 提档
  "character-card": "entities",
  "world-card": "entities",
  "foreshadow-card": "entities",
  "archive-extract": "entities",

  // 配图：独立通道（不计 token，单独计数）
  illustration: "illustration",

  // 对话：人机协作本身
  chat: "conversation",
  custom: "conversation",
};

export const AI_STAGES: AiStage[] = [
  "planning",
  "draft",
  "polish",
  "review",
  "memory",
  "entities",
  "illustration",
  "conversation",
  "other",
];

export function isAiStage(value: unknown): value is AiStage {
  return typeof value === "string" && (AI_STAGES as string[]).includes(value);
}

/** 由 feature 推出阶段；未知 feature 落到 other，不猜。 */
export function stageOfFeature(feature: string): AiStage {
  return FEATURE_STAGE[feature as AiFeature] ?? "other";
}

/** 读库时用：存量行有 stage 就用，没有（或写坏了）按 feature 回退。 */
export function resolveStage(stage: unknown, feature: string): AiStage {
  return isAiStage(stage) ? stage : stageOfFeature(feature);
}
