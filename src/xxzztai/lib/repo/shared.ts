/**
 * 小说写作台 Xxzztai — 服务端数据访问层（基于 node:sqlite，同步 API）
 * 所有 Route Handler 通过本文件读写数据库；客户端不要 import 本文件。
 */
import {
  all,
  boolOf,
  get,
  nowIso,
  numOrNull,
  parseJson,
  run,
  toJson,
  tx,
  type Row,
} from "@/lib/db";
import { chatTitleFromMessage, isDefaultChatTitle } from "@/lib/chat-title";
import { builtinAiPricing } from "@/lib/ai/deepseek-pricing";
import { unifyModelSettings } from "@/lib/model-settings";
import { normalizeProviderKind } from "@/lib/ai/provider-kind";
import { countChars } from "@/lib/ui/cn";
import { DEFAULT_APP_SETTINGS, MAX_CONTEXT_BUDGET, MAX_OUTPUT_TOKENS } from "@/lib/types";
import type {
  AiFeature,
  AiLog,
  AiStageSpend,
  AiStage,
  AiLogStatus,
  AiUsage,
  AppSettings,
  ArchiveStatus,
  AxiomKind,
  Chapter,
  ChapterBlueprint,
  ChapterStatus,
  Character,
  CharacterRelation,
  CharacterRole,
  ChatMessage,
  ChatSession,
  CognitionEntry,
  DashboardStats,
  EmergenceCandidate,
  EmergenceAnchor,
  EmergenceEffect,
  EmergenceEvent,
  EmergenceEventSource,
  EmergenceMode,
  EmergenceProposal,
  EmergenceRun,
  EmergenceRunStatus,
  Foreshadow,
  ForeshadowPriority,
  ForeshadowStatus,
  Location,
  LocationKind,
  ID,
  Illustration,
  ScenePlan,
  MemoryEntry,
  MemoryStatus,
  ModelOption,
  Novel,
  NovelOutline,
  NovelStatus,
  ProviderConfig,
  ProviderKind,
  PromptPreset,
  RelationshipDebt,
  SearchResult,
  SnapshotEntity,
  SnapshotEvent,
  StoryArchive,
  StoryTimeline,
  TimelineChapterEntry,
  TimelineFacts,
  Volume,
  VolumeOutline,
  WorldAxiom,
  WorldCategory,
  WorldImportance,
  WorldSetting,
  WorldSnapshot,
} from "@/lib/types";
import { normalizeSpeechProfile } from "@/lib/types";
import { resolveStage, stageOfFeature } from "@/lib/ai/stage";
import { uid } from "@/lib/ui/cn";


/**
 * 小说写作台数据层 —— 通用小工具（行取值、补丁写入）。
 * 由 repo.ts 拆分而来：这些工具只在 lib/repo/ 内部使用，不对外导出。
 */

/* ============================== 小工具 ============================== */

export const s = (v: unknown, d = ""): string => (typeof v === "string" ? v : v == null ? d : String(v));
export const n = (v: unknown, d = 0): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : d;
};
export const b = (v: unknown): boolean => boolOf(v);

export function norm(v: unknown): unknown {
  if (v === undefined) return undefined;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v !== null && typeof v === "object") return toJson(v);
  return v;
}

/** 按列映射打补丁；undefined 字段跳过，自动刷新 updated_at */
export function patch<T extends Row>(
  table: string,
  id: string,
  cols: Record<string, string>,
  data: Record<string, unknown>,
  jsonKeys: string[] = [],
  hasUpdatedAt = true,
  updatedAt?: string,
): void {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, col] of Object.entries(cols)) {
    let value = data[key];
    if (value === undefined) continue;
    if (jsonKeys.includes(key) && value !== null && typeof value !== "string") value = toJson(value);
    sets.push(`"${col}" = ?`);
    params.push(norm(value));
  }
  if (sets.length === 0) return;
  if (hasUpdatedAt) sets.push(`"updated_at" = ?`);
  if (hasUpdatedAt) params.push(updatedAt ?? nowIso());
  run(`UPDATE ${table} SET ${sets.join(", ")} WHERE id = ?`, [...params, id]);
}

