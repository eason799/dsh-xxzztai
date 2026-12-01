import type { NovelListItem } from "./types";
import { apiUrl, parseResponse } from "@/lib/client/api";

export interface NovelExportOptions {
  format?: "md" | "txt";
  scope?: "book" | "chapter" | "volume";
  /** 服务端没给文件名时的兜底前缀（通常是书名） */
  title?: string;
  /** 把插图和 Markdown 一起打包成 zip；只支持 Markdown */
  pack?: "zip";
}

/** 从 Content-Disposition 取文件名：服务端同时给了 ASCII 名与 RFC 5987 的 UTF-8 名 */
function fileNameFrom(header: string | null): string | null {
  if (!header) return null;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim());
    } catch {
      return null;
    }
  }
  const plain = /filename="([^"]+)"/i.exec(header);
  return plain ? plain[1] : null;
}

/**
 * 导出并落盘。
 *
 * 旧实现是直接点一个 `<a href="/api/export/...">`：请求 401 或 500 时
 * 浏览器什么都不做，界面也没有任何反馈 —— 作者只知道"点了没反应"。
 * 这里改成先 fetch 再判断 `res.ok`，失败把服务端信封交给 parseResponse
 * 翻译成人类能读的一句话；成功才创建 blob 下载并返回真实文件名。
 */
export async function saveNovelExport(novelId: string, options: NovelExportOptions = {}): Promise<{ filename: string }> {
  const format = options.format ?? "md";
  const scope = options.scope ?? "book";
  const params = new URLSearchParams({ format, scope });
  if (options.pack === "zip") params.set("pack", "zip");
  const res = await fetch(apiUrl(`/api/export/${novelId}?${params.toString()}`), {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!res.ok) {
    await parseResponse<never>(res); // 失败时一定会抛出带服务端 message 的 ApiError
    throw new Error("export failed");
  }
  const blob = await res.blob();
  const filename = fileNameFrom(res.headers.get("content-disposition"))
    ?? `${options.title || novelId}-${scope}.${options.pack === "zip" ? "zip" : format}`;
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 立刻 revoke 会让部分浏览器取消下载，等一个任务周期再回收。
  setTimeout(() => URL.revokeObjectURL(href), 0);
  return { filename };
}

/** 从 novels 列表过滤 + 排序（前端本地处理）。 */
export function filterAndSortNovels(
  items: NovelListItem[],
  options: { search: string; genre: string; sort: string },
): NovelListItem[] {
  const keyword = options.search.trim().toLowerCase();
  const filtered = items.filter((novel) => {
    if (options.genre !== "all" && novel.genre !== options.genre) return false;
    if (!keyword) return true;
    const haystack = `${novel.title} ${novel.subtitle} ${novel.synopsis} ${novel.genre}`.toLowerCase();
    return haystack.includes(keyword);
  });

  const byRecent = (novel: NovelListItem) => novel.lastOpenedAt ?? novel.updatedAt;
  return [...filtered].sort((a, b) => {
    switch (options.sort) {
      case "created":
        return b.createdAt.localeCompare(a.createdAt);
      case "words":
        return (b.wordCount ?? 0) - (a.wordCount ?? 0);
      case "title":
        return a.title.localeCompare(b.title, "zh-CN");
      case "recent":
      default:
        return byRecent(b).localeCompare(byRecent(a));
    }
  });
}
