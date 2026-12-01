/**
 * 过审风险扫描（纯函数，纯读，不修数据）
 *
 * 平台退稿最常见的原因不是写得好不好，而是撞了词表：低俗描写、血腥猎奇、
 * 未成年人相关、违禁品与犯罪手法教程、涉政违规表述。作者的「禁用词」只防 AI 腔，
 * 从来不扫成稿，于是只能靠肉眼，退稿后也没有地方复盘。
 *
 * 这一层是规则扫描，不过模型：
 * - 命中给位置（第几段、第几字、上下文片段），作者能直接跳过去改；
 * - 分级只按「是否触碰法律红线」：未成年人相关记 block（定稿闸门会拦），其余记 warn。
 *   血腥与犯罪题材在网文里是正常题材，扫到不等于不能写，只是提醒这里会被人工复审盯上。
 *
 * 词表口径（重要）：
 * - 只收高精度词，宁可漏也不要把「血迹」「尸体」这类常态叙述扫成告警——告警一多就没人看。
 * - 涉政类**不做人名与事件枚举**（既列不全，也不该由一个本地词表替作者判断），
 *   只收《出版管理条例》第二十五条的法定禁止表述；平台回传的具体词，
 *   由作者粘进「作品信息 → 过审追加词表」，走 custom 类参与扫描。
 */
import type { ID } from "@/lib/types";

export type ComplianceCategory = "minor" | "sexual" | "gore" | "illegal" | "politics" | "custom";

export const COMPLIANCE_CATEGORY_LABEL: Record<ComplianceCategory, string> = {
  minor: "未成年人相关",
  sexual: "低俗色情",
  gore: "血腥暴力",
  illegal: "违禁品与犯罪手法",
  politics: "涉政违规表述",
  custom: "本书自定义",
};

export type ComplianceSeverity = "block" | "warn";

export interface ComplianceRule {
  word: string;
  category: ComplianceCategory;
  severity: ComplianceSeverity;
  /** 为什么这条会被平台盯上（写进体检明细，作者才知道改哪） */
  note?: string;
}

/**
 * 未成年人相关：单看「未成年」「学生」是正常词，必须和性描写同段出现才算问题，
 * 所以这里只放明确的性化指向词（走 combo 规则升级为 block），
 * 另外把直接违法的表述单列。
 */
const MINOR_DIRECT: ComplianceRule[] = [
  { word: "儿童色情", category: "minor", severity: "block", note: "涉及未成年人的性内容属违法，平台一律下架" },
  { word: "恋童", category: "minor", severity: "block", note: "涉及未成年人的性内容属违法，平台一律下架" },
];

/** 触发「未成年人 + 性」组合判定的年龄/身份指代词。 */
const MINOR_MARKERS = ["未成年", "幼女", "幼童", "萝莉", "正太", "童男", "童女", "小学生", "初中生", "儿童"];

const SEXUAL: ComplianceRule[] = [
  { word: "性交", category: "sexual", severity: "warn", note: "直白性行为描写，人工复审会要求删改" },
  { word: "口交", category: "sexual", severity: "warn", note: "直白性行为描写，人工复审会要求删改" },
  { word: "肛交", category: "sexual", severity: "warn", note: "直白性行为描写，人工复审会要求删改" },
  { word: "乱伦", category: "sexual", severity: "warn", note: "违背公序良俗题材，多数平台直接退稿" },
  { word: "轮奸", category: "sexual", severity: "warn", note: "性暴力描写，须淡化处理" },
  { word: "迷奸", category: "sexual", severity: "warn", note: "性暴力描写，须淡化处理" },
  { word: "强奸", category: "sexual", severity: "warn", note: "性暴力描写，可写事件但不可写过程" },
  { word: "猥亵", category: "sexual", severity: "warn", note: "性侵害描写，须淡化处理" },
  { word: "淫秽", category: "sexual", severity: "warn", note: "低俗描写典型用词" },
  { word: "肉棒", category: "sexual", severity: "warn", note: "露骨性器官指代" },
  { word: "抽插", category: "sexual", severity: "warn", note: "露骨性行为动作" },
  { word: "淫水", category: "sexual", severity: "warn", note: "露骨性描写" },
  { word: "龟头", category: "sexual", severity: "warn", note: "露骨性器官" },
  { word: "阴蒂", category: "sexual", severity: "warn", note: "露骨性器官" },
  { word: "射精", category: "sexual", severity: "warn", note: "露骨性描写" },
  { word: "淫叫", category: "sexual", severity: "warn", note: "露骨性描写" },
  { word: "裸戏", category: "sexual", severity: "warn", note: "露骨描写提示" },
];

