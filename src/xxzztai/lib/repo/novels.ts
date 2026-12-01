/**
 * 小说写作台数据层 —— 作品、卷、章、大纲。
 * 由 repo.ts 拆分而来：这些工具只在 lib/repo/ 内部使用，对外经 lib/repo 的 barrel 导出。
 */
import { uid, countChars } from "@/lib/ui/cn"
import { recordWordDelta } from "./writing-log"
import { s, n, patch } from "./shared"
import { resolveNovelStatus } from "@/lib/novel-status"
import { Row, parseJson, all, get, nowIso, run, toJson, tx } from "@/lib/db"
import { HOOK_KINDS } from "@/lib/types"
import type { ID, NovelStatus, Novel, Volume, ChapterStatus, Chapter, NovelOutline, VolumeOutline, ScenePlan, ChapterBlueprint, ChapterHook, HookKind } from "@/lib/types"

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
  deadline: "deadline",
  targetChapters: "target_chapters",
  platform: "platform",
  targetReader: "target_reader",
  benchmarkBooks: "benchmark_books",
  updateFreq: "update_freq",
  complianceWords: "compliance_words",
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
    deadline: s(r.deadline),
    targetChapters: n(r.target_chapters, 300),
    platform: s(r.platform),
    targetReader: s(r.target_reader),
    benchmarkBooks: parseJson<string[]>(r.benchmark_books, []),
    updateFreq: s(r.update_freq),
    complianceWords: parseJson<string[]>(r.compliance_words, []),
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
    deadline: input.deadline ?? "",
    targetChapters: input.targetChapters ?? 300,
    platform: input.platform ?? "",
    targetReader: input.targetReader ?? "",
    benchmarkBooks: input.benchmarkBooks ?? [],
    updateFreq: input.updateFreq ?? "",
    complianceWords: input.complianceWords ?? [],
    styleGuide: input.styleGuide ?? "",
    illustrationStyle: input.illustrationStyle ?? "",
    pov: input.pov ?? "第三人称",
    forbiddenWords: input.forbiddenWords ?? [],
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
  };
  run(
    `INSERT INTO novels (id,title,subtitle,author,genre,tags,synopsis,cover_key,status,word_goal,deadline,target_chapters,platform,target_reader,benchmark_books,update_freq,compliance_words,style_guide,illustration_style,pov,forbidden_words,created_at,updated_at,last_opened_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [data.id, data.title, data.subtitle, data.author, data.genre, toJson(data.tags), data.synopsis, data.coverKey, data.status, data.wordGoal, data.deadline, data.targetChapters, data.platform, data.targetReader, toJson(data.benchmarkBooks), data.updateFreq, toJson(data.complianceWords), data.styleGuide, data.illustrationStyle, data.pov, toJson(data.forbiddenWords), now, now, now],
  );
  return data;
}

export function updateNovel(id: ID, data: Partial<Novel>): Novel {
  patch("novels", id, NOVEL_COLS, data as Record<string, unknown>, ["tags", "forbiddenWords", "benchmarkBooks", "complianceWords"]);
  const next = getNovel(id);
  if (!next) throw new Error(`novel not found: ${id}`);
  return next;
}

/** 全书章节数与已定稿数：作品状态的推导口径只依赖这两个数。 */
export function countNovelChapters(novelId: ID): { chapterCount: number; doneChapters: number } {
  const row = get<{ total: number | null; done: number | null }>(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done FROM chapters WHERE novel_id = ?",
    [novelId],
  );
  return { chapterCount: n(row?.total, 0), doneChapters: n(row?.done, 0) };
}

/**
 * 按章节完成度把作品状态落库为「已完结」。
 *
 * 定稿是章节级的，完结是全书级的：最后一章定稿时把作品推到已完结，
 * 某章被改回未定稿时再退回连载中。归档是作者显式终态，不参与推导。
 */
export function syncNovelStatus(novelId: ID): void {
  const novel = getNovel(novelId);
  if (!novel || novel.status === "archived") return;
  const { chapterCount, doneChapters } = countNovelChapters(novelId);
  const next = resolveNovelStatus(novel.status, chapterCount, doneChapters);
  if (next !== novel.status) patch("novels", novelId, NOVEL_COLS, { status: next });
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
  publishedAt: "published_at",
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
    publishedAt: s(r.published_at),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

// List views must not read or serialize every chapter body in a long novel.
const CHAPTER_SUMMARY_COLUMNS = "id, novel_id, volume_id, title, summary, status, order_index, word_count, start_day, duration_days, notes, published_at, created_at, updated_at";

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
    wordCount: countChars(input.content ?? ""),
    startDay: -1,
    durationDays: 0,
    notes: "",
    publishedAt: "",
    createdAt: now,
    updatedAt: now,
  };
  restoreChapter(chapter);
  return chapter;
}

export function restoreChapter(chapter: Chapter): void {
  run(
    `INSERT INTO chapters (id,novel_id,volume_id,title,content,summary,status,order_index,word_count,start_day,duration_days,notes,published_at,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [chapter.id, chapter.novelId, chapter.volumeId, chapter.title, chapter.content, chapter.summary, chapter.status, chapter.orderIndex, chapter.wordCount, chapter.startDay ?? -1, chapter.durationDays ?? 0, chapter.notes, chapter.publishedAt ?? "", chapter.createdAt, chapter.updatedAt],
  );
}

