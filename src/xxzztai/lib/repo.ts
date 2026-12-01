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
} from "./db";
import { chatTitleFromMessage, isDefaultChatTitle } from "./chat-title";
import { builtinAiPricing } from "./ai/deepseek-pricing";
import { unifyModelSettings } from "./model-settings";
import { normalizeProviderKind } from "./ai/provider-kind";
import { countWords } from "./ui/cn";
import { DEFAULT_APP_SETTINGS, MAX_CONTEXT_BUDGET, MAX_OUTPUT_TOKENS } from "./types";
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
} from "./types";
import { normalizeSpeechProfile } from "./types";
import { resolveStage, stageOfFeature } from "./ai/stage";
import { uid } from "./ui/cn";

/* ============================== 小工具 ============================== */

const s = (v: unknown, d = ""): string => (typeof v === "string" ? v : v == null ? d : String(v));
const n = (v: unknown, d = 0): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : d;
};
const b = (v: unknown): boolean => boolOf(v);

function norm(v: unknown): unknown {
  if (v === undefined) return undefined;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v !== null && typeof v === "object") return toJson(v);
  return v;
}

/** 按列映射打补丁；undefined 字段跳过，自动刷新 updated_at */
function patch<T extends Row>(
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

/* ============================== 作品 ============================== */

const NOVEL_COLS: Record<string, string> = {
  title: "title",
  subtitle: "subtitle",
  author: "author",
  genre: "genre",
  tags: "tags",
  synopsis: "synopsis",
  coverKey: "cover_key",
  status: "status",
  wordGoal: "word_goal",
  targetChapters: "target_chapters",
  styleGuide: "style_guide",
  illustrationStyle: "illustration_style",
  pov: "pov",
  forbiddenWords: "forbidden_words",
};

function novelFromRow(r: Row): Novel {
  return {
    id: s(r.id),
    title: s(r.title),
    subtitle: s(r.subtitle),
    author: s(r.author),
    genre: s(r.genre, "玄幻"),
    tags: parseJson<string[]>(r.tags, []),
    synopsis: s(r.synopsis),
    coverKey: s(r.cover_key, "ink"),
    status: s(r.status, "draft") as NovelStatus,
    wordGoal: n(r.word_goal, 1000000),
    targetChapters: n(r.target_chapters, 300),
    styleGuide: s(r.style_guide),
    illustrationStyle: s(r.illustration_style),
    pov: s(r.pov),
    forbiddenWords: parseJson<string[]>(r.forbidden_words, []),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
    lastOpenedAt: r.last_opened_at ? s(r.last_opened_at) : null,
  };
}

export type CreateNovelInput = { title: string } & Partial<Omit<Novel, "id" | "createdAt" | "updatedAt" | "lastOpenedAt">>;

export function listNovels(): Novel[] {
  return all<Row>("SELECT * FROM novels ORDER BY COALESCE(last_opened_at, updated_at) DESC").map(novelFromRow);
}

export function getNovel(id: ID): Novel | undefined {
  const row = get<Row>("SELECT * FROM novels WHERE id = ?", [id]);
  return row ? novelFromRow(row) : undefined;
}

export function createNovel(input: CreateNovelInput): Novel {
  const now = nowIso();
  const id = uid("nov");
  const data: Novel = {
    id,
    title: input.title || "未命名作品",
    subtitle: input.subtitle ?? "",
    author: input.author ?? "",
    genre: input.genre ?? "玄幻",
    tags: input.tags ?? [],
    synopsis: input.synopsis ?? "",
    coverKey: input.coverKey ?? "ink",
    status: input.status ?? "draft",
    wordGoal: input.wordGoal ?? 1000000,
    targetChapters: input.targetChapters ?? 300,
    styleGuide: input.styleGuide ?? "",
    illustrationStyle: input.illustrationStyle ?? "",
    pov: input.pov ?? "第三人称",
    forbiddenWords: input.forbiddenWords ?? [],
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
  };
  run(
    `INSERT INTO novels (id,title,subtitle,author,genre,tags,synopsis,cover_key,status,word_goal,target_chapters,style_guide,illustration_style,pov,forbidden_words,created_at,updated_at,last_opened_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [data.id, data.title, data.subtitle, data.author, data.genre, toJson(data.tags), data.synopsis, data.coverKey, data.status, data.wordGoal, data.targetChapters, data.styleGuide, data.illustrationStyle, data.pov, toJson(data.forbiddenWords), now, now, now],
  );
  return data;
}

export function updateNovel(id: ID, data: Partial<Novel>): Novel {
  patch("novels", id, NOVEL_COLS, data as Record<string, unknown>, ["tags", "forbiddenWords"]);
  const next = getNovel(id);
  if (!next) throw new Error(`novel not found: ${id}`);
  return next;
}

export function deleteNovel(id: ID): void {
  tx(() => {
    // ai_logs 没有外键，级联删不到；不手动清的话统计里的调用数与 token 只增不减，
    // 库里也会一直堆孤儿行。
    run("DELETE FROM ai_logs WHERE novel_id = ?", [id]);
    run("DELETE FROM novels WHERE id = ?", [id]);
  });
}

export function touchNovel(id: ID): void {
  run("UPDATE novels SET last_opened_at = ? WHERE id = ?", [nowIso(), id]);
}

/* ============================== 卷 ============================== */

const VOLUME_COLS: Record<string, string> = { title: "title", summary: "summary", orderIndex: "order_index" };

function volumeFromRow(r: Row): Volume {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    title: s(r.title),
    summary: s(r.summary),
    orderIndex: n(r.order_index),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listVolumes(novelId: ID): Volume[] {
  return all<Row>("SELECT * FROM volumes WHERE novel_id = ? ORDER BY order_index, created_at", [novelId]).map(volumeFromRow);
}

export function getVolume(id: ID): Volume | undefined {
  const row = get<Row>("SELECT * FROM volumes WHERE id = ?", [id]);
  return row ? volumeFromRow(row) : undefined;
}

export function createVolume(
  novelId: ID,
  input: Partial<Pick<Volume, "title" | "summary" | "orderIndex">> = {},
): Volume {
  const now = nowIso();
  const count = n(get<{ c: number }>("SELECT COUNT(*) AS c FROM volumes WHERE novel_id = ?", [novelId])?.c);
  const vol: Volume = {
    id: uid("vol"),
    novelId,
    title: input.title?.trim() || `第 ${count + 1} 卷`,
    summary: input.summary ?? "",
    orderIndex: input.orderIndex ?? count,
    createdAt: now,
    updatedAt: now,
  };
  run("INSERT INTO volumes (id,novel_id,title,summary,order_index,created_at,updated_at) VALUES (?,?,?,?,?,?,?)", [
    vol.id, vol.novelId, vol.title, vol.summary, vol.orderIndex, now, now,
  ]);
  return vol;
}

/**
 * 把一卷插到同书的目标位置，并重排全部 order_index。
 * 只改一行 order_index 会和邻居撞号，按 created_at 再排时上下移等于没动。
 */
export function moveVolume(id: ID, orderIndex: number): Volume {
  const current = getVolume(id);
  if (!current) throw new Error(`volume not found: ${id}`);
  const siblings = all<Row>(
    "SELECT id FROM volumes WHERE novel_id = ? AND id <> ? ORDER BY order_index, created_at",
    [current.novelId, id],
  ).map((row) => s(row.id));
  const index = Math.max(0, Math.min(Math.round(orderIndex), siblings.length));
  siblings.splice(index, 0, id);
  const now = nowIso();
  tx(() => {
    siblings.forEach((volumeId, position) => {
      run("UPDATE volumes SET order_index = ?, updated_at = ? WHERE id = ?", [position, now, volumeId]);
    });
  });
  const next = getVolume(id);
  if (!next) throw new Error(`volume not found: ${id}`);
  return next;
}

export function updateVolume(id: ID, data: Partial<Volume>): Volume {
  const { orderIndex, ...rest } = data;
  if (Object.values(rest).some((value) => value !== undefined)) {
    patch("volumes", id, VOLUME_COLS, rest as Record<string, unknown>);
  }
  if (typeof orderIndex === "number" && Number.isFinite(orderIndex)) {
    return moveVolume(id, orderIndex);
  }
  const next = getVolume(id);
  if (!next) throw new Error(`volume not found: ${id}`);
  return next;
}

export function deleteVolume(id: ID): void {
  run("DELETE FROM volumes WHERE id = ?", [id]);
}

/* ============================== 章 ============================== */

const CHAPTER_COLS: Record<string, string> = {
  title: "title",
  content: "content",
  summary: "summary",
  status: "status",
  orderIndex: "order_index",
  wordCount: "word_count",
  notes: "notes",
  volumeId: "volume_id",
};

function chapterFromRow(r: Row): Chapter {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    volumeId: r.volume_id ? s(r.volume_id) : null,
    title: s(r.title),
    content: s(r.content),
    summary: s(r.summary),
    status: s(r.status, "draft") as ChapterStatus,
    orderIndex: n(r.order_index),
    wordCount: n(r.word_count),
    startDay: r.start_day === undefined || r.start_day === null ? -1 : n(r.start_day),
    durationDays: n(r.duration_days),
    notes: s(r.notes),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

// List views must not read or serialize every chapter body in a long novel.
const CHAPTER_SUMMARY_COLUMNS = "id, novel_id, volume_id, title, summary, status, order_index, word_count, start_day, duration_days, notes, created_at, updated_at";

export function listChapters(novelId: ID, includeContent = true): Chapter[] {
  const columns = includeContent ? "*" : CHAPTER_SUMMARY_COLUMNS;
  return all<Row>(`SELECT ${columns} FROM chapters WHERE novel_id = ? ORDER BY order_index, created_at`, [novelId]).map(chapterFromRow);
}

export function getChapter(id: ID): Chapter | undefined {
  const row = get<Row>("SELECT * FROM chapters WHERE id = ?", [id]);
  return row ? chapterFromRow(row) : undefined;
}

export function getChaptersByIds(ids: ID[]): Chapter[] {
  if (ids.length === 0) return [];
  const marks = ids.map(() => "?").join(",");
  return all<Row>(`SELECT * FROM chapters WHERE id IN (${marks}) ORDER BY order_index`, ids).map(chapterFromRow);
}

export function createChapter(
  novelId: ID,
  input: { title?: string; volumeId?: ID | null; orderIndex?: number; content?: string } = {},
): Chapter {
  const now = nowIso();
  const siblings = input.volumeId
    ? all<Row>("SELECT * FROM chapters WHERE volume_id = ? ORDER BY order_index", [input.volumeId])
    : all<Row>("SELECT * FROM chapters WHERE novel_id = ? ORDER BY order_index", [novelId]);
  const count = siblings.length;
  const chapter: Chapter = {
    id: uid("ch"),
    novelId,
    volumeId: input.volumeId ?? null,
    title: input.title?.trim() || `第 ${count + 1} 章`,
    content: input.content ?? "",
    summary: "",
    status: "draft",
    orderIndex: input.orderIndex ?? count,
    wordCount: countWords(input.content ?? ""),
    startDay: -1,
    durationDays: 0,
    notes: "",
    createdAt: now,
    updatedAt: now,
  };
  restoreChapter(chapter);
  return chapter;
}

export function restoreChapter(chapter: Chapter): void {
  run(
    `INSERT INTO chapters (id,novel_id,volume_id,title,content,summary,status,order_index,word_count,start_day,duration_days,notes,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [chapter.id, chapter.novelId, chapter.volumeId, chapter.title, chapter.content, chapter.summary, chapter.status, chapter.orderIndex, chapter.wordCount, chapter.startDay ?? -1, chapter.durationDays ?? 0, chapter.notes, chapter.createdAt, chapter.updatedAt],
  );
}

function nextChapterStamp(previous: string): string {
  const previousMs = Date.parse(previous);
  return Number.isFinite(previousMs)
    ? new Date(Math.max(Date.now(), previousMs + 1)).toISOString()
    : nowIso();
}

export function updateChapter(id: ID, data: Partial<Chapter>): Chapter {
  const current = getChapter(id);
  if (!current) throw new Error(`chapter not found: ${id}`);
  patch("chapters", id, CHAPTER_COLS, data as Record<string, unknown>, [], true, nextChapterStamp(current.updatedAt));
  const next = getChapter(id);
  if (!next) throw new Error(`chapter not found: ${id}`);
  return next;
}

export function deleteChapter(id: ID): void {
  run("DELETE FROM chapters WHERE id = ?", [id]);
}

/** The caller owns the transaction for the manuscript and directory changes. */
export function setChapterPositions(novelId: ID, positions: readonly Pick<Chapter, "id" | "volumeId" | "orderIndex">[]): void {
  for (const { id, volumeId, orderIndex } of positions) {
    run("UPDATE chapters SET volume_id = ?, order_index = ? WHERE novel_id = ? AND id = ?", [volumeId, orderIndex, novelId, id]);
  }
}

export function moveChapter(id: ID, target: { volumeId?: ID | null; orderIndex?: number }): Chapter {
  const current = getChapter(id);
  if (!current) throw new Error(`chapter not found: ${id}`);
  const volumeId = target.volumeId === undefined ? current.volumeId : target.volumeId;
  const siblings = all<Row>(
    "SELECT id FROM chapters WHERE novel_id = ? AND COALESCE(volume_id,'') = ? AND id <> ? ORDER BY order_index",
    [current.novelId, volumeId ?? "", id],
  ).map((r) => s(r.id));
  const index = target.orderIndex === undefined ? siblings.length : Math.max(0, Math.min(target.orderIndex, siblings.length));
  siblings.splice(index, 0, id);
  tx(() => {
    run("UPDATE chapters SET updated_at = ? WHERE id = ?", [nextChapterStamp(current.updatedAt), id]);
    setChapterPositions(current.novelId, siblings.map((cid, orderIndex) => ({ id: cid, volumeId, orderIndex })));
  });
  return updateChapter(id, {});
}

/** 卷 + 章的总览树 */
export function getNovelTree(
  novelId: ID,
  includeContent = true,
): { novel: Novel; volumes: (Volume & { chapters: Chapter[] })[]; looseChapters: Chapter[] } | undefined {
  const novel = getNovel(novelId);
  if (!novel) return undefined;
  const columns = includeContent ? "*" : CHAPTER_SUMMARY_COLUMNS;
  const volumes = listVolumes(novelId).map((v) => ({
    ...v,
    chapters: all<Row>(
      `SELECT ${columns} FROM chapters WHERE novel_id = ? AND volume_id = ? ORDER BY order_index`,
      [novelId, v.id],
    ).map(chapterFromRow),
  }));
  const looseChapters = all<Row>(
    `SELECT ${columns} FROM chapters WHERE novel_id = ? AND volume_id IS NULL ORDER BY order_index`,
    [novelId],
  ).map(chapterFromRow);
  return { novel, volumes, looseChapters };
}

/**
 * 全书阅读序（1-based）：按卷序排卷内章节，未分卷的排最后。
 * 这是唯一可信的「第 N 章」口径——章节自己的 order_index 是卷内序号，不能跨卷比较。
 */
export function chapterOrderIndexMap(novelId: ID): Map<ID, number> {
  const tree = getNovelTree(novelId, false);
  const map = new Map<ID, number>();
  if (!tree) return map;
  let index = 0;
  for (const volume of tree.volumes) {
    for (const chapter of volume.chapters) {
      index += 1;
      map.set(chapter.id, index);
    }
  }
  for (const chapter of tree.looseChapters) {
    index += 1;
    map.set(chapter.id, index);
  }
  return map;
}

/* ============================== 大纲 ============================== */

function novelOutlineFromRow(r: Row): NovelOutline {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    premise: s(r.premise),
    theme: s(r.theme),
    tone: s(r.tone),
    mainPlot: s(r.main_plot),
    subplots: parseJson<string[]>(r.subplots, []),
    characterArcs: parseJson<{ character: string; arc: string }[]>(r.character_arcs, []),
    worldRules: parseJson<string[]>(r.world_rules, []),
    ending: s(r.ending),
    hooks: parseJson<string[]>(r.hooks, []),
    updatedAt: s(r.updated_at),
  };
}

export function getNovelOutline(novelId: ID, persist = true): NovelOutline {
  const row = get<Row>("SELECT * FROM novel_outlines WHERE novel_id = ?", [novelId]);
  if (row) return novelOutlineFromRow(row);
  const now = nowIso();
  const data: NovelOutline = {
    id: persist ? uid("outline") : novelId, novelId, premise: "", theme: "", tone: "", mainPlot: "",
    subplots: [], characterArcs: [], worldRules: [], ending: "", hooks: [], updatedAt: now,
  };
  if (persist) run("INSERT INTO novel_outlines (id,novel_id,updated_at) VALUES (?,?,?)", [data.id, novelId, now]);
  return data;
}

const NOVEL_OUTLINE_COLS: Record<string, string> = {
  premise: "premise", theme: "theme", tone: "tone", mainPlot: "main_plot", subplots: "subplots",
  characterArcs: "character_arcs", worldRules: "world_rules", ending: "ending", hooks: "hooks",
};

export function saveNovelOutline(novelId: ID, data: Partial<NovelOutline>): NovelOutline {
  const current = getNovelOutline(novelId);
  patch("novel_outlines", current.id, NOVEL_OUTLINE_COLS, data as Record<string, unknown>, ["subplots", "characterArcs", "worldRules", "hooks"]);
  return getNovelOutline(novelId);
}

function volumeOutlineFromRow(r: Row): VolumeOutline {
  return {
    id: s(r.id),
    volumeId: s(r.volume_id),
    novelId: s(r.novel_id),
    summary: s(r.summary),
    arcGoal: s(r.arc_goal),
    keyEvents: parseJson<string[]>(r.key_events, []),
    foreshadowPlan: parseJson<string[]>(r.foreshadow_plan, []),
    updatedAt: s(r.updated_at),
  };
}

export function getVolumeOutline(volumeId: ID, persist = true): VolumeOutline {
  const row = get<Row>("SELECT * FROM volume_outlines WHERE volume_id = ?", [volumeId]);
  if (row) return volumeOutlineFromRow(row);
  const vol = getVolume(volumeId);
  const now = nowIso();
  const data: VolumeOutline = {
    id: persist ? uid("outline") : volumeId, volumeId, novelId: vol?.novelId ?? "", summary: "", arcGoal: "",
    keyEvents: [], foreshadowPlan: [], updatedAt: now,
  };
  if (persist) run("INSERT INTO volume_outlines (id,volume_id,novel_id,updated_at) VALUES (?,?,?,?)", [data.id, volumeId, data.novelId, now]);
  return data;
}

export function saveVolumeOutline(volumeId: ID, data: Partial<VolumeOutline>): VolumeOutline {
  const current = getVolumeOutline(volumeId);
  patch("volume_outlines", current.id, { summary: "summary", arcGoal: "arc_goal", keyEvents: "key_events", foreshadowPlan: "foreshadow_plan" }, data as Record<string, unknown>, ["keyEvents", "foreshadowPlan"]);
  return getVolumeOutline(volumeId);
}

/** 老库或手改过的值都归一到三档，避免坏数据把章纲卡渲染成空白。 */
const tensionOf = (raw: unknown): ChapterBlueprint["suspense"] =>
  raw === "low" || raw === "high" ? raw : "medium";

/**
 * 老版本 seed / 备份导入的 scenes 是纯字符串数组（地点列表），新结构是 ScenePlan[]。
 * 直接按对象读取会在草稿初始化处抛错，导致整页章纲浮窗空白；这里统一归一化。
 */
function normalizeScenes(raw: unknown): ChapterBlueprint["scenes"] {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((entry, index) => {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const scene = entry as Partial<ScenePlan>;
      return {
        id: s(scene.id, uid("scene_")),
        title: s(scene.title),
        summary: s(scene.summary),
        purpose: s(scene.purpose),
        characters: Array.isArray(scene.characters) ? scene.characters.map((c) => s(c)) : [],
        location: s(scene.location),
        emotion: s(scene.emotion),
      };
    }
    const title = s(entry);
    return {
      id: uid("scene_"),
      title,
      summary: "",
      purpose: "",
      characters: [],
      location: title,
      emotion: "",
    };
  });
}

