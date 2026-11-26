"use client";

/**
 * 文风提炼客户端。
 *
 * 两步都走 `/api/ai/task` 的 SSE 流：
 * 1. `style-extract`：读已保存的本章正文，提炼「可执行的文风条目」（≤600 字）。
 * 2. `style-merge`：把提炼结果与作品现有文风设定合并成一段（≤2000 字），由调用方写回作品。
 *
 * 这两个 feature 在服务端被标记为「不注入作品上下文」，否则模型会顺着既有设定复述，
 * 测不出正文真实的文风。
 */
import { streamAiTask } from "@/lib/client/api";
import { t } from "@/lib/i18n/core";

export interface StyleResult {
  ok: boolean;
  text?: string;
  error?: string;
}

interface RunOptions {
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}

function runStyleTask(
  req: { novelId: string; feature: "style-extract" | "style-merge"; chapterId?: string; message?: string; selection?: string },
  options: RunOptions,
): Promise<StyleResult> {
  let text = "";
  let error: string | undefined;
  return streamAiTask(
    { ...req },
    {
      signal: options.signal,
      onEvent: (event) => {
        if (event.type === "delta") {
          text += event.text;
          options.onDelta?.(text);
        } else if (event.type === "error") {
          error = event.message;
        }
      },
    },
  ).then(
    () => (error ? { ok: false, error: t(error) } : text.trim() ? { ok: true, text: text.trim() } : { ok: false, error: t("模型没有返回任何内容") }),
    (cause: unknown) => {
      if (cause instanceof DOMException && cause.name === "AbortError") return { ok: false, error: t("已中止") };
      return { ok: false, error: cause instanceof Error ? cause.message : t("文风提炼失败，请重试") };
    },
  );
}

/** 从一章已保存的正文里提炼行文风格条目 */
export function extractWritingStyle(
  req: { novelId: string; chapterId: string },
  options: RunOptions = {},
): Promise<StyleResult> {
  return runStyleTask({ novelId: req.novelId, chapterId: req.chapterId, feature: "style-extract" }, options);
}

/** 把提炼出的文风与现有文风设定合并成一段可直接使用的约束 */
export function mergeWritingStyle(
  req: { novelId: string; current: string; extracted: string },
  options: RunOptions = {},
): Promise<StyleResult> {
  return runStyleTask(
    { novelId: req.novelId, feature: "style-merge", message: req.current, selection: req.extracted },
    options,
  );
}
