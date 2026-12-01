/**
 * OpenAI 兼容图像生成客户端（POST {baseUrl}/images/generations）。
 * 兼容两种返回：data[0].b64_json（Agnes 默认）与 data[0].url（多数中转）。
 *
 * 出站请求一律 `redirect: "error"`，服务端回传的 url 还要过 baseUrlError 并与 baseUrl 同源：
 * 否则一个合规的中转只需 302 或回一个内网地址，就能让本机替它请求 169.254.169.254 / 127.0.0.1:xxx。
 */

import { baseUrlError } from "./provider";

const MAX_IMAGE_BYTES = 24 * 1024 * 1024;

export class ImageApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ImageApiError";
    this.status = status;
  }
}

function endpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return `${trimmed}/images/generations`;
}

/**
 * 服务端回传的图片地址能不能下载：先过与 baseUrl 相同的地址策略，再要求同源。
 * 返回 null 表示可以下载；否则返回给作者看的中文原因。
 */
export function imageUrlError(rawUrl: string, baseUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl, baseUrl);
  } catch {
    return "图像服务返回的图片地址无效";
  }
  const policy = baseUrlError(url.toString());
  if (policy) return `图像服务返回的图片地址不被接受：${policy}`;
  try {
    if (url.origin !== new URL(baseUrl.trim()).origin) return "图像服务返回了跨域的图片地址，已拒绝下载";
  } catch {
    return "图像服务地址无效";
  }
  return null;
}

function readError(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const record = payload as Record<string, unknown>;
  const error = record.error;
  if (error && typeof error === "object") {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string") return message;
  }
  if (typeof error === "string") return error;
  if (typeof record.message === "string") return record.message;
  return "";
}

/**
 * 流式读取图片并设硬上限：服务端不给 Content-Length 时，
 * 一次 arrayBuffer() 就能把进程内存吃光。
 */
async function readCapped(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new ImageApiError("生成图超过 24MB，已拒绝保存。");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function generateImageBase64(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  size?: string;
  /** 客户端断开时一起中止：几十秒的图像调用不该在页面关掉后继续跑完并落盘。 */
  signal?: AbortSignal;
}): Promise<Uint8Array> {
  const { baseUrl, apiKey, model, prompt } = input;
  if (!apiKey.trim()) throw new ImageApiError("还没有填图像 API Key，请到设置 → 图像生成里填写。", 401);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);
  const combined = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal;
  const call = async (payload: Record<string, unknown>) => {
    const response = await fetch(endpoint(baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify(payload),
      signal: combined,
      redirect: "error",
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }
    return { response, text, payload: parsed };
  };

  let result: Awaited<ReturnType<typeof call>>;
  try {
    const basePayload = {
      model,
      prompt,
      n: 1,
      size: input.size ?? "1024x1024",
      response_format: "b64_json",
    };
    result = await call(basePayload);
    // 少数中转不认 response_format / b64_json：按报错原话再试一次纯 URL 返回。
    if (!result.response.ok && [400, 422].includes(result.response.status)) {
      const detail = readError(result.payload) || result.text;
      if (/response_format|b64_json|unknown field|unrecognized/i.test(detail)) {
        const { response_format: _ignored, ...fallback } = basePayload;
        result = await call(fallback);
      }
    }
  } catch (error) {
    if (controller.signal.aborted) throw new ImageApiError("图像生成超时（180 秒），可以重试一次。");
    // 客户端主动断开时不要报成「连不上图像服务」，也别把半截结果写进日志。
    if (input.signal?.aborted) throw new ImageApiError("已取消");
    // 底层原文（ECONNREFUSED 127.0.0.1:6379、ENOTFOUND …）会暴露内网拓扑，只进服务端日志。
    console.error("[xxzztai] image request failed:", error);
    throw new ImageApiError("连不上图像服务，请检查 Base URL 与网络");
  } finally {
    clearTimeout(timer);
  }

  const { response, text, payload } = result;
  if (!response.ok) {
    const detail = readError(payload) || text.slice(0, 300) || response.statusText;
    throw new ImageApiError(`图像服务返回 ${response.status}：${detail}`, response.status);
  }

  const data = (payload as { data?: Array<{ b64_json?: string; url?: string }> } | null)?.data?.[0];
  if (!data) throw new ImageApiError("图像服务没有返回图片数据。");

  let bytes: Uint8Array;
  if (data.b64_json) {
    const clean = data.b64_json.replace(/^data:image\/\w+;base64,/, "");
    // base64 是 4 字 → 3 字节，先按编码长度挡一道，避免几百 MB 的串先解码再报错。
    if (clean.length > MAX_IMAGE_BYTES * 2) throw new ImageApiError("生成图超过 24MB，已拒绝保存。");
    const buffer = Buffer.from(clean, "base64");
    bytes = new Uint8Array(buffer);
  } else if (data.url) {
    const rejected = imageUrlError(data.url, baseUrl);
    if (rejected) throw new ImageApiError(rejected);
    const url = new URL(data.url, baseUrl).toString();
    // 与主请求同一套规矩：不跟重定向，客户端断开就一起停。
    const downloadSignal = input.signal ? AbortSignal.any([AbortSignal.timeout(60_000), input.signal]) : AbortSignal.timeout(60_000);
    let imageResponse: Response;
    try {
      imageResponse = await fetch(url, { signal: downloadSignal, redirect: "error" });
    } catch (error) {
      if (input.signal?.aborted) throw new ImageApiError("已取消");
      console.error("[xxzztai] image download failed:", error);
      throw new ImageApiError("下载生成图失败，请重试一次");
    }
    if (!imageResponse.ok) throw new ImageApiError(`下载生成图失败：${imageResponse.status}`, imageResponse.status);
    const length = Number(imageResponse.headers.get("content-length") ?? 0);
    if (length > MAX_IMAGE_BYTES) throw new ImageApiError("生成图超过 24MB，已拒绝保存。");
    bytes = await readCapped(imageResponse, MAX_IMAGE_BYTES);
  } else {
    throw new ImageApiError("图像服务返回里既没有 b64_json 也没有 url。");
  }

  if (bytes.byteLength === 0) throw new ImageApiError("图像服务返回了空图片。");
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new ImageApiError("生成图超过 24MB，已拒绝保存。");
  return bytes;
}
