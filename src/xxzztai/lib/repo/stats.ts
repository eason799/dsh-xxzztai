/**
 * 小说写作台数据层 —— 字数统计、全文检索、故事时间线 & 世界快照。
 * 由 repo.ts 拆分而来：这些工具只在 lib/repo/ 内部使用，对外经 lib/repo 的 barrel 导出。
 */
import { uid } from "@/lib/ui/cn"
import { listNovels, listChapters, chapterOrderIndexMap, getNovel, listVolumes } from "./novels"
import { getAiLogFailures, getEffectiveAiPricing } from "./chat"
import { resolveStage } from "@/lib/ai/stage"
import { n, s } from "./shared"
import { run, get, Row, all, nowIso, parseJson, toJson, tx } from "@/lib/db"
import { dayKey, dayStart, shiftDays, parseDay, isNextDay, startOfWeek, wordRows, novelWordRows, type WordRow } from "./writing-log"
import type { ID, StoryTimeline, SnapshotEntity, SnapshotEvent, WorldSnapshot, TimelineChapterEntry, TimelineFacts, DashboardStats, SearchResult, AiStageSpend, WritingStats, WritingDay, WritingWeek, WritingVolumeForecast, WritingNovelForecast, WritingHistory, WritingHistoryBucket, WritingBookShare, WritingRange, WritingYearReview, WritingPlan, WritingReminder, WritingMonthRecap, WritingMonthTopBook, Chapter, Novel } from "@/lib/types"

/* ============================== 字数统计 ============================== */

/** 近 N 天逐日序列：没有写字的那天补 0，图表才不会有「空洞」 */
function dailySeries(rows: WordRow[], days: number, now = new Date()): (WritingDay & { aiTokens: number })[] {
  const map = new Map(rows.map((row) => [row.date, row]));
  const today = dayStart(now);
  return Array.from({ length: days }, (_, index) => {
    const date = dayKey(shiftDays(today, index - (days - 1)));
    const row = map.get(date);
    return { date, words: row?.words ?? 0, aiTokens: row?.aiTokens ?? 0 };
  });
}

/** 近 N 周逐周字数：周一起算，没写的周补 0 */
function weeklySeries(rows: WordRow[], weeks: number, now = new Date()): WritingWeek[] {
  const map = new Map(rows.map((row) => [row.date, row.words]));
  const current = startOfWeek(now);
  return Array.from({ length: weeks }, (_, index) => {
    const start = shiftDays(current, (index - (weeks - 1)) * 7);
    let words = 0;
    for (let day = 0; day < 7; day += 1) {
      const key = dayKey(shiftDays(start, day));
      if (key > dayKey(now)) break;
      words += map.get(key) ?? 0;
    }
    return { start: dayKey(start), words };
  });
}

/**
 * 连续写作天数。今天还没动笔时从昨天往回数：上午打开界面不该看到「连续 0 天」，
 * 那会让人以为昨天写的白写了。
 *
 * 「写没写」看的是当天有没有改动（words !== 0），不是净增字数为正：
 * 大改一章、删得比写得多，那天依然是在写。
 */
function computeStreaks(rows: { date: string; words: number }[], today: string): { current: number; longest: number } {
  const active = new Set(rows.filter((row) => row.words !== 0).map((row) => row.date));
  let longest = 0;
  let run = 0;
  let previous = "";
  for (const date of [...active].sort()) {
    if (previous && isNextDay(previous, date)) run += 1;
    else run = 1;
    previous = date;
    longest = Math.max(longest, run);
  }
  let current = 0;
  let cursor = active.has(today) ? today : dayKey(shiftDays(parseDay(today), -1));
  while (active.has(cursor)) {
    current += 1;
    cursor = dayKey(shiftDays(parseDay(cursor), -1));
  }
  return { current, longest };
}

/** 章纲默认目标字数（chapter_blueprints.target_words 的默认值），没写章纲的章节按它估待写字数 */
const DEFAULT_CHAPTER_WORDS = 2500;

function sumRange(series: WritingDay[], days: number): number {
  return series.slice(-days).reduce((acc, day) => acc + day.words, 0);
}

/** 把待写字数折成「还要几天 + 哪天写完」；没有速度时如实给 null，不编一个日期 */
function forecast(remainingWords: number, pace: number, now: Date): { etaDays: number | null; etaDate: string | null } {
  if (remainingWords <= 0 || pace <= 0) return { etaDays: null, etaDate: null };
  const etaDays = Math.ceil(remainingWords / pace);
  return { etaDays, etaDate: dayKey(shiftDays(now, etaDays)) };
}

/** 单章待写字数：没动笔的按章纲目标（没有章纲时按均章长），动过的按目标减去已写 */
function chapterRemaining(chapter: Chapter, target: number, fallback: number): number {
  if (chapter.wordCount <= 0) return target > 0 ? target : fallback;
  return Math.max(0, target - chapter.wordCount);
}

