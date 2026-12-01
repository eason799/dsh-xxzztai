import { handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { resolveNovelStatus } from "@/lib/novel-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const search = new URL(_request.url).searchParams;
  const tree = repo.getNovelTree(params.id, search.get("view") !== "summary");
  if (!tree) return notFound("作品不存在");
  const chapters = [
    ...tree.volumes.flatMap((volume) => volume.chapters),
    ...tree.looseChapters,
  ];
  const doneChapters = chapters.filter((chapter) => chapter.status === "done").length;
  // 详情页会用 tree.novel 兜底展示状态，这里同样按完成度推导。
  const novel = { ...tree.novel, status: resolveNovelStatus(tree.novel.status, chapters.length, doneChapters) };
  const chapterId = search.get("chapterId");
  if (chapterId) {
    const containsChapter =
      tree.volumes.some((volume) => volume.chapters.some((chapter) => chapter.id === chapterId)) ||
      tree.looseChapters.some((chapter) => chapter.id === chapterId);
    const selectedChapter = containsChapter ? repo.getChapter(chapterId) : undefined;
    return ok({
      ...tree,
      novel,
      selectedChapter: selectedChapter?.novelId === params.id ? selectedChapter : null,
    });
  }
  return ok({ ...tree, novel });
});
