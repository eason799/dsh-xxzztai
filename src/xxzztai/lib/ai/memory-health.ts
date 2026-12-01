/**
 * 记忆体检（纯函数，纯读，不修数据）
 *
 * 输入各 repo 列表，输出结构化报告：issue 清单（code / severity / 中文源串 + 参数 / 跳转
 * action）、通过项清单与分级计数。UI 按 tr(issue.message, issue.messageParams) 翻译，
 * 所以 message 的中文源串必须与 en/archives.ts 里的键完全一致。
 *
 * 首发七个 code：
 * - ARCHIVE_MISSING / ARCHIVE_STALE / CONFLICT_PENDING / FORESHADOW_OVERDUE（warn）
 * - UNREGISTERED_HARD_FACT / L0_OVERLOAD（warn，F1 兜底）
 * - QUOTE_NOT_FOUND（info，F3 锚句复验）
 */
import {
  FORESHADOW_ADVANCE_LIMITS,
  FORESHADOW_PRIORITY_LABEL,
  type Character,
  type Chapter,
  type EmergenceEvent,
  type Foreshadow,
  type ID,
  type StoryArchive,
} from "@/lib/types";
import { stripHtml } from "@/lib/ui/cn";
import type { TranslateParams } from "@/lib/i18n/core";
import {
  collectHardContracts,
  countHardContractTypes,
  deriveArchiveContracts,
  HARD_CONTRACT_LINE_LIMIT,
  selectHardContracts,
  unregisteredDerivedContracts,
} from "./hard-contract";
import { containsQuote, extractQuoteAnchors } from "./quote";
import { countUnusableStates } from "./state-quality";
import type { ArchiveJob } from "@/lib/archive-jobs";

export type HealthSeverity = "block" | "warn" | "info";

export type HealthIssueCode =
  | "ARCHIVE_MISSING"
  | "ARCHIVE_STALE"
  | "ARCHIVE_WEAK_STATE"
  | "ARCHIVE_JOB_PENDING"
  | "ARCHIVE_JOB_FAILED"
  | "CONFLICT_PENDING"
  | "FORESHADOW_OVERDUE"
  | "UNREGISTERED_HARD_FACT"
  | "L0_OVERLOAD"
  | "QUOTE_NOT_FOUND";

/** 跳转目标：档案面板可精确定位到章节；孤儿档案按档案 id 打开。 */
export interface HealthIssueAction {
  kind: "chapter" | "archive";
  id: ID;
}

export interface HealthIssue {
  code: HealthIssueCode;
  severity: HealthSeverity;
  /** 中文源串（即 en 词典键）；占位符用 {name}，渲染时由客户端 tr 填充 */
  message: string;
  messageParams?: TranslateParams;
  /** 补充明细（数据原样，例如被挤掉的契约标题），UI 逐条列在 message 下面 */
  details?: string[];
  action?: HealthIssueAction;
}

export interface HealthPassedItem {
  message: string;
  messageParams?: TranslateParams;
}

export interface MemoryHealthInput {
  chapters: Chapter[];
  archives: StoryArchive[];
  foreshadows: Foreshadow[];
  events: EmergenceEvent[];
  characters: Character[];
  /** chapterId → 全书 1-based 序号 */
  chapterIndexById: Map<string, number>;
  /** chapterId → 正文 HTML（体检内部做纯文本化，供锚句复验） */
  chapterContentById: Map<string, string>;
  /** 当前写作章的全书序号；null = 未在章节上下文里（伏笔到限检查跳过） */
  currentChapterIndex: number | null;
  /** 档案抽取队列（P0-3）；不传则跳过队列相关的体检项 */
  archiveJobs?: ArchiveJob[];
}

export interface MemoryHealthReport {
  issues: HealthIssue[];
  passed: HealthPassedItem[];
  counts: { block: number; warn: number; info: number };
}

/** 每类 issue 最多逐条列出 N 条，其余合并成一条汇总，避免长篇作品报告爆炸。 */
const MAX_ITEMS_PER_CODE = 10;

/** 档案的章号：优先按 chapterId 反解全书序号，孤儿档案退回写入时的快照序号。 */
function chapterNumberOf(archive: StoryArchive, chapterIndexById: Map<string, number>): number {
  if (archive.chapterId) {
    const index = chapterIndexById.get(archive.chapterId);
    if (index !== undefined) return index;
  }
  return archive.orderIndex + 1;
}

