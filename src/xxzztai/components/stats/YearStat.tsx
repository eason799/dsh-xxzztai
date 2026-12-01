"use client";

/** 统计页/统计弹窗共用的小数字块：标题 + 大数字 + 一行说明 */
export function YearStat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-md border border-line bg-surface px-2.5 py-2">
      <p className="truncate text-[10.5px] text-ink-3">{label}</p>
      <p className="mt-1 truncate font-serif text-[17px] leading-none text-ink">{value}</p>
      <p className="mt-1 truncate text-[10px] text-ink-3">{hint ?? "\u00a0"}</p>
    </div>
  );
}
