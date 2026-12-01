import { handle, ok } from "@/lib/api-utils";
import { getRun, saveRun, withAgentLinkTitles } from "@/lib/ai/agent/store";
import { readBody, requireQueryParam } from "@/app/api/_lib/http";
import { ApiError } from "@/lib/api-utils";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const GET=handle<{id:string}>(async(request,{params})=>{
  const novelId=requireQueryParam(request,"novelId","作品");
  const value=getRun(params.id);
  if(value.novelId!==novelId)throw new ApiError("任务不属于该作品",404);
  return ok(withAgentLinkTitles(value));
});
export const PATCH=handle<{id:string}>(async(request,{params})=>{
  const body=await readBody(request),value=getRun(params.id);
  if(typeof body.novelId!=="string"||value.novelId!==body.novelId)throw new ApiError("任务不属于该作品",404);
  // 与其他可编辑实体一致：两个并发裁决不能 last-write-wins，后到的一方要收到 409。
  if(body.expectedUpdatedAt!==undefined&&body.expectedUpdatedAt!==value.updatedAt)throw new ApiError("任务已有新修改，请刷新后重试",409);
  if(value.status==="running") throw new ApiError("任务仍在运行",409);
  const change=value.changes.find(c=>c.id===body.changeId);
  if(!change||change.state!=="pending") throw new ApiError("待确认改动不存在",409);
  const note=typeof body.reason==="string"?body.reason.trim().slice(0,500):"";
  if(body.op==="verdict"){
    const verdict=String(body.verdict);
    if(!["green","yellow","red"].includes(verdict))throw new ApiError("复核结论不合法",400);
    change.verdict=verdict as "green"|"yellow"|"red";
    change.verdictNote=note;
    saveRun(value);return ok(value);
  }
  if(body.op!=="reject") throw new ApiError("不支持的操作",400);
  change.state="rejected";
  change.verdict="red";
  change.verdictNote=note;
  const previousRunId=value.requestContext?.previousRunId;
  const previous=previousRunId?getRun(previousRunId):undefined;
  const priorRejects=previous?.changes.filter(c=>c.state==="rejected"&&c.verdict==="red"&&
    (c.targetId===change.targetId||c.title===change.title)).length??0;
  change.rejectRound=priorRejects+1;
  if(change.rejectRound>=3){
    value.needsRecalibration=true;
    value.recap=true;
    value.summary="同一处改动已被连续打回三次，请先重新校准世界、剧情与人物设定，再生成新候选。";
  }
  saveRun(value);return ok(value);
});
