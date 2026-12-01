"use client";

import { formatWordsExact } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import type { WritingHistoryBucket, WritingRange } from "@/lib/types";

function barHeight(words: number, max: number): string {
  if (words <= 0) return "2px";
  return `${Math.max(4, Math.round((words / max) * 100))}%`;
}

/** 柱状图：日 / 周 / 月三种粒度共用（按年的日历另有热力图） */
export function WritingBars({
  buckets,
  range,
  total,
  height = 160,
  title,
}: {
  buckets: WritingHistoryBucket[];
  range: Exclude<WritingRange, "year">;
  total: number;
  height?: number;
  title?: string;
}) {
  const tr = useT();
  const max = Math.max(1, ...buckets.map((bucket) => bucket.words));
  const step = range === "day" ? 5 : 1;
  const label = title ?? (range === "day" ? tr("近 30 天") : range === "week" ? tr("近 12 周") : tr("近 12 个月"));

  return (
    <div className="rounded-md border border-line bg-surface-2/40 p-3">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11.5px] text-ink-3">{label}</span>
        <span className="text-[11.5px] text-ink-2">{tr("合计 {words} 字", { words: formatWordsExact(total) })}</span>
      </div>
      <div className="mt-2 flex items-end gap-1.5" style={{ height }} role="img" aria-label={tr("更新量柱状图")}>
        {buckets.map((bucket) => (
          <div key={bucket.key} className="flex h-full min-w-0 flex-1 flex-col justify-end">
            <div
              title={`${bucket.key} · ${formatWordsExact(bucket.words)}`}
              className={bucket.words > 0 ? "w-full rounded-t-sm bg-accent/70" : "w-full rounded-t-sm bg-line/70"}
              style={{ height: barHeight(bucket.words, max) }}
            />
          </div>
        ))}
      </div>
      {total === 0 ? <p className="mt-1 text-center text-[11px] text-ink-3">{tr("这段时间还没有记录。")}</p> : null}
      <div className="mt-1 flex gap-1.5 text-[9px] text-ink-4">
        {buckets.map((bucket, index) => (
          <span key={bucket.key} className="min-w-0 flex-1 whitespace-nowrap text-center">
            {index % step === 0 ? (range === "day" ? bucket.key.slice(8) : bucket.key.slice(5)) : ""}
          </span>
        ))}
      </div>
    </div>
  );
}
