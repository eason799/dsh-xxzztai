/**
 * 语言基因卡回填（P1-2）
 *
 * 不调用模型：直接从正文里把「这个角色说过的对白」和「名字附近反复出现的动作」捞出来，
 * 给作者一组可勾选的候选。语言基因是 L0 硬约束，宁可少填、由作者确认，也不让模型编。
 */

import type { Character } from "@/lib/types";
import { plainChapterText } from "./text-metrics";

export interface SpeechDialogueLine {
  text: string;
  chapterId: string;
  chapterTitle: string;
  orderIndex: number;
}

export interface SpeechCandidate {
  text: string;
  /** 出现在多少条不同的对白里 */
  lines: number;
}

export interface SpeechSuggestion {
  rhythm: string;
  catchphrases: SpeechCandidate[];
  actions: SpeechCandidate[];
  forbidden: string[];
  sample: SpeechDialogueLine[];
  stats: {
    chapterCount: number;
    lineCount: number;
    avgLength: number;
    shortRatio: number;
    questionRatio: number;
  };
}

function namesOf(character: Character): string[] {
  return [character.name, ...character.aliases].map((item) => item.trim()).filter(Boolean);
}

function paragraphsOf(content: string): string[] {
  return plainChapterText(content)
    .split(/\n+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function quotesIn(paragraph: string): string[] {
  const out: string[] = [];
  const pattern = /“([^”]{1,600})”|「([^」]{1,600})」/g;
  for (const match of paragraph.matchAll(pattern)) {
    const text = (match[1] ?? match[2] ?? "").trim();
    if (text) out.push(text);
  }
  return out;
}

function mentions(paragraph: string, names: string[]): boolean {
  return names.some((name) => paragraph.includes(name));
}

/** 找出属于该角色的对白：段落里出现名字/别名，或上一段是名字署名后紧跟的引号段。 */
export function collectCharacterDialogue(
  character: Character,
  chapters: { id: string; title: string; orderIndex: number; content: string }[],
): SpeechDialogueLine[] {
  const names = namesOf(character);
  const lines: SpeechDialogueLine[] = [];
  for (const chapter of chapters) {
    let previousMentions = false;
    for (const paragraph of paragraphsOf(chapter.content)) {
      const quotes = quotesIn(paragraph);
      if (quotes.length === 0) {
        previousMentions = mentions(paragraph, names);
        continue;
      }
      if (mentions(paragraph, names) || previousMentions) {
        for (const text of quotes) {
          lines.push({
            text,
            chapterId: chapter.id,
            chapterTitle: chapter.title,
            orderIndex: chapter.orderIndex,
          });
        }
      }
      previousMentions = false;
    }
    if (lines.length >= 160) break;
  }
  return lines.slice(0, 160);
}

const CATCH_STOP = [
  "我们", "你们", "他们", "什么", "怎么", "这个", "那个", "一个", "没有", "就是", "不是",
  "可以", "已经", "还是", "但是", "因为", "所以", "如果", "现在", "自己", "知道", "觉得",
];

/** 日期、数量、序数这类高频片段不是口头禅。 */
const CATCH_DENY = /[0-9年月日号第十百千万亿]/;

/** 对白里跨行反复出现的 2–4 字片段，按「出现在几条不同对白」排序。 */
function catchphrasesOf(lines: string[], names: string[]): SpeechCandidate[] {
  const docFreq = new Map<string, number>();
  for (const line of lines) {
    const clean = line.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, "");
    if (clean.length < 2) continue;
    const seen = new Set<string>();
    for (let size = 2; size <= 4; size += 1) {
      for (let i = 0; i + size <= clean.length; i += 1) {
        const gram = clean.slice(i, i + size);
        if (CATCH_DENY.test(gram)) continue;
        if (CATCH_STOP.some((word) => gram.includes(word))) continue;
        seen.add(gram);
      }
    }
    for (const gram of seen) docFreq.set(gram, (docFreq.get(gram) ?? 0) + 1);
  }

  const candidates = [...docFreq.entries()]
    .filter(([gram, count]) => count >= 3 && gram.length >= 2)
    .filter(([gram]) => !/的$|什$|为$/.test(gram))
    .filter(([gram]) => !(names.some((name) => name[0] === gram[0]) && /^.[家氏老小]/.test(gram)))
    .map(([text, count]) => ({ text, lines: count }));

  // 去掉被更长片段完全覆盖的短片段
  const kept: SpeechCandidate[] = [];
  for (const candidate of candidates.sort((a, b) => b.text.length - a.text.length || b.lines - a.lines)) {
    if (kept.some((item) => item.text.includes(candidate.text) && item.lines >= candidate.lines)) continue;
    kept.push(candidate);
  }
  return kept.slice(0, 6);
}

const ACTION_VERBS = [
  "敲", "摸", "揉", "搓", "捏", "攥", "拍", "叹", "咳", "皱", "眯", "垂", "抬", "低",
  "笑", "咬", "缩", "抖", "摇", "点", "摆", "转", "蹲", "站", "靠", "退", "停", "看", "盯",
];

/** 名字附近反复出现的动作短语；只作为候选，不自动写入。 */
function actionsOf(
  character: Character,
  chapters: { id: string; title: string; content: string }[],
): SpeechCandidate[] {
  const names = namesOf(character);
  const chapterHits = new Map<string, Set<string>>();
  for (const chapter of chapters) {
    for (const paragraph of paragraphsOf(chapter.content)) {
      if (!mentions(paragraph, names)) continue;
      const pattern = new RegExp(`(${ACTION_VERBS.join("|")})[^，。！？；：\\n]{0,5}`, "g");
      for (const match of paragraph.matchAll(pattern)) {
        const phrase = match[0].trim();
        if (phrase.length < 3) continue;
        if (names.some((name) => phrase.includes(name))) continue;
        if (!chapterHits.has(phrase)) chapterHits.set(phrase, new Set());
        chapterHits.get(phrase)!.add(chapter.id);
      }
    }
  }
  return [...chapterHits.entries()]
    .filter(([, chaptersHit]) => chaptersHit.size >= 2)
    .map(([text, chaptersHit]) => ({ text, lines: chaptersHit.size }))
    .sort((a, b) => b.lines - a.lines || b.text.length - a.text.length)
    .slice(0, 5);
}

function rhythmOf(lines: string[]): { rhythm: string; stats: SpeechSuggestion["stats"] } {
  const lengths = lines.map((line) => line.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, "").length);
  const total = lengths.length;
  const avg = total ? Math.round((lengths.reduce((acc, n) => acc + n, 0) / total) * 10) / 10 : 0;
  const shortRatio = total ? Math.round((lengths.filter((n) => n > 0 && n <= 8).length / total) * 100) : 0;
  const questionRatio = total ? Math.round((lines.filter((line) => /[？?]/.test(line)).length / total) * 100) : 0;
  if (!total) return { rhythm: "", stats: { chapterCount: 0, lineCount: 0, avgLength: 0, shortRatio: 0, questionRatio: 0 } };
  const pace = avg <= 10 ? "偏快、偏短" : avg >= 22 ? "偏慢、偏长" : "中等句长";
  return {
    rhythm: `对白平均 ${avg} 字，${pace}；短句（≤8 字）占 ${shortRatio}%，问句占 ${questionRatio}%。`,
    stats: { chapterCount: 0, lineCount: total, avgLength: avg, shortRatio, questionRatio },
  };
}

export function suggestSpeechProfile(
  character: Character,
  chapters: { id: string; title: string; orderIndex: number; content: string }[],
): SpeechSuggestion {
  const lines = collectCharacterDialogue(character, chapters);
  const texts = lines.map((line) => line.text);
  const { rhythm, stats } = rhythmOf(texts);
  return {
    rhythm,
    catchphrases: catchphrasesOf(texts, namesOf(character)),
    actions: actionsOf(character, chapters),
    forbidden: [],
    sample: lines.slice(0, 8),
    stats: { ...stats, chapterCount: new Set(lines.map((line) => line.chapterId)).size, lineCount: lines.length },
  };
}
