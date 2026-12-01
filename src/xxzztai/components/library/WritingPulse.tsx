"use client";

import * as React from "react";
import { Activity, BarChart3, Flame, PenLine, Trophy } from "lucide-react";
import { Card } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { formatWords, formatWordsExact } from "@/lib/ui/cn";
import type { WritingStats } from "@/lib/types";

export interface WritingPulseProps {
  stats: WritingStats | null;
  /** 打开「写作统计」弹窗（历史视图 + CSV 导出） */
  onShowStats?: () => void;
}

/**
 * 书架上的写作节奏条：今日 / 近 7 天 / 连续天数 + 近 8 周柱。
 *
 * 一条都没有（刚装好、还没写过）时整块不渲染 —— 空书架下面挂一排 0 只是在占地方。
 */
export function WritingPulse({ stats, onShowStats }: WritingPulseProps) {
  const tr = useT();
  if (!stats) return null;
  const hasActivity = stats.last30 !== 0 || stats.longestStreak > 0 || stats.today !== 0;
  if (!hasActivity) return null;

  const maxWeek = Math.max(1, ...stats.weekly.map((week) => week.words));
  const items = [
    {
      label: tr("今日"),
      value: formatWordsExact(stats.today),
      unit: tr("字", { count: stats.today }),
      icon: PenLine,
    },
    {
      label: tr("近 7 天"),
      value: formatWordsExact(stats.last7),
      unit: tr("字", { count: stats.last7 }),
      icon: Activity,
    },
    {
      label: tr("连续天数"),
      value: String(stats.currentStreak),
      unit: tr("天", { count: stats.currentStreak }),
      icon: Flame,
    },
  ];

  return (
    <Card className="mt-4 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
          <Activity className="size-3.5 text-ink-3" aria-hidden />
          {tr("写作节奏")}
          {onShowStats ? (
            <button
              type="button"
              onClick={onShowStats}
              className="ml-1 inline-flex items-center gap-0.5 rounded-sm px-1 text-[10.5px] font-normal text-accent transition-opacity hover:opacity-80"
            >
              <BarChart3 className="size-3" aria-hidden />
              {tr("查看统计")}
            </button>
          ) : null}
        </h3>
        <span className="text-[10.5px] text-ink-3">
          {tr("近 7 天日均 {words} 字", { words: formatWords(stats.pace7) })}
          {stats.longestStreak > 0 ? tr(" · 最长连续 {days} 天", { days: stats.longestStreak }) : ""}
        </span>
      </div>

      <div className="mt-3 grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] sm:items-end">
        <dl className="grid grid-cols-3 gap-2.5">
          {items.map(({ label, value, unit, icon: Icon }) => (
            <div key={label} className="min-w-0">
              <dt className="flex items-center gap-1 text-[10.5px] text-ink-3">
                <Icon className="size-3 shrink-0" aria-hidden />
                <span className="truncate">{label}</span>
              </dt>
              <dd className="mt-1 font-serif text-[19px] leading-none text-ink">
                {value}
                <span className="ml-0.5 text-[11px] font-normal text-ink-3">{unit}</span>
              </dd>
            </div>
          ))}
        </dl>

        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2 text-[10px] text-ink-3">
            <span>{tr("近 8 周")}</span>
            {stats.bestDay ? (
              <span className="inline-flex items-center gap-1">
                <Trophy className="size-2.5" aria-hidden />
                {tr("最佳一天 {date}", { date: stats.bestDay.date })}
              </span>
            ) : null}
          </div>
          <div className="mt-1.5 flex h-12 items-end gap-1 border-b border-line/70" role="img" aria-label={tr("近 8 周每周字数")}>
            {stats.weekly.map((week) => (
              <div
                key={week.start}
                title={tr("{date} 起一周：{words} 字", { date: week.start, words: formatWords(week.words) })}
                className={week.words > 0 ? "min-w-0 flex-1 rounded-t-sm bg-accent/70" : "min-w-0 flex-1 rounded-t-sm bg-line/70"}
                style={{
                  height: week.words > 0 ? `${Math.max(8, Math.round((week.words / maxWeek) * 100))}%` : "3px",
                }}
              />
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}
