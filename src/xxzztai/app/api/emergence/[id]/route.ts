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
  const seenIds = new Set<string>();
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const source = item as Record<string, unknown>;
    const title = typeof source.title === "string" ? source.title.trim() : "";
    const description = typeof source.description === "string" ? source.description.trim() : "";
    if (!title || !description) return null;
    const decision = source.decision;
    const salienceRaw = typeof source.salience === "number" ? source.salience : Number(source.salience);
    const salience = Number.isFinite(salienceRaw) ? Math.min(5, Math.max(1, Math.round(salienceRaw))) : 3;
    // id 必须与生成侧一致地唯一：面板用 item.id === candidate.id 判定裁决对象，
    // 重复 id 会让一次点击同时裁决多条。
    let id = typeof source.id === "string" && source.id ? source.id : `cand-${candidates.length + 1}`;
    if (seenIds.has(id)) id = `${id}-${candidates.length + 1}`;
    seenIds.add(id);
    candidates.push({
      id,
      // 长度上限与生成侧 normalizeEmergence 对齐：PATCH 是整份回写，
      // 不截断就等于给客户端留了个绕过模型侧消毒的口子。
      title: title.slice(0, 40),
      trigger: typeof source.trigger === "string" ? source.trigger.slice(0, 300) : "",
      description: description.slice(0, 600),
      causality: typeof source.causality === "string" ? source.causality.slice(0, 400) : "",
      worldDelta: typeof source.worldDelta === "string" ? source.worldDelta.slice(0, 400) : "",
      place: typeof source.place === "string" ? source.place.slice(0, 80) : "",
      storyTime: typeof source.storyTime === "string" ? source.storyTime.slice(0, 60) : "",
      // 与生成侧同一个 cleanList：条数上限 4，不额外截字长。
      // 裁决是把整份 candidates 回写，多截一刀会让作者下次打开时内容悄悄变短。
      consequences: cleanList(source.consequences, 4),
      actors: cleanList(source.actors, 6),
      outlook: normalizeOutlook(source.outlook),
      salience,
      // 回写清单里的角色名只在「回写到角色」时才核对，裁决这一步不删数据。
      effects: normalizeEffects(source.effects, undefined),
      decision: decision === "adopted" || decision === "rejected" ? decision : null,
    });
    // 与生成侧 normalizeEmergence 同一个上限：裁决回写不该凭空塞进任意多条候选，
    // 否则 GET /api/emergence 全量返回会把面板拖死。
    if (candidates.length >= 4) break;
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
    // 空串与 null 等价：放行会写进 '' 撞外键变成 500。
    const normalized = chapterId === "" ? null : (chapterId as string | null);
    if (!belongsToNovel(normalized, current.novelId)) return bad("章节不存在或不属于该作品");
    patch.chapterId = normalized;
  }
  if (Object.keys(patch).length === 0) return bad("没有可更新的字段");
  return ok(repo.updateEmergenceRun(params.id, patch));
});

export const DELETE = handle<{ id: string }>(async (_request, { params }) => {
  if (!findRun(params.id)) return notFound("推演不存在");
  repo.deleteEmergenceRun(params.id);
  return ok({ ok: true });
});
