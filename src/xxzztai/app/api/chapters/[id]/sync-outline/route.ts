import { ApiError, handle } from "@/lib/api-utils";
import { runChapterSync } from "@/lib/ai/engine";
import { linkedSignal, sseResponse } from "../../../ai/sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 按已写好的正文校准本章摘要与章纲目标（服务端直接落库，正文不动） */
export const POST = handle<{ id: string }>(async (request, { params }) => {
  const chapterId = params.id;
  if (!chapterId) throw new ApiError("缺少 chapterId", 400);
  const url = new URL(request.url);
  let novelId = url.searchParams.get("novelId") ?? "";
  let locale: "zh" | "en" | undefined;
  try {
    const body = (await request.clone().json()) as { novelId?: unknown; locale?: unknown };
    if (!novelId && typeof body?.novelId === "string") novelId = body.novelId;
    if (body?.locale === "zh" || body?.locale === "en") locale = body.locale;
  } catch {
    /* 没有请求体就当作没传 novelId */
  }
  if (!novelId) throw new ApiError("缺少 novelId", 400);

  return sseResponse((signal) =>
    runChapterSync({
      novelId,
      chapterId,
      locale,
      signal: linkedSignal(request, signal),
    }),
  );
});
