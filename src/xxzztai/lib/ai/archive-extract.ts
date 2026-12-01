import type { StoryArchive } from "@/lib/types";
import { containsQuote, extractQuoteAnchors, stripQuoteAnchor } from "./quote";

/** 档案提取的结构化结果（不含 id、章节等元数据）。 */
export type ArchivePayload = Pick<
  StoryArchive,
  "chapterSummary" | "characterStates" | "settingStates" | "ledger" | "timeline" | "foreshadows" | "conflicts"
>;

const DEFAULT_OUTPUT_BUDGET = 4096;
const MAX_OUTPUT_BUDGET = 16384;
const MIN_OUTPUT_BUDGET = 4096;

/**
 * 档案 JSON 的输出上限：思考型模型的推理也会占用这部分额度，2000 这类小值很容易截断。
 * 有模型声明的上限就不超过它；没有声明时用一个大多数模型都接受的默认值。
 */
export function archiveOutputBudget(declaredMax?: number, attempt = 0, configuredMax = 0): number {
  const wanted = configuredMax > 0
    ? configuredMax
    : Math.min(MAX_OUTPUT_BUDGET, DEFAULT_OUTPUT_BUDGET * (attempt + 1));
  if (declaredMax && declaredMax > 0) return Math.min(declaredMax, wanted);
  if (configuredMax > 0) return configuredMax;
  return Math.max(MIN_OUTPUT_BUDGET, wanted);
}

/** 控制档案篇幅，避免长章节把输出撑爆；重试时用更严格的精简版。 */
export function archiveLengthRules(compact: boolean): string {
  return compact
    ? "篇幅（上一次输出过长被截断，这次务必精简）：chapterSummary 不超过 80 字；每个数组最多 6 条，只留最关键的；每个字段不超过 30 字，只写要点，不要复述原文。"
    : "篇幅：chapterSummary 不超过 150 字；每个数组最多 12 条；每个字段不超过 60 字，只写要点，不要大段复述原文。";
}

export const MANUAL_ARCHIVE_RULES = `作者手动校订过本章档案（见【作者校订的档案】），作者写的内容视为正确：
- 作者已写的条目必须保留，不许删除或改写；同一角色/设定/资源/伏笔沿用作者的写法，只可以补充作者留空的字段。
- 正文里出现、但作者档案没有的新事实，照常补充。
- 如果作者校订的内容与正文明显矛盾：保留作者的版本，并在 conflicts 里加一条，topic 写「档案与正文不一致：<要点>」，detail 引用正文原句，并写明「档案已按你的校订保留，请同步修改正文」。`;

function pickPayload(archive: ArchivePayload): ArchivePayload {
  return {
    chapterSummary: archive.chapterSummary,
    characterStates: archive.characterStates,
    settingStates: archive.settingStates,
    ledger: archive.ledger,
    timeline: archive.timeline,
    foreshadows: archive.foreshadows,
    conflicts: archive.conflicts,
  };
}

export function manualArchiveBlock(archive: ArchivePayload): string {
  return `【作者校订的档案】\n${JSON.stringify(pickPayload(archive))}`;
}

const norm = (value: string | undefined) => (value ?? "").trim();

/** 同 key 的条目以作者版本为准，作者留空的字段才用 AI 的；AI 新增的条目追加在后面。 */
function mergeList<T extends object>(manual: T[], extracted: T[], key: (item: T) => string): T[] {
  const result = manual.map((item) => ({ ...item }));
  const index = new Map<string, number>();
  result.forEach((item, position) => {
    const k = key(item);
    if (k && !index.has(k)) index.set(k, position);
  });
  for (const item of extracted) {
    const k = key(item);
    const position = k ? index.get(k) : undefined;
    if (position === undefined) {
      if (k) index.set(k, result.length);
      result.push({ ...item });
      continue;
    }
    const target = result[position] as Record<string, unknown>;
    for (const [field, value] of Object.entries(item)) {
      if (typeof target[field] === "string" && !norm(target[field] as string) && typeof value === "string") target[field] = value;
    }
  }
  return result;
}

