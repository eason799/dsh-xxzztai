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
  FORESHADOW_CLEANUP_THRESHOLD,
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
  claimIsEstablished,
  collectHardContracts,
  countHardContractTypes,
  deriveArchiveContracts,
  HARD_CONTRACT_LINE_LIMIT,
  selectHardContracts,
  unregisteredDerivedContracts,
} from "./hard-contract";
import { HOOK_KIND_LABEL, type ChapterBlueprint, type HookKind } from "@/lib/types";
import { containsQuote, extractQuoteAnchors } from "./quote";
import { countUnusableStates } from "./state-quality";
import { COMPLIANCE_CATEGORY_LABEL, scanNovelCompliance, type ComplianceHit } from "./compliance";
import { computePublishLedger } from "@/lib/publish-ledger";
import type { ArchiveJob } from "@/lib/archive-jobs";

/** 「这个角色本人死了」的表述。刻意不含「击杀/击杀数」这类及物动词，避免把杀别人误判成自己死亡。 */
const DEATH_WORDS = /(?:死亡|死了|身亡|阵亡|殒命|殒身|毙命|遇害|被杀|身死|气绝|伏诛|处死|处决|自尽|自刎|殉职|殉难|陨落)/;
/** 复活依据：出现这些词就撤销死亡记录，不判冲突。 */
const REVIVAL_WORDS = /(?:复活|复生|重生|转世|夺舍|借尸|还魂|回魂|诈死|假死|未死|没死|起死回生|死而复生)/;
/** 死后描写：写的是尸体、葬礼、墓碑，人物并没有「又在行动」，不算把死人说活。 */
const CORPSE_WORDS = /(?:尸体|遗体|尸首|尸身|下葬|入土|安葬|葬礼|灵堂|守灵|骨灰|墓碑|追悼|遗物)/;

export type HealthSeverity = "block" | "warn" | "info";