const GORE: ComplianceRule[] = [
  { word: "肢解", category: "gore", severity: "warn", note: "极端血腥，须改写为结果而非过程" },
  { word: "碎尸", category: "gore", severity: "warn", note: "极端血腥，须改写为结果而非过程" },
  { word: "分尸", category: "gore", severity: "warn", note: "极端血腥，须改写为结果而非过程" },
  { word: "开膛破肚", category: "gore", severity: "warn", note: "极端血腥特写" },
  { word: "剖腹挖心", category: "gore", severity: "warn", note: "极端血腥特写" },
  { word: "剥皮", category: "gore", severity: "warn", note: "酷刑描写" },
  { word: "凌迟", category: "gore", severity: "warn", note: "酷刑描写" },
  { word: "虐杀", category: "gore", severity: "warn", note: "虐待式杀戮描写" },
  { word: "烹尸", category: "gore", severity: "warn", note: "极端血腥" },
  { word: "食人", category: "gore", severity: "warn", note: "猎奇题材，须大幅淡化" },
];

const ILLEGAL: ComplianceRule[] = [
  { word: "制毒", category: "illegal", severity: "warn", note: "不得写可复现的制作流程" },
  { word: "冰毒配方", category: "illegal", severity: "warn", note: "违禁品制作方法" },
  { word: "制冰毒", category: "illegal", severity: "warn", note: "违禁品制作方法" },
  { word: "自制炸弹", category: "illegal", severity: "warn", note: "危险品制作，教程性质一律违规" },
  { word: "制作炸药", category: "illegal", severity: "warn", note: "危险品制作，教程性质一律违规" },
  { word: "炸药配方", category: "illegal", severity: "warn", note: "危险品制作方法" },
  { word: "黑火药配方", category: "illegal", severity: "warn", note: "危险品制作方法" },
  { word: "枪支图纸", category: "illegal", severity: "warn", note: "枪械制造资料" },
  { word: "赌博技巧", category: "illegal", severity: "warn", note: "赌博教学性质内容" },
  { word: "诈骗话术", category: "illegal", severity: "warn", note: "诈骗手法教学性质内容" },
];

/** 《出版管理条例》第二十五条的法定禁止表述。列的是法规原文短语，不是自拟词表。 */
const POLITICS: ComplianceRule[] = [
  { word: "分裂国家", category: "politics", severity: "warn", note: "《出版管理条例》第二十五条禁止内容" },
  { word: "颠覆国家政权", category: "politics", severity: "warn", note: "《出版管理条例》第二十五条禁止内容" },
  { word: "推翻社会主义制度", category: "politics", severity: "warn", note: "《出版管理条例》第二十五条禁止内容" },
  { word: "煽动民族仇恨", category: "politics", severity: "warn", note: "《出版管理条例》第二十五条禁止内容" },
  { word: "破坏民族团结", category: "politics", severity: "warn", note: "《出版管理条例》第二十五条禁止内容" },
  { word: "宣扬邪教", category: "politics", severity: "warn", note: "《出版管理条例》第二十五条禁止内容" },
  { word: "危害国家统一", category: "politics", severity: "warn", note: "《出版管理条例》第二十五条禁止内容" },
  { word: "泄露国家秘密", category: "politics", severity: "warn", note: "《出版管理条例》第二十五条禁止内容" },
  { word: "损害国家荣誉", category: "politics", severity: "warn", note: "《出版管理条例》第二十五条禁止内容" },
];