function blueprintFromRow(r: Row): ChapterBlueprint {
  return {
    id: s(r.id),
    chapterId: s(r.chapter_id),
    novelId: s(r.novel_id),
    goal: s(r.goal),
    pov: s(r.pov),
    conflict: s(r.conflict),
    emotionalArc: s(r.emotional_arc),
    scenes: normalizeScenes(parseJson<unknown>(r.scenes, [])),
    plotPoints: parseJson<string[]>(r.plot_points, []),
    hooks: parseJson<string[]>(r.hooks, []),
    suspense: tensionOf(r.suspense),
    twist: tensionOf(r.twist),
    targetWords: n(r.target_words, 2500),
    notes: s(r.notes),
    updatedAt: s(r.updated_at),
  };
}

export function getBlueprint(chapterId: ID, persist = true): ChapterBlueprint {
  const row = get<Row>("SELECT * FROM chapter_blueprints WHERE chapter_id = ?", [chapterId]);
  if (row) return blueprintFromRow(row);
  const ch = getChapter(chapterId);
  const now = nowIso();
  const data: ChapterBlueprint = {
    id: persist ? uid("bp") : chapterId, chapterId, novelId: ch?.novelId ?? "", goal: "", pov: "", conflict: "",
    emotionalArc: "", scenes: [], plotPoints: [], hooks: [], suspense: "medium", twist: "medium",
    targetWords: 2500, notes: "", updatedAt: now,
  };
  if (persist) run("INSERT INTO chapter_blueprints (id,chapter_id,novel_id,updated_at) VALUES (?,?,?,?)", [data.id, chapterId, data.novelId, now]);
  return data;
}

export function saveBlueprint(chapterId: ID, data: Partial<ChapterBlueprint>): ChapterBlueprint {
  const current = getBlueprint(chapterId);
  patch(
    "chapter_blueprints",
    current.id,
    { goal: "goal", pov: "pov", conflict: "conflict", emotionalArc: "emotional_arc", scenes: "scenes", plotPoints: "plot_points", hooks: "hooks", suspense: "suspense", twist: "twist", targetWords: "target_words", notes: "notes" },
    data as Record<string, unknown>,
    ["scenes", "plotPoints", "hooks"],
  );
  return getBlueprint(chapterId);
}

