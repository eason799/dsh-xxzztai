import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 把正典事件的回写清单落到角色卡上。
 * 幂等：已回写过的事件返回空变更，不重复写角色。
 */
export const POST = handle<{ id: string }>(async (_request, { params }) => {
  const event = repo.getEmergenceEvent(params.id);
  if (!event) return notFound("事件不存在");
  const result = repo.applyEmergenceEventEffects(event.id);
  return ok(result);
});