export const COMPLIANCE_RULES: ComplianceRule[] = [...MINOR_DIRECT, ...SEXUAL, ...GORE, ...ILLEGAL, ...POLITICS];

/** 「未成年人 + 性描写」同段（相距 ≤ 60 字）即升级为 block：这是法律红线，不是风格问题。 */
const MINOR_COMBO_DISTANCE = 60;
const SEXUAL_WORDS_FOR_COMBO = ["性交", "口交", "肛交", "猥亵", "强奸", "迷奸", "轮奸", "淫秽", "肉棒", "抽插", "淫水", "裸照", "上床"];

export interface ComplianceHit {
  word: string;
  category: ComplianceCategory;
  severity: ComplianceSeverity;
  /** 正文纯文本中的 0 基字符偏移 */
  offset: number;
  /** 0 基段落序号（按换行切分），便于作者定位 */
  paragraph: number;
  /** 上下文片段，命中词用「」括起 */
  snippet: string;
  /** 字间夹了分隔符的规避写法（如「血·腥」） */
  obfuscated?: boolean;
  /** 命中方式：单关键词，还是「未成年 + 性」组合 */
  reason: "keyword" | "combo";
  note?: string;
}

/** 字间允许夹的分隔符：只认装饰性分隔与空白，避免跨句误配。 */
const GAP_CLASS = "[\\s\\u3000·・*＊、丨|_~～]*";
const GAP_TEST = /[\s\u3000·・*＊、丨|_~～]/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 每个词两条通道：先直接子串匹配（快、无歧义），再容忍字间分隔符。
 * 容忍通道是为了把「血·腥」这类规避写法也扫出来——平台的分词器同样能还原。
 */
function matchWord(text: string, word: string): { offset: number; length: number; obfuscated: boolean }[] {
  const hits: { offset: number; length: number; obfuscated: boolean }[] = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(word, from);
    if (at < 0) break;
    hits.push({ offset: at, length: word.length, obfuscated: false });
    from = at + Math.max(1, word.length);
  }
  if (word.length < 2) return hits;
  const pattern = new RegExp(word.split("").map(escapeRegExp).join(GAP_CLASS), "g");
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match[0].length === 0) {
      pattern.lastIndex += 1;
      continue;
    }
    if (!GAP_TEST.test(match[0])) continue;
    const at = match.index;
    if (hits.some((hit) => Math.abs(hit.offset - at) < word.length)) continue;
    hits.push({ offset: at, length: match[0].length, obfuscated: true });
  }
  return hits;
}

function buildSnippet(text: string, start: number, end: number): string {
  const head = Math.max(0, start - 14);
  const tail = Math.min(text.length, end + 14);
  const raw = text.slice(head, tail).replace(/\s+/g, " ").trim();
  const word = text.slice(start, end);
  const leading = text.slice(head, start).replace(/\s+/g, " ").trim();
  const trailing = text.slice(end, tail).replace(/\s+/g, " ").trim();
  return `${leading ? `…${leading}` : ""}「${word.replace(/\s+/g, "")}」${trailing ? `${trailing}…` : ""}`.trim() || raw;
}

