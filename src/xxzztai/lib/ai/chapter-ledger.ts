import type { Chapter, ChapterBlueprint, Character, Foreshadow, StoryArchive } from "@/lib/types";
import {
  COGNITION_CERTAINTY_LABEL,
  FORESHADOW_ADVANCE_LIMITS,
  FORESHADOW_PRIORITY_LABEL,
} from "@/lib/types";
import { stateBeforeChapter } from "./chapter-state";
import { countUnusableStates } from "./state-quality";

/**
 * 「开写前对账卡」的数据层（P0-1）。
 *
 * 写第 N 章时，作者真正需要先核对的东西只有五类：
 * 1. 角色状态取自哪份档案（以及谁在本章之前根本没有可用状态）；
 * 2. 被抑制的卡（AI 隐藏 / 还没到解锁章）；
 * 3. 本章到期或逾期的活跃伏笔；
 * 4. 还没裁决的档案冲突；
 * 5. 认知边界（本章才获知 / 本章之后才获知，后者不得提前说）。
 * 外加一类质量提醒：本章之前那些「不进提示词」的空账。
 *
 * 口径与 lib/ai/context.ts 第 4c 段、lib/ai/memory-health.ts 保持一致：
 * - 状态只用「本章之前」的档案，角色卡的 currentState 是全书终态，不顶账；
 * - 占位式与抄自终态的行不顶用，继续往前找；
 * - 伏笔按埋设章的章距计算，阈值取 FORESHADOW_ADVANCE_LIMITS。
 *
 * 这里只读、只汇总，不改任何数据，也不替作者做判断。
 */

export type ChapterLedgerTone = "ok" | "warn" | "info";

export interface ChapterLedgerItem {
  /** 一行的主语：角色名 / 伏笔名 / 档案章名 */
  label: string;
  /** i18n 模板（中文原文），由界面用 tr() 翻译 */
  detail: string;
  detailParams?: Record<string, string | number>;
  /** 补充说明：状态原文、冲突详情、认知内容 */
  note?: string;
  tone: ChapterLedgerTone;
  action?: { kind: "chapter" | "archive"; id: string };
}

export type ChapterLedgerSectionCode =
  | "STATUS_NO_ARCHIVE"
  | "STATUS_AVAILABLE"
  | "STATUS_MISSING"
  | "STATUS_HIDDEN"
  | "FORESHADOW_DUE"
  | "FORESHADOW_LINKED"
  | "CONFLICT_PENDING"
  | "COGNITION_FRESH"
  | "COGNITION_UPCOMING"
  | "WEAK_ARCHIVE";

export interface ChapterLedgerSection {
  code: ChapterLedgerSectionCode;
  /** 需核对的组（warn）排在信息组（ok/info）前面，由界面按 code 顺序渲染 */
  items: ChapterLedgerItem[];
  /** 超过展示上限、没有列出来的条数 */
  more: number;
}

export interface ChapterLedger {
  chapterId: string;
  chapterTitle: string;
  chapterNo: number;
  /** 本书是否已有任何档案（没有档案时状态一律回落到角色卡，需要提示作者） */
  hasArchives: boolean;
  sections: ChapterLedgerSection[];
  counts: {
    /** 需要动笔前看一眼的条数（在场缺状态 / 被抑制 / 到期伏笔 / 未决冲突 / 本章后才知道 / 空账） */
    attention: number;
    statusAvailable: number;
    /** 缺状态总数（在场 + 不在场），用于「状态 4/17」这类总览 */
    statusMissing: number;
    /** 不在本章出场、缺状态的角色数：不计入待核对 */
    statusMissingHidden: number;
    hidden: number;
    dueForeshadows: number;
  linkedForeshadows: number;
    conflicts: number;
    weakArchives: number;
  };
}

const MAX_ITEMS = 8;
const NOTE_LIMIT = 48;

function clip(text: string): string {
  const value = (text ?? "").replace(/\s+/g, " ").trim();
  return value.length > NOTE_LIMIT ? `${value.slice(0, NOTE_LIMIT)}…` : value;
}

/** 剥掉 HTML 标签，只留正文字面，用于按名字 / 别名判断本章出场。 */
function chapterProseText(content: string): string {
  return (content ?? "").replace(/<[^>]*>/g, " ");
}

/**
 * 这个角色算不算本章出场：名字或别名出现在本章正文，或写进了本章章纲的分场计划。
 * 群像书里一多半角色本章根本不在场，缺状态提醒只点名在场的，不在场的计数但不列出来。
 */
function presentInChapter(character: Character, proseText: string, blueprint: ChapterBlueprint | undefined): boolean {
  const probes = [character.name, ...character.aliases]
    .map((probe) => probe.trim())
    .filter(Boolean);
  if (!probes.length) return false;
  const blueprintNames = (blueprint?.scenes ?? []).flatMap((scene) => scene.characters ?? []);
  const haystack = `${proseText} ${blueprintNames.join(" ")}`;
  return probes.some((probe) => haystack.includes(probe));
}

