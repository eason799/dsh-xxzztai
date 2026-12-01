"use client";

import { useT } from "@/lib/i18n";
import { formatWordsExact } from "@/lib/ui/cn";
import type { WritingBookShare } from "@/lib/types";

/** 按作品汇总：近 7 天 / 近 30 天 / 累计，按近 30 天排序 */
export function BookShareTable({ books }: { books: WritingBookShare[] }) {
  const tr = useT();
  return (
    <div className="rounded-md border border-line">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <h3 className="text-[12px] font-medium text-ink">{tr("按作品")}</h3>
        <span className="text-[10.5px] text-ink-3">{tr("按近 30 天字数排序")}</span>
      </div>
      {books.length === 0 ? (
        <p className="px-3 py-6 text-center text-[11.5px] text-ink-3">{tr("这段时间还没有记录。")}</p>
      ) : (
        <table className="w-full table-fixed text-[11.5px]">
          <colgroup>
            <col className="w-[43%]" />
            <col className="w-[19%]" />
            <col className="w-[19%]" />
            <col className="w-[19%]" />
          </colgroup>
          <thead>
            <tr className="text-[10.5px] text-ink-3">
              <th className="px-3 py-1.5 text-left font-normal">{tr("作品")}</th>
              <th className="px-2 py-1.5 text-right font-normal">{tr("近 7 天")}</th>
              <th className="px-2 py-1.5 text-right font-normal">{tr("近 30 天")}</th>
              <th className="px-3 py-1.5 text-right font-normal">{tr("累计")}</th>
            </tr>
          </thead>
          <tbody>
            {books.map((item) => (
              <tr key={item.id} className="border-t border-line/60">
                <td className="max-w-0 truncate px-3 py-1.5 text-ink-2" title={item.title}>
                  {item.title}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums text-ink-2">{formatWordsExact(item.words7)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums text-ink-2">{formatWordsExact(item.words30)}</td>
                <td className="px-3 py-1.5 text-right tabular-nums text-ink-2">{formatWordsExact(item.wordsAll)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="border-t border-line px-3 py-2 text-[10.5px] leading-4 text-ink-3">
        {tr("按作品的流水从 0.9.0 开始记录，更早的字数只计入全库合计。")}
      </p>
    </div>
  );
}
