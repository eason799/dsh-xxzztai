import type { Illustration } from "@/lib/types";

/** 回给前端时去掉本地文件名，附一个可直接放进 <img> 的相对 URL。 */
export function publicIllustration(item: Illustration) {
  const { fileName: _fileName, ...rest } = item;
  return {
    ...rest,
    url: `/api/illustrations/${item.id}/image?v=${encodeURIComponent(item.updatedAt)}`,
  };
}
