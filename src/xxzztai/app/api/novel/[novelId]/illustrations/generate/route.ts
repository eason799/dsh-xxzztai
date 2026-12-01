import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { readBody, requireString } from "@/app/api/_lib/http";
import { publicIllustration } from "@/app/api/_lib/illustrations";
import { buildIllustrationPrompt } from "@/lib/ai/illustration-prompt";
import { generateImageBase64, ImageApiError } from "@/lib/ai/image-client";
import { illustrationSize } from "@/lib/illustrations/aspect";
import { writeIllustrationFile } from "@/lib/illustrations/storage";
import { uid } from "@/lib/ui/cn";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** 记进 ai_logs 的 provider 用域名，避免把带路径的 baseUrl 写进统计。 */
function providerOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl.trim();
  }
}

/**
 * POST /api/novel/:novelId/illustrations/generate
 * body: { chapterId, text }
 * 只按「作者选中的一段正文」生成，不批量、不自动跑；图片落盘后记一行 illustrations。
 */
export const POST = handle<{ novelId: string }>(async (request, { params }) => {
  const novel = repo.getNovel(params.novelId);
  if (!novel) return notFound("作品不存在");
  const body = await readBody(request);
  const chapterId = requireString(body, "chapterId", "章节").trim();
  const text = requireString(body, "text", "选中段落").trim();
  if (!chapterId) return bad("章节不能为空");
  if (text.length < 12) return bad("先在正文里选中一段再生成（至少 12 个字）。");
  if (text.length > 8000) return bad("选中段落太长，请控制在 8000 字以内。");

  const chapter = repo.getChapter(chapterId);
  if (!chapter || chapter.novelId !== params.novelId) return notFound("章节不存在");

  const settings = repo.getSettings();
  const { baseUrl, model, apiKey } = settings.image;
  if (!apiKey.trim()) return bad("还没有填图像 API Key：设置 → 图像生成。");
  // 画风：本书自己的优先（不同作品可以各用一套），留空沿用设置里的默认画风。
  const style = (novel.illustrationStyle ?? "").trim() || settings.image.style;
  const size = illustrationSize(settings.image.aspect);

  const chapterNo = repo.chapterOrderIndexMap(params.novelId).get(chapterId) ?? chapter.orderIndex + 1;
  const { prompt, negativePrompt } = buildIllustrationPrompt({
    sourceText: text,
    chapterTitle: chapter.title,
    chapterNo,
    characters: repo.listCharacters(params.novelId),
    style,
    aspect: settings.image.aspect,
  });

  const id = uid("ill");
  const startedAt = Date.now();
  let bytes: Uint8Array;
  try {
    bytes = await generateImageBase64({
      baseUrl,
      apiKey,
      model,
      prompt,
      size: size.request,
      signal: request.signal,
    });
  } catch (error) {
    const message = error instanceof ImageApiError ? error.message : error instanceof Error ? error.message : String(error);
    // 失败的调用也入账（token=0）：不然「这个月配了几张、坏了几张」都查不到。
    repo.addAiLog({
      novelId: params.novelId,
      chapterId,
      feature: "illustration",
      provider: providerOf(baseUrl),
      model,
      latencyMs: Date.now() - startedAt,
      status: "error",
      error: message,
      promptPreview: prompt,
    });
    return bad(message, 502);
  }

  let fileName: string;
  try {
    fileName = await writeIllustrationFile(id, bytes);
  } catch (error) {
    const message = `生成成功但保存图片失败：${error instanceof Error ? error.message : String(error)}`;
    repo.addAiLog({
      novelId: params.novelId,
      chapterId,
      feature: "illustration",
      provider: providerOf(baseUrl),
      model,
      latencyMs: Date.now() - startedAt,
      status: "error",
      error: message,
      promptPreview: prompt,
    });
    return bad(message, 500);
  }

  const item = repo.createIllustration({
    id,
    novelId: params.novelId,
    chapterId,
    prompt,
    negativePrompt,
    model,
    baseUrl,
    width: size.width,
    height: size.height,
    fileName,
    sourceText: text.slice(0, 2000),
  });
  repo.addAiLog({
    novelId: params.novelId,
    chapterId,
    feature: "illustration",
    provider: providerOf(baseUrl),
    model,
    latencyMs: Date.now() - startedAt,
    status: "ok",
    promptPreview: prompt,
    responsePreview: fileName,
  });
  return ok({ item: publicIllustration(item) });
});