export type HealthIssueCode =
  | "ARCHIVE_MISSING"
  | "ARCHIVE_STALE"
  | "ARCHIVE_WEAK_STATE"
  | "ARCHIVE_JOB_PENDING"
  | "ARCHIVE_JOB_FAILED"
  | "CONFLICT_PENDING"
  | "DEATH_CONFLICT"
  | "HOOK_MISSING"
  | "HOOK_REPEAT"
  | "FORESHADOW_OVERDUE"
  | "FORESHADOW_OVERLOAD"
  | "UNREGISTERED_HARD_FACT"
  | "L0_OVERLOAD"
  | "COMPLIANCE_RISK"
  | "PUBLISH_STALE"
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
  /** 章纲（钩子检查用）；不传则跳过钩子相关的体检项 */
  blueprints?: ChapterBlueprint[];
  /** 作品设置里的「过审追加词表」（平台回传的退稿词）；不传只扫内置词表 */
  complianceWords?: string[];
  /** 更新节奏原文（「日更 4000 字」这类）；不传则跳过断更提醒 */
  updateFreq?: string;
  /** 今天的日期键（YYYY-MM-DD），便于测试固定时间；不传取服务端当天 */
  todayKey?: string;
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

  /* ---------- DEATH_CONFLICT（block）：已记录死亡的人，在后面的档案里又动了 ---------- */
  // 百章连载最典型的崩盘点，也是「体检能算、定稿不看」最该补上的一道闸门。
  // 只认「档案里写了死」这一条硬凭据：角色卡标了已死、但档案里没有死亡记录的，
  // 无法判断他死在第几章（可能第 60 章才死，前 59 章当然在行动），不做判定。
  const orderedArchives = input.archives
    .filter((archive) => archive.status !== "stale")
    .flatMap((archive) => {
      const index = archive.chapterId ? chapterIndexById.get(archive.chapterId) : undefined;
      return index === undefined ? [] : [{ archive, index }];
    })
    .sort((left, right) => left.index - right.index);
  const deathAt = new Map<string, { chapter: number; title: string }>();
  for (const { archive, index } of orderedArchives) {
    for (const item of archive.characterStates) {
      if (!claimIsEstablished(item.claim)) continue;
      const name = item.name.trim();
      const state = item.state.trim();
      if (!name || !state) continue;
      if (REVIVAL_WORDS.test(state)) {
        // 有明确复活依据（复活 / 假死 / 夺舍…）就撤销死亡记录，后续正常行动不算冲突。
        deathAt.delete(name);
        continue;
      }
      if (DEATH_WORDS.test(state)) {
        // 只认第一次：后续档案继续写「已死亡」是正常的账，不是新死讯。
        if (!deathAt.has(name)) deathAt.set(name, { chapter: index, title: archive.chapterTitle });
        continue;
      }
      if (CORPSE_WORDS.test(state)) continue;
      const death = deathAt.get(name);
      if (!death || index <= death.chapter) continue;
      issues.push({
        code: "DEATH_CONFLICT",
        severity: "block",
        message:
          "第 {dead} 章记录「{name}」已死亡，第 {alive} 章档案却记其「{state}」。没有复活依据时这是把死人说活；确属复活，请在正文写明并把角色卡状态改回来",
        messageParams: {
          dead: death.chapter,
          alive: index,
          name,
          state: state.slice(0, 40),
        },
        action: { kind: "chapter", id: archive.chapterId as ID },
      });
    }
  }
  if (deathAt.size > 0 && !issues.some((issue) => issue.code === "DEATH_CONFLICT")) {
    passed.push({ message: "已死亡角色没有在后续档案里继续行动" });
  }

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
  // 「距上次推进」不另存字段：每章档案里的 foreshadows 就是推进的落库记录。
  // 按埋设章起算会把「活了 40 章但一直在推进」的主线伏笔永久标红，告警一多就没人看，
  // 整套提醒随之失效。这里取「埋设章」与「档案里最后一次推进它」中较晚的那个当锚点。
  /**
   * 档案里把同一条伏笔再抄一遍，不算推进。
   * 抽取模板的词表是 planted|advanced|paid|dropped；只有显式写了「已推进 / 已回收」这类状态，
   * 才认为这一章真的动过它。不这么收，「复读旧信息不算推进」就只是一句提示词纪律，
   * 而体检——唯一会提醒这件事的地方——永远数不出来。
   */
  const notAdvanced = (status: string): boolean => {
    const value = status.trim().toLowerCase();
    return value === "" || value === "planted" || value.includes("埋") || value.includes("未推进");
  };
  const lastAdvancedChapterOf = (foreshadow: Foreshadow): number | null => {
    const title = foreshadow.title.trim();
    if (!title) return null;
    let latest: number | null = null;
    for (const archive of input.archives) {
      if (archive.status === "stale") continue;
      const index = archive.chapterId ? chapterIndexById.get(archive.chapterId) : undefined;
      if (index === undefined) continue;
      const entry = archive.foreshadows.find((item) => item.title.trim() === title);
      if (!entry || notAdvanced(entry.status)) continue;
      if (latest === null || index > latest) latest = index;
    }
    return latest;
  };
  const overdueForeshadows: { foreshadow: Foreshadow; age: number }[] = [];
  if (input.currentChapterIndex !== null) {
    for (const foreshadow of input.foreshadows) {
      if (foreshadow.status !== "planted" && foreshadow.status !== "advanced") continue;
      if (!foreshadow.plantedChapterId) continue;
      const planted = chapterIndexById.get(foreshadow.plantedChapterId);
      if (planted === undefined) continue;
      // 推进章可能晚于埋设章，也可能因为插章/挪章序号变化——取两者较晚者，并夹在当前章之前。
      const advanced = lastAdvancedChapterOf(foreshadow);
      const anchor = advanced !== null && advanced > planted ? Math.min(advanced, input.currentChapterIndex) : planted;
      const age = input.currentChapterIndex - anchor;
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

  /* ---------- FORESHADOW_OVERLOAD：活跃伏笔超过清理阈值 ---------- */
  // 此前这条提醒只写进 AI 提示词（context.ts），作者在界面上永远看不到；
  // 体检是作者会主动打开的地方，提醒落在这里才算真的提醒。
  const activeForeshadows = input.foreshadows.filter(
    (foreshadow) => foreshadow.status === "planted" || foreshadow.status === "advanced",
  );
  if (activeForeshadows.length > FORESHADOW_CLEANUP_THRESHOLD) {
    issues.push({
      code: "FORESHADOW_OVERLOAD",
      severity: "warn",
      message: "活跃伏笔 {count} 条，已超过 {limit} 条的清理阈值：先回收或合并一批，再往下埋",
      messageParams: { count: activeForeshadows.length, limit: FORESHADOW_CLEANUP_THRESHOLD },
      details: activeForeshadows.slice(0, 5).map((foreshadow) => foreshadow.title),
    });
  } else if (input.foreshadows.length > 0) {
    passed.push({ message: "活跃伏笔数量在清理阈值内" });
  }

  /* ---------- HOOK_MISSING / HOOK_REPEAT：章末钩子从「提示词自觉」变成可校验 ---------- */
  if (input.blueprints) {
    const blueprintByChapter = new Map(input.blueprints.map((blueprint) => [blueprint.chapterId, blueprint]));
    const ordered = input.chapters
      .map((chapter) => ({ chapter, index: chapterIndexById.get(chapter.id) ?? chapter.orderIndex + 1 }))
      .sort((left, right) => left.index - right.index);
    const hasHook = (chapterId: string): boolean =>
      Boolean(blueprintByChapter.get(chapterId)?.hooks.some((hook) => hook.text.trim()));

    const missing = ordered.filter(
      ({ chapter }) =>
        chapter.status === "done" &&
        stripHtml(chapter.content).trim().length > 0 &&
        !hasHook(chapter.id),
    );
    for (const { chapter, index } of missing.slice(0, MAX_ITEMS_PER_CODE)) {
      issues.push({
        code: "HOOK_MISSING",
        severity: "warn",
        message: "第 {n} 章《{title}》已定稿，但章纲里没有结尾钩子",
        messageParams: { n: index, title: chapter.title },
        action: { kind: "chapter", id: chapter.id },
      });
    }
    if (missing.length === 0 && ordered.some(({ chapter }) => chapter.status === "done")) {
      passed.push({ message: "已定稿的章节，章纲里都写了结尾钩子" });
    }

    // 连续同型：只看标了类型的钩子，取每章第一条带类型的当代表。
    // 一百章连更最典型的手感崩坏就是「章章悬念」，靠人记不住，只能让体检数。
    const typed = ordered.flatMap(({ chapter, index }) => {
      const kind = blueprintByChapter.get(chapter.id)?.hooks.find((hook) => hook.kind)?.kind;
      return kind ? [{ kind: kind as HookKind, index }] : [];
    });
    const runs: { kind: HookKind; from: number; to: number; count: number }[] = [];
    for (const entry of typed) {
      const last = runs[runs.length - 1];
      if (last && last.kind === entry.kind && entry.index === last.to + 1) {
        last.to = entry.index;
        last.count += 1;
      } else {
        runs.push({ kind: entry.kind, from: entry.index, to: entry.index, count: 1 });
      }
    }
    const repeated = runs.filter((run) => run.count >= 3);
    for (const run of repeated) {
      const fromChapter = ordered.find((item) => item.index === run.from)?.chapter;
      issues.push({
        code: "HOOK_REPEAT",
        severity: "warn",
        message: "第 {from}–{to} 章连续 {count} 章都用{label}钩子，读者会疲：这一段至少换一型",
        messageParams: { from: run.from, to: run.to, count: run.count, label: HOOK_KIND_LABEL[run.kind] },
        ...(fromChapter ? { action: { kind: "chapter" as const, id: fromChapter.id } } : {}),
      });
    }
    if (repeated.length === 0 && typed.length > 0) {
      passed.push({ message: "章末钩子没有连续同型" });
    }
  }

  /* ---------- COMPLIANCE_RISK：过审风险（敏感词 / 血腥 / 未成年 / 违禁 / 涉政） ---------- */
  // 规则扫描而不是模型判断：定位要能给到「第几段第几字」，退稿后也要能逐条复盘。
  // 只有未成年人相关记 block（法律红线，定稿闸门会拦）；其余记 warn——
  // 血腥与犯罪题材本身是正常题材，扫到只说明这里会被人工复审盯上，不等于不能写。
  const compliance = scanNovelCompliance(
    chaptersWithContent.map((chapter) => ({ id: chapter.id, title: chapter.title, content: chapter.content })),
    chapterIndexById,
    input.complianceWords ?? [],
  );
  const hitLine = (hit: ComplianceHit): string => {
    const where = `第 ${hit.offset + 1} 字`;
    const kind = COMPLIANCE_CATEGORY_LABEL[hit.category];
    const flag = hit.obfuscated ? "（字间夹了分隔符，平台分词同样能还原）" : "";
    return `「${hit.word}」${where} · ${kind}${flag} · ${hit.snippet}`;
  };
  for (const scan of compliance.chapters.slice(0, MAX_ITEMS_PER_CODE)) {
    const words = [...new Set(scan.hits.map((hit) => hit.word))].slice(0, 3).join("、");
    issues.push({
      code: "COMPLIANCE_RISK",
      severity: scan.severity,
      message: "第 {n} 章《{title}》有 {count} 处过审风险：{words}",
      messageParams: { n: scan.chapterIndex, title: scan.chapterTitle, count: scan.hits.length, words },
      details: scan.hits.slice(0, 4).map(hitLine),
      action: { kind: "chapter", id: scan.chapterId },
    });
  }
  if (compliance.chapters.length > MAX_ITEMS_PER_CODE) {
    issues.push({
      code: "COMPLIANCE_RISK",
      severity: "warn",
      message: "另有 {count} 章命中过审风险词表",
      messageParams: { count: compliance.chapters.length - MAX_ITEMS_PER_CODE },
    });
  }
  if (compliance.chapters.length === 0 && chaptersWithContent.length > 0) {
    passed.push({ message: "成稿没有命中过审风险词表" });
  }

  /* ---------- PUBLISH_STALE：连载台账（存稿还能撑几天 / 是不是该更新了） ---------- */
  // 定稿不等于发布。把两个状态混在一起，作者就永远不知道自己手里还有几天存稿，
  // 断更也就只能事后发现——而断更是掉追读最快的一件事。
  if (input.updateFreq && input.updateFreq.trim()) {
    const todayKey = input.todayKey ?? new Date().toLocaleDateString("sv-SE");
    const ledger = computePublishLedger(input.chapters, input.updateFreq, todayKey);
    if (ledger.overdue && ledger.daysSincePublish !== null) {
      issues.push({
        code: "PUBLISH_STALE",
        severity: "warn",
        message: "已 {days} 天没有发新章，按「{freq}」该更新了（存稿 {buffer} 章）",
        messageParams: {
          days: ledger.daysSincePublish,
          freq: input.updateFreq.trim(),
          buffer: ledger.unpublished,
        },
      });
    } else if (ledger.published > 0 && ledger.cadenceDays > 0) {
      passed.push({
        message: "存稿 {count} 章，按「{freq}」可撑 {days} 天",
        messageParams: { count: ledger.unpublished, freq: input.updateFreq.trim(), days: ledger.bufferDays ?? 0 },
      });
    }
  }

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