function nextChapterStamp(previous: string): string {
  const previousMs = Date.parse(previous);
  return Number.isFinite(previousMs)
    ? new Date(Math.max(Date.now(), previousMs + 1)).toISOString()
    : nowIso();
}

/**
 * 改章节。正文真的变长/变短时记一笔当天的字数流水（写作统计靠它）。
 *
 * 只在 wordCount 有变化时记账：改标题、挪卷都不算「今天写的字」。
 * 新建章节里的正文由 createChapter 直接写库、不经过这里，所以导入整本书也不会虚增。
 */
export function updateChapter(id: ID, data: Partial<Chapter>): Chapter {
  const current = getChapter(id);
  if (!current) throw new Error(`chapter not found: ${id}`);
  // 只改了正文却没带 wordCount 的调用方，会让字数停在旧值（总数、写作统计、EPUB 一起错）。
  // 这里兜住：有正文就以服务端字数口径重算，调用方传了 wordCount 也不再信任它。
  const nextData = typeof data.content === "string"
    ? { ...data, wordCount: countChars(data.content) }
    : data;
  patch("chapters", id, CHAPTER_COLS, nextData as Record<string, unknown>, [], true, nextChapterStamp(current.updatedAt));
  const next = getChapter(id);
  if (!next) throw new Error(`chapter not found: ${id}`);
  if (next.wordCount !== current.wordCount) recordWordDelta(next.wordCount - current.wordCount, next.novelId);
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
    theme: s(r.theme),
    gain: s(r.gain),
    powerCeiling: s(r.power_ceiling),
    mapChange: s(r.map_change),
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
    keyEvents: [], foreshadowPlan: [], theme: "", gain: "", powerCeiling: "", mapChange: "", updatedAt: now,
  };
  if (persist) run("INSERT INTO volume_outlines (id,volume_id,novel_id,updated_at) VALUES (?,?,?,?)", [data.id, volumeId, data.novelId, now]);
  return data;
}

export function saveVolumeOutline(volumeId: ID, data: Partial<VolumeOutline>): VolumeOutline {
  const current = getVolumeOutline(volumeId);
  patch("volume_outlines", current.id, {
    summary: "summary", arcGoal: "arc_goal", keyEvents: "key_events", foreshadowPlan: "foreshadow_plan",
    theme: "theme", gain: "gain", powerCeiling: "power_ceiling", mapChange: "map_change",
  }, data as Record<string, unknown>, ["keyEvents", "foreshadowPlan"]);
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

/**
 * 章末钩子的历史包袱：0.14.x 存的是 string[]，现在要带类型。
 * 纯字符串按「未分类」读入（不硬猜成悬念），对象缺 kind 同样按未分类；
 * 空文本一律丢弃，避免界面上出现一行空白框。
 */
function normalizeHooks(raw: unknown): ChapterHook[] {
  const list = Array.isArray(raw) ? raw : [];
  const result: ChapterHook[] = [];
  for (const entry of list) {
    if (typeof entry === "string") {
      const text = entry.trim();
      if (text) result.push({ kind: "", text });
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Partial<ChapterHook>;
    const text = typeof record.text === "string" ? record.text.trim() : "";
    if (!text) continue;
    const kind = HOOK_KINDS.includes(record.kind as HookKind) ? (record.kind as HookKind) : "";
    result.push({ kind, text });
  }
  return result;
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
    hooks: normalizeHooks(parseJson<unknown>(r.hooks, [])),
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

