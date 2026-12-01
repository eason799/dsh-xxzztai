/**
 * 小说写作台数据层 —— 角色、世界观设定、伏笔、章节插图（独立图层）。
 * 由 repo.ts 拆分而来：这些工具只在 lib/repo/ 内部使用，对外经 lib/repo 的 barrel 导出。
 */
import { uid } from "@/lib/ui/cn"
import { normalizeSpeechProfile } from "@/lib/types"
import { s, b, patch, n } from "./shared"
import { Row, parseJson, numOrNull, all, get, nowIso, run, toJson, tx } from "@/lib/db"
import type { ID, CharacterRole, CharacterStatus, CharacterRelation, CognitionEntry, MemoryEntry, RelationshipDebt, Character, WorldCategory, WorldImportance, WorldSetting, ForeshadowStatus, ForeshadowPriority, Foreshadow, Illustration } from "@/lib/types"

/* ============================== 角色 ============================== */

/** Restoring an undone deletion keeps the original ID and timestamps so references and version checks still match. */
export interface KeptIdentity { id: ID; createdAt: string; updatedAt: string }

const CHAR_COLS: Record<string, string> = {
  name: "name", aliases: "aliases", role: "role", gender: "gender", age: "age", identity: "identity",
  appearance: "appearance", personality: "personality", redLines: "red_lines", goals: "goals", secrets: "secrets", arc: "arc",
  speechStyle: "speech_style", speechProfile: "speech_profile", relations: "relations", currentState: "current_state",
  selfNarrative: "self_narrative", fear: "fear", obsession: "obsession", bias: "bias",
  hiddenDesire: "hidden_desire", cognition: "cognition", memories: "memories", debts: "debts",
  emotion: "emotion", emotionWeight: "emotion_weight",
  status: "status", location: "location",
  aiVisible: "ai_visible", revealAtChapter: "reveal_at_chapter", tags: "tags", pinned: "pinned",
};

