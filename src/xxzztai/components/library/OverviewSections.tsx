"use client";

import * as React from "react";
import Link from "next/link";
import {
  Archive,
  ArrowRight,
  BookOpen,
  CircleCheck,
  Layers,
  ListTree,
  PenLine,
  ScrollText,
  ShieldCheck,
  Boxes,
  type LucideIcon,
} from "lucide-react";
import { Badge, Card, Progress } from "@/components/ui/kit";
import { LinkPendingIcon } from "@/components/ui/LinkPendingIcon";
import { CHAPTER_STATUS_LABEL, type Chapter, type ChapterSummary, type WritingNovelForecast, type WritingPlan, type WritingReminder } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { cn, formatRelativeTime, formatWords, formatWordsExact } from "@/lib/ui/cn";

export interface ChapterEntry {
  chapter: ChapterSummary;
  volumeTitle: string;
}

/* ============================== 统计卡 ============================== */

export interface OverviewStatsProps {
  totalWords: number;
  chapterCount: number;
  doneChapters: number;
  volumeCount: number;
  archiveCount: number;
  archiveRate: number;
  todayWords: number;
}

interface StatItem {
  label: string;
  value: string;
  unit?: string;
  hint: string;
  icon: LucideIcon;
  tone: "accent" | "jade" | "gold";
}

const STAT_TONE: Record<StatItem["tone"], string> = {
  accent: "bg-accent-soft text-accent",
  jade: "bg-jade-soft text-jade",
  gold: "bg-gold-soft text-gold",
};

export function OverviewStats({
  totalWords,
  chapterCount,
  doneChapters,
  volumeCount,
  archiveCount,
  archiveRate,
  todayWords,
}: OverviewStatsProps) {
  const tr = useT();
  const items: StatItem[] = [
    {
      label: tr("总字数"),
      value: formatWords(totalWords),
      unit: tr("字", { count: totalWords }),
      hint:
        todayWords > 0
          ? tr("今日 +{words}", { words: formatWords(todayWords) })
          : todayWords < 0
            ? tr("今日净减 {words}", { words: formatWords(Math.abs(todayWords)) })
            : tr("今天还没动笔"),
      icon: PenLine,
      tone: "accent",
    },
    {
      label: tr("章节数"),
      value: String(chapterCount),
      unit: tr("章", { count: chapterCount }),
      hint: tr("{count} 卷", { count: volumeCount }),
      icon: Layers,
      tone: "jade",
    },
    {
      label: tr("已完稿"),
      value: String(doneChapters),
      unit: tr("章", { count: doneChapters }),
      hint:
        chapterCount > 0
          ? tr("{percent}% 完稿率", { percent: Math.round((doneChapters / chapterCount) * 100) })
          : tr("还没有章节"),
      icon: CircleCheck,
      tone: "jade",
    },
    {
      label: tr("故事档案"),
      value: `${archiveRate}%`,
      hint: tr("{done} / {total} 章有档案", { done: archiveCount, total: chapterCount }),
      icon: Archive,
      tone: "gold",
    },
  ];

  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map(({ label, value, unit, hint, icon: Icon, tone }) => (
        <Card key={label} className="p-3.5 sm:p-4" hover>
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] text-ink-3">{label}</span>
            <span className={cn("flex size-6 items-center justify-center rounded-sm", STAT_TONE[tone])}>
              <Icon className="size-3.5" aria-hidden />
            </span>
          </div>
          <p className="mt-2 font-serif text-[24px] leading-none text-ink sm:text-[28px]">
            {value}
            {unit ? <span className="ml-0.5 text-[12px] font-normal text-ink-3">{unit}</span> : null}
          </p>
          <p className="mt-2 truncate text-[11px] text-ink-3">{hint}</p>
        </Card>
      ))}
    </div>
  );
}

/* ============================== 继续写作 ============================== */

export interface ContinueWritingCardProps {
  editorHref: string;
  lastChapter: ChapterEntry | null;
  todayWords: number;
}