/** 章纲面板一次取全书（写作台按卷扫读用），避免逐章 80 个请求。 */
export function listBlueprints(novelId: ID): ChapterBlueprint[] {
  return all<Row>("SELECT * FROM chapter_blueprints WHERE novel_id = ? ORDER BY updated_at DESC", [novelId]).map(blueprintFromRow);
}

/* ============================== 角色 ============================== */

/** Restoring an undone deletion keeps the original ID and timestamps so references and version checks still match. */
export interface KeptIdentity { id: ID; createdAt: string; updatedAt: string }

const CHAR_COLS: Record<string, string> = {
  name: "name", aliases: "aliases", role: "role", gender: "gender", age: "age", identity: "identity",
  appearance: "appearance", personality: "personality", goals: "goals", secrets: "secrets", arc: "arc",
  speechStyle: "speech_style", speechProfile: "speech_profile", relations: "relations", currentState: "current_state",
  selfNarrative: "self_narrative", fear: "fear", obsession: "obsession", bias: "bias",
  hiddenDesire: "hidden_desire", cognition: "cognition", memories: "memories", debts: "debts",
  emotion: "emotion", emotionWeight: "emotion_weight",
  aiVisible: "ai_visible", revealAtChapter: "reveal_at_chapter", tags: "tags", pinned: "pinned",
};

