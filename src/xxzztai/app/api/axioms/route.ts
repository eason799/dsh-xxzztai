import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { WorldAxiom } from "@/lib/types";
import {
  AXIOM_KINDS,
  AXIOM_PRECISIONS,
  pickEnum,
  pickFields,
  readBody,
  requireQueryParam,
  requireString,
  type FieldSpec,
} from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AXIOM_FIELDS: FieldSpec = {
  kind: "str",
  precision: "str",
  title: "str",
  content: "str",
  orderIndex: "num",
};

export const GET = handle(async (request) => {
  const novelId = requireQueryParam(request, "novelId", "novelId");
  // 列表端点对父资源缺失保持宽松：级联删除后的陈旧请求返回空列表而不是 404
  if (!repo.getNovel(novelId)) return ok({ items: [] });
  return ok({ items: repo.listAxioms(novelId) });
});

export const POST = handle(async (request) => {
  const body = await readBody(request);
  const novelId = requireString(body, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");
  const title = requireString(body, "title", "公理标题");
  const input = pickFields<WorldAxiom>(body, AXIOM_FIELDS);
  const kind = pickEnum(body, "kind", AXIOM_KINDS, "公理类别");
  if (kind) input.kind = kind;
  const precision = pickEnum(body, "precision", AXIOM_PRECISIONS, "公理精度");
  if (precision) input.precision = precision;
  return ok(repo.createAxiom(novelId, { ...input, title }), { status: 201 });
});

/** 整表重排：按传入的 id 顺序重置 order_index（只处理本作品内的 id）。 */
export const PUT = handle(async (request) => {
  const body = await readBody(request);
  const novelId = requireString(body, "novelId", "novelId");
  if (!repo.getNovel(novelId)) return notFound("作品不存在");
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) return bad("ids 必须是字符串数组");
  repo.reorderAxioms(novelId, ids as string[]);
  return ok({ items: repo.listAxioms(novelId) });
});