export function ContinueWritingCard({ editorHref, lastChapter, todayWords }: ContinueWritingCardProps) {
  const tr = useT();
  return (
    <Card className="relative overflow-hidden border-accent/20 bg-accent-soft/40 p-4 sm:p-5">
      <div
        aria-hidden
        className="pointer-events-none absolute -right-10 -top-12 size-40 rounded-full bg-accent/[0.07] blur-2xl"
      />
      <div className="relative flex flex-col gap-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-accent">{tr("继续写作")}</p>
          <h2 className="mt-1.5 truncate font-serif text-[20px] leading-snug text-ink sm:text-[22px]">
            {lastChapter ? lastChapter.chapter.title : tr("从第一章开始")}
          </h2>
          <p className="mt-1 truncate text-[11.5px] text-ink-3">
            {lastChapter
              ? tr("{volume} · 上次更新 {time} · {words} 字", {
                  volume: lastChapter.volumeTitle,
                  time: formatRelativeTime(lastChapter.chapter.updatedAt),
                  words: formatWords(lastChapter.chapter.wordCount),
                })
              : tr("还没有章节，打开编辑器写下第一句。")}
            {todayWords > 0
              ? tr(" · 今日已写 {words} 字", { words: formatWords(todayWords) })
              : todayWords < 0
                ? tr(" · 今日净减 {words} 字", { words: formatWords(Math.abs(todayWords)) })
                : ""}
          </p>
        </div>
        <Link
          href={editorHref}
          className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-md bg-accent px-5 text-[14px] font-medium text-accent-ink shadow-card transition-colors hover:bg-accent-hover"
        >
          <LinkPendingIcon className="size-4">
            <PenLine className="size-4" aria-hidden />
          </LinkPendingIcon>
          {tr("继续写作")}
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      </div>
    </Card>
  );
}

/* ============================== 写作目标提醒 ============================== */

const REMINDER_TONE: Record<WritingReminder["kind"], string> = {
  "goal-met": "text-success",
  "goal-behind": "text-danger",
  "deadline-passed": "text-danger",
  "deadline-soon": "text-gold",
  stalled: "text-ink-3",
  slowing: "text-ink-3",
};

/**
 * 目标提醒：一次最多两条（服务端已经截过）。文案在这里拼，
 * 服务端只给「差多少字 / 剩几天」这些事实。
 */
export function PlanReminders({ plan }: { plan: WritingPlan | null }) {
  const tr = useT();
  if (!plan || plan.reminders.length === 0) return null;
  const text = (reminder: WritingReminder): string => {
    switch (reminder.kind) {
      case "goal-met":
        return tr("目标已达成 · 已写到 {words} 字", { words: formatWords(reminder.words ?? 0) });
      case "goal-behind":
        return reminder.perDay
          ? tr("落后计划 {gap} 字 · 每天补 {perDay} 字才赶得上", {
              gap: formatWordsExact(reminder.gap ?? 0),
              perDay: formatWordsExact(reminder.perDay),
            })
          : tr("落后计划 {gap} 字", { gap: formatWordsExact(reminder.gap ?? 0) });
      case "deadline-soon":
        return reminder.days === 0
          ? tr("今天是截止日 · 还差 {words} 字", { words: formatWordsExact(reminder.words ?? 0) })
          : tr("距截止还有 {days} 天 · 还差 {words} 字", {
              days: reminder.days ?? 0,
              words: formatWordsExact(reminder.words ?? 0),
            });
      case "deadline-passed":
        return tr("已过截止 {days} 天 · 还差 {words} 字", {
          days: reminder.days ?? 0,
          words: formatWordsExact(reminder.words ?? 0),
        });
      case "stalled":
        return tr("已经 {days} 天没动笔了", { days: reminder.days ?? 0 });
      case "slowing":
        return tr("近 7 天每天 {words} 字，只有近 30 天（{days} 字/天）的一半", {
          words: formatWords(reminder.words ?? 0),
          days: formatWords(reminder.days ?? 0),
        });
      default:
        return "";
    }
  };
  return (
    <div className="mt-2 space-y-1" role="status">
      {plan.reminders.map((reminder) => (
        <p key={reminder.kind} className={cn("text-[10.5px] leading-4", REMINDER_TONE[reminder.kind])}>
          {text(reminder)}
        </p>
      ))}
    </div>
  );
}