function characterFromRow(r: Row): Character {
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
    emotion: "", emotionWeight: 0,
    relations: [], currentState: "", aiVisible: true, revealAtChapter: null, tags: [], pinned: false,
    createdAt: now, updatedAt: now,
  };
  const c: Character = { ...base, ...input, id, novelId, speechProfile: normalizeSpeechProfile(input.speechProfile) };
  run(
    `INSERT INTO characters (id,novel_id,name,aliases,role,gender,age,identity,appearance,personality,goals,secrets,arc,speech_style,speech_profile,self_narrative,fear,obsession,bias,hidden_desire,cognition,memories,debts,emotion,emotion_weight,relations,current_state,ai_visible,reveal_at_chapter,tags,pinned,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [c.id, c.novelId, c.name, toJson(c.aliases), c.role, c.gender, c.age, c.identity, c.appearance, c.personality, c.goals, c.secrets, c.arc, c.speechStyle, toJson(c.speechProfile), c.selfNarrative, c.fear, c.obsession, c.bias, c.hiddenDesire, toJson(c.cognition), toJson(c.memories), toJson(c.debts), c.emotion, c.emotionWeight, toJson(c.relations), c.currentState, c.aiVisible ? 1 : 0, c.revealAtChapter, toJson(c.tags), c.pinned ? 1 : 0, keep?.createdAt ?? now, keep?.updatedAt ?? now],
  );
  return keep ? { ...c, createdAt: keep.createdAt, updatedAt: keep.updatedAt } : c;
}

export function updateCharacter(id: ID, data: Partial<Character>): Character {
  patch("characters", id, CHAR_COLS, data as Record<string, unknown>, ["aliases", "relations", "tags", "cognition", "memories", "debts", "speechProfile"]);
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

/* ============================== 世界公理（涌现） ============================== */

const AXIOM_COLS: Record<string, string> = {
  kind: "kind", precision: "precision", title: "title", content: "content", orderIndex: "order_index",
};

const AXIOM_KIND_SET = new Set<string>(["axiom", "social", "gravity"]);

function axiomFromRow(r: Row): WorldAxiom {
  const kind = s(r.kind, "axiom");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    kind: (AXIOM_KIND_SET.has(kind) ? kind : "axiom") as AxiomKind,
    precision: s(r.precision) === "edge" ? "edge" : "core",
    title: s(r.title),
    content: s(r.content),
    orderIndex: n(r.order_index, 0),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listAxioms(novelId: ID): WorldAxiom[] {
  return all<Row>("SELECT * FROM world_axioms WHERE novel_id = ? ORDER BY order_index, created_at", [novelId]).map(axiomFromRow);
}

export function getAxiom(id: ID): WorldAxiom | undefined {
  const row = get<Row>("SELECT * FROM world_axioms WHERE id = ?", [id]);
  return row ? axiomFromRow(row) : undefined;
}

export function createAxiom(
  novelId: ID,
  input: Partial<WorldAxiom> & { title: string },
  keep?: KeptIdentity,
): WorldAxiom {
  const now = nowIso();
  const id = keep?.id ?? uid("axiom");
  const base: WorldAxiom = {
    id, novelId, title: input.title, kind: "axiom", precision: "core", content: "",
    orderIndex: listAxioms(novelId).length,
    createdAt: keep?.createdAt ?? now, updatedAt: keep?.updatedAt ?? now,
  };
  const axiom: WorldAxiom = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO world_axioms (id,novel_id,kind,precision,title,content,order_index,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [axiom.id, axiom.novelId, axiom.kind, axiom.precision, axiom.title, axiom.content, axiom.orderIndex, axiom.createdAt, axiom.updatedAt],
  );
  return axiom;
}

export function updateAxiom(id: ID, data: Partial<WorldAxiom>): WorldAxiom {
  patch("world_axioms", id, AXIOM_COLS, data as Record<string, unknown>);
  const next = getAxiom(id);
  if (!next) throw new Error(`world axiom not found: ${id}`);
  return next;
}

export function deleteAxiom(id: ID): void {
  run("DELETE FROM world_axioms WHERE id = ?", [id]);
}

/** 按传入的 id 顺序重排公理（拖拽排序用；只处理属于该作品、且在列表里的 id）。 */
export function reorderAxioms(novelId: ID, ids: ID[]): void {
  const owned = new Set(listAxioms(novelId).map((axiom) => axiom.id));
  const ordered = ids.filter((id) => owned.has(id));
  if (ordered.length === 0) return;
  tx(() => {
    ordered.forEach((id, index) => run("UPDATE world_axioms SET order_index = ?, updated_at = ? WHERE id = ?", [index, nowIso(), id]));
  });
}

/* ============================== 叙事重力锚点（涌现） ============================== */

const ANCHOR_COLS: Record<string, string> = {
  title: "title", constraint: "anchor_constraint", active: "active", orderIndex: "order_index",
};

function anchorFromRow(r: Row): EmergenceAnchor {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    title: s(r.title),
    constraint: s(r.anchor_constraint),
    active: boolOf(r.active),
    orderIndex: n(r.order_index, 0),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listAnchors(novelId: ID): EmergenceAnchor[] {
  return all<Row>("SELECT * FROM emergence_anchors WHERE novel_id = ? ORDER BY order_index, created_at", [novelId]).map(anchorFromRow);
}

export function getAnchor(id: ID): EmergenceAnchor | undefined {
  const row = get<Row>("SELECT * FROM emergence_anchors WHERE id = ?", [id]);
  return row ? anchorFromRow(row) : undefined;
}

export function createAnchor(
  novelId: ID,
  input: Partial<EmergenceAnchor> & { title: string },
  keep?: KeptIdentity,
): EmergenceAnchor {
  const now = nowIso();
  const id = keep?.id ?? uid("anchor");
  const base: EmergenceAnchor = {
    id, novelId, title: input.title, constraint: "", active: true,
    orderIndex: listAnchors(novelId).length,
    createdAt: keep?.createdAt ?? now, updatedAt: keep?.updatedAt ?? now,
  };
  const anchor: EmergenceAnchor = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO emergence_anchors (id,novel_id,title,anchor_constraint,active,order_index,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    [anchor.id, anchor.novelId, anchor.title, anchor.constraint, anchor.active ? 1 : 0, anchor.orderIndex, anchor.createdAt, anchor.updatedAt],
  );
  return anchor;
}

export function updateAnchor(id: ID, data: Partial<EmergenceAnchor>): EmergenceAnchor {
  patch("emergence_anchors", id, ANCHOR_COLS, data as Record<string, unknown>);
  const next = getAnchor(id);
  if (!next) throw new Error(`emergence anchor not found: ${id}`);
  return next;
}

export function deleteAnchor(id: ID): void {
  run("DELETE FROM emergence_anchors WHERE id = ?", [id]);
}

/* ============================== 涌现推演（runs / events） ============================== */

const RUN_COLS: Record<string, string> = {
  chapterId: "chapter_id", catalyst: "catalyst", candidates: "candidates", proposals: "proposals", mode: "mode",
  status: "status", provider: "provider", model: "model",
};

const RUN_STATUS_SET = new Set<string>(["open", "closed"]);
const RUN_MODE_SET = new Set<string>(["cautious", "balanced", "autonomous"]);

function runFromRow(r: Row): EmergenceRun {
  const status = s(r.status, "open");
  const mode = s(r.mode, "balanced");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    catalyst: s(r.catalyst),
    candidates: parseJson<EmergenceCandidate[]>(r.candidates, []),
    proposals: parseJson<EmergenceProposal[]>(r.proposals, []),
    mode: (RUN_MODE_SET.has(mode) ? mode : "balanced") as EmergenceMode,
    status: (RUN_STATUS_SET.has(status) ? status : "open") as EmergenceRunStatus,
    provider: s(r.provider),
    model: s(r.model),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listEmergenceRuns(novelId: ID): EmergenceRun[] {
  return all<Row>("SELECT * FROM emergence_runs WHERE novel_id = ? ORDER BY created_at DESC", [novelId]).map(runFromRow);
}

export function getEmergenceRun(id: ID): EmergenceRun | undefined {
  const row = get<Row>("SELECT * FROM emergence_runs WHERE id = ?", [id]);
  return row ? runFromRow(row) : undefined;
}

export function createEmergenceRun(
  novelId: ID,
  input: Partial<EmergenceRun> & { catalyst?: string },
): EmergenceRun {
  const now = nowIso();
  const id = uid("emrun");
  const base: EmergenceRun = {
    id, novelId, chapterId: null, catalyst: "", candidates: [], proposals: [], mode: "balanced", status: "open",
    provider: "", model: "", createdAt: now, updatedAt: now,
  };
  // 返回给调用方的对象必须带时间戳：推演列表和 `expectedUpdatedAt` 乐观锁都依赖它。
  const record: EmergenceRun = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO emergence_runs (id,novel_id,chapter_id,catalyst,candidates,proposals,mode,status,provider,model,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [record.id, record.novelId, record.chapterId, record.catalyst, toJson(record.candidates), toJson(record.proposals),
      record.mode, record.status, record.provider, record.model, record.createdAt, record.updatedAt],
  );
  return record;
}

export function updateEmergenceRun(id: ID, data: Partial<EmergenceRun>): EmergenceRun {
  patch("emergence_runs", id, RUN_COLS, data as Record<string, unknown>, ["candidates", "proposals"]);
  const next = getEmergenceRun(id);
  if (!next) throw new Error(`emergence run not found: ${id}`);
  return next;
}

export function deleteEmergenceRun(id: ID): void {
  run("DELETE FROM emergence_runs WHERE id = ?", [id]);
}

const EVENT_COLS: Record<string, string> = {
  runId: "run_id", chapterId: "chapter_id", parentEventId: "parent_event_id", title: "title",
  actors: "actors", description: "description", causality: "causality", worldDelta: "world_delta",
  consequences: "consequences", effects: "effects", effectsAppliedAt: "effects_applied_at", source: "source",
};

const EVENT_SOURCE_SET = new Set<string>(["adopted", "manual"]);

function eventFromRow(r: Row): EmergenceEvent {
  const source = s(r.source, "adopted");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    runId: r.run_id ? s(r.run_id) : null,
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    parentEventId: r.parent_event_id ? s(r.parent_event_id) : null,
    title: s(r.title),
    actors: parseJson<string[]>(r.actors, []),
    description: s(r.description),
    causality: s(r.causality),
    worldDelta: s(r.world_delta),
    consequences: parseJson<string[]>(r.consequences, []),
    effects: parseJson<EmergenceEffect[]>(r.effects, []),
    effectsAppliedAt: r.effects_applied_at ? s(r.effects_applied_at) : null,
    source: (EVENT_SOURCE_SET.has(source) ? source : "adopted") as EmergenceEventSource,
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listEmergenceEvents(novelId: ID): EmergenceEvent[] {
  return all<Row>("SELECT * FROM emergence_events WHERE novel_id = ? ORDER BY created_at DESC", [novelId]).map(eventFromRow);
}

export function getEmergenceEvent(id: ID): EmergenceEvent | undefined {
  const row = get<Row>("SELECT * FROM emergence_events WHERE id = ?", [id]);
  return row ? eventFromRow(row) : undefined;
}

export function createEmergenceEvent(
  novelId: ID,
  input: Partial<EmergenceEvent> & { title: string },
): EmergenceEvent {
  const now = nowIso();
  const id = uid("emevt");
  const base: EmergenceEvent = {
    id, novelId, title: input.title, runId: null, chapterId: null, parentEventId: null, actors: [], description: "",
    causality: "", worldDelta: "", consequences: [], effects: [], effectsAppliedAt: null, source: "adopted",
    createdAt: now, updatedAt: now,
  };
  const record: EmergenceEvent = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO emergence_events (id,novel_id,run_id,chapter_id,parent_event_id,title,actors,description,causality,world_delta,consequences,effects,effects_applied_at,source,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [record.id, record.novelId, record.runId, record.chapterId, record.parentEventId, record.title, toJson(record.actors),
      record.description, record.causality, record.worldDelta, toJson(record.consequences), toJson(record.effects),
      record.effectsAppliedAt, record.source, record.createdAt, record.updatedAt],
  );
  return record;
}

export function updateEmergenceEvent(id: ID, data: Partial<EmergenceEvent>): EmergenceEvent {
  patch("emergence_events", id, EVENT_COLS, data as Record<string, unknown>, ["actors", "consequences", "effects"]);
  const next = getEmergenceEvent(id);
  if (!next) throw new Error(`emergence event not found: ${id}`);
  return next;
}

export function deleteEmergenceEvent(id: ID): void {
  run("DELETE FROM emergence_events WHERE id = ?", [id]);
}

export interface EmergenceEffectResult {
  event: EmergenceEvent;
  applied: { characterId: ID; name: string }[];
  skipped: string[];
  /** 被这次事件消化（降权）的旧记忆条数 */
  digested: number;
}

/**
 * 把正典事件的回写清单落到角色卡上：状态 / 当前目标覆盖、认知按主题覆盖、
 * 记忆追加并代谢同层旧记忆、关系债按「对象 + 类别」覆盖或新增。
 * 幂等：已回写过的事件不再重复写（effectsAppliedAt 有值即跳过）。
 */
export function applyEmergenceEventEffects(id: ID): EmergenceEffectResult {
  const event = getEmergenceEvent(id);
  if (!event) throw new Error(`emergence event not found: ${id}`);
  if (event.effectsAppliedAt || event.effects.length === 0) {
    return { event, applied: [], skipped: [], digested: 0 };
  }
  const characters = listCharacters(event.novelId);
  // 回写要落章号：认知/记忆/关系债都记「从第几章开始成立」，写作上下文才能按章过滤。
  const chapterIndexOf = event.chapterId ? chapterOrderIndexMap(event.novelId).get(event.chapterId) ?? null : null;
  const applied: { characterId: ID; name: string }[] = [];
  const skipped: string[] = [];
  let digested = 0;
  const emotionSet = new Set<ID>();
  tx(() => {
    for (const effect of event.effects) {
      const name = effect.character.trim();
      const target = characters.find(
        (item) => item.name.trim() === name || item.aliases.some((alias) => alias.trim() === name),
      );
      if (!target) {
        skipped.push(name);
        continue;
      }
      const patchData: Partial<Character> = {};
      if (effect.state?.trim()) patchData.currentState = effect.state.trim();
      if (effect.goal?.trim()) patchData.goals = effect.goal.trim();
      if (effect.cognition && effect.cognition.topic.trim() && effect.cognition.content.trim()) {
        const entry: CognitionEntry = {
          id: uid("cog"),
          topic: effect.cognition.topic.trim(),
          content: effect.cognition.content.trim(),
          certainty: effect.cognition.certainty,
          note: event.title,
          fromChapter: chapterIndexOf,
        };
        patchData.cognition = [...target.cognition.filter((item) => item.topic !== entry.topic), entry].slice(-40);
      }
      if (effect.emotion && effect.emotion.content.trim() && effect.emotion.weight > 0) {
        patchData.emotion = effect.emotion.content.trim();
        patchData.emotionWeight = Math.min(5, Math.max(1, Math.round(effect.emotion.weight)));
        emotionSet.add(target.id);
      }
      if (effect.memory && effect.memory.content.trim()) {
        const entry: MemoryEntry = {
          id: uid("mem"),
          content: effect.memory.content.trim(),
          kind: effect.memory.kind,
          weight: Math.min(5, Math.max(1, Math.round(effect.memory.weight))),
          status: effect.memory.status ?? "active",
          note: effect.memory.note?.trim() ?? "",
          fromChapter: chapterIndexOf,
        };
        if (!target.memories.some((item) => item.content === entry.content)) {
          // 记忆代谢：同层旧记忆降权并标为「已被重解释」；显式悬置的记忆保持悬置，
          // 让角色不能同时相信两套互相打架的旧事。
          const decayed = target.memories.map((item) => {
            if (item.kind !== entry.kind || item.content === entry.content) return item;
            const weight = Math.max(1, item.weight - 1);
            const status: MemoryStatus = item.status === "unresolved" ? "unresolved" : "reinterpreted";
            if (weight !== item.weight || status !== (item.status ?? "active")) digested += 1;
            return { ...item, weight, status };
          });
          patchData.memories = [...decayed, entry].slice(-60);
        }
      }
      if (effect.debt?.target.trim() && effect.debt.content.trim()) {
        const existing = target.debts.find(
          (debt) => debt.target === effect.debt?.target.trim() && debt.kind === effect.debt?.kind,
        );
        const entry: RelationshipDebt = {
          id: existing?.id ?? uid("debt"),
          target: effect.debt.target.trim(),
          kind: effect.debt.kind,
          content: effect.debt.content.trim(),
          weight: Math.min(5, Math.max(1, Math.round(effect.debt.weight))),
          status: effect.debt.status ?? "open",
          fromChapter: existing?.fromChapter ?? chapterIndexOf,
        };
        patchData.debts = existing
          ? target.debts.map((debt) => (debt.id === existing.id ? entry : debt))
          : [...target.debts, entry].slice(-60);
      }
      if (Object.keys(patchData).length === 0) {
        skipped.push(name);
        continue;
      }
      updateCharacter(target.id, patchData);
      applied.push({ characterId: target.id, name: target.name });
    }
    // 临时情绪是短周期层：每发生一个关键事件就衰减一级，归零即清。
    // 这次事件新写入情绪的角色跳过本次衰减，否则刚被推上去的情绪会当场掉一格。
    for (const character of listCharacters(event.novelId)) {
      if (emotionSet.has(character.id) || !character.emotion || character.emotionWeight <= 0) continue;
      const weight = character.emotionWeight - 1;
      updateCharacter(character.id, weight > 0 ? { emotionWeight: weight } : { emotion: "", emotionWeight: 0 });
    }
    updateEmergenceEvent(event.id, { effectsAppliedAt: nowIso() });
  });
  const next = getEmergenceEvent(id);
  return { event: next ?? event, applied, skipped, digested };
}

/* ============================== 地点 ============================== */

const LOCATION_COLS: Record<string, string> = {
  parentId: "parent_id", name: "name", aliases: "aliases", kind: "kind", importance: "importance",
  summary: "summary", sensory: "sensory", layout: "layout", occupants: "occupants", rules: "rules",
  storyRole: "story_role", currentState: "current_state", tags: "tags", aiVisible: "ai_visible",
  revealAtChapter: "reveal_at_chapter", pinned: "pinned",
};

const LOCATION_KIND_SET = new Set<string>(["continent", "country", "region", "city", "town", "village", "building", "interior", "route", "wild", "other"]);

function locationFromRow(r: Row): Location {
  const kind = s(r.kind, "other");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    parentId: r.parent_id ? s(r.parent_id) : null,
    name: s(r.name),
    aliases: parseJson<string[]>(r.aliases, []),
    kind: (LOCATION_KIND_SET.has(kind) ? kind : "other") as LocationKind,
    importance: (["high", "medium", "low"].includes(s(r.importance)) ? s(r.importance) : "medium") as Location["importance"],
    summary: s(r.summary),
    sensory: s(r.sensory),
    layout: s(r.layout),
    occupants: s(r.occupants),
    rules: s(r.rules),
    storyRole: s(r.story_role),
    currentState: s(r.current_state),
    tags: parseJson<string[]>(r.tags, []),
    aiVisible: b(r.ai_visible),
    revealAtChapter: numOrNull(r.reveal_at_chapter),
    pinned: b(r.pinned),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listLocations(novelId: ID): Location[] {
  return all<Row>("SELECT * FROM locations WHERE novel_id = ? ORDER BY pinned DESC, created_at", [novelId]).map(locationFromRow);
}

export function getLocation(id: ID): Location | undefined {
  const row = get<Row>("SELECT * FROM locations WHERE id = ?", [id]);
  return row ? locationFromRow(row) : undefined;
}

export function locationParentError(parentId: string | null | undefined, novelId: ID, selfId?: ID): string | null {
  if (!parentId) return null;
  if (parentId === selfId) return "父级地点不能是自身";
  const seen = new Set<string>(selfId ? [selfId] : []);
  let current: string | null = parentId;
  while (current) {
    if (seen.has(current)) return "地点父级形成循环";
    seen.add(current);
    const parent = getLocation(current);
    if (!parent || parent.novelId !== novelId) return "父级地点不存在或不属于该作品";
    current = parent.parentId;
  }
  return null;
}

export function createLocation(novelId: ID, input: Partial<Location> & { name: string }, keep?: KeptIdentity): Location {
  const now = nowIso();
  const id = keep?.id ?? uid("loc");
  const base: Location = {
    id, novelId, parentId: null, name: input.name, aliases: [], kind: "other", importance: "medium",
    summary: "", sensory: "", layout: "", occupants: "", rules: "", storyRole: "", currentState: "",
    tags: [], aiVisible: true, revealAtChapter: null, pinned: false, createdAt: now, updatedAt: now,
  };
  const place: Location = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO locations (id,novel_id,parent_id,name,aliases,kind,importance,summary,sensory,layout,occupants,rules,story_role,current_state,tags,ai_visible,reveal_at_chapter,pinned,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [place.id, place.novelId, place.parentId, place.name, toJson(place.aliases), place.kind, place.importance, place.summary, place.sensory, place.layout, place.occupants, place.rules, place.storyRole, place.currentState, toJson(place.tags), place.aiVisible ? 1 : 0, place.revealAtChapter, place.pinned ? 1 : 0, keep?.createdAt ?? now, keep?.updatedAt ?? now],
  );
  return keep ? { ...place, createdAt: keep.createdAt, updatedAt: keep.updatedAt } : place;
}

export function updateLocation(id: ID, data: Partial<Location>): Location {
  patch("locations", id, LOCATION_COLS, data as Record<string, unknown>, ["aliases", "tags"]);
  const next = getLocation(id);
  if (!next) throw new Error(`location not found: ${id}`);
  return next;
}

export function deleteLocation(id: ID): void {
  run("DELETE FROM locations WHERE id = ?", [id]);
}

/* ============================== 故事档案 ============================== */

const ARCHIVE_COLS: Record<string, string> = {
  chapterId: "chapter_id", chapterTitle: "chapter_title", orderIndex: "order_index",
  chapterSummary: "chapter_summary", characterStates: "character_states", settingStates: "setting_states",
  ledger: "ledger", timeline: "timeline", foreshadows: "foreshadows", conflicts: "conflicts",
  status: "status", sourceWordCount: "source_word_count", generatedBy: "generated_by", model: "model",
};

function archiveFromRow(r: Row): StoryArchive {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    chapterTitle: s(r.chapter_title),
    orderIndex: n(r.order_index),
    chapterSummary: s(r.chapter_summary),
    characterStates: parseJson<StoryArchive["characterStates"]>(r.character_states, []),
    settingStates: parseJson<StoryArchive["settingStates"]>(r.setting_states, []),
    ledger: parseJson<StoryArchive["ledger"]>(r.ledger, []),
    timeline: parseJson<StoryArchive["timeline"]>(r.timeline, []),
    foreshadows: parseJson<StoryArchive["foreshadows"]>(r.foreshadows, []),
    conflicts: parseJson<StoryArchive["conflicts"]>(r.conflicts, []),
    status: s(r.status, "fresh") as ArchiveStatus,
    sourceWordCount: n(r.source_word_count),
    generatedBy: s(r.generated_by, "ai") === "manual" ? "manual" : "ai",
    model: s(r.model),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listArchives(novelId: ID): StoryArchive[] {
  return all<Row>("SELECT * FROM story_archives WHERE novel_id = ? ORDER BY order_index, created_at", [novelId]).map(archiveFromRow);
}

export function getArchiveByChapter(chapterId: ID): StoryArchive | undefined {
  const row = get<Row>("SELECT * FROM story_archives WHERE chapter_id = ?", [chapterId]);
  return row ? archiveFromRow(row) : undefined;
}

export function getArchive(id: ID): StoryArchive | undefined {
  const row = get<Row>("SELECT * FROM story_archives WHERE id = ?", [id]);
  return row ? archiveFromRow(row) : undefined;
}

export function upsertArchive(
  input: Partial<StoryArchive> & { novelId: ID; chapterId?: ID | null; id?: ID },
): StoryArchive {
  // 优先按 archive.id 命中：章节被删后档案的 chapterId 会变 null，只按 chapterId 找会误判成「新建」
  const byId = input.id ? getArchive(input.id) : undefined;
  const existing = byId && byId.novelId === input.novelId
    ? byId
    : input.chapterId ? getArchiveByChapter(input.chapterId) : undefined;
  const now = nowIso();
  if (existing) {
    // order_index 只是写入时的快照：读侧一律按 chapterId 反解全书序号，这里尽量把它写准，兜底的人看到的是对的值
    // chapterId 为 undefined 表示这次没提挂载关系，不能顺手把章节清空（孤儿档案保存全靠这条）
    const nextChapterId = input.chapterId === undefined ? existing.chapterId : input.chapterId;
    const snapshot = nextChapterId
      ? chapterOrderIndexMap(existing.novelId).get(nextChapterId) ?? existing.orderIndex
      : input.orderIndex ?? existing.orderIndex;
    patch("story_archives", existing.id, ARCHIVE_COLS, {
      ...input,
      orderIndex: snapshot,
    } as Record<string, unknown>, [
      "characterStates", "settingStates", "ledger", "timeline", "foreshadows", "conflicts",
    ]);
    return getArchive(existing.id)!;
  }
  const chapter = input.chapterId ? getChapter(input.chapterId) : undefined;
  const order = chapter ? chapterOrderIndexMap(input.novelId).get(chapter.id) ?? 0 : input.orderIndex ?? 0;
  const data: StoryArchive = {
    id: uid("arch"),
    novelId: input.novelId,
    chapterId: input.chapterId ?? null,
    chapterTitle: input.chapterTitle ?? chapter?.title ?? "",
    orderIndex: input.orderIndex ?? order,
    chapterSummary: input.chapterSummary ?? "",
    characterStates: input.characterStates ?? [],
    settingStates: input.settingStates ?? [],
    ledger: input.ledger ?? [],
    timeline: input.timeline ?? [],
    foreshadows: input.foreshadows ?? [],
    conflicts: input.conflicts ?? [],
    status: input.status ?? "fresh",
    sourceWordCount: input.sourceWordCount ?? chapter?.wordCount ?? 0,
    generatedBy: input.generatedBy ?? "ai",
    model: input.model ?? "",
    createdAt: now,
    updatedAt: now,
  };
  run(
    `INSERT INTO story_archives (id,novel_id,chapter_id,chapter_title,order_index,chapter_summary,character_states,setting_states,ledger,timeline,foreshadows,conflicts,status,source_word_count,generated_by,model,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [data.id, data.novelId, data.chapterId, data.chapterTitle, data.orderIndex, data.chapterSummary, toJson(data.characterStates), toJson(data.settingStates), toJson(data.ledger), toJson(data.timeline), toJson(data.foreshadows), toJson(data.conflicts), data.status, data.sourceWordCount, data.generatedBy, data.model, now, now],
  );
  return data;
}

