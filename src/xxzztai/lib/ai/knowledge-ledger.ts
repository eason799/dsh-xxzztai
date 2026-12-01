/**
 * 认知账本：跨章投影 + 闭集逐字比对（纯函数，禁止 node:sqlite / server 依赖）
 *
 * 为什么要有它：角色「开天眼」是长篇最常见的崩坏——第 3 章他还不知道父亲的死因，
 * 第 4 章就把它当已知事实去质问凶手。这件事不能靠审校提示词「注意知情权」，
 * 那只是软审：模型每次读几万字上下文，漏一条没人知道漏了。
 *
 * 做法（与 StoryForge 同口径）：
 * - 档案每章记两类事件：knowledge（谁对「什么」得知 / 误信 / 遗忘 / 纠正）、
 *   knowledgeUse（正文里谁动用某条认知去行动或说破，附逐字引文）；
 * - 写第 N 章时，把第 1..N-1 章的事件按章序投影成「本章之前他知道什么」；
 * - 正文里每处 knowledgeUse，用闭集键去投影里查：查不到 → 提前知情；查到的状态是误信
 *   → 他仍信错的，却在按真实命题行动。两条都是硬结论，不经过模型判断。
 *
 * 边界（别把它当成万灵药）：
 * - 只认逐字引文。引文在正文里找不到就不判（抽取可能出错，宁可漏报不误报）；
 * - 「同一章里先得知、后动用」不判：一次抽取拿不到句内先后，宁可放过同章；
 * - stale 档案（正文改过还没重抽）不参与投影——拿过期事实判「他早该知道」是二次伤害；
 * - 误信也要能说清「误的是什么」：belief 为空时只按 state 判，不编内容。
 */
import type { KnowledgeAction, KnowledgeEvent, KnowledgeUse, StoryArchive } from "@/lib/types";
import { containsQuote } from "./quote";

/** 一章档案里的一对（角色名, 认知键）就是账本主键；同一件事在全书必须用同一个键。 */
export function knowledgeKey(name: string, key: string): string {
  return `${name.trim()}｜${key.trim()}`;
}

export interface ProjectedKnowledge {
  name: string;
  key: string;
  /** 事件之后他应当相信的命题 */
  statement: string;
  /** 截至本章之前的状态：known 真知 / mistaken 仍误信 */
  state: "known" | "mistaken";
  /** mistaken 时他信的错误内容（空字符串表示抽取没给） */
  belief: string;
  /** 最后一次改变这条认知的章号（全书序号） */
  chapter: number;
  /** 那次变化的逐字引文（可能为空） */
  quote: string;
}

export interface KnowledgeBoundaryFinding {
  name: string;
  key: string;
  /** 正文里那句话（逐字） */
  quote: string;
  kind: "unlearned" | "mistaken";
  /** 该认知截至本章之前的状态；null = 投影里根本没有这条 */
  chapter: number | null;
  /** 中文原因，直接给作者看（与档案冲突同栏展示） */
  reason: string;
}

export interface KnowledgeBoundaryResult {
  findings: KnowledgeBoundaryFinding[];
  /** 引文在正文里找不到而放过的条数 */
  skipped: number;
  /** 「同一章先得知后动用」而放过的条数 */
  sameChapter: number;
}

interface ProjectInput {
  archives: StoryArchive[];
  chapterIndexById: Map<string, number>;
  /** 只投影「本章之前」；null = 全书（审稿/体检用） */
  beforeChapterIndex: number | null;
}

/**
 * 按章序投影认知账本。
 * 排除 stale 档案：过期档案记的「他知道了」可能已经被正文改掉，拿它当事实会误判。
 */