function novelForecast(novelId: ID, pace: number, now: Date): WritingNovelForecast | null {
  const novel = getNovel(novelId);
  if (!novel) return null;
  const volumes = listVolumes(novelId);
  const chapters = listChapters(novelId, false);
  const targets = new Map<string, number>();
  for (const row of all<Row>("SELECT chapter_id, target_words FROM chapter_blueprints WHERE novel_id = ?", [novelId])) {
    targets.set(s(row.chapter_id), n(row.target_words));
  }
  const written = chapters.filter((chapter) => chapter.wordCount > 0);
  const avgChapterWords = written.length > 0
    ? Math.round(written.reduce((sum, chapter) => sum + chapter.wordCount, 0) / written.length)
    : 0;
  const fallback = avgChapterWords > 0 ? avgChapterWords : DEFAULT_CHAPTER_WORDS;

  const build = (id: string, title: string, list: Chapter[]): WritingVolumeForecast => {
    const words = list.reduce((sum, chapter) => sum + chapter.wordCount, 0);
    const targetWords = list.reduce((sum, chapter) => sum + (targets.get(chapter.id) ?? 0), 0);
    const remainingWords = list.reduce(
      (sum, chapter) => sum + chapterRemaining(chapter, targets.get(chapter.id) ?? 0, fallback),
      0,
    );
    return {
      id,
      title,
      chapters: list.length,
      writtenChapters: list.filter((chapter) => chapter.wordCount > 0).length,
      words,
      targetWords,
      remainingWords,
      ...forecast(remainingWords, pace, now),
    };
  };

  const volumeForecasts = volumes.map((volume) =>
    build(volume.id, volume.title, chapters.filter((chapter) => chapter.volumeId === volume.id)),
  );
  const loose = chapters.filter((chapter) => chapter.volumeId === null || !volumes.some((volume) => volume.id === chapter.volumeId));
  const looseForecast = build("", "", loose);

  const words = chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0);
  const planned = volumeForecasts.reduce((sum, item) => sum + item.remainingWords, 0) + looseForecast.remainingWords;
  const remainingWords = novel.wordGoal > 0 ? Math.max(0, novel.wordGoal - words) : planned;

  return {
    id: novel.id,
    title: novel.title,
    words,
    wordGoal: novel.wordGoal,
    targetChapters: novel.targetChapters,
    chapters: chapters.length,
    doneChapters: chapters.filter((chapter) => chapter.status === "done").length,
    openChapters: chapters.filter((chapter) => chapter.wordCount <= 0).length,
    avgChapterWords,
    remainingWords,
    ...forecast(remainingWords, pace, now),
    volumes: volumeForecasts,
    looseChapters: looseForecast.chapters,
    looseWords: looseForecast.words,
    looseRemainingWords: looseForecast.remainingWords,
  };
}

export function getWritingStats(novelId?: ID): WritingStats {
  const now = new Date();
  const rows = wordRows();
  const series = dailySeries(rows, 90, now);
  const streaks = computeStreaks(rows, dayKey(now));
  const last7 = sumRange(series, 7);
  const last30 = sumRange(series, 30);
  const best = rows.reduce<WordRow | null>((best, row) => (row.words > 0 && row.words > (best?.words ?? 0) ? row : best), null);
  // 净删字的那几天会把日均拉成负数：日均给 0（= 没有速度、没有预估），而不是负速度
  const pace7 = Math.max(0, Math.round(last7 / 7));
  const pace30 = Math.max(0, Math.round(last30 / 30));
  // 作品页上的「日均 / 预计完成 / 慢下来」都该看这本书自己的流水；
  // 0.9.0 之前没有按作品流水，才退回全库口径（不然老书永远显示 0）。
  const ledger = novelId ? novelWordRows(novelId) : [];
  const bookPace7 = ledger.length > 0 ? paceFor(ledger, 7, now) : pace7;
  const bookPace30 = ledger.length > 0 ? paceFor(ledger, 30, now) : pace30;
  const novel = novelId ? novelForecast(novelId, bookPace7, now) : null;
  const novelRow = novelId ? getNovel(novelId) : undefined;
  return {
    today: series[series.length - 1]?.words ?? 0,
    yesterday: series[series.length - 2]?.words ?? 0,
    last7,
    last30,
    pace7,
    pace30,
    bestDay: best ? { date: best.date, words: best.words } : null,
    activeDays30: series.slice(-30).filter((day) => day.words !== 0).length,
    currentStreak: streaks.current,
    longestStreak: streaks.longest,
    daily: series,
    weekly: weeklySeries(rows, 8, now),
    novel,
    plan: novelRow && novel ? getWritingPlan(novelRow, novel.words, bookPace7, bookPace30, now) : null,
  };
}

