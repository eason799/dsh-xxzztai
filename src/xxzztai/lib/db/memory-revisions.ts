import { createHash } from "node:crypto"
import { ApiError } from "@/lib/api-utils"
import * as repo from "@/lib/repo"
import type { Fields } from "@/lib/ai/agent/types"
import { uid } from "@/lib/ui/cn"
import { all, get, nowIso, run, tx } from "./index"

export type MemoryRevisionSummary = {
  id: string
  novelId: string
  runId: string | null
  revision: number
  operation: "apply" | "undo"
  summary: string
  hash: string
  createdAt: string
}

export type MemoryArtifact = {
  id: string
  kind: string
  payload: Fields
}

export type MemoryRevisionDetail = MemoryRevisionSummary & {
  before: Fields
  after: Fields
  receipt: Fields
  reason: string
  artifacts: MemoryArtifact[]
}

export type MemoryRevisionStatus = {
  revision: number
  revisionDrift: boolean
  updatedAt: string | null
}

export type AuditedChange = {
  changeId: string
  kind: string
  targetId: string | null
  before: Fields | null
  after: Fields | null
  reason: string
}

const summaryColumns = `id, novel_id AS novelId, run_id AS runId, revision, operation, summary, receipt, created_at AS createdAt`

function canonical(value: unknown) {
  return JSON.stringify(value ?? null)
}

function hashOf(value: unknown) {
  return `sha256:${createHash("sha256").update(canonical(value)).digest("hex")}`
}

function requireNovel(novelId: string) {
  if (!repo.getNovel(novelId)) throw new ApiError("作品不存在", 404)
}

function decode(row: Record<string, unknown>): MemoryRevisionSummary {
  const receipt = JSON.parse(String(row.receipt ?? "{}")) as Fields
  return {
    id: String(row.id),
    novelId: String(row.novelId),
    runId: row.runId ? String(row.runId) : null,
    revision: Number(row.revision),
    operation: row.operation === "undo" ? "undo" : "apply",
    summary: String(row.summary ?? ""),
    hash: String(receipt.hash ?? ""),
    createdAt: String(row.createdAt),
  }
}

/** One revision per accepted or undone batch; every change gets a verifiable artifact. */
export function recordMemoryRevision(input: {
  novelId: string
  runId?: string
  operation: "apply" | "undo"
  changes: AuditedChange[]
}): MemoryRevisionSummary | null {
  if (!input.changes.length) return null
  requireNovel(input.novelId)
  return tx(() => {
    const row = get<{ revision: number }>(
      "SELECT COALESCE(MAX(revision), 0) AS revision FROM memory_revisions WHERE novel_id = ?",
      [input.novelId],
    )
    const revision = Number(row?.revision ?? 0) + 1
    const id = uid("revision")
    const createdAt = nowIso()
    const payloads = input.changes.map(change => ({
      changeId: change.changeId,
      kind: change.kind,
      targetId: change.targetId,
      before: change.before,
      after: change.after,
      reason: change.reason,
    }))
    const receipt = {
      kind: input.operation,
      revision,
      changeIds: input.changes.map(change => change.changeId),
      hash: hashOf(payloads),
      at: createdAt,
    }
    run(
      `INSERT INTO memory_revisions
        (id, novel_id, run_id, revision, operation, entity_kind, target_id, summary, before, after, receipt, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, input.novelId, input.runId ?? null, revision, input.operation, "batch", null,
        `${input.changes.length} 项改动`, canonical(payloads), canonical(payloads), JSON.stringify(receipt),
        input.changes.map(change => change.reason).filter(Boolean).join(" | ").slice(0, 2000), createdAt],
    )
    for (const payload of payloads) {
      const artifactId = `${id}:${payload.changeId}`
      run(
        `INSERT INTO memory_artifacts (id, novel_id, revision_id, kind, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [artifactId, input.novelId, id, "change", JSON.stringify({ ...payload, hash: hashOf(payload) }), createdAt],
      )
    }
    return decode({ id, novelId: input.novelId, runId: input.runId ?? null, revision, operation: input.operation,
      summary: `${input.changes.length} 项改动`, receipt: JSON.stringify(receipt), createdAt })
  })
}

export function getRevisionStatus(novelId: string): MemoryRevisionStatus {
  requireNovel(novelId)
  const row = get<{ revision: number; count: number; updatedAt: string | null }>(
    `SELECT COALESCE(MAX(revision), 0) AS revision, COUNT(*) AS count, MAX(created_at) AS updatedAt
     FROM memory_revisions WHERE novel_id = ?`,
    [novelId],
  )
  const revision = Number(row?.revision ?? 0)
  const count = Number(row?.count ?? 0)
  return { revision, revisionDrift: count > revision, updatedAt: row?.updatedAt ?? null }
}

export function listRevisions(novelId: string): MemoryRevisionSummary[] {
  requireNovel(novelId)
  return all<Record<string, unknown>>(
    `SELECT ${summaryColumns} FROM memory_revisions WHERE novel_id = ? ORDER BY revision DESC LIMIT 100`,
    [novelId],
  ).map(decode)
}

export function getRevision(novelId: string, revisionId: string): MemoryRevisionDetail {
  requireNovel(novelId)
  const row = get<Record<string, unknown>>(
    `SELECT ${summaryColumns}, before, after, receipt, reason FROM memory_revisions WHERE novel_id = ? AND id = ?`,
    [novelId, revisionId],
  )
  if (!row) throw new ApiError("修订记录不存在", 404)
  const artifacts = all<{ id: string; kind: string; payload: string }>(
    "SELECT id, kind, payload FROM memory_artifacts WHERE revision_id = ? ORDER BY id",
    [revisionId],
  ).map(artifact => ({ id: artifact.id, kind: artifact.kind, payload: JSON.parse(artifact.payload) as Fields }))
  return {
    ...decode(row),
    before: JSON.parse(String(row.before ?? "{}")) as Fields,
    after: JSON.parse(String(row.after ?? "{}")) as Fields,
    receipt: JSON.parse(String(row.receipt ?? "{}")) as Fields,
    reason: String(row.reason ?? ""),
    artifacts,
  }
}

export function getArtifact(novelId: string, artifactId: string, verify = false) {
  requireNovel(novelId)
  const row = get<{ id: string; kind: string; payload: string; created_at: string }>(
    "SELECT id, kind, payload, created_at FROM memory_artifacts WHERE novel_id = ? AND id = ?",
    [novelId, artifactId],
  )
  if (!row) return { found: false as const }
  const payload = JSON.parse(row.payload) as Fields
  const { hash, ...body } = payload
  return {
    found: true as const,
    artifact: { id: row.id, kind: row.kind, ...body, createdAt: row.created_at },
    verification: verify ? (hashOf(body) === hash ? "verified" : "stale") : undefined,
  }
}
