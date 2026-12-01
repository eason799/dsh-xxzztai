/**
 * OpenAI 兼容图像生成客户端（POST {baseUrl}/images/generations）。
 * 兼容两种返回：data[0].b64_json（Agnes 默认）与 data[0].url（多数中转）。
 */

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

export async function generateImageBase64(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  size?: string;
}): Promise<Uint8Array> {
  const { baseUrl, apiKey, model, prompt } = input;
  if (!apiKey.trim()) throw new ImageApiError("还没有填图像 API Key，请到设置 → 图像生成里填写。", 401);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 180_000);
  const call = async (payload: Record<string, unknown>) => {
    const response = await fetch(endpoint(baseUrl), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey.trim()}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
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
    throw new ImageApiError(`连不上图像服务：${error instanceof Error ? error.message : String(error)}`);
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
    const buffer = Buffer.from(clean, "base64");
    bytes = new Uint8Array(buffer);
  } else if (data.url) {
    const url = new URL(data.url, baseUrl).toString();
    const imageResponse = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!imageResponse.ok) throw new ImageApiError(`下载生成图失败：${imageResponse.status}`, imageResponse.status);
    const length = Number(imageResponse.headers.get("content-length") ?? 0);
    if (length > MAX_IMAGE_BYTES) throw new ImageApiError("生成图超过 24MB，已拒绝保存。");
    bytes = new Uint8Array(await imageResponse.arrayBuffer());
  } else {
    throw new ImageApiError("图像服务返回里既没有 b64_json 也没有 url。");
  }

  if (bytes.byteLength === 0) throw new ImageApiError("图像服务返回了空图片。");
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new ImageApiError("生成图超过 24MB，已拒绝保存。");
  return bytes;
}
