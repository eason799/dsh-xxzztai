import { handle, notFound } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { readIllustrationFile } from "@/lib/illustrations/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/illustrations/:id/image —— 读本地文件回二进制，供 <img> 直接用。 */
export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const item = repo.getIllustration(params.id);
  if (!item) return notFound("插图不存在");
  const file = await readIllustrationFile(item.fileName);
  if (!file) return notFound("插图文件已丢失，可以重试生成或删除记录。");
  return new Response(new Blob([new Uint8Array(file.bytes)], { type: file.mime }), {
    headers: {
      "Content-Type": file.mime,
      "Content-Length": String(file.bytes.byteLength),
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
});
