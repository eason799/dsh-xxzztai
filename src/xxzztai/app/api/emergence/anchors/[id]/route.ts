import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { EmergenceAnchor } from "@/lib/types";
import { pickFields, readBody, type FieldSpec } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ANCHOR_FIELDS: FieldSpec = {
  title: "str",
  constraint: "str",
  active: "bool",
  orderIndex: "num",
};

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const anchor = repo.getAnchor(params.id);
  if (!anchor) return notFound("锚点不存在");
  return ok(anchor);
});

export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const current = repo.getAnchor(params.id);
  if (!current) return notFound("锚点不存在");
  const body = await readBody(request);
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== current.updatedAt) {
    return bad("锚点已有新修改，请重新打开并核对后保存", 409);
  }
  const patch = pickFields<EmergenceAnchor>(body, ANCHOR_FIELDS);
  if (typeof patch.title === "string") {
    patch.title = patch.title.trim();
    if (!patch.title) return bad("锚点标题不能为空");
    if (patch.title.length > 80) return bad("锚点标题最多 80 个字");
  }
  if (typeof patch.constraint === "string" && patch.constraint.length > 400) {
    return bad("锚点约束最多 400 个字");
  }
  if (Object.keys(patch).length === 0) return bad("没有可更新的字段");
  return ok(repo.updateAnchor(params.id, patch));
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  if (!repo.getAnchor(params.id)) return notFound("锚点不存在");
  repo.deleteAnchor(params.id);
  return ok({ ok: true });
});