function section(
  code: ChapterLedgerSectionCode,
  items: ChapterLedgerItem[],
): ChapterLedgerSection | null {
  if (!items.length) return null;
  return { code, items: items.slice(0, MAX_ITEMS), more: Math.max(0, items.length - MAX_ITEMS) };
}

export interface ChapterLedgerInput {
  chapter: Chapter;
  chapters: Chapter[];
  archives: StoryArchive[];
  characters: Character[];
  foreshadows: Foreshadow[];
  /** 本章章纲（只读，用于判断哪些角色是本章出场）；缺省时只按正文匹配 */
  blueprint?: ChapterBlueprint;
}

export function buildChapterLedger(input: ChapterLedgerInput): ChapterLedger {
  const { chapter, chapters, archives, characters, foreshadows, blueprint } = input;
  const proseText = chapterProseText(chapter.content);
  const chapterNo = Math.max(1, chapters.findIndex((item) => item.id === chapter.id) + 1 || chapter.orderIndex + 1);
  const orderByChapterId = new Map(chapters.map((item, index) => [item.id, index + 1]));
  const titleOf = (chapterId: string): string =>
    chapters.find((item) => item.id === chapterId)?.title ?? "";

  /** 角色卡上的全书终态：判「抄自终态」时用，和 memory-health / engine 的口径一致 */
  const currentStateOf = (name: string): string | undefined => {
    const probe = (name ?? "").trim();
    if (!probe) return undefined;
    const hit = characters.find(
      (item) => item.name.trim() === probe || item.aliases.some((alias) => alias.trim() === probe),
    );
    return hit?.currentState;
  };

  /* ---------- 1. 角色状态：取自哪份档案 ---------- */
  const available: ChapterLedgerItem[] = [];
  const missing: ChapterLedgerItem[] = [];
  /** 不在本章出场、缺状态的角色：计数进总表，但不列进对账卡（避免群像书一屏全是无关角色） */
  let missingOffscreen = 0;
  const hidden: ChapterLedgerItem[] = [];
  const noArchiveItems: ChapterLedgerItem[] = [];
  // 新书一章档案都没有时，所有角色都走角色卡，这一组不该变成一排黄色告警。
  const noArchives = archives.length === 0;
  for (const character of characters) {
    const revealAt = character.revealAtChapter ?? null;
    if (character.aiVisible === false) {
      hidden.push({
        label: character.name,
        detail: "角色卡对 AI 隐藏，本章不注入",
        tone: "warn",
      });
      continue;
    }
    if (revealAt !== null && revealAt > chapterNo) {
      hidden.push({
        label: character.name,
        detail: "第 {n} 章后才解锁，本章不注入",
        detailParams: { n: revealAt },
        tone: "warn",
      });
      continue;
    }
    if (noArchives) continue;
    const state = stateBeforeChapter(
      archives,
      (chapterId) => orderByChapterId.get(chapterId),
      titleOf,
      chapterNo,
      [character.name, ...character.aliases],
      character.currentState,
    );
    if (state) {
      available.push({
        label: character.name,
        detail: "取自《{title}》末",
        detailParams: { title: state.chapterTitle },
        note: clip(state.text),
        tone: "ok",
      });
    } else if (presentInChapter(character, proseText, blueprint)) {
      missing.push({
        label: character.name,
        detail: "本章之前没有可用状态，终态不注入",
        tone: "warn",
      });
    } else {
      missingOffscreen += 1;
    }
  }
  if (noArchives) {
    noArchiveItems.push({
      label: "写作起点",
      detail: "先按角色卡上的当前状态写作，写完再补档案",
      tone: "info",
    });
  }

  /* ---------- 2. 本章到期 / 逾期伏笔 ---------- */
  const dueForeshadows: (ChapterLedgerItem & { age: number })[] = [];
  for (const foreshadow of foreshadows) {
    if (foreshadow.status !== "planted" && foreshadow.status !== "advanced") continue;
    if (!foreshadow.plantedChapterId) continue;
    const plantedOrder = orderByChapterId.get(foreshadow.plantedChapterId);
    if (plantedOrder === undefined) continue;
    const age = chapterNo - plantedOrder;
    if (age < FORESHADOW_ADVANCE_LIMITS[foreshadow.priority]) continue;
    dueForeshadows.push({
      label: `「${foreshadow.title}」`,
      detail: "已 {age} 章未推进（{label}上限 {limit} 章）",
      detailParams: {
        age,
        label: FORESHADOW_PRIORITY_LABEL[foreshadow.priority],
        limit: FORESHADOW_ADVANCE_LIMITS[foreshadow.priority],
      },
      note: clip(foreshadow.expectedPayoff ? `预期回收：${foreshadow.expectedPayoff}` : foreshadow.description),
      tone: "warn",
      age,
      action: { kind: "chapter", id: foreshadow.plantedChapterId },
    });
  }
  dueForeshadows.sort((left, right) => right.age - left.age);
  const dueItems: ChapterLedgerItem[] = dueForeshadows;

  /* ---------- 2b. 本章章纲上挂着的伏笔（埋设 / 回收） ---------- */
  const linkedForeshadows: ChapterLedgerItem[] = [];
  for (const foreshadow of foreshadows) {
    const plantedHere = foreshadow.plantedChapterId === chapter.id;
    const payoffHere = foreshadow.payoffChapterId === chapter.id;
    if (!plantedHere && !payoffHere) continue;
    const beat = plantedHere ? foreshadow.plantedBeat : foreshadow.payoffBeat;
    linkedForeshadows.push({
      label: `「${foreshadow.title}」`,
      detail: plantedHere ? "本章埋设" : "本章计划回收",
      note: beat ? clip(`节拍：${beat}`) : "还没绑章纲节拍",
      tone: "info",
    });
  }

  /* ---------- 3. 未决冲突（只看本章之前的档案，后文档案里的冲突不该在本章冒出来） ---------- */
  const conflicts: ChapterLedgerItem[] = [];
  for (const archive of archives) {
    if (!archive.chapterId) continue;
    const order = orderByChapterId.get(archive.chapterId);
    if (order === undefined || order >= chapterNo) continue;
    const pending = archive.conflicts.filter((item) => (item.resolution ?? "pending") === "pending");
    for (const conflict of pending) {
      conflicts.push({
        label: `《${archive.chapterTitle}》`,
        detail: "待裁决：{topic}",
        detailParams: { topic: conflict.topic },
        note: clip(conflict.detail),
        tone: "warn",
        action: { kind: "chapter", id: archive.chapterId },
      });
    }
  }

  /* ---------- 4. 认知边界 ---------- */
  const fresh: ChapterLedgerItem[] = [];
  const upcoming: ChapterLedgerItem[] = [];
  for (const character of characters) {
    if (character.aiVisible === false) continue;
    const revealAt = character.revealAtChapter ?? null;
    if (revealAt !== null && revealAt > chapterNo) continue;
    for (const entry of character.cognition) {
      const from = entry.fromChapter ?? null;
      const until = entry.untilChapter ?? null;
      if (until !== null && until <= chapterNo) continue;
      if (from === chapterNo) {
        fresh.push({
          label: `${character.name} · ${entry.topic}`,
          detail: "{certainty}：本章起生效，可以让他说出来或露出来",
          detailParams: { certainty: COGNITION_CERTAINTY_LABEL[entry.certainty] },
          note: clip(entry.content),
          tone: "info",
        });
      } else if (from !== null && from > chapterNo) {
        upcoming.push({
          label: `${character.name} · ${entry.topic}`,
          detail: "第 {n} 章才获知，本章不得提前用",
          detailParams: { n: from },
          note: clip(entry.content),
          tone: "warn",
        });
      }
    }
  }

  /* ---------- 5. 空账：本章之前不进提示词的状态行 ---------- */
  const weakArchives: ChapterLedgerItem[] = [];
  for (const archive of archives) {
    if (!archive.chapterId) continue;
    const order = orderByChapterId.get(archive.chapterId);
    if (order === undefined || order >= chapterNo) continue;
    const count = countUnusableStates(archive.characterStates, currentStateOf);
    if (count === 0) continue;
    weakArchives.push({
      label: `《${archive.chapterTitle}》`,
      detail: "{count} 条状态不进提示词",
      detailParams: { count },
      note: "占位式（在场/被牵动）或抄自角色卡全书终态",
      tone: "warn",
      action: { kind: "chapter", id: archive.chapterId },
    });
  }
  weakArchives.sort((left, right) => {
    const leftNo = Number(left.detailParams?.count ?? 0);
    const rightNo = Number(right.detailParams?.count ?? 0);
    return rightNo - leftNo;
  });

  const missingSection: ChapterLedgerSection | null = missing.length
    ? {
        code: "STATUS_MISSING",
        items: missing.slice(0, MAX_ITEMS),
        more: missingOffscreen + Math.max(0, missing.length - MAX_ITEMS),
      }
    : null;

  const sections = [
    section("STATUS_NO_ARCHIVE", noArchiveItems),
    missingSection,
    section("STATUS_HIDDEN", hidden),
    section("FORESHADOW_DUE", dueItems),
    section("FORESHADOW_LINKED", linkedForeshadows),
    section("CONFLICT_PENDING", conflicts),
    section("COGNITION_UPCOMING", upcoming),
    section("WEAK_ARCHIVE", weakArchives),
    section("COGNITION_FRESH", fresh),
    section("STATUS_AVAILABLE", available),
  ].filter((item): item is ChapterLedgerSection => item !== null);

  const counts = {
    attention:
      (noArchives ? 0 : missing.length) +
      hidden.length +
      dueForeshadows.length +
      conflicts.length +
      upcoming.length,
    statusAvailable: available.length,
    statusMissing: missing.length + missingOffscreen,
    statusMissingHidden: missingOffscreen,
    hidden: hidden.length,
    dueForeshadows: dueForeshadows.length,
    linkedForeshadows: linkedForeshadows.length,
    conflicts: conflicts.length,
    weakArchives: weakArchives.length,
  };

  return {
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    chapterNo,
    hasArchives: archives.length > 0,
    sections,
    counts,
  };
}
