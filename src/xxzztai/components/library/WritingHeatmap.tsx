"use client";

import * as React from "react";
import { useT } from "@/lib/i18n";
import { formatWordsExact } from "@/lib/ui/cn";
import type { WritingDay } from "@/lib/types";

/** 本地日期键，和统计口径保持一致（UTC 会跨半天） */
export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** 5 档颜色：0 是底色，1-4 按当年最大值分档 */
const LEVEL_CLASS = ["", "bg-accent/20", "bg-accent/40", "bg-accent/65", "bg-accent"];

interface Cell {
  date: string;
  words: number;
}

export interface WritingHeatmapProps {
  year: number;
  days: WritingDay[];
  todayKey: string;
}

/**
 * 写作日历热力图：一列一周、周一起，和 GitHub 的贡献图同一种读法。
 * 未来日期画虚线框而不是涂色，避免「今年剩下的日子都是 0 字」看着像没写。
 */
export function WritingHeatmap({ year, days, todayKey }: WritingHeatmapProps) {
  const tr = useT();
  const byDate = new Map(days.map((day) => [day.date, day.words]));
  const max = Math.max(1, ...days.map((day) => day.words));
  const level = (words: number) => (words > 0 ? Math.min(4, 1 + Math.floor((words / max) * 3.999)) : 0);

  const first = new Date(year, 0, 1);
  const last = new Date(year, 11, 31);
  const cursor = new Date(first);
  // 从包含元旦的那一周（周一）开始画，跨年的那几天留空
  cursor.setDate(cursor.getDate() - ((first.getDay() + 6) % 7));

  const weeks: { key: string; cells: (Cell | null)[]; label: string }[] = [];
  while (cursor <= last) {
    const cells: (Cell | null)[] = [];
    for (let index = 0; index < 7; index += 1) {
      const key = localDateKey(cursor);
      cells.push(cursor.getFullYear() === year ? { date: key, words: byDate.get(key) ?? 0 } : null);
      cursor.setDate(cursor.getDate() + 1);
    }
    const head = cells.find((cell): cell is Cell => cell !== null);
    // 只在「含当月 1 号」的那一列标月份：按 1-7 号判断会把同一个月标两次
    const firstOfMonth = cells.find((cell) => cell?.date.slice(8) === "01");
    const label = firstOfMonth ? String(Number(firstOfMonth.date.slice(5, 7))) : "";
    weeks.push({ key: head?.date ?? `${year}-w${weeks.length}`, cells, label });
  }

  return (
    <div>
      <div className="flex gap-[2px] text-[9px] leading-none text-ink-4" aria-hidden>
        {weeks.map((week) => (
          <span key={week.key} className="min-w-0 flex-1 text-center">
            {week.label}
          </span>
        ))}
      </div>
      <div className="mt-1 flex gap-[2px]" role="img" aria-label={`${tr("写作日历")} ${year}`}>
        {weeks.map((week) => (
          <div key={week.key} className="flex min-w-0 flex-1 flex-col gap-[2px]">
            {week.cells.map((cell, index) =>
              cell ? (
                <div
                  key={cell.date}
                  title={`${cell.date} · ${formatWordsExact(cell.words)}`}
                  className={`aspect-square w-full rounded-[2px] ${
                    cell.date > todayKey
                      ? "border border-dashed border-line"
                      : LEVEL_CLASS[level(cell.words)] || "bg-surface-2"
                  }`}
                />
              ) : (
                <div key={`${week.key}-${index}`} className="aspect-square w-full" />
              ),
            )}
          </div>
        ))}
      </div>
      <div className="mt-2 flex items-center justify-end gap-1 text-[9.5px] text-ink-4">
        <span>{tr("少")}</span>
        {[0, 1, 2, 3, 4].map((step) => (
          <span key={step} className={`size-2.5 rounded-[2px] ${step === 0 ? "bg-surface-2" : LEVEL_CLASS[step]}`} />
        ))}
        <span>{tr("多")}</span>
      </div>
    </div>
  );
}
