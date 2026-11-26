import { ApiError, handle, readJson } from "@/lib/api-utils";
import { runWorldSnapshot } from "@/lib/ai/engine";
import { linkedSignal, sseResponse } from "../../../../ai/sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 生成世界快照（SSE）：从最新一份往目标落点逐格补齐，服务端直接落库。 */
export const POST = handle<{ id: string }>(async (request, { params }) => {
  const body = await readJson<{ targetDay?: unknown; locale?: unknown }>(request);
  const rawDay = body.targetDay === undefined ? undefined : Number(body.targetDay);
  if (rawDay !== undefined && !Number.isFinite(rawDay)) throw new ApiError("目标天数不合法", 400);
  const locale = body.locale === "en" ? "en" : body.locale === "zh" ? "zh" : undefined;

  return sseResponse((signal) =>
    runWorldSnapshot({
      novelId: params.id,
      targetDay: rawDay === undefined ? undefined : Math.round(rawDay),
      locale,
      signal: linkedSignal(request, signal),
    }),
  );
});
