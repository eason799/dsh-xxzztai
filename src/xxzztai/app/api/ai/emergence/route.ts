import { ApiError, handle, readJson } from "@/lib/api-utils";
import { runEmergenceStream } from "@/lib/ai/engine";
import { listCharacters } from "@/lib/repo";
import type { EmergenceMode } from "@/lib/types";
import { linkedSignal, sseResponse } from "../sse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MODES = new Set<string>(["cautious", "balanced", "autonomous"]);

/** 涌现推演（SSE）：产出候选并落库为 emergence_runs，作者裁决在推演面板进行 */
export const POST = handle(async (req) => {
  const body = await readJson<{
    novelId?: string;
    chapterId?: string | null;
    catalyst?: string;
    mode?: string;
    agentIds?: string[];
    fromEventId?: string | null;
    locale?: string;
  }>(req);
  if (!body.novelId) throw new ApiError("缺少 novelId", 400);
  const mode = body.mode && MODES.has(body.mode) ? (body.mode as EmergenceMode) : undefined;

  let agentIds: string[] | undefined;
  if (body.agentIds !== undefined) {
    if (!Array.isArray(body.agentIds) || body.agentIds.length > 12) {
      throw new ApiError("上场角色清单格式不正确", 400);
    }
    agentIds = body.agentIds.map((id) => String(id ?? ""));
    const roster = listCharacters(body.novelId);
    const known = new Set(roster.filter((character) => character.aiVisible).map((character) => character.id));
    if (agentIds.some((id) => !known.has(id))) {
      throw new ApiError("上场角色不存在、对 AI 不可见，或不属于该作品", 400);
    }
  }

  return sseResponse((signal) =>
    runEmergenceStream({
      novelId: body.novelId as string,
      chapterId: body.chapterId ?? null,
      catalyst: typeof body.catalyst === "string" ? body.catalyst : "",
      mode,
      agentIds,
      fromEventId: body.fromEventId ?? null,
      locale: body.locale === "en" ? "en" : "zh",
      signal: linkedSignal(req, signal),
    }),
  );
});
