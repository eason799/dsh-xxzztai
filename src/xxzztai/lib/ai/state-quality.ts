import type { CharacterState } from "@/lib/types";

/**
 * 档案里「角色状态」这一行的可用性判定。
 *
 * 为什么需要它：抽取模型很爱写「在场 / 被牵动」这种只说明"他在场"、不说明"他变成什么样"的状态，
 * 也爱把角色卡上的全书终态（已故、判十五年）抄进某一章的档案。这两种行注进提示词都是坏事——
 * 前者等于没写，后者会让 AI 把结局当成当前事实（老周在第 4 章被读成「已故」就是这一类）。
 *
 * 口径：只判「能不能用」，不改写作者/模型写下的文本；不可用的行留在档案里，只是不进上下文。
 */

/** 只说明"人在场"、不说明状态变化的占位说法。 */
const PLACEHOLDER_WORDS = [
  "在场",
  "被牵动",
  "被卷入",
  "被波及",
  "出现",
  "出场",
  "登场",
  "露面",
  "露脸",
  "参与",
  "旁观",
  "见证",
  "无变化",
  "没有变化",
  "不变",
  "照旧",
  "同前",
];

/** 归一化：去掉标点、空白与连接符，只留字面，避免「在场/被牵动」和「在场、被牵动」判得不一样。 */
export function normalizeStateText(value: string): string {
  return (value ?? "").replace(/[\s，,。.；;：:、（）()【】\[\]「」『』“”"'’‘…—\-·/／|]+/g, "");
}

/**
 * 占位式状态：整行由占位词拼成（「在场」「在场/被牵动」），或干脆是空的。
 * 「在场，右手缠着新绷带」这种带了具体信息的行不算占位。
 */
export function isPlaceholderState(value: string): boolean {
  const pieces = (value ?? "")
    .split(/[／/、，,；;|]+/)
    .map((piece) => normalizeStateText(piece))
    .filter(Boolean);
  if (!pieces.length) return true;
  return pieces.every((piece) => PLACEHOLDER_WORDS.includes(piece));
}

/**
 * 与角色卡上的「全书最新状态」重复：说明这条不是本章的状态，是把终态抄了进来。
 * 只在两边都够长、且高度重合时判，避免「在码头」这种短句误伤。
 */
export function isStaleState(value: string, currentState: string): boolean {
  const text = normalizeStateText(value);
  const latest = normalizeStateText(currentState);
  if (!text || !latest) return false;
  if (text === latest) return true;
  const shorter = Math.min(text.length, latest.length);
  const longer = Math.max(text.length, latest.length);
  if (shorter < 8 || shorter / longer < 0.7) return false;
  return text.includes(latest) || latest.includes(text);
}

/** 这一行状态能不能进上下文。 */
export function isStateUsable(state: string | undefined, currentState?: string): boolean {
  const text = (state ?? "").trim();
  if (!text) return false;
  if (isPlaceholderState(text)) return false;
  if (currentState && isStaleState(text, currentState)) return false;
  return true;
}

export interface WeakState {
  name: string;
  state: string;
  reason: "placeholder" | "stale";
}

/**
 * 抽取落库前给状态行打质量标记（只标记、不删除）。
 * currentStateOf 用角色名或别名去取角色卡上的全书终态；取不到就不做终态重复判断。
 */
export function markStateQuality(
  states: CharacterState[],
  currentStateOf: (name: string) => string | undefined,
): { states: CharacterState[]; weak: WeakState[] } {
  const weak: WeakState[] = [];
  const next = states.map((item) => {
    const state = (item.state ?? "").trim();
    if (!state) return item;
    if (isPlaceholderState(state)) {
      weak.push({ name: item.name, state, reason: "placeholder" });
      return { ...item, quality: "weak" as const, weakReason: "placeholder" as const };
    }
    const latest = currentStateOf(item.name) ?? "";
    if (latest && isStaleState(state, latest)) {
      weak.push({ name: item.name, state, reason: "stale" });
      return { ...item, quality: "weak" as const, weakReason: "stale" as const };
    }
    // 清掉可能残留的旧标记（重新提取时模型/作者已经改好了这一行）
    const clean = { ...item };
    delete clean.quality;
    delete clean.weakReason;
    return clean;
  });
  return { states: next, weak };
}

/** 统计一份档案里不可用的状态行，供记忆体检使用。 */
export function countUnusableStates(
  states: CharacterState[],
  currentStateOf: (name: string) => string | undefined,
): number {
  return states.filter((item) => !isStateUsable(item.state, currentStateOf(item.name))).length;
}
