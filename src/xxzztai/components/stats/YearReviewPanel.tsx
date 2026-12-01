"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { IconButton } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { formatWordsExact } from "@/lib/ui/cn";
import type { WritingDay, WritingYearReview } from "@/lib/types";
import { WritingHeatmap, localDateKey } from "@/components/library/WritingHeatmap";
import { YearStat } from "./YearStat";

/**
 * 年度回顾：整年日历 + 五个数字（合计 / 动笔天数 / 最长连续 / 最佳一天 / 最佳月份）。
 * 统计弹窗和统计页共用这一份，行为保持一致。
 */
export function YearReviewPanel({
  review,
  days,
  year,
  onYearChange,
  compact = false,
}: {
  review: WritingYearReview;
  days: WritingDay[];
  year: number;
  onYearChange: (year: number) => void;
  /** 弹窗里是紧凑版（图表矮一点），整页用默认版 */
  compact?: boolean;
}) {
  const tr = useT();
  const years = review.availableYears.length > 0 ? review.availableYears : [review.year];
  const minYear = years[0];
  const maxYear = years[years.length - 1];
  const stats = [
    { label: tr("年度合计"), value: formatWordsExact(review.total), hint: tr("字") },
    { label: tr("动笔天数"), value: String(review.activeDays), hint: tr("天") },
    { label: tr("最长连续"), value: String(review.longestStreak), hint: tr("天") },
    {
      label: tr("最佳一天"),
      value: review.bestDay ? review.bestDay.key.slice(5) : "—",
      hint: review.bestDay ? tr("{words} 字", { words: formatWordsExact(review.bestDay.words) }) : undefined,
    },
    {
      label: tr("最佳月份"),
      value: review.bestMonth ? tr("{month} 月", { month: Number(review.bestMonth.key.slice(5)) }) : "—",
      hint: review.bestMonth ? tr("{words} 字", { words: formatWordsExact(review.bestMonth.words) }) : undefined,
    },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <IconButton label={tr("上一年")} size="sm" onClick={() => onYearChange(year - 1)} disabled={year <= minYear}>
            <ChevronLeft className="size-4" />
          </IconButton>
          <span className="min-w-[56px] text-center text-[13px] font-medium tabular-nums text-ink">{review.year}</span>
          <IconButton label={tr("下一年")} size="sm" onClick={() => onYearChange(year + 1)} disabled={year >= maxYear}>
            <ChevronRight className="size-4" />
          </IconButton>
        </div>
        <span className="text-[11px] text-ink-3">
          {tr("动笔 {days} 天 · 合计 {words} 字", {
            days: review.activeDays,
            words: formatWordsExact(review.total),
          })}
        </span>
      </div>

      <div className={compact ? "grid grid-cols-2 gap-2 sm:grid-cols-3" : "grid grid-cols-2 gap-2 sm:grid-cols-5"}>
        {stats.map((item) => (
          <YearStat key={item.label} label={item.label} value={item.value} hint={item.hint} />
        ))}
      </div>

      <div className="rounded-md border border-line bg-surface p-3">
        <WritingHeatmap year={review.year} days={days} todayKey={localDateKey(new Date())} />
        {review.total === 0 ? (
          <p className="mt-2 text-center text-[11px] text-ink-3">{tr("这段时间还没有记录。")}</p>
        ) : null}
      </div>
    </div>
  );
}
