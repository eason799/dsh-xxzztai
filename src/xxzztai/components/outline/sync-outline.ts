"use client";

/**
 * 「按正文校准章纲」客户端。
 *
 * 服务端在流末尾直接改两处：chapter.summary（一句话摘要，供目录与上下文使用）、
 * 章纲的 goal 与 targetWords。正文与标题不动，所以这里只需要把最新的 Chapter 取回来，
 * 让编辑器把草稿基线与新摘要对齐（否则下一次自动保存会撞 409）。
 */
import { apiGet, streamChapterSync } from "@/lib/client/api";
import { t } from "@/lib/i18n/core";
import type { Chapter } from "@/lib/types";

export interface SyncOutlineResult {
  ok: boolean;
  chapter?: Chapter;
  error?: string;
}

export async function syncChapterOutline({
  novelId,
  chapterId,
  signal,
}: {
  novelId: string;
  chapterId: string;
  signal?: AbortSignal;
}): Promise<SyncOutlineResult> {
  let streamError: string | undefined;
  try {
    await streamChapterSync(
      { novelId, chapterId },
      {
        signal,
        onEvent: (event) => {
          if (event.type === "error") streamError = event.message;
        },
      },
    );
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") return { ok: false, error: t("已中止") };
    return { ok: false, error: cause instanceof Error ? cause.message : t("章纲校准失败，请重试") };
  }
  if (streamError) return { ok: false, error: t(streamError) };

  try {
    const chapter = await apiGet<Chapter>(`/api/chapters/${chapterId}`);
    return { ok: true, chapter };
  } catch (cause) {
    // 服务端已经落库了，取不回来只影响本地基线；提示作者重新打开这一章
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : t("章纲已更新，但读取最新章节失败，请重新打开这一章"),
    };
  }
}