export function deleteArchive(id: ID): void {
  run("DELETE FROM story_archives WHERE id = ?", [id]);
}

/** 按 id 定向修补（冲突裁决、重新挂章、状态修正走这里，避免整份覆盖） */
export function patchArchive(id: ID, input: Partial<StoryArchive>): StoryArchive | undefined {
  const existing = getArchive(id);
  if (!existing) return undefined;
  const data: Record<string, unknown> = { ...input };
  if (typeof input.chapterId === "string") {
    data.orderIndex = chapterOrderIndexMap(existing.novelId).get(input.chapterId) ?? existing.orderIndex;
  }
  patch("story_archives", id, ARCHIVE_COLS, data, [
    "characterStates", "settingStates", "ledger", "timeline", "foreshadows", "conflicts",
  ]);
  return getArchive(id);
}

/** 章节改名后把档案里的旧标题同步掉，避免提示词里出现《旧标题》 */
export function syncArchiveTitle(chapterId: ID, title: string): void {
  run("UPDATE story_archives SET chapter_title = ?, updated_at = ? WHERE chapter_id = ?", [title, nowIso(), chapterId]);
}

/**
 * 当某一章被改动后，把**它之后**的档案标记过期（AI 档案基于旧文本）。
 * chapterId 传 null 表示整本书的档案全部作废（多章一起重写时用）。
 * 比较用全书序号：chapter.order_index 是卷内序号，跨卷直接比会既错标又漏标。
 */
export function markArchivesStaleAfter(novelId: ID, chapterId: ID | null): void {
  const now = nowIso();
  if (chapterId === null) {
    run("UPDATE story_archives SET status = 'stale', updated_at = ? WHERE novel_id = ? AND status = 'fresh'", [now, novelId]);
    return;
  }
  const order = chapterOrderIndexMap(novelId);
  const current = order.get(chapterId);
  if (current === undefined) {
    // 章节不在树里（刚删/刚建还没落库）：保守处理，别把不该动的档案留下
    run("UPDATE story_archives SET status = 'stale', updated_at = ? WHERE novel_id = ? AND status = 'fresh'", [now, novelId]);
    return;
  }
  const later = [...order.entries()]
    .filter(([id, index]) => id !== chapterId && index > current)
    .map(([id]) => id);
  if (later.length === 0) return;
  run(
    `UPDATE story_archives SET status = 'stale', updated_at = ? WHERE novel_id = ? AND status = 'fresh' AND chapter_id IN (${later.map(() => "?").join(",")})`,
    [now, novelId, ...later],
  );
}

/** 单章内容大幅变化时标记自身档案过期 */
export function markArchiveStale(chapterId: ID): void {
  run("UPDATE story_archives SET status = 'stale', updated_at = ? WHERE chapter_id = ? AND status = 'fresh'", [nowIso(), chapterId]);
}

/* ============================== 对话 ============================== */

function sessionFromRow(r: Row): ChatSession {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    title: isDefaultChatTitle(s(r.title)) ? chatTitleFromMessage(s(r.first_user_content)) || "新对话" : s(r.title),
    agentId: s(r.agent_id, "supervisor") as ChatSession["agentId"],
    mode: s(r.mode, "chat") === "collaborate" ? "collaborate" : "chat",
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

// Resolve legacy default titles without loading full message histories or changing ordering.
const SESSION_SELECT = `SELECT chat_sessions.*, CASE WHEN trim(title) = '' OR trim(title) = '新对话' THEN
  (SELECT substr(content, 1, 256) FROM chat_messages WHERE session_id = chat_sessions.id
   AND role = 'user' AND trim(content) <> '' ORDER BY created_at, rowid LIMIT 1)
  END AS first_user_content FROM chat_sessions`;

export function listChatSessions(novelId: ID): ChatSession[] {
  return all<Row>(`${SESSION_SELECT} WHERE novel_id = ? ORDER BY updated_at DESC`, [novelId]).map(sessionFromRow);
}

export function getChatSession(id: ID): ChatSession | undefined {
  const row = get<Row>(`${SESSION_SELECT} WHERE id = ?`, [id]);
  return row ? sessionFromRow(row) : undefined;
}

export function createChatSession(
  novelId: ID,
  input: { agentId?: ChatSession["agentId"]; chapterId?: ID | null; title?: string; mode?: ChatSession["mode"] } = {},
): ChatSession {
  const now = nowIso();
  const session: ChatSession = {
    id: uid("chat"),
    novelId,
    chapterId: input.chapterId ?? null,
    title: input.title ?? "新对话",
    agentId: input.agentId ?? "supervisor",
    mode: input.mode ?? "chat",
    createdAt: now,
    updatedAt: now,
  };
  run("INSERT INTO chat_sessions (id,novel_id,chapter_id,title,agent_id,mode,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)", [
    session.id, session.novelId, session.chapterId, session.title, session.agentId, session.mode, now, now,
  ]);
  return session;
}

export function updateChatSession(id: ID, data: Partial<ChatSession>): ChatSession {
  patch("chat_sessions", id, { title: "title", agentId: "agent_id", mode: "mode", chapterId: "chapter_id" }, data as Record<string, unknown>);
  const row = get<Row>(`${SESSION_SELECT} WHERE id = ?`, [id]);
  if (!row) throw new Error(`chat session not found: ${id}`);
  return sessionFromRow(row);
}

export function deleteChatSession(id: ID): void {
  run("DELETE FROM chat_sessions WHERE id = ?", [id]);
}

function messageFromRow(r: Row): ChatMessage {
  return {
    id: s(r.id),
    sessionId: s(r.session_id),
    role: s(r.role) === "assistant" ? "assistant" : "user",
    content: s(r.content),
    actions: parseJson<ChatMessage["actions"]>(r.actions, []),
    status: (s(r.status, "complete") as ChatMessage["status"]) ?? "complete",
    provider: s(r.provider),
    model: s(r.model),
    usage: parseJson<AiUsage | null>(r.usage, null),
    error: s(r.error),
    createdAt: s(r.created_at),
  };
}

export function listMessages(sessionId: ID): ChatMessage[] {
  return all<Row>("SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at, rowid", [sessionId]).map(messageFromRow);
}

export function listMessagesPage(
  sessionId: ID,
  beforeId: ID | null,
  limit: number,
): { items: ChatMessage[]; hasMore: boolean; beforeId: ID | null } | null {
  const cursor = beforeId
    ? get<{ rowid: number }>("SELECT rowid FROM chat_messages WHERE session_id = ? AND id = ?", [sessionId, beforeId])
    : undefined;
  if (beforeId && !cursor) return null;

  const rows = cursor
    ? all<Row>(
        "SELECT * FROM chat_messages WHERE session_id = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?",
        [sessionId, cursor.rowid, limit + 1],
      )
    : all<Row>(
        "SELECT * FROM chat_messages WHERE session_id = ? ORDER BY rowid DESC LIMIT ?",
        [sessionId, limit + 1],
      );
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).map(messageFromRow).reverse();
  return { items, hasMore, beforeId: items[0]?.id ?? null };
}