function localDayRange(now = new Date()): { start: string; end: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

function tokenBucket(where: string, params: unknown[] = []): { calls: number; promptTokens: number; completionTokens: number; cachedInputTokens: number; cacheReportedInputTokens: number } {
  const row = get<Row>(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(prompt_tokens),0) AS prompt, COALESCE(SUM(completion_tokens),0) AS completion, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(cache_reported_input_tokens),0) AS cache_reported FROM ai_logs ${where}`,
    params,
  );
  return {
    calls: n(row?.calls),
    promptTokens: n(row?.prompt),
    completionTokens: n(row?.completion),
    cachedInputTokens: n(row?.cached),
    cacheReportedInputTokens: n(row?.cache_reported),
  };
}

export function getStats(): DashboardStats {
  const totalWords = n(get<{ v: number }>("SELECT COALESCE(SUM(word_count),0) AS v FROM chapters")?.v);
  const chapterCount = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM chapters")?.v);
  const doneChapters = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM chapters WHERE status = 'done'")?.v);
  const novelCount = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM novels")?.v);
  const now = new Date();
  const rows = wordRows();
  const series = dailySeries(rows, 90, now);
  const last7 = series.slice(-7).reduce((acc, day) => acc + day.words, 0);
  const streaks = computeStreaks(rows, dayKey(now));
  const todayWords = series[series.length - 1]?.words ?? 0;
  const weekWords = last7;
  // 配图调用没有 token，单独计数；文本的调用数/费用把它排除，避免「N 次调用、0 token」的怪数字。
  const aiCalls = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM ai_logs WHERE feature != 'illustration'")?.v);
  const totals = tokenBucket("WHERE feature != 'illustration'");
  const todayRange = localDayRange();
  const todayAi = tokenBucket("WHERE feature != 'illustration' AND created_at >= ? AND created_at < ?", [todayRange.start, todayRange.end]);
  const illustrations = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM ai_logs WHERE feature = 'illustration' AND status = 'ok'")?.v);
  const todayIllustrations = n(get<{ v: number }>(
    "SELECT COUNT(*) AS v FROM ai_logs WHERE feature = 'illustration' AND status = 'ok' AND created_at >= ? AND created_at < ?",
    [todayRange.start, todayRange.end],
  )?.v);
  const aiTokens = totals.promptTokens + totals.completionTokens;
  const daily = series.slice(-14);
  const streakDays = streaks.current;
  // 阶段分布：只统计文本调用（配图无 token）。排序在后，保持稳定顺序由 UI 决定。
  const stageRows = all<Row>(
    `SELECT stage, COUNT(*) AS calls,
            COALESCE(SUM(prompt_tokens),0) AS prompt_tokens,
            COALESCE(SUM(completion_tokens),0) AS completion_tokens
       FROM ai_logs WHERE feature != 'illustration' GROUP BY stage`,
  );
  const aiByStage: AiStageSpend[] = [];
  for (const row of stageRows) {
    const stage = resolveStage(row.stage, "");
    const promptTokens = n(row.prompt_tokens);
    const completionTokens = n(row.completion_tokens);
    const existing = aiByStage.find((item) => item.stage === stage);
    if (existing) {
      // 同一 stage 的多行（回填把同阶段挤到一行，但理论上仍可能出现空值混排）合并计数。
      existing.calls += n(row.calls);
      existing.promptTokens += promptTokens;
      existing.completionTokens += completionTokens;
      existing.totalTokens = existing.promptTokens + existing.completionTokens;
    } else {
      aiByStage.push({
        stage,
        calls: n(row.calls),
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      });
    }
  }
  aiByStage.sort((left, right) => right.totalTokens - left.totalTokens || right.calls - left.calls);
  return {
    totalWords,
    todayWords,
    weekWords,
    novelCount,
    chapterCount,
    doneChapters,
    aiCalls,
    aiTokens,
    aiPromptTokens: totals.promptTokens,
    aiCachedInputTokens:totals.cachedInputTokens,aiCacheReportedInputTokens:totals.cacheReportedInputTokens,
    aiCompletionTokens: totals.completionTokens,
    todayAiCalls: todayAi.calls,
    todayPromptTokens: todayAi.promptTokens,
    todayCachedInputTokens:todayAi.cachedInputTokens,todayCacheReportedInputTokens:todayAi.cacheReportedInputTokens,
    todayCompletionTokens: todayAi.completionTokens,
    illustrations,
    todayIllustrations,
    aiByStage,
    aiLogFailures: getAiLogFailures(),
    aiPricing: getEffectiveAiPricing(),
    streakDays,
    daily,
    recentNovels: listNovels().slice(0, 4).map((nv) => ({
      id: nv.id, title: nv.title, genre: nv.genre, coverKey: nv.coverKey, updatedAt: nv.updatedAt, wordGoal: nv.wordGoal,
    })),
  };
}

/* ============================== 写作目标与提醒 ============================== */

/** 把一个作品的日流水折成日均（只数最近 N 天，没写的那天算 0） */
function paceFor(rows: { date: string; words: number }[], days: number, now: Date): number {
  const start = dayKey(shiftDays(now, -(days - 1)));
  const today = dayKey(now);
  const total = rows
    .filter((row) => row.date >= start && row.date <= today)
    .reduce((sum, row) => sum + row.words, 0);
  return Math.max(0, Math.round(total / days));
}


function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((parseDay(toKey).getTime() - parseDay(fromKey).getTime()) / 86400000);
}

/** 最近一次动笔：优先按作品流水，老作品退回到最近的章节更新时间 */
function lastWritingDay(novelId: ID): string | null {
  const fromLedger = s(get<{ v: string | null }>("SELECT MAX(date) AS v FROM novel_word_snapshots WHERE novel_id = ?", [novelId])?.v);
  const updated = s(get<{ v: string | null }>("SELECT MAX(updated_at) AS v FROM chapters WHERE novel_id = ?", [novelId])?.v);
  const fromChapters = updated ? dayKey(new Date(updated)) : "";
  const known = [fromLedger, fromChapters].filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value));
  if (known.length === 0) return null;
  return known.sort().pop() ?? null;
}

/**
 * 目标进度与提醒。提醒只给「事实」：差多少字、剩几天、几天没写，
 * 具体怎么说由前端按语言拼（服务端不产生半句中文）。
 */
export function getWritingPlan(novel: Novel, words: number, pace7: number, pace30: number, now = new Date()): WritingPlan {
  const today = dayKey(now);
  const remaining = Math.max(0, novel.wordGoal - words);
  const lastActiveDay = lastWritingDay(novel.id);
  const daysSinceActive = lastActiveDay ? Math.max(0, daysBetween(lastActiveDay, today)) : null;

  let daysLeft: number | null = null;
  let expectedWords: number | null = null;
  let gap: number | null = null;
  let perDayNeeded: number | null = null;
  let status: WritingPlan["status"] = "no-goal";

  if (novel.wordGoal > 0) {
    status = remaining === 0 ? "done" : "on-track";
    if (novel.deadline) {
      daysLeft = daysBetween(today, novel.deadline);
      const startKey = dayKey(new Date(novel.createdAt));
      const totalDays = Math.max(1, daysBetween(startKey, novel.deadline));
      const elapsed = Math.min(totalDays, Math.max(0, daysBetween(startKey, today)));
      expectedWords = Math.round((novel.wordGoal * elapsed) / totalDays);
      gap = words - expectedWords;
      perDayNeeded = remaining > 0 ? Math.ceil(remaining / Math.max(1, daysLeft + 1)) : 0;
      if (remaining > 0) {
        // 允许 2% 或 300 字的浮动：早上打开界面不该因为差 50 字就报「落后」
        const slack = Math.max(300, Math.round(novel.wordGoal * 0.02));
        status = daysLeft < 0 ? "overdue" : gap < -slack ? "behind" : gap > slack ? "ahead" : "on-track";
      }
    }
  }

  const reminders: WritingReminder[] = [];
  if (novel.wordGoal > 0 && remaining === 0) reminders.push({ kind: "goal-met", words });
  if (remaining > 0) {
    if (daysLeft !== null && daysLeft < 0) {
      reminders.push({ kind: "deadline-passed", days: -daysLeft, words: remaining });
    } else if (daysLeft !== null && daysLeft <= 7) {
      reminders.push({ kind: "deadline-soon", days: daysLeft, words: remaining, perDay: perDayNeeded ?? undefined });
    }
    if (status === "behind" && expectedWords !== null) {
      reminders.push({ kind: "goal-behind", gap: Math.max(0, expectedWords - words), perDay: perDayNeeded ?? undefined });
    }
    if (status !== "behind" && daysSinceActive !== null && daysSinceActive < 7 && pace30 >= 200 && pace7 > 0 && pace7 < pace30 * 0.5) {
      reminders.push({ kind: "slowing", words: pace7, days: pace30 });
    }
  }
  // 停滞跟目标无关：没设目标的书停了一周也值得提醒一句
  if (daysSinceActive !== null && daysSinceActive >= 7 && (novel.wordGoal === 0 || remaining > 0)) {
    reminders.push({ kind: "stalled", days: daysSinceActive });
  }

  return {
    novelId: novel.id,
    wordGoal: novel.wordGoal,
    words,
    deadline: novel.deadline,
    daysLeft,
    expectedWords,
    gap,
    perDayNeeded,
    pace7,
    pace30,
    status,
    lastActiveDay,
    daysSinceActive,
    // 一次最多两条：提醒多了就变成噪音
    reminders: reminders.slice(0, 2),
  };
}

/* ============================== 月度小结 ============================== */

/**
 * 某个月的小结：字数、动笔天数、最佳一天/一周、最长连续，以及和上个月的对比。
 * 传了 novelId 就只看那本书（否则「按作品」筛选时小结还是全库数，会误导）。
 */
export function getMonthlyRecap(month?: string, now = new Date(), novelId?: ID): WritingMonthRecap {
  const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const key = month && /^\d{4}-\d{2}$/.test(month) ? month : current;
  const [year, monthNumber] = key.split("-").map(Number);
  const daysInMonth = new Date(year, monthNumber, 0).getDate();
  const rows: { date: string; words: number }[] = novelId ? novelWordRows(novelId) : wordRows();
  const byDay = new Map<string, number>();
  for (const row of rows) byDay.set(row.date, (byDay.get(row.date) ?? 0) + row.words);

  const daily: WritingDay[] = Array.from({ length: daysInMonth }, (_, index) => {
    const date = `${key}-${String(index + 1).padStart(2, "0")}`;
    return { date, words: byDay.get(date) ?? 0 };
  });
  const words = daily.reduce((sum, day) => sum + day.words, 0);
  const activeDays = daily.filter((day) => day.words !== 0).length;
  const best = daily
    .filter((day) => day.words > 0)
    .reduce<WritingDay | null>((best, day) => (best && best.words >= day.words ? best : day), null);

  // 周桶：按周一归周，月初/月末的残周也算进来（读的是这几天在月内的和）
  const weeks = new Map<string, number>();
  for (const day of daily) {
    const weekKey = dayKey(startOfWeek(parseDay(day.date)));
    weeks.set(weekKey, (weeks.get(weekKey) ?? 0) + day.words);
  }
  const bestWeek = [...weeks.entries()].sort((left, right) => right[1] - left[1])[0];

  let longest = 0;
  let run = 0;
  for (const day of daily) {
    if (day.words !== 0) {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }

  const prevDate = new Date(year, monthNumber - 2, 1);
  const prevKey = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`;
  const prevWords = rows.filter((row) => row.date.startsWith(prevKey)).reduce((sum, row) => sum + row.words, 0);

  const topBooks: WritingMonthTopBook[] = [];
  if (!novelId) {
    const titles = new Map(listNovels().map((novel) => [novel.id, novel.title]));
    const bookTotals = new Map<string, number>();
    for (const row of novelWordRows()) {
      if (!row.date.startsWith(key)) continue;
      bookTotals.set(row.novelId, (bookTotals.get(row.novelId) ?? 0) + row.words);
    }
    for (const [id, value] of [...bookTotals.entries()]
      .filter(([, total]) => total !== 0)
      .sort((left, right) => right[1] - left[1])
      .slice(0, 3)) {
      topBooks.push({ id, title: titles.get(id) ?? "—", words: value });
    }
  }

  return {
    month: key,
    words,
    activeDays,
    daysInMonth,
    bestDay: best ? { key: best.date, words: best.words } : null,
    bestWeek: bestWeek && bestWeek[1] > 0 ? { key: bestWeek[0], words: bestWeek[1] } : null,
    longestStreak: longest,
    prevWords,
    deltaPercent: prevWords > 0 ? Math.round(((words - prevWords) / prevWords) * 100) : null,
    topBooks,
    daily,
  };
}

