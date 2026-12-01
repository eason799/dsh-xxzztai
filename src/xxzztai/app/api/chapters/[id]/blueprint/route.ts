import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { ChapterBlueprint } from "@/lib/types";
import { pickFields, readBody, type FieldSpec } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BLUEPRINT_FIELDS: FieldSpec = {
  goal: "str",
  pov: "str",
  conflict: "str",
  emotionalArc: "str",
  scenes: "json",
  plotPoints: "str[]",
  hooks: "json",
  suspense: "str",
  twist: "str",
  targetWords: "num",
  notes: "str",
};

export const GET = handle<{ id: string }>(async (_request, { params }) => {
  if (!repo.getChapter(params.id)) return notFound("章节不存在");
  return ok(repo.getBlueprint(params.id, false));
});

export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  if (!repo.getChapter(params.id)) return notFound("章节不存在");
  const body = await readBody(request);
  const patch = pickFields<ChapterBlueprint>(body, BLUEPRINT_FIELDS);
  if (patch.scenes !== undefined && !Array.isArray(patch.scenes)) return bad("scenes 必须是数组");
  // 钩子从 string[] 升级成 { kind, text }[]：旧客户端仍可直接传字符串，读侧统一归一化成「未分类」。
  if (patch.hooks !== undefined) {
    if (!Array.isArray(patch.hooks)) return bad("hooks 必须是数组");
    for (const item of patch.hooks) {
      if (typeof item === "string") continue;
      if (!item || typeof item !== "object" || typeof (item as { text?: unknown }).text !== "string") {
        return bad("钩子必须是字符串或 { kind, text } 对象");
      }
    }
  }
  for (const key of ["suspense", "twist"] as const) {
    const value = patch[key];
    if (value !== undefined && value !== "low" && value !== "medium" && value !== "high") {
      return bad(`${key === "suspense" ? "悬念强度" : "转折强度"}只能是 low、medium、high`);
    }
  }
  return ok(repo.saveBlueprint(params.id, patch));
});
