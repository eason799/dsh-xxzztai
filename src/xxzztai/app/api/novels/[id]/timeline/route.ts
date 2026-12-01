import { ApiError, handle, notFound, ok, readJson } from "@/lib/api-utils";
import { tx } from "@/lib/db";
import * as repo from "@/lib/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface TimelinePatch {
  unitDays?: unknown;
  origin?: unknown;
  autoPlace?: unknown;
  clearSnapshots?: unknown;
  schedule?: unknown;
}

export const GET = handle<{ id: string }>((_request, { params }) =>
  ok({ timeline: repo.getTimeline(params.id), facts: repo.timelineFacts(params.id) }),
);

/** 改快照间隔 / 起始日期 / 章节排布；autoPlace 按卷章顺序从第 0 天重排。 */
export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  if (!repo.getNovel(params.id)) return notFound("作品不存在");
  const body = await readJson<TimelinePatch>(request);

  const patch: { origin?: string; unitDays?: number } = {};
  if (body.unitDays !== undefined) {
    const unit = Number(body.unitDays);
    if (!Number.isFinite(unit) || unit < 1 || unit > 3650) {
      throw new ApiError("快照间隔必须是 1 到 3650 之间的整数", 400);
    }
    patch.unitDays = Math.round(unit);
  }
  if (body.origin !== undefined) {
    const origin = typeof body.origin === "string" ? body.origin.trim() : "";
    if (origin && !/^\d{4}-\d{2}-\d{2}$/.test(origin)) throw new ApiError("起始日期格式应为 YYYY-MM-DD", 400);
    patch.origin = origin;
  }
  // 先把整批 schedule 校验完（只读），再进事务统一写入：
  // 否则第 5 条非法时前 4 条已经落库，请求却返回 400，留下「半成功」状态。
  const schedule: { chapterId: string; startDay: number; durationDays: number }[] = [];
  if (Array.isArray(body.schedule)) {
    for (const raw of body.schedule) {
      const entry = (raw ?? {}) as Record<string, unknown>;
      const chapter = repo.getChapter(typeof entry.chapterId === "string" ? entry.chapterId : "");
      if (!chapter || chapter.novelId !== params.id) throw new ApiError("章节不属于该作品", 400);
      const startDay = Number(entry.startDay);
      const durationDays = Number(entry.durationDays);
      if (!Number.isFinite(startDay) || !Number.isFinite(durationDays)) {
        throw new ApiError("章节排布参数不合法", 400);
      }
      if (startDay < -1 || startDay > 365000 || durationDays < 0 || durationDays > 36500) {
        throw new ApiError("章节排布参数不合法", 400);
      }
      schedule.push({ chapterId: chapter.id, startDay, durationDays });
    }
  }

  return ok(
    tx(() => {
      const timeline = repo.saveTimeline(params.id, patch);
      for (const item of schedule) repo.setChapterSchedule(item.chapterId, item.startDay, item.durationDays);
      if (body.autoPlace === true) repo.autoPlaceChapters(params.id, timeline.unitDays);
      if (body.clearSnapshots === true) repo.clearSnapshots(params.id);
      return { timeline: repo.getTimeline(params.id), facts: repo.timelineFacts(params.id) };
    }),
  );});
