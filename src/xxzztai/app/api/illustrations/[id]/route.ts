import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { removeIllustrationFile } from "@/lib/illustrations/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/illustrations/:id —— 删记录并删文件；正文不受影响。 */
export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  const item = repo.getIllustration(params.id);
  if (!item) return notFound("插图不存在");
  await removeIllustrationFile(item.fileName);
  repo.deleteIllustration(params.id);
  return ok({ deleted: true });
});

/** GET /api/illustrations/:id —— 单条元数据（不含二进制）。 */
export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const item = repo.getIllustration(params.id);
  if (!item) return notFound("插图不存在");
  const { fileName: _fileName, ...rest } = item;
  return ok({ ...rest, url: `/api/illustrations/${item.id}/image?v=${encodeURIComponent(item.updatedAt)}` });
});

/** 占位防止误用：上传图片不在 MVP 范围内。 */
export const POST = handle(async () => bad("暂不支持上传图片", 405));