export function listChatHistoryPage(
  sessionId: ID,
  limit: number,
): { items: ChatMessage[]; hasMore: boolean } {
  const rows = all<Row>(
    "SELECT * FROM chat_messages WHERE session_id = ? AND role IN ('user','assistant') AND status IN ('complete','streaming') AND trim(content) <> '' ORDER BY rowid DESC LIMIT ?",
    [sessionId, limit + 1],
  );
  const hasMore = rows.length > limit;
  return { items: rows.slice(0, limit).map(messageFromRow).reverse(), hasMore };
}

export function addMessage(
  sessionId: ID,
  input: { role: "user" | "assistant"; content?: string; actions?: ChatMessage["actions"]; status?: ChatMessage["status"]; provider?: string; model?: string; usage?: AiUsage | null; error?: string },
): ChatMessage {
  const now = nowIso();
  const msg: ChatMessage = {
    id: uid("msg"),
    sessionId,
    role: input.role,
    content: input.content ?? "",
    actions: input.actions ?? [],
    status: input.status ?? "complete",
    provider: input.provider ?? "",
    model: input.model ?? "",
    usage: input.usage ?? null,
    error: input.error ?? "",
    createdAt: now,
  };
  run("INSERT INTO chat_messages (id,session_id,role,content,actions,status,provider,model,usage,error,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", [
    msg.id, sessionId, msg.role, msg.content, toJson(msg.actions), msg.status, msg.provider, msg.model, msg.usage ? toJson(msg.usage) : null, msg.error, now,
  ]);
  const title = input.role === "user" ? chatTitleFromMessage(msg.content) : "";
  run(`UPDATE chat_sessions SET updated_at = ?, title = CASE
    WHEN (trim(title) = '' OR trim(title) = '新对话') AND ? <> '' THEN ? ELSE title END WHERE id = ?`,
    [now, title, title, sessionId]);
  return msg;
}

export function updateMessage(id: ID, data: Partial<ChatMessage>): ChatMessage {
  patch("chat_messages", id, { content: "content", actions: "actions", status: "status", usage: "usage", error: "error" }, data as Record<string, unknown>, ["actions", "usage"], false);
  const row = get<Row>("SELECT * FROM chat_messages WHERE id = ?", [id]);
  if (!row) throw new Error(`message not found: ${id}`);
  return messageFromRow(row);
}

export function deleteMessage(sessionId: ID, id: ID): boolean {
  const row = get<{ id: string }>("SELECT id FROM chat_messages WHERE session_id = ? AND id = ?", [sessionId, id]);
  if (!row) return false;
  run("DELETE FROM chat_messages WHERE session_id = ? AND id = ?", [sessionId, id]);
  return true;
}

/* ============================== 模型 Provider ============================== */

