import type { AiTaskRequest } from "@/lib/types";
import { ApiError, handle, readJson } from "@/lib/api-utils";
import { runTaskStream } from "@/lib/ai/engine";
import { AI_FEATURES } from "@/app/api/_lib/http";
import { linkedSignal, sseResponse } from "../sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 编辑器内的定点 AI 任务（续写/扩写/润色/改写/去 AI 味/体检/大纲等，SSE 流式） */
export const POST = handle(async (req) => {
  const body = await readJson<Partial<AiTaskRequest>>(req);
  if (!body.novelId) throw new ApiError("缺少 novelId", 400);
  // 校验 feature 合法性：resolvePreset 遇到未知 feature 会静默回退到「通用写作搭档」，
  // 传错名字会拿到一份看起来正常、其实与任务无关的输出。
  if (!body.feature || !AI_FEATURES.includes(body.feature)) throw new ApiError("feature 不受支持", 400);
  if (body.targetWords !== undefined && (typeof body.targetWords !== "number" || !Number.isFinite(body.targetWords) || body.targetWords < 0)) {
    throw new ApiError("targetWords 必须是非负数字", 400);
  }
  return sseResponse((signal) =>
    runTaskStream({
      novelId: body.novelId as string,
      chapterId: body.chapterId ?? null,
      feature: body.feature as AiTaskRequest["feature"],
      message: body.message,
      selection: body.selection,
      context: body.context,
      presetId: body.presetId ?? null,
      targetWords: body.targetWords,
      instruction: body.instruction,
      locale: body.locale,
      signal: linkedSignal(req, signal),
    }),
  );
});
