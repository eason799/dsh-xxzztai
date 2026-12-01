import { apiUrl, parseResponse } from "@/lib/client/api";
import { fileNameFrom, saveBlob } from "@/lib/client/download";
import { getXxzztaiLocale } from "@/lib/i18n";
import type { WritingRange } from "@/lib/types";

/** 导出写作统计 CSV 并落盘；返回服务端给的文件名（拿不到时给个兜底） */
export async function downloadWritingCsv(input: {
  kind: "buckets" | "books";
  range: WritingRange;
  year?: number;
  novelId?: string;
}): Promise<string> {
  const query = new URLSearchParams({ kind: input.kind, range: input.range, locale: getXxzztaiLocale() });
  if (input.kind === "buckets" && input.novelId) query.set("novelId", input.novelId);
  if (input.range === "year" && input.year) query.set("year", String(input.year));
  const res = await fetch(apiUrl(`/api/stats/writing/export?${query.toString()}`), {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!res.ok) {
    // parseResponse 会把服务端的错误信息抛出来，调用方直接展示
    await parseResponse<never>(res);
    throw new Error("export failed");
  }
  const filename = fileNameFrom(res.headers.get("content-disposition")) ?? "writing-stats.csv";
  saveBlob(await res.blob(), filename);
  return filename;
}
