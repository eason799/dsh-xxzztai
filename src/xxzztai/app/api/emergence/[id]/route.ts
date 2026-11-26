import { bad, handle, notFound, ok } from "@/lib/api-utils";
import * as repo from "@/lib/repo";
import type { EmergenceCandidate, EmergenceRun } from "@/lib/types";
import { cleanList, normalizeEffects, normalizeOutlook } from "@/lib/ai/emergence-extract";
import { EMERGENCE_RUN_STATUSES, pickEnum, readBody, type Json } from "@/app/api/_lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function belongsToNovel(chapterId: string | null | undefined, novelId: string): boolean {
  if (!chapterId) return true;
  const chapter = repo.getChapter(chapterId);
  return chapter !== undefined && chapter.novelId === novelId;
}

/**
 * 候选数组逐条校验：结构不符的字段丢弃，整条不是对象则拒绝。
 *
 * 客户端裁决时会把整份 candidates 发回来（不只是 decision），所以这里必须
 * 原样保留 actors / outlook / salience / effects —— 这些正是「涉及角色」
 * 「三档后果」「回写清单」的来源，丢掉它们等于把候选卡掏空。
 */
function sanitizeCandidates(value: unknown): EmergenceCandidate[] | null {
  if (!Array.isArray(value)) return null;
  const candidates: EmergenceCandidate[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const source = item as Record<string, unknown>;
    const title = typeof source.title === "string" ? source.title.trim() : "";
    const description = typeof source.description === "string" ? source.description.trim() : "";
    if (!title || !description) return null;
    const decision = source.decision;
    const salienceRaw = typeof source.salience === "number" ? source.salience : Number(source.salience);
    const salience = Number.isFinite(salienceRaw) ? Math.min(5, Math.max(1, Math.round(salienceRaw))) : 3;
    candidates.push({
      id: typeof source.id === "string" && source.id ? source.id : `cand-${candidates.length + 1}`,
      title,
      trigger: typeof source.trigger === "string" ? source.trigger : "",
      description,
      causality: typeof source.causality === "string" ? source.causality : "",
      worldDelta: typeof source.worldDelta === "string" ? source.worldDelta : "",
      consequences: Array.isArray(source.consequences)
        ? source.consequences.filter((line): line is string => typeof line === "string").slice(0, 6)
        : [],
      actors: cleanList(source.actors, 6),
      outlook: normalizeOutlook(source.outlook),
      salience,
      // 回写清单里的角色名只在「回写到角色」时才核对，裁决这一步不删数据。
      effects: normalizeEffects(source.effects, undefined),
      decision: decision === "adopted" || decision === "rejected" ? decision : null,
    });
  }
  return candidates;
}

function findRun(id: string): EmergenceRun | undefined {
  return repo.getEmergenceRun(id);
}

/** 裁决入口：整存整取 candidates（含每条的 decision）、可关闭/重开一轮推演 */
export const PATCH = handle<{ id: string }>(async (request, { params }) => {
  const current = findRun(params.id);
  if (!current) return notFound("推演不存在");
  const body: Json = await readBody(request);
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== current.updatedAt) {
    return bad("推演已有新修改，请刷新后重试", 409);
  }
  const patch: Partial<EmergenceRun> = {};
  const status = pickEnum(body, "status", EMERGENCE_RUN_STATUSES, "推演状态");
  if (status) patch.status = status;
  if (body.candidates !== undefined) {
    const candidates = sanitizeCandidates(body.candidates);
    if (!candidates) return bad("候选数据不合法：每条候选需要 title 与 description");
    patch.candidates = candidates;
  }
  if (body.chapterId !== undefined) {
    const chapterId = body.chapterId;
    if (chapterId !== null && typeof chapterId !== "string") return bad("chapterId 必须是字符串或 null");
    if (!belongsToNovel(chapterId as string | null, current.novelId)) return bad("章节不存在或不属于该作品");
    patch.chapterId = (chapterId ?? null) as string | null;
  }
  if (Object.keys(patch).length === 0) return bad("没有可更新的字段");
  return ok(repo.updateEmergenceRun(params.id, patch));
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  if (!findRun(params.id)) return notFound("推演不存在");
  repo.deleteEmergenceRun(params.id);
  return ok({ ok: true });
});
