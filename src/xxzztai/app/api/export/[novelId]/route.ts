import { bad, handle, notFound } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { Chapter, Novel } from "@/lib/types";
import {
  asExportFormat,
  asExportScope,
  buildExport,
  buildExportResponse,
  dateStamp,
  safeFileName,
  SCOPE_LABEL,
  type ExportScope,
  type ExportVolumeGroup,
} from "@/app/api/_lib/export";
import { buildEpub, type EpubResult } from "@/app/api/_lib/epub";
import { queryParam } from "@/app/api/_lib/http";
import { readIllustrationFile } from "@/lib/illustrations/storage";
import { buildZip, type ZipEntry } from "@/app/api/_lib/zip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 把 Markdown 里的插件图片地址换成 zip 内的相对路径；文件缺失时给一行可见提示，不留下死链。 */
function rewriteIllustrationLinks(body: string, paths: Map<string, string>): string {
  return body.replace(
    /!\[([^\]]*)\]\(([^)]*\/api\/illustrations\/([^/?#)]+)\/image[^)]*)\)/g,
    (_whole, alt: string, _url: string, id: string) => {
      const target = paths.get(id);
      if (target) return `![${alt}](${target})`;
      return `*［${alt || "插图"}：图片文件缺失］*`;
    },
  );
}

async function buildZipBody(
  novel: Novel,
  scope: ExportScope,
  chapters: Chapter[],
  markdown: string,
): Promise<{ bytes: Uint8Array; fileName: string } | null> {
  const ids = new Set(chapters.map((chapter) => chapter.id));
  const rows = repo
    .listIllustrations(novel.id)
    .filter((item) => item.status === "ready" && item.chapterId && ids.has(item.chapterId) && item.fileName);
  if (rows.length === 0) return null;

  const entries: ZipEntry[] = [];
  const paths = new Map<string, string>();
  for (const item of rows) {
    const file = await readIllustrationFile(item.fileName);
    if (!file) continue;
    const entryName = `images/${item.fileName.replace(/\\/g, "/").split("/").pop() || item.id}`;
    entries.push({ name: entryName, data: file.bytes });
    paths.set(item.id, entryName);
  }
  if (entries.length === 0) return null;

  const markdownName = `${safeFileName(novel.title)}-${SCOPE_LABEL[scope]}-${dateStamp()}.md`;
  entries.unshift({ name: markdownName, data: new TextEncoder().encode(rewriteIllustrationLinks(markdown, paths)) });
  return {
    bytes: buildZip(entries),
    fileName: `${safeFileName(novel.title)}-${SCOPE_LABEL[scope]}-${dateStamp()}-含插图.zip`,
  };
}

function binaryResponse(body: Uint8Array, fileName: string, contentType: string, asciiExt: string): Response {
  const headers = new Headers({
    "Content-Type": contentType,
    "Content-Disposition": `attachment; filename="xxzztai-${dateStamp()}.${asciiExt}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Cache-Control": "no-store",
  });
  const arrayBuffer = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer;
  return new Response(arrayBuffer, { status: 200, headers });
}

function zipResponse(body: { bytes: Uint8Array; fileName: string }): Response {
  return binaryResponse(body.bytes, body.fileName, "application/zip", "zip");
}

function epubResponse(body: EpubResult): Response {
  return binaryResponse(body.bytes, body.fileName, "application/epub+zip", "epub");
}

export const GET = handle<{ novelId: string }>(async (request, { params }) => {
  const tree = repo.getNovelTree(params.novelId);
  if (!tree) return notFound("作品不存在");

  const formatRaw = queryParam(request, "format");
  const scopeRaw = queryParam(request, "scope");
  const packRaw = queryParam(request, "pack");
  if (formatRaw && formatRaw !== "md" && formatRaw !== "txt" && formatRaw !== "epub") {
    return bad("format 仅支持 md、txt 或 epub");
  }
  if (scopeRaw && scopeRaw !== "book" && scopeRaw !== "volume" && scopeRaw !== "chapter") {
    return bad("scope 仅支持 book、volume 或 chapter");
  }
  if (packRaw && packRaw !== "zip") return bad("pack 仅支持 zip");
  const format = formatRaw === "epub" ? "epub" : asExportFormat(formatRaw);
  const scope = asExportScope(scopeRaw);
  const pack = packRaw === "zip";
  if (pack && format !== "md") return bad("含插图打包只支持 Markdown");
  const id = queryParam(request, "id");

  const volumes: ExportVolumeGroup[] = tree.volumes.map((item) => ({
    volume: item,
    chapters: item.chapters,
  }));

  /** 按范围取章节组；单章时可能落在某一卷里，也可能没分卷。找不到直接回 404，和旧的导出行为一致。 */
  const pick = (): { volumes: ExportVolumeGroup[]; looseChapters: Chapter[] } | Response => {
    if (scope === "book") return { volumes, looseChapters: tree.looseChapters };
    if (!id) {
      return bad(scope === "volume" ? "导出分卷需要提供 id（卷 ID）" : "导出单章需要提供 id（章节 ID）");
    }
    if (scope === "volume") {
      const volume = tree.volumes.find((item) => item.id === id);
      if (!volume) return notFound("卷不存在");
      return { volumes: [{ volume, chapters: volume.chapters }], looseChapters: [] };
    }
    const chapter = volumes.flatMap((group) => group.chapters).find((item) => item.id === id);
    if (chapter) return { volumes: [], looseChapters: [chapter] };
    const loose = tree.looseChapters.find((item) => item.id === id);
    if (!loose) return notFound("章节不存在");
    return { volumes: [], looseChapters: [loose] };
  };

  const selection = pick();
  if (selection instanceof Response) return selection;

  if (format === "epub") {
    const epub = await buildEpub({
      novel: tree.novel,
      scope,
      volumes: selection.volumes,
      looseChapters: selection.looseChapters,
      loadImage: async (illustrationId) => {
        const row = repo.getIllustration(illustrationId);
        if (!row || row.status !== "ready" || !row.fileName) return null;
        const file = await readIllustrationFile(row.fileName);
        return file ? { bytes: file.bytes, mime: file.mime } : null;
      },
    });
    if (!epub) return bad("这本书在所选范围内还没有正文，无法导出 EPUB", 404);
    return epubResponse(epub);
  }

  if (scope === "book") {
    return buildExportResponse(
      buildExport({
        novel: tree.novel,
        format,
        scope,
        volumes,
        looseChapters: tree.looseChapters,
      }),
    );
  }

  const chapters = selection.volumes.flatMap((group) => group.chapters).concat(selection.looseChapters);
  const result = buildExport({
    novel: tree.novel,
    format,
    scope,
    volumes: selection.volumes,
    looseChapters: selection.looseChapters,
  });
  if (!pack) return buildExportResponse(result);
  const zip = await buildZipBody(tree.novel, scope, chapters, result.body);
  if (!zip) return bad("这本书在所选范围内还没有可打包的插图", 404);
  return zipResponse(zip);
});
