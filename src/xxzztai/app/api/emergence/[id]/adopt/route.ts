import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import { readBody } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 原子采纳一个候选：标 decision + 建正典事件 + 回写角色卡在同一个事务里完成。
 *
 * 此前前端要串三个请求，第 2/3 步失败就留下「候选已采纳、事件却不存在」的半截数据，
 * 而按钮因 decision 已设而隐藏，作者无法重试。这是本面板最重的写操作，必须是原子的。
 */
export const POST = handle<{ id: string }>(async (request, { params }) => {
  const body = await readBody(request);
  const candidateId = typeof body.candidateId === "string" ? body.candidateId : "";
  if (!candidateId) return bad("缺少候选 id");
  const expectedUpdatedAt = typeof body.expectedUpdatedAt === "string" ? body.expectedUpdatedAt : undefined;

  const result = repo.adoptEmergenceCandidate({ runId: params.id, candidateId, expectedUpdatedAt });
  switch (result.kind) {
    case "missing-run":
      return notFound("推演不存在");
    case "conflict":
      return bad("推演已有新修改，请刷新后重试", 409);
    case "missing-candidate":
      return bad("候选不存在");
    case "already-decided":
      return bad("这条候选已经裁决过了", 409);
    case "ok":
      return ok({
        run: result.run,
        event: result.event,
        applied: result.applied,
        skipped: result.skipped,
        digested: result.digested,
      });
  }
});