/**
 * 兜底合并：即使模型没有遵守「保留作者条目」，作者写过的内容也不会丢。
 * 返回合并结果和新增的冲突条数，方便界面提醒作者去改正文。
 */
export function mergeManualArchive(manual: ArchivePayload, extracted: ArchivePayload): { payload: ArchivePayload; newConflicts: number } {
  const conflicts = mergeList(manual.conflicts, extracted.conflicts, (item) => norm(item.topic) || norm(item.detail));
  return {
    payload: {
      chapterSummary: norm(manual.chapterSummary) ? manual.chapterSummary : extracted.chapterSummary,
      characterStates: mergeList(manual.characterStates, extracted.characterStates, (item) => norm(item.name)),
      settingStates: mergeList(manual.settingStates, extracted.settingStates, (item) => norm(item.title)),
      ledger: mergeList(manual.ledger, extracted.ledger, (item) => norm(item.name)),
      timeline: mergeList(manual.timeline, extracted.timeline, (item) => `${norm(item.storyTime)}|${norm(item.event)}`.replace(/^\|$/, "")),
      foreshadows: mergeList(manual.foreshadows, extracted.foreshadows, (item) => norm(item.title)),
      conflicts,
    },
    newConflicts: conflicts.length - manual.conflicts.length,
  };
}

export const ARCHIVE_TRUNCATED_MESSAGE =
  "本章档案内容太多，模型输出被截断（已自动精简重试一次）。可以提高设置里的「单次输出上限」、换用输出额度更大的模型，或把这一章拆成两章后再提取。";

/** 档案提取的锚句纪律（F3）：关键事实带 ≤40 字逐字锚句，commit 前逐字校验。 */
export const ARCHIVE_ANCHOR_RULES =
  "锚句纪律：人物状态、设定变动、时间线与伏笔里凡直接引用了正文原话或对话的关键事实，在该字段末尾附上一段不超过 40 字的逐字锚句，格式为【原文：…】，逐字照抄正文，不要改写、不要概括；概括或推断性的内容不要加锚句。";

/**
 * commit 前的锚句校验（F3 接入点 2）：
 * 逐字段提取【原文：…】锚句，与本章正文做归一化逐字比对。
 * - 校验通过：原样保留（体检会在档案过期后复验这段锚句）；
 * - 校验失败：剥掉锚句标记，并落一条「锚句与正文不一致」冲突交作者裁决，不改档案事实本身。
 */
export function validateArchiveAnchors(payload: ArchivePayload, chapterPlainText: string): ArchivePayload {
  const conflicts: ArchivePayload["conflicts"] = [...payload.conflicts];
  const check = (value: string, subject: string): string => {
    const anchors = extractQuoteAnchors(value);
    if (!anchors.length) return value;
    let result = value;
    for (const anchor of anchors) {
      if (containsQuote(chapterPlainText, anchor)) continue;
      conflicts.push({
        topic: `锚句与正文不一致：${subject}`,
        detail: `档案里的锚句「${anchor}」未能在本章正文中逐字找到，可能是正文修改后的残留。请人工核对这个事实，再决定保留还是修改。`,
        status: "pending" as const,
      });
      result = stripQuoteAnchor(result, anchor);
    }
    return result;
  };
  return {
    ...payload,
    chapterSummary: check(payload.chapterSummary, "本章摘要"),
    characterStates: payload.characterStates.map((item) => ({
      ...item,
      state: check(item.state, item.name || "未命名角色"),
      changes: check(item.changes, item.name || "未命名角色"),
    })),
    settingStates: payload.settingStates.map((item) => ({
      ...item,
      state: check(item.state, item.title || "未命名设定"),
    })),
    timeline: payload.timeline.map((item) => ({
      ...item,
      event: check(item.event, item.storyTime || "时间线"),
    })),
    foreshadows: payload.foreshadows.map((item) => ({
      ...item,
      note: check(item.note, item.title || "伏笔"),
    })),
    conflicts: conflicts.slice(0, 20),
  };
}
