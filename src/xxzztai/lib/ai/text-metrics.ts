/**
 * 文本度量（P1-1）：只读、纯函数、不调用模型。
 *
 * 目的不是给章节打分，而是让「节奏 / 注水」第一次有可复算的数：
 * 每章 6 项指标 + 全书分布，离群章用 z 分数标出来，作者自己判断要不要改。
 * 口径写死在这里，API 与面板都只消费这里的结果，避免两处各算一套。
 */

export const TEXT_METRIC_KEYS = [
  "dialogueRatio",
  "avgSentenceLen",
  "sentenceLenStd",
  "avgParagraphLen",
  "repeatedPhraseRatio",
  "sensoryDensity",
] as const;

export type TextMetricKey = (typeof TEXT_METRIC_KEYS)[number];

export interface ChapterTextMetrics {
  /** 引号内文字占全文的百分比（0-100） */
  dialogueRatio: number;
  /** 平均句长（字） */
  avgSentenceLen: number;
  /** 句长标准差（字）：越大越长短交错 */
  sentenceLenStd: number;
  /** 平均段长（字） */
  avgParagraphLen: number;
  /** 高频四字片段覆盖全文的百分比（0-100），越高越像复读/注水 */
  repeatedPhraseRatio: number;
  /** 感官词密度（每千字出现次数） */
  sensoryDensity: number;
  charCount: number;
  sentenceCount: number;
  paragraphCount: number;
}

export interface MetricDistribution {
  mean: number;
  std: number;
  min: number;
  max: number;
  p10: number;
  p50: number;
  p90: number;
}

export interface ChapterMetricRow {
  chapterId: string;
  title: string;
  orderIndex: number;
  status: string;
  wordCount: number;
  metrics: ChapterTextMetrics;
  /** 该章超出全书分布 ±2σ 的指标 */
  outlierMetrics: TextMetricKey[];
  /** 体量离群：不足中位数 60% 或超过 160% */
  lengthOutlier: "short" | "long" | null;
}

export interface NovelTextMetrics {
  chapters: ChapterMetricRow[];
  distribution: Record<TextMetricKey, MetricDistribution>;
  outliers: { chapterId: string; title: string; metrics: TextMetricKey[] }[];
  summary: {
    chapterCount: number;
    measuredCount: number;
    totalChars: number;
    medianChars: number;
  };
}

const SENSORY_WORDS = [
  // 视觉
  "看", "望", "见", "亮", "暗", "光", "影", "色", "闪", "盯", "眯",
  // 听觉
  "听", "响", "声", "静", "喊", "叫", "吼", "喘", "咳", "叹",
  // 触觉 / 体感
  "冷", "热", "湿", "潮", "硬", "软", "疼", "烫", "冰", "风", "雨",
  // 嗅觉 / 味觉
  "香", "臭", "腥", "苦", "甜", "呛", "烟", "味",
];

function compact(text: string): string {
  return text.replace(/\s+/g, "");
}

/** 只留汉字/字母/数字：对话占比与感知密度的分母用「纯文字」，标点不参与。 */
function visible(text: string): string {
  return text.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, "");
}

/**
 * 正文在库里是 HTML（<p>…</p>）。度量只看字，先把标签换行、再剥标签，
 * 否则标签字数会把段长、句长全部撑大。
 */
export function plainChapterText(content: string): string {
  return (content ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&");
}

function splitSentences(text: string): string[] {
  const matches = text.match(/[^。！？!?…\n]+[。！？!?…]*/g) ?? [];
  return matches.map((item) => visible(item)).filter((item) => item.length > 0);
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((item) => visible(item))
    .filter((item) => item.length > 0);
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, value) => acc + value, 0) / values.length;
}

function std(values: number[]): number {
  if (values.length === 0) return 0;
  const avg = mean(values);
  return Math.sqrt(values.reduce((acc, value) => acc + (value - avg) ** 2, 0) / values.length);
}

function percentile(values: number[], ratio: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * ratio)));
  return sorted[index];
}

function round(value: number, digits = 1): number {
  const base = 10 ** digits;
  return Math.round(value * base) / base;
}

function dialogueRatio(text: string, charCount: number): number {
  if (charCount === 0) return 0;
  let inside = 0;
  const pattern = /“([^”]{1,600})”|「([^」]{1,600})」/g;
  for (const match of text.matchAll(pattern)) {
    inside += visible(match[1] ?? match[2] ?? "").length;
  }
  return round((inside / charCount) * 100);
}

/**
 * 高频片段覆盖率。
 * 不做中文分词：固定取 4 字滑窗，统计出现 ≥3 次的片段，按「片段字数 × 次数」计覆盖。
 * 这个数只用来抓「同一句话反复说」的注水，不承担语义判断。
 */
function repeatedPhraseRatio(text: string): number {
  const chars = compact(text).replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, "");
  if (chars.length < 40) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i + 4 <= chars.length; i += 1) {
    const gram = chars.slice(i, i + 4);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  const repeated = [...counts.values()].filter((count) => count >= 3);
  if (repeated.length === 0) return 0;
  const covered = repeated.reduce((acc, count) => acc + count * 4, 0);
  return round(Math.min(100, (covered / chars.length) * 100));
}