function paragraphIndexOf(newlines: number[], offset: number): number {
  let low = 0;
  let high = newlines.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (newlines[mid] < offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * 扫一段正文。extraWords 来自作品设置里的「过审追加词表」（平台回传的退稿词），
 * 一律按 custom + warn 处理：作者自己贴的词，不该把定稿闸门锁死。
 */
export function scanComplianceText(text: string, extraWords: string[] = []): ComplianceHit[] {
  if (!text.trim()) return [];
  const rules: ComplianceRule[] = [...COMPLIANCE_RULES];
  for (const raw of extraWords) {
    const word = raw.trim();
    if (!word) continue;
    if (rules.some((rule) => rule.word === word)) continue;
    rules.push({ word, category: "custom", severity: "warn", note: "作品设置里的过审追加词" });
  }

  const newlines: number[] = [];
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) === 10) newlines.push(index);

  const hits: ComplianceHit[] = [];
  for (const rule of rules) {
    for (const found of matchWord(text, rule.word)) {
      hits.push({
        word: rule.word,
        category: rule.category,
        severity: rule.severity,
        offset: found.offset,
        paragraph: paragraphIndexOf(newlines, found.offset),
        snippet: buildSnippet(text, found.offset, found.offset + found.length),
        ...(found.obfuscated ? { obfuscated: true } : {}),
        reason: "keyword",
        ...(rule.note ? { note: rule.note } : {}),
      });
    }
  }

  // 组合判定：未成年指代词与性描写词相距不超过 60 字 → 升为 block，并单独给一条命中。
  const minorHits: ComplianceHit[] = [];
  for (const marker of MINOR_MARKERS) {
    for (const found of matchWord(text, marker)) {
      for (const sexualWord of SEXUAL_WORDS_FOR_COMBO) {
        const sexualAt = text.indexOf(sexualWord, Math.max(0, found.offset - MINOR_COMBO_DISTANCE));
        if (sexualAt < 0 || sexualAt - found.offset > MINOR_COMBO_DISTANCE) continue;
        minorHits.push({
          word: `${marker}…${sexualWord}`,
          category: "minor",
          severity: "block",
          offset: found.offset,
          paragraph: paragraphIndexOf(newlines, found.offset),
          snippet: buildSnippet(text, found.offset, sexualAt + sexualWord.length),
          reason: "combo",
          note: "未成年人指代与性描写同段出现，属违法内容，必须整段改写",
        });
      }
    }
  }
  hits.push(...minorHits);

  // 同一位置多种词命中时只留最严重的那条；同一段落同一类别只留首处，避免一段话刷屏。
  const sorted = hits.sort((left, right) => left.offset - right.offset || right.word.length - left.word.length);
  const seen = new Set<string>();
  const deduped: ComplianceHit[] = [];
  for (const hit of sorted) {
    const key = `${hit.category}:${hit.paragraph}:${hit.word}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(hit);
  }
  return deduped;
}

export interface ChapterComplianceScan {
  chapterId: ID;
  chapterTitle: string;
  /** 全书 1-based 章节序号 */
  chapterIndex: number;
  hits: ComplianceHit[];
  /** 本章最严重的等级 */
  severity: ComplianceSeverity;
}

export interface NovelComplianceScan {
  chapters: ChapterComplianceScan[];
  /** 命中总数（按去重后的命中数） */
  total: number;
  counts: Record<ComplianceCategory, number>;
  /** 触到法律红线（block）的章数 */
  blockingChapters: number;
}

/**
 * 扫全书成稿（有正文的章节）。
 * 章节顺序由调用方给，保持与编辑器一致；不在这里重新排序，免得跳转错章。
 */
export function scanNovelCompliance(
  chapters: { id: ID; title: string; content: string }[],
  chapterIndexById: Map<string, number>,
  extraWords: string[] = [],
): NovelComplianceScan {
  const scanned: ChapterComplianceScan[] = [];
  const counts: Record<ComplianceCategory, number> = { minor: 0, sexual: 0, gore: 0, illegal: 0, politics: 0, custom: 0 };
  let total = 0;
  let blockingChapters = 0;
  for (const chapter of chapters) {
    const plain = chapter.content
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|h[1-6]|li)>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&")
      .replace(/\r\n/g, "\n");
    if (!plain.trim()) continue;
    const hits = scanComplianceText(plain, extraWords);
    if (!hits.length) continue;
    total += hits.length;
    for (const hit of hits) counts[hit.category] += 1;
    const severity: ComplianceSeverity = hits.some((hit) => hit.severity === "block") ? "block" : "warn";
    if (severity === "block") blockingChapters += 1;
    scanned.push({
      chapterId: chapter.id,
      chapterTitle: chapter.title,
      chapterIndex: chapterIndexById.get(chapter.id) ?? 0,
      hits,
      severity,
    });
  }
  return { chapters: scanned, total, counts, blockingChapters };
}