function providerFromRow(r: Row): ProviderConfig {
  return {
    id: s(r.id),
    name: s(r.name),
    kind: normalizeProviderKind(r.kind),
    baseUrl: s(r.base_url),
    apiKey: s(r.api_key),
    models: parseJson<ModelOption[]>(r.models, []),
    enabled: b(r.enabled),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listProviders(): ProviderConfig[] {
  return all<Row>("SELECT * FROM providers ORDER BY created_at").map(providerFromRow);
}

export function getProvider(id: ID): ProviderConfig | undefined {
  const row = get<Row>("SELECT * FROM providers WHERE id = ?", [id]);
  return row ? providerFromRow(row) : undefined;
}

export function createProvider(input: Partial<ProviderConfig> & { name: string; kind?: ProviderKind }): ProviderConfig {
  const now = nowIso();
  const p: ProviderConfig = {
    id: uid("prov"), name: input.name, kind: normalizeProviderKind(input.kind), baseUrl: input.baseUrl ?? "", apiKey: input.apiKey ?? "",
    models: input.models ?? [], enabled: input.enabled ?? true, createdAt: now, updatedAt: now,
  };
  run("INSERT INTO providers (id,name,kind,base_url,api_key,models,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)", [
    p.id, p.name, p.kind, p.baseUrl, p.apiKey, toJson(p.models), p.enabled ? 1 : 0, now, now,
  ]);
  return p;
}

export function updateProvider(id: ID, data: Partial<ProviderConfig>): ProviderConfig {
  const current = getProvider(id);
  if (!current) throw new Error(`provider not found: ${id}`);
  // apiKey 传空串表示不修改
  const payload = { ...data };
  if (!payload.apiKey) delete payload.apiKey;
  patch("providers", id, { name: "name", kind: "kind", baseUrl: "base_url", apiKey: "api_key", models: "models", enabled: "enabled" }, payload as Record<string, unknown>, ["models"]);
  const next = getProvider(id);
  if (!next) throw new Error(`provider not found: ${id}`);
  return next;
}

export function deleteProvider(id: ID): void {
  run("DELETE FROM providers WHERE id = ?", [id]);
}

/* ============================== 提示词预设 ============================== */

function presetFromRow(r: Row): PromptPreset {
  return {
    id: s(r.id),
    novelId: r.novel_id ? s(r.novel_id) : null,
    feature: s(r.feature, "chat") as AiFeature,
    name: s(r.name),
    systemPrompt: s(r.system_prompt),
    userTemplate: s(r.user_template),
    temperature: n(r.temperature, 0.8),
    modelRole: s(r.model_role, "chat") === "prose" ? "prose" : "chat",
    isBuiltin: b(r.is_builtin),
    enabled: b(r.enabled),
    updatedAt: s(r.updated_at),
  };
}

export function listPresets(novelId?: ID): PromptPreset[] {
  const rows = novelId
    ? all<Row>("SELECT * FROM prompt_presets WHERE novel_id IS NULL OR novel_id = ? ORDER BY is_builtin DESC, name", [novelId])
    : all<Row>("SELECT * FROM prompt_presets ORDER BY is_builtin DESC, name");
  return rows.map(presetFromRow);
}

export function getPreset(id: ID): PromptPreset | undefined {
  const row = get<Row>("SELECT * FROM prompt_presets WHERE id = ?", [id]);
  return row ? presetFromRow(row) : undefined;
}

export function upsertPreset(input: Partial<PromptPreset> & { feature: AiFeature; name: string }): PromptPreset {
  const now = nowIso();
  const existing = input.id ? getPreset(input.id) : undefined;
  if (existing) {
    patch("prompt_presets", existing.id, { name: "name", systemPrompt: "system_prompt", userTemplate: "user_template", temperature: "temperature", modelRole: "model_role", enabled: "enabled", novelId: "novel_id" }, input as Record<string, unknown>);
    return getPreset(existing.id)!;
  }
  const p: PromptPreset = {
    id: uid("preset"),
    novelId: input.novelId ?? null,
    feature: input.feature,
    name: input.name,
    systemPrompt: input.systemPrompt ?? "",
    userTemplate: input.userTemplate ?? "",
    temperature: input.temperature ?? 0.8,
    modelRole: input.modelRole ?? "chat",
    isBuiltin: input.isBuiltin ?? false,
    enabled: input.enabled ?? true,
    updatedAt: now,
  };
  run("INSERT INTO prompt_presets (id,novel_id,feature,name,system_prompt,user_template,temperature,model_role,is_builtin,enabled,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)", [
    p.id, p.novelId, p.feature, p.name, p.systemPrompt, p.userTemplate, p.temperature, p.modelRole, p.isBuiltin ? 1 : 0, p.enabled ? 1 : 0, now,
  ]);
  return p;
}

export function deletePreset(id: ID): void {
  run("DELETE FROM prompt_presets WHERE id = ? AND is_builtin = 0", [id]);
}

/** 把内置预设写入数据库。缺少则插入；文案与代码不一致时同步（内置预设在界面里不可编辑）。 */
export function ensureBuiltinPresets(defs: Array<Omit<PromptPreset, "id" | "updatedAt" | "novelId">>): void {
  const existing = new Map(
    listPresets()
      .filter((preset) => preset.isBuiltin && preset.novelId === null)
      .map((preset) => [`${preset.feature}::${preset.name}`, preset]),
  );
  tx(() => {
    for (const def of defs) {
      const key = `${def.feature}::${def.name}`;
      const row = existing.get(key);
      const now = nowIso();
      if (!row) {
        run(
          "INSERT INTO prompt_presets (id,novel_id,feature,name,system_prompt,user_template,temperature,model_role,is_builtin,enabled,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          [uid("preset"), null, def.feature, def.name, def.systemPrompt, def.userTemplate, def.temperature, def.modelRole, 1, def.enabled ? 1 : 0, now],
        );
        continue;
      }
      if (
        row.systemPrompt === def.systemPrompt &&
        row.userTemplate === def.userTemplate &&
        row.temperature === def.temperature &&
        row.modelRole === def.modelRole
      ) {
        continue;
      }
      run(
        "UPDATE prompt_presets SET system_prompt = ?, user_template = ?, temperature = ?, model_role = ?, updated_at = ? WHERE id = ? AND is_builtin = 1",
        [def.systemPrompt, def.userTemplate, def.temperature, def.modelRole, now, row.id],
      );
    }
  });
}

/* ============================== 设置 ============================== */

export function getSettings(): AppSettings {
  const row = get<Row>("SELECT value FROM app_settings WHERE key = 'app'");
  const stored = row ? parseJson<Partial<AppSettings>>(row.value, {}) : {};
  const merged: AppSettings = {
    ...DEFAULT_APP_SETTINGS,
    ...stored,
    defaultContext: { ...DEFAULT_APP_SETTINGS.defaultContext, ...(stored.defaultContext ?? {}) },
    models: unifyModelSettings(stored.models ?? DEFAULT_APP_SETTINGS.models),
    image: { ...DEFAULT_APP_SETTINGS.image, ...(stored.image ?? {}) },
    aiPricing: { ...DEFAULT_APP_SETTINGS.aiPricing, ...(stored.aiPricing ?? {}) },
  };
  merged.defaultContext.contextBudget = Math.min(merged.defaultContext.contextBudget, MAX_CONTEXT_BUDGET);
  merged.defaultContext.maxTokens = Math.min(merged.defaultContext.maxTokens, MAX_OUTPUT_TOKENS);
  return merged;
}

/** 实际生效的 AI 单价：用户填过就用用户的；全 0 时按内置 DeepSeek 官方价目表
 * 取当前时段（高峰/空闲）的价格，用于底栏「预估 ¥x」。缺用户值时不再返回 0。 */
export function getEffectiveAiPricing(settings: AppSettings = getSettings()): AppSettings["aiPricing"] {
  const stored = settings.aiPricing;
  const filled = stored.inputPerMillion > 0 || stored.outputPerMillion > 0 || (stored.cachedInputPerMillion ?? 0) > 0;
  if (filled) return stored;
  const target = settings.models.chat;
  const provider = target.providerId ? getProvider(target.providerId) : undefined;
  // 只有 DeepSeek 官方服务与 harness 通道按 DeepSeek 官方价目计费。
  if (!provider || (provider.kind !== "deepseek" && provider.kind !== "harness")) return stored;
  const model = target.model || provider.models[0]?.id || "";
  return builtinAiPricing(model) ?? stored;
}

export function saveSettings(patchIn: Partial<AppSettings>): AppSettings {
  const next = { ...getSettings(), ...patchIn };
  next.models = unifyModelSettings(next.models);
  run(
    "INSERT INTO app_settings (key,value,updated_at) VALUES ('app',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
    [toJson(next), nowIso()],
  );
  return next;
}

/* ============================== AI 日志 ============================== */

/** 写日志失败计数（本进程）：界面拿它做「这张账可能漏记」的提示，不装作完整。 */
let aiLogFailures = 0;

export function getAiLogFailures(): number {
  return aiLogFailures;
}

export function addAiLog(input: {
  novelId?: ID | null;
  chapterId?: ID | null;
  feature: AiFeature;
  /** 成本归因阶段；不传按 feature 自动推（见 lib/ai/stage.ts） */
  stage?: AiStage;
  provider: string;
  model: string;
  cachedInputTokens?:number;
  cacheReportedInputTokens?:number;
  promptTokens?: number;
  completionTokens?: number;
  latencyMs?: number;
  status?: AiLogStatus;
  error?: string;
  promptPreview?: string;
  responsePreview?: string;
}): void {
  try {
    run(
      `INSERT INTO ai_logs (id,novel_id,chapter_id,feature,stage,provider,model,prompt_tokens,completion_tokens,latency_ms,status,error,prompt_preview,response_preview,created_at,cached_input_tokens,cache_reported_input_tokens)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [uid("log"), input.novelId ?? null, input.chapterId ?? null, input.feature, input.stage ?? stageOfFeature(input.feature), input.provider, input.model, input.promptTokens ?? 0, input.completionTokens ?? 0, input.latencyMs ?? 0, input.status ?? "ok", input.error ?? "", (input.promptPreview ?? "").slice(0, 800), (input.responsePreview ?? "").slice(0, 800), nowIso(), input.cachedInputTokens ?? 0, input.cacheReportedInputTokens ?? 0],
    );
  } catch (error) {
    // 记账失败不能把主流程带崩，但必须留痕：数字少一条比整次调用失败更隐蔽。
    aiLogFailures += 1;
    console.warn("[xxzztai] ai_logs 写入失败", error);
  }
}

export function listAiLogs(limit = 50): AiLog[] {
  return all<Row>("SELECT * FROM ai_logs ORDER BY created_at DESC LIMIT ?", [limit]).map((r) => ({
    id: s(r.id),
    novelId: r.novel_id ? s(r.novel_id) : null,
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    feature: s(r.feature) as AiFeature,
    stage: resolveStage(r.stage, s(r.feature)),
    provider: s(r.provider),
    model: s(r.model),
    promptTokens: n(r.prompt_tokens),
    cachedInputTokens:n(r.cached_input_tokens),cacheReportedInputTokens:n(r.cache_reported_input_tokens),
    completionTokens: n(r.completion_tokens),
    latencyMs: n(r.latency_ms),
    status: s(r.status, "ok") as AiLogStatus,
    error: s(r.error),
    promptPreview: s(r.prompt_preview),
    responsePreview: s(r.response_preview),
    createdAt: s(r.created_at),
  }));
}

/* ============================== 字数统计 ============================== */

function bumpWordSnapshot(delta: number, tokens = 0): void {
  const date = new Date().toISOString().slice(0, 10);
  run(
    `INSERT INTO word_snapshots (date, words, ai_tokens) VALUES (?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET words = words + excluded.words, ai_tokens = ai_tokens + excluded.ai_tokens`,
    [date, delta, tokens],
  );
}

function localDayRange(now = new Date()): { start: string; end: string } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

function tokenBucket(where: string, params: unknown[] = []): { calls: number; promptTokens: number; completionTokens: number;cachedInputTokens:number;cacheReportedInputTokens:number } {
  const row = get<Row>(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(prompt_tokens),0) AS prompt, COALESCE(SUM(completion_tokens),0) AS completion, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(cache_reported_input_tokens),0) AS cache_reported FROM ai_logs ${where}`,
    params,
  );
  return {
    calls: n(row?.calls),
    promptTokens: n(row?.prompt),
    completionTokens: n(row?.completion),
    cachedInputTokens:n(row?.cached),cacheReportedInputTokens:n(row?.cache_reported),
  };
}

export function recordWordDelta(delta: number): void {
  if (!delta) return;
  bumpWordSnapshot(delta, 0);
}

export function recordAiTokens(tokens: number): void {
  if (!tokens) return;
  bumpWordSnapshot(0, tokens);
}

export function getStats(): DashboardStats {
  const totalWords = n(get<{ v: number }>("SELECT COALESCE(SUM(word_count),0) AS v FROM chapters")?.v);
  const chapterCount = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM chapters")?.v);
  const doneChapters = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM chapters WHERE status = 'done'")?.v);
  const novelCount = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM novels")?.v);
  const today = new Date().toISOString().slice(0, 10);
  const todayWords = n(get<{ v: number }>("SELECT COALESCE(words,0) AS v FROM word_snapshots WHERE date = ?", [today])?.v);
  const weekRows = all<Row>("SELECT date, words, ai_tokens FROM word_snapshots ORDER BY date DESC LIMIT 30");
  const weekWords = weekRows.slice(0, 7).reduce((acc, r) => acc + n(r.words), 0);
  // 配图调用没有 token，单独计数；文本的调用数/费用把它排除，避免「N 次调用、0 token」的怪数字。
  const aiCalls = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM ai_logs WHERE feature != 'illustration'")?.v);
  const totals = tokenBucket("WHERE feature != 'illustration'");
  const todayRange = localDayRange();
  const todayAi = tokenBucket("WHERE feature != 'illustration' AND created_at >= ? AND created_at < ?", [todayRange.start, todayRange.end]);
  const illustrations = n(get<{ v: number }>("SELECT COUNT(*) AS v FROM ai_logs WHERE feature = 'illustration' AND status = 'ok'")?.v);
  const todayIllustrations = n(get<{ v: number }>(
    "SELECT COUNT(*) AS v FROM ai_logs WHERE feature = 'illustration' AND status = 'ok' AND created_at >= ? AND created_at < ?",
    [todayRange.start, todayRange.end],
  )?.v);
  const aiTokens = totals.promptTokens + totals.completionTokens;
  const daily = weekRows
    .slice(0, 14)
    .map((r) => ({ date: s(r.date), words: n(r.words), aiTokens: n(r.ai_tokens) }))
    .reverse();
  let streakDays = 0;
  const map = new Map(weekRows.map((r) => [s(r.date), n(r.words)]));
  const cursor = new Date();
  for (let i = 0; i < 365; i++) {
    const key = cursor.toISOString().slice(0, 10);
    if ((map.get(key) ?? 0) > 0) streakDays++;
    else if (i > 0) break;
    cursor.setDate(cursor.getDate() - 1);
  }
  // 阶段分布：只统计文本调用（配图无 token）。排序在后，保持稳定顺序由 UI 决定。
  const stageRows = all<Row>(
    `SELECT stage, COUNT(*) AS calls,
            COALESCE(SUM(prompt_tokens),0) AS prompt_tokens,
            COALESCE(SUM(completion_tokens),0) AS completion_tokens
       FROM ai_logs WHERE feature != 'illustration' GROUP BY stage`,
  );
  const aiByStage: AiStageSpend[] = [];
  for (const row of stageRows) {
    const stage = resolveStage(row.stage, "");
    const promptTokens = n(row.prompt_tokens);
    const completionTokens = n(row.completion_tokens);
    const existing = aiByStage.find((item) => item.stage === stage);
    if (existing) {
      // 同一 stage 的多行（回填把同阶段挤到一行，但理论上仍可能出现空值混排）合并计数。
      existing.calls += n(row.calls);
      existing.promptTokens += promptTokens;
      existing.completionTokens += completionTokens;
      existing.totalTokens = existing.promptTokens + existing.completionTokens;
    } else {
      aiByStage.push({
        stage,
        calls: n(row.calls),
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      });
    }
  }
  aiByStage.sort((left, right) => right.totalTokens - left.totalTokens || right.calls - left.calls);
  return {
    totalWords,
    todayWords,
    weekWords,
    novelCount,
    chapterCount,
    doneChapters,
    aiCalls,
    aiTokens,
    aiPromptTokens: totals.promptTokens,
    aiCachedInputTokens:totals.cachedInputTokens,aiCacheReportedInputTokens:totals.cacheReportedInputTokens,
    aiCompletionTokens: totals.completionTokens,
    todayAiCalls: todayAi.calls,
    todayPromptTokens: todayAi.promptTokens,
    todayCachedInputTokens:todayAi.cachedInputTokens,todayCacheReportedInputTokens:todayAi.cacheReportedInputTokens,
    todayCompletionTokens: todayAi.completionTokens,
    illustrations,
    todayIllustrations,
    aiByStage,
    aiLogFailures: getAiLogFailures(),
    aiPricing: getEffectiveAiPricing(),
    streakDays,
    daily,
    recentNovels: listNovels().slice(0, 4).map((nv) => ({
      id: nv.id, title: nv.title, genre: nv.genre, coverKey: nv.coverKey, updatedAt: nv.updatedAt, wordGoal: nv.wordGoal,
    })),
  };
}

/* ============================== 全文检索 ============================== */

/** 命中处截断：把查询词前后各留一段，避免所有章节摘要都只显示开头 80 字。 */
function matchSnippet(text: string, term: string, before = 30, after = 60): string {
  if (!text) return "";
  const index = term ? text.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (index < 0) return text.slice(0, before + after);
  const start = Math.max(0, index - before);
  const end = Math.min(text.length, index + term.length + after);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

/**
 * 跨表检索。传入 novelId 时只在该作品内检索（写作台的搜索框按作品隔离，
 * 否则多本书库里别的作品会把结果挤满 LIMIT）。
 */
export function search(q: string, novelId?: ID): SearchResult[] {
  const query = q.trim();
  if (!query) return [];
  const like = `%${query.replace(/[%_]/g, "")}%`;
  const items: SearchResult[] = [];
  if (!novelId) {
    for (const r of all<Row>("SELECT id,title,synopsis FROM novels WHERE title LIKE ? OR synopsis LIKE ? LIMIT 10", [like, like])) {
      items.push({ type: "novel", id: s(r.id), novelId: s(r.id), title: s(r.title), snippet: matchSnippet(s(r.synopsis), query) });
    }
  }
  const scope = novelId ? " AND novel_id = ?" : "";
  const scoped = novelId ? [novelId] : [];
  for (const r of all<Row>(`SELECT id,novel_id,title,content FROM chapters WHERE (title LIKE ? OR content LIKE ?)${scope} LIMIT 15`, [like, like, ...scoped])) {
    const plain = s(r.content).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    items.push({ type: "chapter", id: s(r.id), novelId: s(r.novel_id), title: s(r.title), snippet: matchSnippet(plain, query), chapterId: s(r.id) });
  }
  for (const r of all<Row>(`SELECT id,novel_id,name,identity FROM characters WHERE (name LIKE ? OR identity LIKE ?)${scope} LIMIT 10`, [like, like, ...scoped])) {
    const identity = s(r.identity);
    items.push({ type: "character", id: s(r.id), novelId: s(r.novel_id), title: s(r.name), snippet: matchSnippet(identity, query) });
  }
  for (const r of all<Row>(`SELECT id,novel_id,title,summary FROM world_settings WHERE (title LIKE ? OR summary LIKE ?)${scope} LIMIT 10`, [like, like, ...scoped])) {
    items.push({ type: "world", id: s(r.id), novelId: s(r.novel_id), title: s(r.title), snippet: matchSnippet(s(r.summary), query) });
  }
  for (const r of all<Row>(`SELECT id,novel_id,name,summary FROM locations WHERE (name LIKE ? OR summary LIKE ? OR aliases LIKE ?)${scope} LIMIT 10`, [like, like, like, ...scoped])) {
    items.push({ type: "location", id: s(r.id), novelId: s(r.novel_id), title: s(r.name), snippet: matchSnippet(s(r.summary), query) });
  }
  for (const r of all<Row>(`SELECT id,novel_id,chapter_title,chapter_summary FROM story_archives WHERE chapter_summary LIKE ?${scope} LIMIT 10`, [like, ...scoped])) {
    items.push({ type: "archive", id: s(r.id), novelId: s(r.novel_id), title: s(r.chapter_title), snippet: matchSnippet(s(r.chapter_summary), query) });
  }
  return items.slice(0, 40);
}

/* ============================== 故事时间线 & 世界快照 ============================== */

export const DEFAULT_SNAPSHOT_UNIT_DAYS = 30;

function timelineFromRow(row: Row): StoryTimeline {
  return {
    novelId: s(row.novel_id),
    origin: s(row.origin),
    unitDays: Math.max(1, n(row.unit_days, DEFAULT_SNAPSHOT_UNIT_DAYS)),
    updatedAt: s(row.updated_at),
  };
}

/** 没设置过时间线时给一份内存里的默认值（不写库）。 */
export function getTimeline(novelId: ID): StoryTimeline {
  const row = get<Row>("SELECT * FROM story_timelines WHERE novel_id = ?", [novelId]);
  return row
    ? timelineFromRow(row)
    : { novelId, origin: "", unitDays: DEFAULT_SNAPSHOT_UNIT_DAYS, updatedAt: nowIso() };
}

export function saveTimeline(novelId: ID, data: { origin?: string; unitDays?: number }): StoryTimeline {
  const current = getTimeline(novelId);
  const unitDays = data.unitDays === undefined
    ? current.unitDays
    : Math.min(3650, Math.max(1, Math.round(data.unitDays)));
  const origin = data.origin === undefined ? current.origin : data.origin.trim();
  const next: StoryTimeline = { novelId, origin, unitDays, updatedAt: nowIso() };
  run(
    `INSERT INTO story_timelines (novel_id, origin, unit_days, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(novel_id) DO UPDATE SET origin = excluded.origin, unit_days = excluded.unit_days, updated_at = excluded.updated_at`,
    [novelId, next.origin, next.unitDays, next.updatedAt],
  );
  return next;
}

function snapshotFromRow(row: Row): WorldSnapshot {
  const source = s(row.source);
  return {
    id: s(row.id),
    novelId: s(row.novel_id),
    day: n(row.day),
    unitDays: Math.max(1, n(row.unit_days, DEFAULT_SNAPSHOT_UNIT_DAYS)),
    world: s(row.world),
    characters: parseJson<SnapshotEntity[]>(row.characters, []),
    factions: parseJson<SnapshotEntity[]>(row.factions, []),
    relations: parseJson<string[]>(row.relations, []),
    items: parseJson<SnapshotEntity[]>(row.items, []),
    events: parseJson<SnapshotEvent[]>(row.events, []),
    summary: s(row.summary),
    source: source === "carry" || source === "manual" ? source : "ai",
    createdAt: s(row.created_at),
    updatedAt: s(row.updated_at),
  };
}

/** 按天升序；网格视图和「取当前时间点的快照」都依赖这个顺序。 */
export function listSnapshots(novelId: ID): WorldSnapshot[] {
  return all<Row>("SELECT * FROM world_snapshots WHERE novel_id = ? ORDER BY day", [novelId]).map(snapshotFromRow);
}

export function getSnapshot(novelId: ID, day: number): WorldSnapshot | undefined {
  const row = get<Row>("SELECT * FROM world_snapshots WHERE novel_id = ? AND day = ?", [novelId, day]);
  return row ? snapshotFromRow(row) : undefined;
}

/** 某个故事时间点生效的快照：不晚于这一天的最近一份。 */
export function snapshotAt(novelId: ID, day: number): WorldSnapshot | null {
  const row = get<Row>(
    "SELECT * FROM world_snapshots WHERE novel_id = ? AND day <= ? ORDER BY day DESC LIMIT 1",
    [novelId, day],
  );
  return row ? snapshotFromRow(row) : null;
}

export type SnapshotWrite = Omit<WorldSnapshot, "id" | "createdAt" | "updatedAt"> & { id?: ID };

/** 一天一份：同一天的快照重建时就地覆盖，id 保持不变（引用它的 UI 不会失联）。 */
export function upsertSnapshot(input: SnapshotWrite): WorldSnapshot {
  const existing = getSnapshot(input.novelId, input.day);
  const now = nowIso();
  const id = existing?.id ?? input.id ?? uid("snap");
  const createdAt = existing?.createdAt ?? now;
  run(
    `INSERT INTO world_snapshots
       (id,novel_id,day,unit_days,world,characters,factions,relations,items,events,summary,source,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(novel_id, day) DO UPDATE SET
       unit_days = excluded.unit_days, world = excluded.world, characters = excluded.characters,
       factions = excluded.factions, relations = excluded.relations, items = excluded.items,
       events = excluded.events, summary = excluded.summary, source = excluded.source,
       updated_at = excluded.updated_at`,
    [
      id, input.novelId, input.day, Math.max(1, input.unitDays), input.world,
      toJson(input.characters), toJson(input.factions), toJson(input.relations),
      toJson(input.items), toJson(input.events), input.summary, input.source, createdAt, now,
    ],
  );
  return getSnapshot(input.novelId, input.day) ?? { ...input, id, createdAt, updatedAt: now };
}

export function deleteSnapshot(novelId: ID, day: number): void {
  run("DELETE FROM world_snapshots WHERE novel_id = ? AND day = ?", [novelId, day]);
}

/** 清空整部作品的快照（重排时间线后重建时用）。 */
export function clearSnapshots(novelId: ID): void {
  run("DELETE FROM world_snapshots WHERE novel_id = ?", [novelId]);
}

/**
 * 章节排布只影响时间线，不该把正文的 updated_at 推进——那样编辑器里的乐观锁会误报冲突。
 * 所以这里直接改两列，不走 updateChapter。
 */
export function setChapterSchedule(chapterId: ID, startDay: number, durationDays: number): void {
  run("UPDATE chapters SET start_day = ?, duration_days = ? WHERE id = ?", [
    Math.max(-1, Math.round(startDay)),
    Math.max(0, Math.round(durationDays)),
    chapterId,
  ]);
}

/** 按卷章顺序从第 0 天起连续排布；已经设置过的跨度保留。 */
export function autoPlaceChapters(novelId: ID, fallbackDuration: number): number {
  const chapters = listChapters(novelId, false);
  return tx(() => {
    let cursor = 0;
    for (const chapter of chapters) {
      const duration = chapter.durationDays > 0 ? chapter.durationDays : Math.max(1, fallbackDuration);
      setChapterSchedule(chapter.id, cursor, duration);
      cursor += duration;
    }
    return cursor;
  });
}

export function timelineFacts(novelId: ID): TimelineFacts {
  const timeline = getTimeline(novelId);
  const unit = Math.max(1, timeline.unitDays);
  const chapters = listChapters(novelId, false);
  // listChapters 的 index 只在卷内唯一；跨卷章号必须按卷序重算，否则第二卷第一章会显示成「第 1 章」
  const orderIndexById = chapterOrderIndexMap(novelId);
  const schedule: TimelineChapterEntry[] = chapters.map((chapter) => {
    const placed = chapter.startDay >= 0;
    const duration = chapter.durationDays > 0 ? chapter.durationDays : placed ? 1 : 0;
    return {
      chapterId: chapter.id,
      title: chapter.title,
      index: orderIndexById.get(chapter.id) ?? chapter.orderIndex + 1,
      startDay: chapter.startDay,
      durationDays: chapter.durationDays,
      // endDay 是这一章覆盖到的最后一天（含），所以「一章占一格」正好是 [start, start+间隔-1]
      endDay: placed ? chapter.startDay + duration - 1 : 0,
      placed,
      hasMaterial: chapter.summary.trim() !== "" || chapter.wordCount > 0,
    };
  });
  const storyEnd = schedule.reduce((max, entry) => (entry.placed ? Math.max(max, entry.endDay) : max), 0);
  const snapshots = listSnapshots(novelId);
  const latestSnapshotDay = snapshots.length ? snapshots[snapshots.length - 1].day : 0;
  return {
    unitDays: timeline.unitDays,
    origin: timeline.origin,
    latestSnapshotDay,
    storyEnd,
    nextSnapshotDay: Math.floor(latestSnapshotDay / unit) * unit + unit,
    snapshotDays: snapshots.map((snapshot) => snapshot.day),
    gridDays: Array.from({ length: Math.floor(storyEnd / unit) }, (_, index) => (index + 1) * unit),
    schedule,
  };
}

