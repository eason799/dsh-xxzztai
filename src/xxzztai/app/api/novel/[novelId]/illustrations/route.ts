import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { publicIllustration } from "@/app/api/_lib/illustrations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/novel/:novelId/illustrations?chapterId= —— 按章列插图（不带二进制）。 */
export const GET = handle<{ novelId: string }>(async (request, { params }) => {
  const novel = repo.getNovel(params.novelId);
  if (!novel) return notFound("作品不存在");
  const chapterId = new URL(request.url).searchParams.get("chapterId");
  const items = repo.listIllustrations(params.novelId, chapterId || null);
  return ok({ items: items.map(publicIllustration), total: items.length });
});