export function computeMemoryHealth(input: MemoryHealthInput): MemoryHealthReport {
  const issues: HealthIssue[] = [];
  const passed: HealthPassedItem[] = [];
  const { chapterIndexById, chapterContentById } = input;

  const chaptersWithContent = input.chapters.filter((chapter) => stripHtml(chapter.content).trim().length > 0);
  const archivesByChapter = new Map<string, StoryArchive>();
  for (const archive of input.archives) {
    if (archive.chapterId) archivesByChapter.set(archive.chapterId, archive);
  }

  /* ---------- ARCHIVE_MISSING：写了正文但没有档案 ---------- */
  const missingChapters = chaptersWithContent.filter((chapter) => !archivesByChapter.has(chapter.id));
  for (const chapter of missingChapters.slice(0, MAX_ITEMS_PER_CODE)) {
    const n = chapterIndexById.get(chapter.id) ?? chapter.orderIndex + 1;
    issues.push({
      code: "ARCHIVE_MISSING",
      severity: "warn",
      message: "第 {n} 章《{title}》还没有档案",
      messageParams: { n, title: chapter.title },
      action: { kind: "chapter", id: chapter.id },
    });
  }
  if (missingChapters.length > MAX_ITEMS_PER_CODE) {
    issues.push({
      code: "ARCHIVE_MISSING",
      severity: "warn",
      message: "另有 {count} 章写了正文但还没有档案",
      messageParams: { count: missingChapters.length - MAX_ITEMS_PER_CODE },
    });
  }
  if (missingChapters.length === 0) passed.push({ message: "写了正文的章节都有档案" });

  /* ---------- ARCHIVE_STALE / CONFLICT_PENDING：过期与未裁决冲突 ---------- */
  const staleArchives = input.archives.filter((archive) => archive.status === "stale");
  for (const archive of staleArchives.slice(0, MAX_ITEMS_PER_CODE)) {
    issues.push({
      code: "ARCHIVE_STALE",
      severity: "warn",
      message: "第 {n} 章《{title}》的档案已过期",
      messageParams: { n: chapterNumberOf(archive, chapterIndexById), title: archive.chapterTitle },
      action: archive.chapterId
        ? { kind: "chapter", id: archive.chapterId }
        : { kind: "archive", id: archive.id },
    });
  }
  if (staleArchives.length === 0) passed.push({ message: "没有过期档案" });

  const conflictArchives = input.archives.filter((archive) =>
    archive.conflicts.some((item) => (item.resolution ?? "pending") === "pending"),
  );
  for (const archive of conflictArchives.slice(0, MAX_ITEMS_PER_CODE)) {
    const count = archive.conflicts.filter((item) => (item.resolution ?? "pending") === "pending").length;
    issues.push({
      code: "CONFLICT_PENDING",
      severity: "warn",
      message: "《{title}》有 {count} 条待确认冲突",
      messageParams: { title: archive.chapterTitle, count },
      action: archive.chapterId
        ? { kind: "chapter", id: archive.chapterId }
        : { kind: "archive", id: archive.id },
    });
  }
  if (conflictArchives.length === 0) passed.push({ message: "没有待确认冲突" });

  /* ---------- ARCHIVE_WEAK_STATE：占位式 / 抄自全书终态的状态行 ---------- */
  const currentStateOf = (name: string): string | undefined => {
    const probe = name.trim();
    if (!probe) return undefined;
    const hit = input.characters.find(
      (character) => character.name.trim() === probe || character.aliases.some((alias) => alias.trim() === probe),
    );
    return hit?.currentState;
  };
  const weakArchives = input.archives
    .map((archive) => ({ archive, count: countUnusableStates(archive.characterStates, currentStateOf) }))
    .filter((entry) => entry.count > 0);
  for (const { archive, count } of weakArchives.slice(0, MAX_ITEMS_PER_CODE)) {
    issues.push({
      code: "ARCHIVE_WEAK_STATE",
      severity: "info",
      message: "第 {n} 章《{title}》有 {count} 条状态是占位或抄自全书终态，不进提示词",
      messageParams: { n: chapterNumberOf(archive, chapterIndexById), title: archive.chapterTitle, count },
      action: archive.chapterId
        ? { kind: "chapter", id: archive.chapterId }
        : { kind: "archive", id: archive.id },
    });
  }
  if (weakArchives.length > MAX_ITEMS_PER_CODE) {
    issues.push({
      code: "ARCHIVE_WEAK_STATE",
      severity: "info",
      message: "另有 {count} 章有占位或抄自全书终态的状态行",
      messageParams: { count: weakArchives.length - MAX_ITEMS_PER_CODE },
    });
  }
  if (weakArchives.length === 0) passed.push({ message: "没有占位或抄自终态的状态行" });

  /* ---------- ARCHIVE_JOB_PENDING / ARCHIVE_JOB_FAILED：定稿后自动抽取的进度 ---------- */
  const jobs = input.archiveJobs ?? [];
  const activeJobs = jobs.filter((job) => job.status === "pending" || job.status === "running");
  const failedJobs = jobs.filter((job) => job.status === "failed");
  for (const job of activeJobs.slice(0, MAX_ITEMS_PER_CODE)) {
    const n = chapterIndexById.get(job.chapterId) ?? 0;
    issues.push({
      code: "ARCHIVE_JOB_PENDING",
      severity: "info",
      message: job.status === "running" ? "第 {n} 章《{title}》的档案正在自动抽取" : "第 {n} 章《{title}》的档案已入队，等待自动抽取",
      messageParams: { n, title: job.chapterTitle },
      action: { kind: "chapter", id: job.chapterId },
    });
  }
  if (activeJobs.length > MAX_ITEMS_PER_CODE) {
    issues.push({
      code: "ARCHIVE_JOB_PENDING",
      severity: "info",
      message: "另有 {count} 章的档案还在抽取队列里",
      messageParams: { count: activeJobs.length - MAX_ITEMS_PER_CODE },
    });
  }
  for (const job of failedJobs.slice(0, MAX_ITEMS_PER_CODE)) {
    const n = chapterIndexById.get(job.chapterId) ?? 0;
    issues.push({
      code: "ARCHIVE_JOB_FAILED",
      severity: "warn",
      message: "第 {n} 章《{title}》的档案自动抽取失败：{error}",
      messageParams: { n, title: job.chapterTitle, error: job.error.slice(0, 80) },
      action: { kind: "chapter", id: job.chapterId },
    });
  }

  /* ---------- FORESHADOW_OVERDUE：活跃伏笔超出推进间隔上限 ---------- */
  const overdueForeshadows: { foreshadow: Foreshadow; age: number }[] = [];
  if (input.currentChapterIndex !== null) {
    for (const foreshadow of input.foreshadows) {
      if (foreshadow.status !== "planted" && foreshadow.status !== "advanced") continue;
      if (!foreshadow.plantedChapterId) continue;
      const planted = chapterIndexById.get(foreshadow.plantedChapterId);
      if (planted === undefined) continue;
      const age = input.currentChapterIndex - planted;
      // 埋设章是唯一可靠的章距锚点（推进章没有落库字段），按埋设章起算到限。
      if (age >= FORESHADOW_ADVANCE_LIMITS[foreshadow.priority]) {
        overdueForeshadows.push({ foreshadow, age });
      }
    }
  }
  for (const { foreshadow, age } of overdueForeshadows.slice(0, MAX_ITEMS_PER_CODE)) {
    issues.push({
      code: "FORESHADOW_OVERDUE",
      severity: "warn",
      message: "伏笔「{title}」已 {age} 章未推进（{label}上限 {limit} 章）",
      messageParams: {
        title: foreshadow.title,
        age,
        label: FORESHADOW_PRIORITY_LABEL[foreshadow.priority],
        limit: FORESHADOW_ADVANCE_LIMITS[foreshadow.priority],
      },
    });
  }
  if (overdueForeshadows.length === 0) passed.push({ message: "活跃伏笔都在推进时限内" });

  /* ---------- UNREGISTERED_HARD_FACT / L0_OVERLOAD：F1 硬契约兜底 ---------- */
  const hardContractData = {
    events: input.events,
    characters: input.characters,
    foreshadows: input.foreshadows,
    archives: input.archives,
    chapterIndexById,
  };
  const structured = collectHardContracts(hardContractData);
  const derived = deriveArchiveContracts(hardContractData);
  const unregistered = unregisteredDerivedContracts(hardContractData);
  for (const contract of unregistered.slice(0, MAX_ITEMS_PER_CODE)) {
    issues.push({
      code: "UNREGISTERED_HARD_FACT",
      severity: "warn",
      message: "档案里出现未登记的硬事实：{topic}",
      messageParams: { topic: contract.topic },
      action: { kind: "archive", id: contract.sourceId },
    });
  }

  const total = structured.length + derived.length;
  if (structured.length > HARD_CONTRACT_LINE_LIMIT) {
    // 按与实际注入同一套配额算「会被挤掉的」，面板上的数字才和 AI 真看到的一致。
    const dropped = selectHardContracts(structured).dropped;
    const droppedByType = countHardContractTypes(dropped);
    const firstWithChapter = dropped.find((item) => item.chapterId);
    issues.push({
      code: "L0_OVERLOAD",
      severity: "warn",
      message:
        "L0 硬契约共 {count} 条，超过 {limit} 行的注入上限：写单章时最多进 {limit} 条（关系债与主线伏笔优先），{dropped} 条要靠翻旧账补（关系债 {debts} · 主线伏笔 {promises} · 正典事件 {canon}）",
      messageParams: {
        count: structured.length,
        limit: HARD_CONTRACT_LINE_LIMIT,
        dropped: dropped.length,
        debts: droppedByType.debt,
        promises: droppedByType.foreshadow,
        canon: droppedByType.canon,
      },
      // 只列被挤掉的债 / 伏笔标题：事件可全文检索，债和伏笔没有别处能提醒。
      details: dropped
        .filter((item) => item.sourceType !== "canon")
        .slice(0, 4)
        .map((item) => item.topic),
      // 被挤掉的第一条有成立章节就带路：点「查看」直接翻到那段，而不是干瞪一个数字。
      action: firstWithChapter?.chapterId
        ? { kind: "chapter", id: firstWithChapter.chapterId }
        : undefined,
    });
  }
  const derivedShare = total > 0 ? derived.length / total : 0;
  if (derived.length >= 3 && derivedShare > 0.4) {
    issues.push({
      code: "L0_OVERLOAD",
      severity: "warn",
      message: "档案派生的硬事实占 {percent}%，多数没有结构化登记",
      messageParams: { percent: Math.round(derivedShare * 100) },
    });
  }
  if (unregistered.length === 0 && structured.length <= HARD_CONTRACT_LINE_LIMIT) {
    passed.push({ message: "硬事实都已完成结构化登记" });
  }

  /* ---------- QUOTE_NOT_FOUND：过期档案里的已存锚句与正文复验 ---------- */
  let quoteFailed = 0;
  for (const archive of staleArchives) {
    if (!archive.chapterId) continue;
    const content = chapterContentById.get(archive.chapterId);
    if (!content) continue;
    const plain = stripHtml(content);
    const chapterId: ID = archive.chapterId;
    const scan = (value: string): void => {
      for (const anchor of extractQuoteAnchors(value)) {
        if (containsQuote(plain, anchor)) continue;
        quoteFailed += 1;
        if (issues.filter((issue) => issue.code === "QUOTE_NOT_FOUND").length < MAX_ITEMS_PER_CODE) {
          issues.push({
            code: "QUOTE_NOT_FOUND",
            severity: "info",
            message: "档案锚句与正文不一致：{quote}（《{title}》）",
            messageParams: { quote: anchor, title: archive.chapterTitle },
            action: { kind: "chapter", id: chapterId },
          });
        }
      }
    };
    for (const state of archive.characterStates) {
      scan(`${state.state} ${state.changes}`);
    }
    for (const state of archive.settingStates) scan(state.state);
    for (const item of archive.timeline) scan(item.event);
    for (const item of archive.foreshadows) scan(item.note);
  }
  if (quoteFailed === 0) passed.push({ message: "档案锚句与正文一致" });

  const counts = {
    block: issues.filter((issue) => issue.severity === "block").length,
    warn: issues.filter((issue) => issue.severity === "warn").length,
    info: issues.filter((issue) => issue.severity === "info").length,
  };

  return { issues, passed, counts };
}
