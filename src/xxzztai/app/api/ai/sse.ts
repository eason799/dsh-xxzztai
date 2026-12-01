import type { AiStreamEvent } from "@/lib/types";
import { ApiError } from "@/lib/api-utils";
import { ProviderError } from "@/lib/ai/provider";

let activeStreams = 0;

/**
 * SSE 的错误事件会原样显示在界面上，所以只能发可展示的文案。
 * 业务错误（ApiError / ProviderError）带作者能看懂的说明，照发；
 * 其它异常换成与 api-utils 500 相同的通用文案，细节留给服务端日志。
 */
function displayError(error: unknown): string {
  if (error instanceof ApiError || error instanceof ProviderError) return error.message;
  if (error instanceof Error && error.name === "AbortError") return "已取消";
  console.error("[xxzztai] ai stream failed:", error);
  return "服务器内部错误，请稍后重试";
}

export function hasActiveAiStreams(): boolean {
  return activeStreams > 0;
}

/**
 * 把 AiStreamEvent 异步生成器包装成 SSE Response。
 * 客户端断开会 abort 生成器，从而取消上游模型请求。
 */
export function sseResponse(run: (signal: AbortSignal) => AsyncGenerator<AiStreamEvent>): Response {
  const encoder = new TextEncoder();
  const controllerRef = new AbortController();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      activeStreams++;
      // 客户端断开后 cancel() 会 abort；此后 controller 已关闭，再 enqueue 会抛。
      // 让 send 变成「尽力而为」，别让一条收尾事件把异常带出 start()。
      let closed = false;
      const send = (event: AiStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          closed = true;
        }
      };
      try {
        for await (const event of run(controllerRef.signal)) send(event);
      } catch (error) {
        // 与 api-utils 的 500 口径一致：只有可展示的业务错误才把原文发给界面，
        // 其它异常（SQLite 原文、绝对路径、内部英文消息）一律换成通用文案。
        send({
          type: "error",
          message: displayError(error),
          code: "server",
        });
      } finally {
        activeStreams--;
        closed = true;
        try {
          controller.close();
        } catch {
          /* 已关闭 */
        }
      }
    },
    cancel() {
      controllerRef.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

/**
 * 把「客户端断开」和「流自己结束」两种取消合成一个信号。
 *
 * 有 `AbortSignal.any` 就直接合并；没有时退回手写联动，
 * 不能像以前那样直接返回 fallback —— 那样 `request.signal` 就丢了，
 * 客户端关掉页面后上游模型请求还会继续烧钱。
 */
export function linkedSignal(request: Request, fallback: AbortSignal): AbortSignal {
  const anySignal = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (typeof anySignal === "function") return anySignal([request.signal, fallback]);
  if (request.signal.aborted) return request.signal;
  const merged = new AbortController();
  const abort = () => merged.abort();
  request.signal.addEventListener("abort", abort, { once: true });
  fallback.addEventListener("abort", abort, { once: true });
  return merged.signal;
}