/* ============================== 卷进度 ============================== */

export interface VolumeProgressCardProps {
  volumes: { id: string; title: string; chapters: ChapterSummary[] }[];
  looseChapters: ChapterSummary[];
  editorBase: string;
  /** 每卷待写字数与预估完成（来自 /api/stats/writing 的 novel 段） */
  forecast?: WritingNovelForecast | null;
}

export function VolumeProgressCard({ volumes, looseChapters, editorBase, forecast }: VolumeProgressCardProps) {
  const tr = useT();
  /** 明细与合计必须同源同精度：各卷用精确字数，合计就是把它们相加，不用再取整一次。 */
  const volumeWords = volumes.reduce(
    (sum, volume) => sum + volume.chapters.reduce((inner, chapter) => inner + chapter.wordCount, 0),
    0,
  );
  const looseWords = looseChapters.reduce((sum, chapter) => sum + chapter.wordCount, 0);
  const totalWords = volumeWords + looseWords;
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h3 className="text-[13.5px] font-medium text-ink">{tr("卷进度")}</h3>
        <span className="text-[11px] tabular-nums text-ink-3">
          {tr("{count} 卷 · 合计 {words} 字", { count: volumes.length, words: formatWordsExact(totalWords) })}
        </span>
      </div>
      <div className="mt-3.5 space-y-4">
        {volumes.map((volume) => {
          const chapterCount = volume.chapters.length;
          const done = volume.chapters.filter((chapter) => chapter.status === "done").length;
          const words = volume.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0);
          const percent = chapterCount > 0 ? Math.round((done / chapterCount) * 100) : 0;
          const eta = forecast?.volumes.find((item) => item.id === volume.id);
          return (
            <div key={volume.id}>
              <div className="flex items-baseline justify-between gap-2">
                <Link
                  href={`${editorBase}${volume.chapters[0] ? `?chapterId=${volume.chapters[0].id}` : ""}`}
                  className="truncate text-[12.5px] text-ink-2 transition-colors hover:text-accent"
                >
                  {volume.title}
                </Link>
                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-3">
                  {tr("{done}/{total} 章 · {words}", { done, total: chapterCount, words: formatWordsExact(words) })}
                </span>
              </div>
              <Progress value={percent} max={100} tone={percent === 100 ? "jade" : "accent"} className="mt-1.5" />
              {eta && eta.remainingWords > 0 ? (
                <p className="mt-1 text-[10.5px] text-ink-3">
                  {eta.etaDays != null && eta.etaDate
                    ? tr("待写 {words} 字 · 约 {days} 天后写完（{date}）", {
                        words: formatWordsExact(eta.remainingWords),
                        days: eta.etaDays,
                        date: eta.etaDate,
                      })
                    : tr("待写 {words} 字 · 最近 7 天没有写作记录，估不出日期", {
                        words: formatWordsExact(eta.remainingWords),
                      })}
                </p>
              ) : null}
            </div>
          );
        })}

        {volumes.length === 0 ? (
          <p className="rounded-md border border-dashed border-line px-3 py-6 text-center text-[12px] text-ink-3">
            {tr("还没有分卷。去大纲里创建第一卷吧。")}
          </p>
        ) : null}

        {looseChapters.length > 0 ? (
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[12.5px] text-ink-2">{tr("未分卷章节")}</span>
              <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-3">
                {tr("{count} 章 · {words}", { count: looseChapters.length, words: formatWordsExact(looseWords) })}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {looseChapters.slice(0, 8).map((chapter) => (
                <Link
                  key={chapter.id}
                  href={`${editorBase}?chapterId=${chapter.id}`}
                  className="rounded-sm border border-line bg-surface-2 px-1.5 py-0.5 text-[10.5px] text-ink-3 transition-colors hover:border-line-strong hover:text-ink"
                >
                  {chapter.title}
                </Link>
              ))}
              {looseChapters.length > 8 ? (
                <span className="rounded-sm px-1 py-0.5 text-[10.5px] text-ink-4">
                  {tr("另有 {count} 章", { count: looseChapters.length - 8 })}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/* ============================== 最近章节 ============================== */

const STATUS_TONE: Record<Chapter["status"], "default" | "gold" | "jade"> = {
  draft: "default",
  revising: "gold",
  done: "jade",
};

export interface RecentChaptersCardProps {
  chapters: ChapterEntry[];
  editorBase: string;
}

export function RecentChaptersCard({ chapters, editorBase }: RecentChaptersCardProps) {
  const tr = useT();
  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-[13.5px] font-medium text-ink">{tr("最近章节")}</h3>
        <span className="text-[11px] text-ink-3">{tr("按最近编辑排序")}</span>
      </div>
      {chapters.length === 0 ? (
        <p className="mt-4 rounded-md border border-dashed border-line px-3 py-6 text-center text-[12px] text-ink-3">
          {tr("还没有章节，去编辑器写第一章吧。")}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line/70">
          {chapters.map(({ chapter, volumeTitle }) => (
            <li key={chapter.id}>
              <Link
                href={`${editorBase}?chapterId=${chapter.id}`}
                className="group flex items-center gap-2.5 py-2.5 transition-colors hover:text-accent"
              >
                <span
                  aria-hidden
                  className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-surface-2 text-[10px] text-ink-3"
                >
                  {chapter.orderIndex + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] text-ink group-hover:text-accent">{chapter.title}</span>
                  <span className="mt-0.5 block truncate text-[10.5px] text-ink-3">
                    {tr("{volume} · {words} 字 · {time}", {
                      volume: volumeTitle,
                      words: formatWords(chapter.wordCount),
                      time: formatRelativeTime(chapter.updatedAt),
                    })}
                  </span>
                </span>
                <Badge tone={STATUS_TONE[chapter.status]}>{tr(CHAPTER_STATUS_LABEL[chapter.status])}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ============================== 快捷入口 ============================== */

const QUICK_LINKS: { href: (id: string) => string; icon: LucideIcon; title: string; description: string }[] = [
  { href: (id) => `/editor/${id}?tab=outline`, icon: ListTree, title: "章纲", description: "全书 → 分卷 → 章节" },
  { href: (id) => `/editor/${id}?tab=codex`, icon: BookOpen, title: "设定", description: "角色、世界、伏笔" },
  { href: (id) => `/editor/${id}?tab=archives`, icon: Archive, title: "档案", description: "五块档案与冲突" },
  { href: (id) => `/novel/${id}/assertions`, icon: ShieldCheck, title: "设定断言", description: "作者钦定，不得矛盾" },
  { href: (id) => `/novel/${id}/ledger`, icon: Boxes, title: "资料账本", description: "物品持有与章节封存" },
  { href: (id) => `/editor/${id}`, icon: ScrollText, title: "写作", description: "三栏编辑器" },
];

export function QuickLinks({ novelId }: { novelId: string }) {
  const tr = useT();
  return (
    <div className="grid grid-cols-2 gap-3">
      {QUICK_LINKS.map(({ href, icon: Icon, title, description }) => (
        <Link
          key={title}
          href={href(novelId)}
          className="group rounded-lg border border-line bg-surface p-3.5 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-card"
        >
          <span className="flex items-center justify-between">
            <span className="flex size-7 items-center justify-center rounded-sm bg-surface-2 text-ink-2 transition-colors group-hover:bg-accent-soft group-hover:text-accent">
              <Icon className="size-3.5" aria-hidden />
            </span>
            <ArrowRight className="size-3.5 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden />
          </span>
          <span className="mt-2.5 block text-[12.5px] font-medium text-ink">{tr(title)}</span>
          <span className="mt-0.5 block text-[10.5px] text-ink-3">{tr(description)}</span>
        </Link>
      ))}
    </div>
  );
}
