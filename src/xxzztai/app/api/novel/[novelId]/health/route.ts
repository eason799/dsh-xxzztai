import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { novelMemoryHealth } from "@/lib/ai/novel-health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/novel/:novelId/health — 记忆体检（只读）。
 * 汇总章节 / 档案 / 伏笔 / 角色 / 正典事件，产出 F4 的结构化体检报告；不改任何数据。
 * 装配逻辑与「定稿闸门」共用 novelMemoryHealth，页面写的和拦的必须是同一套口径。
 */
export const GET = handle<{ novelId: string }>(async (_request, { params }) => {
  const novel = repo.getNovel(params.novelId);
  if (!novel) return notFound("作品不存在");

  return ok(novelMemoryHealth(params.novelId));
});