/* ============================== 写作历史（日 / 周 / 月 + 按作品） ============================== */

function historyBuckets(range: WritingRange, rows: { date: string; words: number }[], now: Date): WritingHistoryBucket[] {
  const byDay = new Map<string, number>();
  for (const row of rows) byDay.set(row.date, (byDay.get(row.date) ?? 0) + row.words);
  const today = dayKey(now);

  if (range === "day") {
    return Array.from({ length: 30 }, (_, index) => {
      const key = dayKey(shiftDays(now, index - 29));
      return { key, words: byDay.get(key) ?? 0 };
    });
  }

  if (range === "week") {
    const current = startOfWeek(now);
    return Array.from({ length: 12 }, (_, index) => {
      const start = shiftDays(current, (index - 11) * 7);
      let words = 0;
      for (let offset = 0; offset < 7; offset += 1) {
        const key = dayKey(shiftDays(start, offset));
        if (key > today) break;
        words += byDay.get(key) ?? 0;
      }
      return { key: dayKey(start), words };
    });
  }

  const months: WritingHistoryBucket[] = [];
  for (let index = 11; index >= 0; index -= 1) {
    const first = new Date(now.getFullYear(), now.getMonth() - index, 1);
    const key = `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, "0")}`;
    let words = 0;
    for (const [date, value] of byDay) if (date.startsWith(key)) words += value;
    months.push({ key, words });
  }
  return months;
}

