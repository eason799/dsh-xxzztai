/**
 * 章节封存版本——纯函数与哈希。
 *
 * 「不可变」怎么成立：入库时对正文 HTML 原文算 sha256，存进 `content_hash`；
 * 之后每次读取都把 `content` 重新算一遍比对。人和代码都可能改库（备份恢复、手改 sqlite），
 * 但改完哈希就对不上——所以「没被改过」是可复算的事实，而不是一句承诺。
 *
 * 哈希对象是**原文**（含 HTML 标签），不是纯文本：封存要能逐字复原当时的正文，
 * 拿纯文本算哈希会把格式差异悄悄吞掉。
 */
import { createHash } from "node:crypto";
import { htmlToText } from "@/lib/ai/prompts";
import type { ChapterSeal } from "@/lib/types";

export type SealIntegrity = "ok" | "tampered";

export function hashSealContent(content: string): string {
  return createHash("sha256").update(String(content ?? ""), "utf8").digest("hex");
}

export function countSealWords(content: string): number {
  return htmlToText(String(content ?? "")).replace(/\s+/g, "").length;
}

/** 校验封存行本身有没有被改过（不校验它和当前章节是否一致）。 */
export function verifySealIntegrity(seal: Pick<ChapterSeal, "content" | "contentHash">): SealIntegrity {
  return hashSealContent(seal.content) === seal.contentHash ? "ok" : "tampered";
}

/**
 * 封存与当前正文的关系：
 * - current：封存的就是现在这版正文
 * - drifted：正文封存后改过（合法，但必须让人看见「已封存版本 ≠ 当前正文」）
 * - orphan：章节已删除，只剩封存本身
 */
export type SealDrift = "current" | "drifted" | "orphan";

export function sealDrift(seal: Pick<ChapterSeal, "contentHash">, currentContent: string | null): SealDrift {
  if (currentContent === null) return "orphan";
  return hashSealContent(currentContent) === seal.contentHash ? "current" : "drifted";
}

/** 列表里只给摘要，正文按需取——封存可能是几千字一章，列表不需要背这个包。 */
export interface ChapterSealSummary {
  id: string;
  novelId: string;
  chapterId: string | null;
  chapterTitle: string;
  contentHash: string;
  wordCount: number;
  note: string;
  sealedAt: string;
  integrity: SealIntegrity;
}

export function sealSummary(seal: ChapterSeal): ChapterSealSummary {
  return {
    id: seal.id,
    novelId: seal.novelId,
    chapterId: seal.chapterId,
    chapterTitle: seal.chapterTitle,
    contentHash: seal.contentHash,
    wordCount: seal.wordCount,
    note: seal.note,
    sealedAt: seal.sealedAt,
    integrity: verifySealIntegrity(seal),
  };
}
