import {handle,ok,ApiError} from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import {fetchOfficialPricing} from "@/lib/ai/official-pricing";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const GET=handle(async()=>{
  const target=repo.getSettings().models.chat;
  const provider=target.providerId?repo.getProvider(target.providerId):null;
  if(!provider||!target.model)throw new ApiError("请先选择默认模型",400);
  try{return ok(await fetchOfficialPricing(provider,target.model));}
  catch(error){
    // 这条路由的异常都是官方价目/解析给出的中文提示，可以原样展示；
    // 但意外异常（英文 fetch/SQL 原文）只进日志，界面统一回中文兜底。
    console.error("[xxzztai] official pricing failed:", error);
    const message = error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
      ? error.message
      : "官方单价获取失败，已有单价保持不变";
    throw new ApiError(message, 502);
  }
});
