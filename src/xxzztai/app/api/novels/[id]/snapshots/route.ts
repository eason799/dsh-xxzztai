import { ApiError, handle, notFound, ok, readJson } from "@/lib/api-utils";
import * as repo from "@/lib/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>((_request, { params }) =>
  ok({ items: repo.listSnapshots(params.id), facts: repo.timelineFacts(params.id) }),
);

/** 删某一格的快照（body.day），或清空整部作品的快照（不带 day）。 */
export const DELETE = handle<{ id: string }>(async (request, { params }) => {
  if (!repo.getNovel(params.id)) return notFound("作品不存在");
  let day: number | undefined;
  try {
    const body = await readJson<{ day?: unknown }>(request);
    if (body.day !== undefined) {
      const value = Number(body.day);
      if (!Number.isFinite(value)) throw new ApiError("快照天数不合法", 400);
      day = Math.round(value);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // 没有请求体 = 清空全部
  }
  if (day === undefined) repo.clearSnapshots(params.id);
  else repo.deleteSnapshot(params.id, day);
  return ok({ ok: true, items: repo.listSnapshots(params.id), facts: repo.timelineFacts(params.id) });
});