/** 按作品切分：只看 novel_word_snapshots（0.9.0 起记），删除的作品随外键级联消失 */
function bookShares(now: Date): WritingBookShare[] {
  const titles = new Map(listNovels().map((novel) => [novel.id, novel.title]));
  const today = dayKey(now);
  const start7 = dayKey(shiftDays(now, -6));
  const start30 = dayKey(shiftDays(now, -29));
  const acc = new Map<string, WritingBookShare>();
  for (const row of novelWordRows()) {
    const item = acc.get(row.novelId) ?? {
      id: row.novelId,
      title: titles.get(row.novelId) ?? "—",
      words7: 0,
      words30: 0,
      wordsAll: 0,
    };
    item.wordsAll += row.words;
    if (row.date >= start7 && row.date <= today) item.words7 += row.words;
    if (row.date >= start30 && row.date <= today) item.words30 += row.words;
    acc.set(row.novelId, item);
  }
  return [...acc.values()].sort((left, right) => right.words30 - left.words30 || right.wordsAll - left.wordsAll);
}

/** 整年逐日（1 月 1 日到 12 月 31 日，没写的那天补 0） */
function yearDays(rows: { date: string; words: number }[], year: number): WritingDay[] {
  const byDay = new Map<string, number>();
  for (const row of rows) byDay.set(row.date, (byDay.get(row.date) ?? 0) + row.words);
  const days: WritingDay[] = [];
  const cursor = new Date(year, 0, 1);
  while (cursor.getFullYear() === year) {
    const key = dayKey(cursor);
    days.push({ date: key, words: byDay.get(key) ?? 0 });
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

function yearMonths(days: WritingDay[], year: number): WritingHistoryBucket[] {
  const buckets: WritingHistoryBucket[] = Array.from({ length: 12 }, (_, index) => ({
    key: `${year}-${String(index + 1).padStart(2, "0")}`,
    words: 0,
  }));
  for (const day of days) {
    const month = Number(day.date.slice(5, 7)) - 1;
    if (month >= 0 && month < 12) buckets[month].words += day.words;
  }
  return buckets;
}

function yearReview(rows: { date: string; words: number }[], days: WritingDay[], year: number, now: Date): WritingYearReview {
  const months = yearMonths(days, year);
  const active = days.filter((day) => day.words !== 0);
  const positives = days.filter((day) => day.words > 0);
  const best = positives.reduce<WritingDay | null>((best, day) => (best && best.words >= day.words ? best : day), null);
  const bestMonth = months.reduce<WritingHistoryBucket | null>((best, month) => (best && best.words >= month.words ? best : month), null);
  // 年度内的最长连续：不跨年，避免「去年 12 月 + 今年 1 月」被算成一串
  let longest = 0;
  let run = 0;
  for (const day of days) {
    if (day.words !== 0) {
      run += 1;
      longest = Math.max(longest, run);
    } else {
      run = 0;
    }
  }
  const years = new Set<number>([now.getFullYear(), year]);
  for (const row of rows) {
    const value = Number(row.date.slice(0, 4));
    if (Number.isFinite(value) && value > 1900) years.add(value);
  }
  return {
    year,
    total: days.reduce((sum, day) => sum + day.words, 0),
    activeDays: active.length,
    bestDay: best ? { key: best.date, words: best.words } : null,
    bestMonth: bestMonth && bestMonth.words > 0 ? bestMonth : null,
    longestStreak: longest,
    currentStreak: year === now.getFullYear() ? computeStreaks(rows, dayKey(now)).current : 0,
    months,
    availableYears: [...years].sort((left, right) => left - right),
  };
}

/**
 * 历史视图：日（近 30 天）/ 周（近 12 周）/ 月（近 12 个月）/ 年（整年日历）。
 * 全库走全局流水（含 0.9.0 之前），选某本书走该书的流水。
 */
export function getWritingHistory(input: { range?: WritingRange; novelId?: ID; year?: number } = {}): WritingHistory {
  const range: WritingRange =
    input.range === "week" || input.range === "month" || input.range === "year" ? input.range : "day";
  const now = new Date();
  const rows = input.novelId ? novelWordRows(input.novelId) : wordRows();
  const byNovel = input.novelId ? [] : bookShares(now);

  if (range === "year") {
    const requested = input.year && Number.isFinite(input.year) ? Math.round(input.year) : now.getFullYear();
    // 不让人翻到未来或无意义的远古年份
    const year = Math.min(now.getFullYear(), Math.max(1970, requested));
    const days = yearDays(rows, year);
    const review = yearReview(rows, days, year, now);
    return {
      range,
      novelId: input.novelId ?? null,
      buckets: review.months,
      total: review.total,
      byNovel,
      days,
      review,
    };
  }

  const buckets = historyBuckets(range, rows, now);
  return {
    range,
    novelId: input.novelId ?? null,
    buckets,
    total: buckets.reduce((sum, bucket) => sum + bucket.words, 0),
    byNovel,
    // 月度小结跟随当前筛选：选了某本书就只看那本书
    recap: range === "month" ? getMonthlyRecap(undefined, now, input.novelId ?? undefined) : undefined,
  };
}

/* ============================== 全文检索 ============================== */

/** 命中处截断：把查询词前后各留一段，避免所有章节摘要都只显示开头 80 字。 */
function matchSnippet(text: string, term: string, before = 30, after = 60): string {
  if (!text) return "";
  const index = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (index < 0) return text.slice(0, before + after);
  const start = Math.max(0, index - before);
  const end = Math.min(text.length, index + term.length + after);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/**
 * 跨表检索。传入 novelId 时只在该作品内检索（写作台的搜索框按作品隔离，
 * 否则多本书库里别的作品会把结果挤满 LIMIT）。
 *
 * 正文（chapters.content）是唯一的大表，走 FTS5 trigram 索引：
 * 只有 ≥3 个字才走索引（trigram 的下限），更短的词回退 LIKE，
 * 避免长书每次敲一个字就扫一遍全文。其余表都很小，继续用 LIKE。
 */
function searchChapters(query: string, novelId?: ID): Row[] {
  if (query.length >= 3) {
    try {
      const phrase = `"${query.replace(/"/g, '""')}"`
      return all<Row>(
        `SELECT c.id,c.novel_id,c.title,c.content FROM chapters_fts f JOIN chapters c ON c.rowid = f.rowid
         WHERE f.chapters_fts MATCH ?${novelId ? " AND c.novel_id = ?" : ""} ORDER BY f.rank LIMIT 15`,
        [phrase, ...(novelId ? [novelId] : [])],
      )
    } catch {
      /* 索引缺失或查询语法不被接受时退回 LIKE，不能因为检索挂了就让搜索框报错 */
    }
  }
  const like = `%${query.replace(/[%_]/g, "")}%`
  return all<Row>(
    `SELECT id,novel_id,title,content FROM chapters WHERE (title LIKE ? OR content LIKE ?)${novelId ? " AND novel_id = ?" : ""} LIMIT 15`,
    [like, like, ...(novelId ? [novelId] : [])],
  )
}

export function search(q: string, novelId?: ID): SearchResult[] {
  const query = q.trim();
  if (!query) return [];
  const like = `%${query.replace(/[%_]/g, "")}%`;
  const items: SearchResult[] = [];
  if (!novelId) {
    for (const r of all<Row>("SELECT id,title,synopsis FROM novels WHERE title LIKE ? OR synopsis LIKE ? LIMIT 10", [like, like])) {
      items.push({ type: "novel", id: s(r.id), novelId: s(r.id), title: s(r.title), snippet: matchSnippet(s(r.synopsis), query) });
    }
  }
  const scope = novelId ? " AND novel_id = ?" : "";
  const scoped = novelId ? [novelId] : [];
  for (const r of searchChapters(query, novelId)) {
    const plain = s(r.content).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    items.push({ type: "chapter", id: s(r.id), novelId: s(r.novel_id), title: s(r.title), snippet: matchSnippet(plain, query), chapterId: s(r.id) });
  }
  for (const r of all<Row>(`SELECT id,novel_id,name,identity FROM characters WHERE (name LIKE ? OR identity LIKE ?)${scope} LIMIT 10`, [like, like, ...scoped])) {
    const identity = s(r.identity);
    items.push({ type: "character", id: s(r.id), novelId: s(r.novel_id), title: s(r.name), snippet: matchSnippet(identity, query) });
  }
  for (const r of all<Row>(`SELECT id,novel_id,title,summary FROM world_settings WHERE (title LIKE ? OR summary LIKE ?)${scope} LIMIT 10`, [like, like, ...scoped])) {
    items.push({ type: "world", id: s(r.id), novelId: s(r.novel_id), title: s(r.title), snippet: matchSnippet(s(r.summary), query) });
  }
  for (const r of all<Row>(`SELECT id,novel_id,name,summary FROM locations WHERE (name LIKE ? OR summary LIKE ? OR aliases LIKE ?)${scope} LIMIT 10`, [like, like, like, ...scoped])) {
    items.push({ type: "location", id: s(r.id), novelId: s(r.novel_id), title: s(r.name), snippet: matchSnippet(s(r.summary), query) });
  }
  for (const r of all<Row>(`SELECT id,novel_id,chapter_title,chapter_summary FROM story_archives WHERE chapter_summary LIKE ?${scope} LIMIT 10`, [like, ...scoped])) {
    items.push({ type: "archive", id: s(r.id), novelId: s(r.novel_id), title: s(r.chapter_title), snippet: matchSnippet(s(r.chapter_summary), query) });
  }
  return items.slice(0, 40);
}

/* ============================== 故事时间线 & 世界快照 ============================== */

export const DEFAULT_SNAPSHOT_UNIT_DAYS = 30;

function timelineFromRow(row: Row): StoryTimeline {
  return {
    novelId: s(row.novel_id),
    origin: s(row.origin),
    unitDays: Math.max(1, n(row.unit_days, DEFAULT_SNAPSHOT_UNIT_DAYS)),
    updatedAt: s(row.updated_at),
  };
}

/** 没设置过时间线时给一份内存里的默认值（不写库）。 */
export function getTimeline(novelId: ID): StoryTimeline {
  const row = get<Row>("SELECT * FROM story_timelines WHERE novel_id = ?", [novelId]);
  return row
    ? timelineFromRow(row)
    : { novelId, origin: "", unitDays: DEFAULT_SNAPSHOT_UNIT_DAYS, updatedAt: nowIso() };
}

export function saveTimeline(novelId: ID, data: { origin?: string; unitDays?: number }): StoryTimeline {
  const current = getTimeline(novelId);
  const unitDays = data.unitDays === undefined
    ? current.unitDays
    : Math.min(3650, Math.max(1, Math.round(data.unitDays)));
  const origin = data.origin === undefined ? current.origin : data.origin.trim();
  const next: StoryTimeline = { novelId, origin, unitDays, updatedAt: nowIso() };
  run(
    `INSERT INTO story_timelines (novel_id, origin, unit_days, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(novel_id) DO UPDATE SET origin = excluded.origin, unit_days = excluded.unit_days, updated_at = excluded.updated_at`,
    [novelId, next.origin, next.unitDays, next.updatedAt],
  );
  return next;
}

function snapshotFromRow(row: Row): WorldSnapshot {
  const source = s(row.source);
  return {
    id: s(row.id),
    novelId: s(row.novel_id),
    day: n(row.day),
    unitDays: Math.max(1, n(row.unit_days, DEFAULT_SNAPSHOT_UNIT_DAYS)),
    world: s(row.world),
    characters: parseJson<SnapshotEntity[]>(row.characters, []),
    factions: parseJson<SnapshotEntity[]>(row.factions, []),
    relations: parseJson<string[]>(row.relations, []),
    items: parseJson<SnapshotEntity[]>(row.items, []),
    events: parseJson<SnapshotEvent[]>(row.events, []),
    summary: s(row.summary),
    source: source === "carry" || source === "manual" ? source : "ai",
    createdAt: s(row.created_at),
    updatedAt: s(row.updated_at),
  };
}

/** 按天升序；网格视图和「取当前时间点的快照」都依赖这个顺序。 */
export function listSnapshots(novelId: ID): WorldSnapshot[] {
  return all<Row>("SELECT * FROM world_snapshots WHERE novel_id = ? ORDER BY day", [novelId]).map(snapshotFromRow);
}

export function getSnapshot(novelId: ID, day: number): WorldSnapshot | undefined {
  const row = get<Row>("SELECT * FROM world_snapshots WHERE novel_id = ? AND day = ?", [novelId, day]);
  return row ? snapshotFromRow(row) : undefined;
}

/** 某个故事时间点生效的快照：不晚于这一天的最近一份。 */
export function snapshotAt(novelId: ID, day: number): WorldSnapshot | null {
  const row = get<Row>(
    "SELECT * FROM world_snapshots WHERE novel_id = ? AND day <= ? ORDER BY day DESC LIMIT 1",
    [novelId, day],
  );
  return row ? snapshotFromRow(row) : null;
}

export type SnapshotWrite = Omit<WorldSnapshot, "id" | "createdAt" | "updatedAt"> & { id?: ID };

/** 一天一份：同一天的快照重建时就地覆盖，id 保持不变（引用它的 UI 不会失联）。 */
export function upsertSnapshot(input: SnapshotWrite): WorldSnapshot {
  const existing = getSnapshot(input.novelId, input.day);
  const now = nowIso();
  const id = existing?.id ?? input.id ?? uid("snap");
  const createdAt = existing?.createdAt ?? now;
  run(
    `INSERT INTO world_snapshots
       (id,novel_id,day,unit_days,world,characters,factions,relations,items,events,summary,source,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(novel_id, day) DO UPDATE SET
       unit_days = excluded.unit_days, world = excluded.world, characters = excluded.characters,
       factions = excluded.factions, relations = excluded.relations, items = excluded.items,
       events = excluded.events, summary = excluded.summary, source = excluded.source,
       updated_at = excluded.updated_at`,
    [
      id, input.novelId, input.day, Math.max(1, input.unitDays), input.world,
      toJson(input.characters), toJson(input.factions), toJson(input.relations),
      toJson(input.items), toJson(input.events), input.summary, input.source, createdAt, now,
    ],
  );
  return getSnapshot(input.novelId, input.day) ?? { ...input, id, createdAt, updatedAt: now };
}

export function deleteSnapshot(novelId: ID, day: number): void {
  run("DELETE FROM world_snapshots WHERE novel_id = ? AND day = ?", [novelId, day]);
}

/** 清空整部作品的快照（重排时间线后重建时用）。 */
export function clearSnapshots(novelId: ID): void {
  run("DELETE FROM world_snapshots WHERE novel_id = ?", [novelId]);
}

/**
 * 章节排布只影响时间线，不该把正文的 updated_at 推进——那样编辑器里的乐观锁会误报冲突。
 * 所以这里直接改两列，不走 updateChapter。
 */
export function setChapterSchedule(chapterId: ID, startDay: number, durationDays: number): void {
  run("UPDATE chapters SET start_day = ?, duration_days = ? WHERE id = ?", [
    Math.max(-1, Math.round(startDay)),
    Math.max(0, Math.round(durationDays)),
    chapterId,
  ]);
}

/** 按卷章顺序从第 0 天起连续排布；已经设置过的跨度保留。 */
export function autoPlaceChapters(novelId: ID, fallbackDuration: number): number {
  const chapters = listChapters(novelId, false);
  return tx(() => {
    let cursor = 0;
    for (const chapter of chapters) {
      const duration = chapter.durationDays > 0 ? chapter.durationDays : Math.max(1, fallbackDuration);
      setChapterSchedule(chapter.id, cursor, duration);
      cursor += duration;
    }
    return cursor;
  });
}

export function timelineFacts(novelId: ID): TimelineFacts {
  const timeline = getTimeline(novelId);
  const unit = Math.max(1, timeline.unitDays);
  const chapters = listChapters(novelId, false);
  // listChapters 的 index 只在卷内唯一；跨卷章号必须按卷序重算，否则第二卷第一章会显示成「第 1 章」
  const orderIndexById = chapterOrderIndexMap(novelId);
  const schedule: TimelineChapterEntry[] = chapters.map((chapter) => {
    const placed = chapter.startDay >= 0;
    const duration = chapter.durationDays > 0 ? chapter.durationDays : placed ? 1 : 0;
    return {
      chapterId: chapter.id,
      title: chapter.title,
      index: orderIndexById.get(chapter.id) ?? chapter.orderIndex + 1,
      startDay: chapter.startDay,
      durationDays: chapter.durationDays,
      // endDay 是这一章覆盖到的最后一天（含），所以「一章占一格」正好是 [start, start+间隔-1]
      endDay: placed ? chapter.startDay + duration - 1 : 0,
      placed,
      hasMaterial: chapter.summary.trim() !== "" || chapter.wordCount > 0,
    };
  });
  const storyEnd = schedule.reduce((max, entry) => (entry.placed ? Math.max(max, entry.endDay) : max), 0);
  const snapshots = listSnapshots(novelId);
  const latestSnapshotDay = snapshots.length ? snapshots[snapshots.length - 1].day : 0;
  return {
    unitDays: timeline.unitDays,
    origin: timeline.origin,
    latestSnapshotDay,
    storyEnd,
    nextSnapshotDay: Math.floor(latestSnapshotDay / unit) * unit + unit,
    snapshotDays: snapshots.map((snapshot) => snapshot.day),
    gridDays: Array.from({ length: Math.floor(storyEnd / unit) }, (_, index) => (index + 1) * unit),
    schedule,
  };
}


