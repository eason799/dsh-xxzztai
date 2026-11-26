import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { EmergenceAnchor } from "@/lib/types";
import {
  pickFields,
  readBody,
  requireQueryParam,
  requireString,
  type FieldSpec,
} from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ANCHOR_FIELDS: FieldSpec = {
  constraint: "str",
  active: "bool",
  orderIndex: "num",
};

export const GET = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return ok({ items: [] });
  return ok({ items: repo.listAnchors(novelId) });
});

export const POST = handle(async (request) => {
  const body = await readBody(request);
  const novelId = requireString(body, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");
  const title = requireString(body, "title", "锚点标题");
  if (title.length > 80) return bad("锚点标题最多 80 个字");
  const input = pickFields<EmergenceAnchor>(body, ANCHOR_FIELDS);
  if (typeof input.constraint === "string" && input.constraint.length > 400) {
    return bad("锚点约束最多 400 个字");
  }
  return ok(repo.createAnchor(novelId, { ...input, title, constraint: input.constraint ?? "" }), { status: 201 });
});
