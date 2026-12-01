/**
 * 小说写作台数据层 —— 地点、故事档案。
 * 由 repo.ts 拆分而来：这些工具只在 lib/repo/ 内部使用，对外经 lib/repo 的 barrel 导出。
 */
import { chapterOrderIndexMap, getChapter } from "./novels"
import { uid } from "@/lib/ui/cn"
import { KeptIdentity } from "./codex"
import { s, b, patch, n } from "./shared"
import { Row, parseJson, numOrNull, all, get, nowIso, run, toJson } from "@/lib/db"
import type { ID, LocationKind, Location, ArchiveStatus, StoryArchive } from "@/lib/types"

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
  ledger: "ledger", timeline: "timeline", foreshadows: "foreshadows",
  knowledge: "knowledge", knowledgeUse: "knowledge_use", conflicts: "conflicts",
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
    knowledge: parseJson<NonNullable<StoryArchive["knowledge"]>>(r.knowledge, []),
    knowledgeUse: parseJson<NonNullable<StoryArchive["knowledgeUse"]>>(r.knowledge_use, []),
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
      "characterStates", "settingStates", "ledger", "timeline", "foreshadows", "knowledge", "knowledgeUse", "conflicts",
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
    knowledge: input.knowledge ?? [],
    knowledgeUse: input.knowledgeUse ?? [],
    conflicts: input.conflicts ?? [],
    status: input.status ?? "fresh",
    sourceWordCount: input.sourceWordCount ?? chapter?.wordCount ?? 0,
    generatedBy: input.generatedBy ?? "ai",
    model: input.model ?? "",
    createdAt: now,
    updatedAt: now,
  };
  run(
    `INSERT INTO story_archives (id,novel_id,chapter_id,chapter_title,order_index,chapter_summary,character_states,setting_states,ledger,timeline,foreshadows,knowledge,knowledge_use,conflicts,status,source_word_count,generated_by,model,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [data.id, data.novelId, data.chapterId, data.chapterTitle, data.orderIndex, data.chapterSummary, toJson(data.characterStates), toJson(data.settingStates), toJson(data.ledger), toJson(data.timeline), toJson(data.foreshadows), toJson(data.knowledge ?? []), toJson(data.knowledgeUse ?? []), toJson(data.conflicts), data.status, data.sourceWordCount, data.generatedBy, data.model, now, now],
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
    "characterStates", "settingStates", "ledger", "timeline", "foreshadows", "knowledge", "knowledgeUse", "conflicts",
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