function characterFromRow(r: Row): Character {
  const status = s(r.status, "active");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    name: s(r.name),
    aliases: parseJson<string[]>(r.aliases, []),
    role: s(r.role, "supporting") as CharacterRole,
    gender: s(r.gender),
    age: s(r.age),
    identity: s(r.identity),
    appearance: s(r.appearance),
    personality: s(r.personality),
    redLines: parseJson<string[]>(r.red_lines, []),
    goals: s(r.goals),
    secrets: s(r.secrets),
    arc: s(r.arc),
    speechStyle: s(r.speech_style),
    speechProfile: normalizeSpeechProfile(parseJson<unknown>(r.speech_profile, {})),
    selfNarrative: s(r.self_narrative),
    fear: s(r.fear),
    obsession: s(r.obsession),
    bias: s(r.bias),
    hiddenDesire: s(r.hidden_desire),
    cognition: parseJson<CognitionEntry[]>(r.cognition, []),
    memories: parseJson<MemoryEntry[]>(r.memories, []),
    debts: parseJson<RelationshipDebt[]>(r.debts, []),
    emotion: s(r.emotion),
    emotionWeight: Number(r.emotion_weight) || 0,
    relations: parseJson<CharacterRelation[]>(r.relations, []),
    currentState: s(r.current_state),
    status: (status === "dead" || status === "missing" ? status : "active") as CharacterStatus,
    location: s(r.location),
    aiVisible: b(r.ai_visible),
    revealAtChapter: numOrNull(r.reveal_at_chapter),
    tags: parseJson<string[]>(r.tags, []),
    pinned: b(r.pinned),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listCharacters(novelId: ID): Character[] {
  return all<Row>("SELECT * FROM characters WHERE novel_id = ? ORDER BY pinned DESC, created_at", [novelId]).map(characterFromRow);
}

export function getCharacter(id: ID): Character | undefined {
  const row = get<Row>("SELECT * FROM characters WHERE id = ?", [id]);
  return row ? characterFromRow(row) : undefined;
}

export function createCharacter(novelId: ID, input: Partial<Character> & { name: string }, keep?: KeptIdentity): Character {
  const now = nowIso();
  const id = keep?.id ?? uid("char");
  const base: Character = {
    id, novelId, name: input.name, aliases: [], role: "supporting", gender: "", age: "",
    identity: "", appearance: "", personality: "", goals: "", secrets: "", arc: "", speechStyle: "",
    speechProfile: { catchphrases: [], forbidden: [] },
    selfNarrative: "", fear: "", obsession: "", bias: "", hiddenDesire: "", cognition: [], memories: [], debts: [],
    redLines: [],
    emotion: "", emotionWeight: 0,
    relations: [], currentState: "", status: "active", location: "", aiVisible: true, revealAtChapter: null, tags: [], pinned: false,
    createdAt: now, updatedAt: now,
  };
  const c: Character = { ...base, ...input, id, novelId, speechProfile: normalizeSpeechProfile(input.speechProfile) };
  run(
    `INSERT INTO characters (id,novel_id,name,aliases,role,gender,age,identity,appearance,personality,red_lines,goals,secrets,arc,speech_style,speech_profile,self_narrative,fear,obsession,bias,hidden_desire,cognition,memories,debts,emotion,emotion_weight,relations,current_state,status,location,ai_visible,reveal_at_chapter,tags,pinned,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [c.id, c.novelId, c.name, toJson(c.aliases), c.role, c.gender, c.age, c.identity, c.appearance, c.personality, toJson(c.redLines), c.goals, c.secrets, c.arc, c.speechStyle, toJson(c.speechProfile), c.selfNarrative, c.fear, c.obsession, c.bias, c.hiddenDesire, toJson(c.cognition), toJson(c.memories), toJson(c.debts), c.emotion, c.emotionWeight, toJson(c.relations), c.currentState, c.status, c.location, c.aiVisible ? 1 : 0, c.revealAtChapter, toJson(c.tags), c.pinned ? 1 : 0, keep?.createdAt ?? now, keep?.updatedAt ?? now],
  );
  return keep ? { ...c, createdAt: keep.createdAt, updatedAt: keep.updatedAt } : c;
}

export function updateCharacter(id: ID, data: Partial<Character>): Character {
  patch("characters", id, CHAR_COLS, data as Record<string, unknown>, ["aliases", "relations", "tags", "cognition", "memories", "debts", "speechProfile", "redLines"]);
  const next = getCharacter(id);
  if (!next) throw new Error(`character not found: ${id}`);
  return next;
}

export function deleteCharacter(id: ID): void {
  run("DELETE FROM characters WHERE id = ?", [id]);
}

export function reorderCharacters(ids: ID[]): void {
  tx(() => ids.forEach((id, i) => run("UPDATE characters SET pinned = ? WHERE id = ?", [i === 0 ? 1 : 0, id])));
}

/* ============================== 世界观设定 ============================== */

const WORLD_COLS: Record<string, string> = {
  parentId: "parent_id", title: "title", category: "category", importance: "importance", summary: "summary", content: "content",
  tags: "tags", aiVisible: "ai_visible", revealAtChapter: "reveal_at_chapter", orderIndex: "order_index", pinned: "pinned",
};

function worldFromRow(r: Row): WorldSetting {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    parentId: r.parent_id ? s(r.parent_id) : null,
    title: s(r.title),
    category: s(r.category, "custom") as WorldCategory,
    importance: (["high", "medium", "low"].includes(s(r.importance)) ? s(r.importance) : "medium") as WorldImportance,
    summary: s(r.summary),
    content: s(r.content),
    tags: parseJson<string[]>(r.tags, []),
    aiVisible: b(r.ai_visible),
    revealAtChapter: numOrNull(r.reveal_at_chapter),
    orderIndex: n(r.order_index),
    pinned: b(r.pinned),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listWorld(novelId: ID): WorldSetting[] {
  return all<Row>("SELECT * FROM world_settings WHERE novel_id = ? ORDER BY order_index, created_at", [novelId]).map(worldFromRow);
}

export function getWorld(id: ID): WorldSetting | undefined {
  const row = get<Row>("SELECT * FROM world_settings WHERE id = ?", [id]);
  return row ? worldFromRow(row) : undefined;
}

export function createWorld(novelId: ID, input: Partial<WorldSetting> & { title: string }, keep?: KeptIdentity): WorldSetting {
  const now = nowIso();
  const count = n(get<{ c: number }>("SELECT COUNT(*) AS c FROM world_settings WHERE novel_id = ?", [novelId])?.c);
  const id = keep?.id ?? uid("world");
  const base: WorldSetting = {
    id, novelId, parentId: null, title: input.title, category: "custom", importance: "medium", summary: "",
    content: "", tags: [], aiVisible: true, revealAtChapter: null, orderIndex: count, pinned: false,
    createdAt: now, updatedAt: now,
  };
  const w: WorldSetting = { ...base, ...input, id, novelId, orderIndex: input.orderIndex ?? count };
  run(
    `INSERT INTO world_settings (id,novel_id,parent_id,title,category,importance,summary,content,tags,ai_visible,reveal_at_chapter,order_index,pinned,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [w.id, w.novelId, w.parentId, w.title, w.category, w.importance, w.summary, w.content, toJson(w.tags), w.aiVisible ? 1 : 0, w.revealAtChapter, w.orderIndex, w.pinned ? 1 : 0, keep?.createdAt ?? now, keep?.updatedAt ?? now],
  );
  return keep ? { ...w, createdAt: keep.createdAt, updatedAt: keep.updatedAt } : w;
}

export function updateWorld(id: ID, data: Partial<WorldSetting>): WorldSetting {
  patch("world_settings", id, WORLD_COLS, data as Record<string, unknown>, ["tags"]);
  const next = getWorld(id);
  if (!next) throw new Error(`world setting not found: ${id}`);
  return next;
}

export function deleteWorld(id: ID): void {
  run("DELETE FROM world_settings WHERE id = ?", [id]);
}

/* ============================== 伏笔 ============================== */

const FORE_COLS: Record<string, string> = {
  title: "title", description: "description", plantedChapterId: "planted_chapter_id",
  payoffChapterId: "payoff_chapter_id", status: "status", priority: "priority",
  expectedPayoff: "expected_payoff", plantedBeat: "planted_beat", payoffBeat: "payoff_beat", notes: "notes",
};

function foreshadowFromRow(r: Row): Foreshadow {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    title: s(r.title),
    description: s(r.description),
    plantedChapterId: r.planted_chapter_id ? s(r.planted_chapter_id) : null,
    payoffChapterId: r.payoff_chapter_id ? s(r.payoff_chapter_id) : null,
    status: s(r.status, "planted") as ForeshadowStatus,
    priority: s(r.priority, "normal") as ForeshadowPriority,
    expectedPayoff: s(r.expected_payoff),
    plantedBeat: s(r.planted_beat),
    payoffBeat: s(r.payoff_beat),
    notes: s(r.notes),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listForeshadows(novelId: ID): Foreshadow[] {
  return all<Row>("SELECT * FROM foreshadows WHERE novel_id = ? ORDER BY created_at", [novelId]).map(foreshadowFromRow);
}

export function createForeshadow(novelId: ID, input: Partial<Foreshadow> & { title: string }, keep?: KeptIdentity): Foreshadow {
  const now = nowIso();
  const id = keep?.id ?? uid("fore");
  const base: Foreshadow = {
    id, novelId, title: input.title, description: "", plantedChapterId: null,
    payoffChapterId: null, status: "planted", priority: "normal", expectedPayoff: "", notes: "",
    plantedBeat: "", payoffBeat: "", createdAt: now, updatedAt: now,
  };
  const f: Foreshadow = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO foreshadows (id,novel_id,title,description,planted_chapter_id,payoff_chapter_id,status,priority,expected_payoff,planted_beat,payoff_beat,notes,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [f.id, f.novelId, f.title, f.description, f.plantedChapterId, f.payoffChapterId, f.status, f.priority, f.expectedPayoff, f.plantedBeat, f.payoffBeat, f.notes, keep?.createdAt ?? now, keep?.updatedAt ?? now],
  );
  return keep ? { ...f, createdAt: keep.createdAt, updatedAt: keep.updatedAt } : f;
}

export function updateForeshadow(id: ID, data: Partial<Foreshadow>): Foreshadow {
  patch("foreshadows", id, FORE_COLS, data as Record<string, unknown>);
  const row = get<Row>("SELECT * FROM foreshadows WHERE id = ?", [id]);
  if (!row) throw new Error(`foreshadow not found: ${id}`);
  return foreshadowFromRow(row);
}

export function deleteForeshadow(id: ID): void {
  run("DELETE FROM foreshadows WHERE id = ?", [id]);
}

/* ============================== 章节插图（独立图层） ============================== */

function illustrationFromRow(r: Row): Illustration {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    kind: "scene",
    prompt: s(r.prompt),
    negativePrompt: s(r.negative_prompt),
    model: s(r.model),
    baseUrl: s(r.base_url),
    width: n(r.width, 1024),
    height: n(r.height, 1024),
    fileName: s(r.file_name),
    status: s(r.status, "ready") === "failed" ? "failed" : "ready",
    error: s(r.error),
    sourceText: s(r.source_text),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listIllustrations(novelId: ID, chapterId?: ID | null): Illustration[] {
  const rows = chapterId
    ? all<Row>(
        "SELECT * FROM illustrations WHERE novel_id = ? AND chapter_id = ? ORDER BY created_at DESC",
        [novelId, chapterId],
      )
    : all<Row>("SELECT * FROM illustrations WHERE novel_id = ? ORDER BY created_at DESC", [novelId]);
  return rows.map(illustrationFromRow);
}

export function getIllustration(id: ID): Illustration | undefined {
  const row = get<Row>("SELECT * FROM illustrations WHERE id = ?", [id]);
  return row ? illustrationFromRow(row) : undefined;
}

export function createIllustration(input: {
  id?: ID;
  novelId: ID;
  chapterId: ID | null;
  prompt: string;
  negativePrompt?: string;
  model: string;
  baseUrl: string;
  width: number;
  height: number;
  fileName: string;
  sourceText: string;
}): Illustration {
  const now = nowIso();
  const id = input.id ?? uid("ill");
  run(
    `INSERT INTO illustrations (id,novel_id,chapter_id,kind,prompt,negative_prompt,model,base_url,width,height,file_name,status,error,source_text,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      id,
      input.novelId,
      input.chapterId,
      "scene",
      input.prompt,
      input.negativePrompt ?? "",
      input.model,
      input.baseUrl,
      input.width,
      input.height,
      input.fileName,
      "ready",
      "",
      input.sourceText,
      now,
      now,
    ],
  );
  return getIllustration(id)!;
}

export function deleteIllustration(id: ID): void {
  run("DELETE FROM illustrations WHERE id = ?", [id]);
}