export function projectKnowledgeLedger({ archives, chapterIndexById, beforeChapterIndex }: ProjectInput): ProjectedKnowledge[] {
  const ordered = archives
    .flatMap((archive) => {
      const index = archive.chapterId ? chapterIndexById.get(archive.chapterId) : undefined;
      if (index === undefined) return [];
      if (archive.status === "stale") return [];
      if (beforeChapterIndex !== null && index >= beforeChapterIndex) return [];
      return [{ archive, index }];
    })
    .sort((left, right) => left.index - right.index || (left.archive.createdAt ?? "").localeCompare(right.archive.createdAt ?? ""));

  const ledger = new Map<string, ProjectedKnowledge>();
  for (const { archive, index } of ordered) {
    for (const event of archive.knowledge ?? []) {
      const name = event.name.trim();
      const key = event.key.trim();
      if (!name || !key) continue;
      const id = knowledgeKey(name, key);
      const action: KnowledgeAction = event.action;
      if (action === "forget") {
        ledger.delete(id);
        continue;
      }
      const statement = event.statement.trim();
      // 得知/纠正却没给命题：留给下一章再说，别用空命题覆盖掉已知
      if (action !== "mislearn" && !statement) continue;
      if (action === "mislearn" && !statement && !(event.belief ?? "").trim()) continue;
      ledger.set(id, {
        name,
        key,
        statement,
        state: action === "mislearn" ? "mistaken" : "known",
        belief: action === "mislearn" ? (event.belief ?? "").trim() : "",
        chapter: index,
        quote: (event.quote ?? "").trim(),
      });
    }
  }
  return [...ledger.values()].sort((left, right) => left.name.localeCompare(right.name, "zh") || left.key.localeCompare(right.key, "zh"));
}

/** 注入上下文 / 提示词的账本文本。上限按条数截断，避免账本吃掉正文预算。 */
export function formatKnowledgeLedger(entries: ProjectedKnowledge[], limit = 120): string {
  if (!entries.length) return "";
  const lines = entries.slice(0, Math.max(1, limit)).map((entry) => entry.state === "mistaken"
    ? `- ${entry.name} 误以为〔${entry.key}〕：${entry.belief || "（未记录具体误信内容）"}（真实：${entry.statement || "（未记录）"}；第 ${entry.chapter} 章起）`
    : `- ${entry.name} 知道〔${entry.key}〕：${entry.statement}（第 ${entry.chapter} 章起）`);
  if (entries.length > limit) lines.push(`- （账本还有 ${entries.length - limit} 条，按 chapter 顺序截断）`);
  return `【角色认知账本 · 截至本章之前】\n${lines.join("\n")}\n（写作口径：账上有才算他知道；标「误以为」的一律按他信的内容写，不许让他点破真相；账上没有的事，他不能拿来当已知事实。）`;
}

/**
 * 逐字比对：正文里每处「他据此行动」是否在他该知道的范围内。
 * 只认 quote 能在正文里逐字找到的条目；同一章里刚得知就动用的放过（见文件头「边界」）。
 */
export function checkKnowledgeBoundary(
  text: string,
  uses: KnowledgeUse[],
  projected: ProjectedKnowledge[],
  currentChapterEvents: KnowledgeEvent[] = [],
): KnowledgeBoundaryResult {
  const findings: KnowledgeBoundaryFinding[] = [];
  const byKey = new Map(projected.map((entry) => [knowledgeKey(entry.name, entry.key), entry]));
  const gainedHere = new Set(
    currentChapterEvents
      .filter((event) => event.action === "learn" || event.action === "correct")
      .map((event) => knowledgeKey(event.name, event.key)),
  );
  let skipped = 0;
  let sameChapter = 0;
  for (const use of uses) {
    const quote = (use.quote ?? "").trim();
    const name = (use.name ?? "").trim();
    const key = (use.key ?? "").trim();
    if (!quote || !name || !key) continue;
    if (!containsQuote(text, quote)) {
      skipped += 1;
      continue;
    }
    const id = knowledgeKey(name, key);
    const entry = byKey.get(id);
    if (!entry) {
      if (gainedHere.has(id)) {
        sameChapter += 1;
        continue;
      }
      findings.push({
        name,
        key,
        quote,
        kind: "unlearned",
        chapter: null,
        reason: `正文这里${name}已经在用「${key}」，但截至本章之前没有任何一章记过他获知这件事——按档案属于提前知情。`,
      });
      continue;
    }
    if (entry.state === "mistaken") {
      findings.push({
        name,
        key,
        quote,
        kind: "mistaken",
        chapter: entry.chapter,
        reason: `第 ${entry.chapter} 章起${name}仍误以为「${entry.belief || entry.key}」，正文这里却在按真实命题（${entry.statement || "见档案"}）行动。`,
      });
    }
  }
  // 同一条（角色+键+引文）只报一次：一章里同一句被抽两遍是常见噪音
  const unique = new Map(findings.map((finding) => [`${knowledgeKey(finding.name, finding.key)}｜${finding.quote}`, finding]));
  return { findings: [...unique.values()], skipped, sameChapter };
}
