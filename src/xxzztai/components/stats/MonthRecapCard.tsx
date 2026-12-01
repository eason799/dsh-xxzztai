"use client";

import * as React from "react";
import { Copy } from "lucide-react";
import { Button, useToast } from "@/components/ui/kit";
import { useT } from "@/lib/i18n";
import { formatWordsExact } from "@/lib/ui/cn";
import type { WritingMonthRecap } from "@/lib/types";
import { YearStat } from "./YearStat";

/** 本月小结：几个数字 + 一句能直接复制给朋友/编辑的话 */
export function MonthRecapCard({ recap }: { recap: WritingMonthRecap }) {
  const tr = useT();
  const { toast } = useToast();
  const compare =
    recap.deltaPercent == null
      ? tr("上月没有记录")
      : recap.deltaPercent > 0
        ? tr("比上月多 {percent}%", { percent: recap.deltaPercent })
        : recap.deltaPercent < 0
          ? tr("比上月少 {percent}%", { percent: Math.abs(recap.deltaPercent) })
          : tr("与上月持平");
  const bestDay = recap.bestDay
    ? tr("最佳一天 {date}（{words} 字）", { date: recap.bestDay.key.slice(5), words: formatWordsExact(recap.bestDay.words) })
    : "";
  const bestWeek = recap.bestWeek
    ? tr("最佳一周 {date} 起（{words} 字）", { date: recap.bestWeek.key.slice(5), words: formatWordsExact(recap.bestWeek.words) })
    : "";
  const topBook = recap.topBooks[0] ? tr("主力《{title}》", { title: recap.topBooks[0].title }) : "";
  const highlights = [bestDay, bestWeek, topBook].filter(Boolean);
  const copyText = [
    tr("{month} · {words} 字", { month: recap.month, words: formatWordsExact(recap.words) }),
    tr("动笔 {days} 天 · 最长连续 {streak} 天", { days: recap.activeDays, streak: recap.longestStreak }),
    ...highlights,
    compare,
  ].join("\n");

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyText);
      toast({ title: tr("已复制小结"), tone: "success" });
    } catch {
      toast({ title: tr("复制失败"), description: tr("可以手动选中文字复制。"), tone: "error" });
    }
  };

  return (
    <div className="rounded-md border border-line bg-surface-2/40 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h4 className="text-[12px] font-medium text-ink">{tr("本月小结")}</h4>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10.5px] text-ink-3">{recap.month}</span>
          <Button variant="ghost" size="sm" icon={<Copy className="size-3.5" />} onClick={() => void copy()}>
            {tr("复制小结")}
          </Button>
        </div>
      </div>
      <div className="mt-2 grid grid-cols-3 gap-2">
        <YearStat label={tr("本月字数")} value={formatWordsExact(recap.words)} hint={tr("字")} />
        <YearStat label={tr("动笔天数")} value={`${recap.activeDays}/${recap.daysInMonth}`} hint={tr("天")} />
        <YearStat label={tr("最长连续")} value={String(recap.longestStreak)} hint={tr("天")} />
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-ink-3">{[compare, ...highlights].join(" · ")}</p>
    </div>
  );
}