function sensoryDensity(text: string, charCount: number): number {
  if (charCount === 0) return 0;
  const lexicon = new Set(SENSORY_WORDS);
  let hits = 0;
  for (const char of text) {
    if (lexicon.has(char)) hits += 1;
  }
  return round((hits / charCount) * 1000);
}

/** 单章指标：纯函数，输入正文原文，输出六项 + 基础计数。 */
export function analyzeChapterText(content: string): ChapterTextMetrics {
  const text = plainChapterText(content);
  const chars = visible(text);
  // 与界面字数同口径（含标点）：这个数字会直接出现在「本章体量偏短」的提示里，
  // 两边差 8% 时作者只会以为面板算错了。
  const charCount = Array.from(compact(text)).length;
  const sentences = splitSentences(text);
  const paragraphs = splitParagraphs(text);
  const lengths = sentences.map((item) => item.length);
  return {
    dialogueRatio: dialogueRatio(text, charCount),
    avgSentenceLen: round(mean(lengths)),
    sentenceLenStd: round(std(lengths)),
    avgParagraphLen: round(mean(paragraphs.map((item) => item.length))),
    repeatedPhraseRatio: repeatedPhraseRatio(text),
    sensoryDensity: sensoryDensity(chars, chars.length),
    charCount,
    sentenceCount: sentences.length,
    paragraphCount: paragraphs.length,
  };
}

function distributionOf(values: number[]): MetricDistribution {
  return {
    mean: round(mean(values), 2),
    std: round(std(values), 2),
    min: round(values.length ? Math.min(...values) : 0, 1),
    max: round(values.length ? Math.max(...values) : 0, 1),
    p10: round(percentile(values, 0.1), 1),
    p50: round(percentile(values, 0.5), 1),
    p90: round(percentile(values, 0.9), 1),
  };
}

export interface NovelMetricsInput {
  chapters: { id: string; title: string; orderIndex: number; status: string; wordCount: number; content: string }[];
}

/**
 * 全书度量：逐章算指标，再算分布与离群。
 * 章数少于 5 时只给分布，不标离群（样本太小，z 分数没有意义）。
 */
export function buildNovelTextMetrics(input: NovelMetricsInput): NovelTextMetrics {
  const rows = input.chapters.map((chapter) => ({
    chapterId: chapter.id,
    title: chapter.title,
    orderIndex: chapter.orderIndex,
    status: chapter.status,
    wordCount: chapter.wordCount,
    metrics: analyzeChapterText(chapter.content ?? ""),
    outlierMetrics: [] as TextMetricKey[],
    lengthOutlier: null as "short" | "long" | null,
  }));

  const measured = rows.filter((row) => row.metrics.charCount > 0);
  const distribution = {} as Record<TextMetricKey, MetricDistribution>;
  for (const key of TEXT_METRIC_KEYS) {
    distribution[key] = distributionOf(measured.map((row) => row.metrics[key]));
  }

  const charValues = measured.map((row) => row.metrics.charCount);
  const medianChars = Math.round(percentile(charValues, 0.5));

  if (measured.length >= 5) {
    for (const row of measured) {
      for (const key of TEXT_METRIC_KEYS) {
        const dist = distribution[key];
        if (dist.std <= 0) continue;
        const z = (row.metrics[key] - dist.mean) / dist.std;
        if (Math.abs(z) >= 2) row.outlierMetrics.push(key);
      }
      if (medianChars > 0) {
        if (row.metrics.charCount < medianChars * 0.5) row.lengthOutlier = "short";
        else if (row.metrics.charCount > medianChars * 2) row.lengthOutlier = "long";
      }
    }
  }

  const outliers = rows
    .filter((row) => row.outlierMetrics.length > 0 || row.lengthOutlier)
    .map((row) => ({ chapterId: row.chapterId, title: row.title, metrics: row.outlierMetrics }));

  return {
    chapters: rows,
    distribution,
    outliers,
    summary: {
      chapterCount: rows.length,
      measuredCount: measured.length,
      totalChars: measured.reduce((acc, row) => acc + row.metrics.charCount, 0),
      medianChars,
    },
  };
}

export const TEXT_METRIC_LABEL: Record<TextMetricKey, string> = {
  dialogueRatio: "对话占比",
  avgSentenceLen: "平均句长",
  sentenceLenStd: "句长波动",
  avgParagraphLen: "平均段长",
  repeatedPhraseRatio: "重复片段",
  sensoryDensity: "感官密度",
};

export const TEXT_METRIC_UNIT: Record<TextMetricKey, string> = {
  dialogueRatio: "%",
  avgSentenceLen: "字",
  sentenceLenStd: "字",
  avgParagraphLen: "字",
  repeatedPhraseRatio: "%",
  sensoryDensity: "‰",
};
