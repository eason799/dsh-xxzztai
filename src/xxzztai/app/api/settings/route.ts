import { bad, handle, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { readBody } from "@/app/api/_lib/http";
import { buildSettingsPatch } from "@/app/api/_lib/settings";
import { maskApiKey } from "@/app/api/_lib/providers";
import type { AppSettings } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 设置响应里图像 Key 只回掩码，前端留空即不修改。 */
function publicSettings(settings: AppSettings) {
  return {
    ...settings,
    image: { ...settings.image, apiKey: settings.image.apiKey ? maskApiKey(settings.image.apiKey) : "" },
  };
}

export const GET = handle(async () => {
  // aiPricing 返回「实际生效」的单价：用户没填时用内置 DeepSeek 官方价目表，
  // 这样客户端算出来的费用是「预估 ¥x」而不是「费用未知」。
  return ok({ ...publicSettings(repo.getSettings()), aiPricing: repo.getEffectiveAiPricing() });
});

export const PATCH = handle(async (request) => {
  const body = await readBody(request);
  const current = repo.getSettings();
  const patch = buildSettingsPatch(current, body);
  if (Object.keys(patch).length === 0) return bad("没有可更新的设置字段");
  const saved = repo.saveSettings(patch);
  return ok({ ...publicSettings(saved), aiPricing: repo.getEffectiveAiPricing(saved) });
});
