import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { WorldAxiom } from "@/lib/types";
import { AXIOM_KINDS, AXIOM_PRECISIONS, pickEnum, pickFields, readBody, type FieldSpec } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AXIOM_FIELDS: FieldSpec = {
  kind: "str",
  precision: "str",
  title: "str",
  content: "str",
  orderIndex: "num",
};

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  const axiom = repo.getAxiom(params.id);
  if (!axiom) return notFound("公理不存在");
  return ok(axiom);
});

export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const current = repo.getAxiom(params.id);
  if (!current) return notFound("公理不存在");
  const body = await readBody(request);
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== current.updatedAt) {
    return bad("公理已有新修改，请重新打开并核对后保存", 409);
  }
  const patch = pickFields<WorldAxiom>(body, AXIOM_FIELDS);
  const kind = pickEnum(body, "kind", AXIOM_KINDS, "公理类别");
  if (kind) patch.kind = kind;
  const precision = pickEnum(body, "precision", AXIOM_PRECISIONS, "公理精度");
  if (precision) patch.precision = precision;
  if (typeof patch.title === "string") {
    patch.title = patch.title.trim();
    if (!patch.title) return bad("公理标题不能为空");
  }
  if (Object.keys(patch).length === 0) return bad("没有可更新的字段");
  return ok(repo.updateAxiom(params.id, patch));
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  if (!repo.getAxiom(params.id)) return notFound("公理不存在");
  repo.deleteAxiom(params.id);
  return ok({ ok: true });
});
