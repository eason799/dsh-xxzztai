import { ApiError, handle, ok } from "@/lib/api-utils";
import { readBody } from "@/app/api/_lib/http";
import { applyChanges, getRun, undoChanges } from "@/lib/ai/agent/store";
import { z } from "zod";
export const runtime="nodejs";
export const POST=handle<{id:string}>(async(request,{params})=>{
  const body=await readBody(request);
  const run=getRun(params.id);
  if(typeof body.novelId!=="string"||run.novelId!==body.novelId)throw new ApiError("任务不属于该作品",404);
  if(body.op==="undo") return ok(undoChanges(params.id));
  const selection=z.array(z.object({id:z.string(),fields:z.array(z.string()).min(1).optional(),blocks:z.array(z.string()).optional()} )).min(1).max(100).safeParse(body.selections);
  if(!selection.success)throw new ApiError("改动选择无效",400);
  // 三色灯的「致命」是一票驳回，不是一个标签：标了 red 的改动在服务端也拒绝应用。
  // 只在 applyChanges 之前判——它会把通过的改动重置成 green，之后再查就查不到了。
  const red=selection.data.filter(choice=>run.changes.find(change=>change.id===choice.id)?.verdict==="red");
  if(red.length)throw new ApiError("复核结论为「致命」的改动不能应用：请按复核意见改掉，或把它标记为驳回",409);
  return ok(applyChanges(params.id,selection.data));
});
