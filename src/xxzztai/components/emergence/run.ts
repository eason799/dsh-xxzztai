"use client";

/**
 * 涌现推演客户端：POST /api/ai/emergence 是 SSE 流。
 * 服务端产出候选并直接落库（action: save-emergence，payload.run），
 * 是否采纳进正典事件流由作者在面板里逐条裁决。
 * 这里负责消费流、返回运行结果，调用方拿到结果后刷新推演列表即可。
 */
import { apiUrl } from "@/lib/client/api";
import { getXxzztaiLocale, t } from "@/lib/i18n/core";
import type { AiStreamEvent, EmergenceMode, EmergenceRun } from "@/lib/types";

export interface EmergenceRunResult {
  ok: boolean;
  run?: EmergenceRun;
  error?: string;
  /** 作者主动中止：不是失败，不该弹红色错误条。 */
  aborted?: boolean;
}

export async function runEmergence({
  novelId,
  catalyst,
  chapterId,
  mode,
  agentIds,
  fromEventId,
  onStage,
  signal,
}: {
  novelId: string;
  catalyst: string;
  chapterId?: string | null;
  mode?: EmergenceMode;
  agentIds?: string[];
  fromEventId?: string | null;
  onStage?: (label: string, detail?: string, detailValues?: Record<string, string | number>) => void;
  signal?: AbortSignal;
}): Promise<EmergenceRunResult> {
  let response: Response;
  try {
    response = await fetch(apiUrl("/api/ai/emergence"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        novelId, catalyst, chapterId: chapterId ?? null, mode,
        agentIds: agentIds?.length ? agentIds : undefined,
        fromEventId: fromEventId ?? null,
        locale: getXxzztaiLocale(),
      }),
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return { ok: false, aborted: true, error: t("已中止") };
    console.error("[xxzztai] emergence run failed:", err);
    return { ok: false, error: t("网络错误，推演失败") };
  }

  if (!response.ok) {
    let message = t("推演失败（HTTP {status}）", { status: response.status });
    try {
      const body = (await response.json()) as { error?: string };
      // 服务端错误串是中文源串，翻译后才给用户看。
      if (body.error) message = t(body.error);
    } catch {
      // 响应不是 JSON 时保留状态码提示
    }
    return { ok: false, error: message };
  }
  if (!response.body) return { ok: false, error: t("当前浏览器不支持流式响应") };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let run: EmergenceRun | undefined;
  let streamError: string | undefined;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";
      for (const chunk of chunks) {
        const dataLine = chunk.split("\n").find((line) => line.startsWith("data:"));
        if (!dataLine) continue;
        const payload = dataLine.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let event: AiStreamEvent;
        try {
          event = JSON.parse(payload) as AiStreamEvent;
        } catch {
          continue;
        }
        if (event.type === "stage") {
          onStage?.(event.label, event.detail, event.detailValues);
        } else if (event.type === "action" && event.action.type === "save-emergence") {
          const actionPayload = event.action.payload as { run?: EmergenceRun } | null;
          if (actionPayload?.run) run = actionPayload.run;
        } else if (event.type === "error") {
          streamError = event.message;
        }
      }
    }
  } catch (err) {
    // 中止时若已收到 save-emergence 的 run，说明服务端已落库并计费——按成功处理并刷新，
    // 否则面板当「已中止」不刷新，重载后会凭空多出一轮推演。
    if (run) return { ok: true, run };
    if (err instanceof DOMException && err.name === "AbortError") return { ok: false, aborted: true, error: t("已中止") };
    console.error("[xxzztai] emergence stream failed:", err);
    return { ok: false, error: t("读取推演结果时中断") };
  }

  if (streamError) return { ok: false, error: t(streamError) };
  // 连接中途断开时可能收不到结果，不能当成功
  if (!run) return { ok: false, error: t("没有收到推演结果，连接可能中断了，请重试。") };
  return { ok: true, run };
}
