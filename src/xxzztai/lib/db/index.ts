import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { countChars } from "@/lib/text/count";
import { resolveDbPath } from "./data-path.mjs";

/**
 * SQLite 访问层（使用 Node 内置 node:sqlite，零原生依赖）
 * - 数据库文件默认在系统用户数据目录（见 data-path.mjs），可用 XXZZTAI_DB_PATH 覆盖
 * - 单例 + WAL + 外键约束 + user_version 版本化迁移
 */

// v2 的表定义。发布后，地点表的结构变更放在新的迁移里。
const LOCATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS locations (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES locations(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  kind TEXT NOT NULL DEFAULT 'other',
  importance TEXT NOT NULL DEFAULT 'medium',
  summary TEXT NOT NULL DEFAULT '',
  sensory TEXT NOT NULL DEFAULT '',
  layout TEXT NOT NULL DEFAULT '',
  occupants TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  story_role TEXT NOT NULL DEFAULT '',
  current_state TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  ai_visible INTEGER NOT NULL DEFAULT 1,
  reveal_at_chapter INTEGER,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_locations_novel ON locations(novel_id);
`;

const CHAPTER_VERSION_SCHEMA = `
CREATE TABLE IF NOT EXISTS chapter_versions (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  chapter_title TEXT NOT NULL,
  content TEXT NOT NULL,
  word_count INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('manual', 'before_restore')),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chapter_versions_chapter ON chapter_versions(chapter_id, created_at DESC);
`;

/** 涌现机制：世界公理 + 候选推演 + 正典事件流（含角色提议与事件回写）。 */
const EMERGENCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS world_axioms (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'axiom',
  precision TEXT NOT NULL DEFAULT 'core',
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  order_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_axioms_novel ON world_axioms(novel_id, order_index);

CREATE TABLE IF NOT EXISTS emergence_runs (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  catalyst TEXT NOT NULL DEFAULT '',
  candidates TEXT NOT NULL DEFAULT '[]',
  proposals TEXT NOT NULL DEFAULT '[]',
  mode TEXT NOT NULL DEFAULT 'balanced',
  status TEXT NOT NULL DEFAULT 'open',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  from_event_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_emergence_runs_novel ON emergence_runs(novel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS emergence_events (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES emergence_runs(id) ON DELETE SET NULL,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  parent_event_id TEXT,
  title TEXT NOT NULL,
  actors TEXT NOT NULL DEFAULT '[]',
  description TEXT NOT NULL DEFAULT '',
  causality TEXT NOT NULL DEFAULT '',
  world_delta TEXT NOT NULL DEFAULT '',
  place TEXT NOT NULL DEFAULT '',
  story_time TEXT NOT NULL DEFAULT '',
  consequences TEXT NOT NULL DEFAULT '[]',
  effects TEXT NOT NULL DEFAULT '[]',
  effects_applied_at TEXT,
  source TEXT NOT NULL DEFAULT 'adopted',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_emergence_events_novel ON emergence_events(novel_id, created_at DESC);
`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS novels (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  genre TEXT NOT NULL DEFAULT '玄幻',
  tags TEXT NOT NULL DEFAULT '[]',
  synopsis TEXT NOT NULL DEFAULT '',
  cover_key TEXT NOT NULL DEFAULT 'ink',
  status TEXT NOT NULL DEFAULT 'draft',
  word_goal INTEGER NOT NULL DEFAULT 1000000,
  target_chapters INTEGER NOT NULL DEFAULT 300,
  style_guide TEXT NOT NULL DEFAULT '',
  illustration_style TEXT NOT NULL DEFAULT '',
  pov TEXT NOT NULL DEFAULT '',
  forbidden_words TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_opened_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_novels_updated ON novels(updated_at DESC);

CREATE TABLE IF NOT EXISTS volumes (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  order_index INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_volumes_novel ON volumes(novel_id, order_index);

CREATE TABLE IF NOT EXISTS chapters (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  volume_id TEXT REFERENCES volumes(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  order_index INTEGER NOT NULL DEFAULT 0,
  word_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chapters_novel ON chapters(novel_id, order_index);
CREATE INDEX IF NOT EXISTS idx_chapters_volume ON chapters(volume_id, order_index);

${CHAPTER_VERSION_SCHEMA}

CREATE TABLE IF NOT EXISTS novel_outlines (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL UNIQUE REFERENCES novels(id) ON DELETE CASCADE,
  premise TEXT NOT NULL DEFAULT '',
  theme TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT '',
  main_plot TEXT NOT NULL DEFAULT '',
  subplots TEXT NOT NULL DEFAULT '[]',
  character_arcs TEXT NOT NULL DEFAULT '[]',
  world_rules TEXT NOT NULL DEFAULT '[]',
  ending TEXT NOT NULL DEFAULT '',
  hooks TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS volume_outlines (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL UNIQUE REFERENCES volumes(id) ON DELETE CASCADE,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  summary TEXT NOT NULL DEFAULT '',
  arc_goal TEXT NOT NULL DEFAULT '',
  key_events TEXT NOT NULL DEFAULT '[]',
  foreshadow_plan TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chapter_blueprints (
  id TEXT PRIMARY KEY,
  chapter_id TEXT NOT NULL UNIQUE REFERENCES chapters(id) ON DELETE CASCADE,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  goal TEXT NOT NULL DEFAULT '',
  pov TEXT NOT NULL DEFAULT '',
  conflict TEXT NOT NULL DEFAULT '',
  emotional_arc TEXT NOT NULL DEFAULT '',
  scenes TEXT NOT NULL DEFAULT '[]',
  plot_points TEXT NOT NULL DEFAULT '[]',
  hooks TEXT NOT NULL DEFAULT '[]',
  suspense TEXT NOT NULL DEFAULT 'medium',
  twist TEXT NOT NULL DEFAULT 'medium',
  target_words INTEGER NOT NULL DEFAULT 2500,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  role TEXT NOT NULL DEFAULT 'supporting',
  gender TEXT NOT NULL DEFAULT '',
  age TEXT NOT NULL DEFAULT '',
  identity TEXT NOT NULL DEFAULT '',
  appearance TEXT NOT NULL DEFAULT '',
  personality TEXT NOT NULL DEFAULT '',
  goals TEXT NOT NULL DEFAULT '',
  secrets TEXT NOT NULL DEFAULT '',
  arc TEXT NOT NULL DEFAULT '',
  speech_style TEXT NOT NULL DEFAULT '',
  speech_profile TEXT NOT NULL DEFAULT '{}',
  self_narrative TEXT NOT NULL DEFAULT '',
  fear TEXT NOT NULL DEFAULT '',
  obsession TEXT NOT NULL DEFAULT '',
  bias TEXT NOT NULL DEFAULT '',
  hidden_desire TEXT NOT NULL DEFAULT '',
  cognition TEXT NOT NULL DEFAULT '[]',
  memories TEXT NOT NULL DEFAULT '[]',
  debts TEXT NOT NULL DEFAULT '[]',
  relations TEXT NOT NULL DEFAULT '[]',
  current_state TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  location TEXT NOT NULL DEFAULT '',
  ai_visible INTEGER NOT NULL DEFAULT 1,
  reveal_at_chapter INTEGER,
  tags TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_characters_novel ON characters(novel_id);

CREATE TABLE IF NOT EXISTS world_settings (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES world_settings(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'custom',
  importance TEXT NOT NULL DEFAULT 'medium',
  summary TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  ai_visible INTEGER NOT NULL DEFAULT 1,
  reveal_at_chapter INTEGER,
  order_index INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_world_novel ON world_settings(novel_id, order_index);

CREATE TABLE IF NOT EXISTS foreshadows (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  planted_chapter_id TEXT,
  payoff_chapter_id TEXT,
  status TEXT NOT NULL DEFAULT 'planted',
  priority TEXT NOT NULL DEFAULT 'normal',
  expected_payoff TEXT NOT NULL DEFAULT '',
  planted_beat TEXT NOT NULL DEFAULT '',
  payoff_beat TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_foreshadows_novel ON foreshadows(novel_id, status);

CREATE TABLE IF NOT EXISTS reader_snapshots (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  readers INTEGER NOT NULL DEFAULT 0,
  completion_rate INTEGER NOT NULL DEFAULT 0,
  favorites INTEGER NOT NULL DEFAULT 0,
  recorded_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE(novel_id, chapter_id)
);
CREATE INDEX IF NOT EXISTS idx_reader_snapshots_novel ON reader_snapshots(novel_id);

CREATE TABLE IF NOT EXISTS illustrations (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'scene',
  prompt TEXT NOT NULL DEFAULT '',
  negative_prompt TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  base_url TEXT NOT NULL DEFAULT '',
  width INTEGER NOT NULL DEFAULT 1024,
  height INTEGER NOT NULL DEFAULT 1024,
  file_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ready',
  error TEXT NOT NULL DEFAULT '',
  source_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_illustrations_novel ON illustrations(novel_id, chapter_id, created_at);

${EMERGENCE_SCHEMA}

${LOCATION_SCHEMA}

CREATE TABLE IF NOT EXISTS story_archives (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  order_index INTEGER NOT NULL DEFAULT 0,
  chapter_summary TEXT NOT NULL DEFAULT '',
  character_states TEXT NOT NULL DEFAULT '[]',
  setting_states TEXT NOT NULL DEFAULT '[]',
  ledger TEXT NOT NULL DEFAULT '[]',
  timeline TEXT NOT NULL DEFAULT '[]',
  foreshadows TEXT NOT NULL DEFAULT '[]',
  knowledge TEXT NOT NULL DEFAULT '[]',
  knowledge_use TEXT NOT NULL DEFAULT '[]',
  conflicts TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'fresh',
  source_word_count INTEGER NOT NULL DEFAULT 0,
  generated_by TEXT NOT NULL DEFAULT 'ai',
  model TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_archives_novel ON story_archives(novel_id, order_index);
CREATE INDEX IF NOT EXISTS idx_archives_chapter ON story_archives(chapter_id);

CREATE TABLE IF NOT EXISTS setting_assertions (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  subject_kind TEXT NOT NULL DEFAULT 'custom',
  subject_name TEXT NOT NULL DEFAULT '',
  predicate TEXT NOT NULL DEFAULT '',
  value TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  quote TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'confirmed',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assertions_novel ON setting_assertions(novel_id, created_at);

CREATE TABLE IF NOT EXISTS item_ledger (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  item_name TEXT NOT NULL DEFAULT '',
  holder_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT 'acquired',
  quantity INTEGER NOT NULL DEFAULT 1,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  quote TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_item_ledger_novel ON item_ledger(novel_id, created_at);

CREATE TABLE IF NOT EXISTS chapter_seals (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  chapter_title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  word_count INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  sealed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chapter_seals_novel ON chapter_seals(novel_id, sealed_at);
CREATE INDEX IF NOT EXISTS idx_chapter_seals_chapter ON chapter_seals(chapter_id, sealed_at);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '新对话',
  agent_id TEXT NOT NULL DEFAULT 'supervisor',
  mode TEXT NOT NULL DEFAULT 'chat',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_novel ON chat_sessions(novel_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  actions TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'complete',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  usage TEXT,
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON chat_messages(session_id, created_at);

CREATE TABLE IF NOT EXISTS providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  models TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS prompt_presets (
  id TEXT PRIMARY KEY,
  novel_id TEXT REFERENCES novels(id) ON DELETE CASCADE,
  feature TEXT NOT NULL,
  name TEXT NOT NULL,
  system_prompt TEXT NOT NULL DEFAULT '',
  user_template TEXT NOT NULL DEFAULT '',
  temperature REAL NOT NULL DEFAULT 0.8,
  model_role TEXT NOT NULL DEFAULT 'chat',
  is_builtin INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prompts_feature ON prompt_presets(feature, enabled);

CREATE TABLE IF NOT EXISTS ai_logs (
  id TEXT PRIMARY KEY,
  novel_id TEXT,
  chapter_id TEXT,
  feature TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',
  error TEXT NOT NULL DEFAULT '',
  prompt_preview TEXT NOT NULL DEFAULT '',
  response_preview TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_logs_created ON ai_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_logs_novel ON ai_logs(novel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS word_snapshots (
  date TEXT PRIMARY KEY,
  words INTEGER NOT NULL DEFAULT 0,
  ai_tokens INTEGER NOT NULL DEFAULT 0
);
/* 按作品的字数流水：写作统计「按作品切分」只看这张表（0.9.0 起开始记） */
CREATE TABLE IF NOT EXISTS novel_word_snapshots (
  date TEXT NOT NULL,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  words INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (date, novel_id)
);
CREATE INDEX IF NOT EXISTS idx_novel_word_snapshots_novel ON novel_word_snapshots(novel_id, date);
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_novel ON agent_runs(novel_id, created_at DESC);
`;

export type DB = DatabaseSync;

let dbInstance: DB | null = null;

function columnsOf(db: DB, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
}

/**
 * 按 PRAGMA user_version 顺序执行的迁移；MIGRATIONS[i] 把库从版本 i 升到 i + 1。
 * 以后改表结构只追加新迁移，不要修改已发布的迁移。
 * 整次升级使用一个事务，迁移函数只负责修改表和数据。
 */
const MIGRATIONS: ((db: DB) => void)[] = [
  // v1：基线。补齐版本化之前开发期数据库缺少的列。
  (db) => {
    const logColumns = columnsOf(db, "ai_logs");
    for (const column of ["cached_input_tokens", "cache_reported_input_tokens"]) {
      if (!logColumns.has(column)) db.exec(`ALTER TABLE ai_logs ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
    }
    if (!columnsOf(db, "world_settings").has("importance")) {
      db.exec("ALTER TABLE world_settings ADD COLUMN importance TEXT NOT NULL DEFAULT 'medium'");
    }
  },
  // v2：地点卡。场景发生的地方，和世界观里的规则、势力分开存。
  (db) => {
    db.exec(LOCATION_SCHEMA);
  },
  // v3：世界观不再有「地点」分类。原来的地点设定并进地点卡，避免和地点两套并存。
  (db) => {
    const rows = db.prepare("SELECT * FROM world_settings WHERE category = 'geography'").all() as {
      id: string; novel_id: string; parent_id: string | null; title: string; importance: string | null;
      summary: string | null; content: string | null; tags: string | null; ai_visible: number | null;
      reveal_at_chapter: number | null; pinned: number | null; created_at: string; updated_at: string;
    }[];
    const novelById = new Map(rows.map((row) => [row.id, row.novel_id]));
    // 旧地点没有类型字段，按名字推断类型，原有层级在第二轮恢复。
    const kindOfName = (title: string): string => {
      if (/[国朝邦]$/.test(title)) return "country";
      if (/[州郡府省县地区]$/.test(title)) return "region";
      if (/[镇乡]$/.test(title)) return "town";
      if (/[村]$/.test(title)) return "village";
      if (/[渡口关驿]$/.test(title)) return "route";
      if (/[宫殿楼阁塔寺]$/.test(title)) return "building";
      if (/[城]$/.test(title)) return "city";
      return "region";
    };
    const insert = db.prepare(
      `INSERT INTO locations (id,novel_id,name,kind,importance,summary,sensory,tags,ai_visible,reveal_at_chapter,pinned,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (const row of rows) {
      const importance = row.importance === "high" || row.importance === "low" ? row.importance : "medium";
      insert.run(
        row.id, row.novel_id, row.title, kindOfName(row.title), importance,
        row.summary ?? "", row.content ?? "", row.tags ?? "[]",
        row.ai_visible ?? 1, row.reveal_at_chapter, row.pinned ?? 0, row.created_at, row.updated_at,
      );
    }
    // 目标行全部写入后再补父级，外键校验就不依赖旧行的读取顺序。
    const setParent = db.prepare("UPDATE locations SET parent_id = ? WHERE id = ?");
    for (const row of rows) {
      if (row.parent_id && novelById.get(row.parent_id) === row.novel_id) {
        setParent.run(row.parent_id, row.id);
      }
    }
    db.exec("UPDATE world_settings SET parent_id = NULL WHERE parent_id IN (SELECT id FROM world_settings WHERE category = 'geography')");
    db.exec("DELETE FROM world_settings WHERE category = 'geography'");
  },
  // v4：地点改成层级。旧的 settlement 现在拆成 city / town / village，统一并入 town，作者再按需改。
  (db) => {
    db.exec("UPDATE locations SET kind = 'town' WHERE kind = 'settlement'");
  },
  // v5：章纲加节奏标记（悬念 / 转折强度）。旧章纲一律按「中」起步，作者逐章改。
  (db) => {
    const blueprintColumns = columnsOf(db, "chapter_blueprints");
    if (!blueprintColumns.has("suspense")) {
      db.exec("ALTER TABLE chapter_blueprints ADD COLUMN suspense TEXT NOT NULL DEFAULT 'medium'");
    }
    if (!blueprintColumns.has("twist")) {
      db.exec("ALTER TABLE chapter_blueprints ADD COLUMN twist TEXT NOT NULL DEFAULT 'medium'");
    }
  },
  // v6：写作台资料列表的顺序独立于卡片内容和父级。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS codex_order (
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      group_key TEXT NOT NULL,
      ids TEXT NOT NULL,
      PRIMARY KEY (novel_id, group_key)
    )`);
  },
  // v7：章节正文版本历史。
  (db) => {
    db.exec(CHAPTER_VERSION_SCHEMA);
  },
  // v8：伏笔纪律。优先级分档与预期回收章，支撑推进间隔提醒与台账清理。
  (db) => {
    const columns = columnsOf(db, "foreshadows");
    if (!columns.has("priority")) db.exec("ALTER TABLE foreshadows ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'");
    if (!columns.has("expected_payoff")) db.exec("ALTER TABLE foreshadows ADD COLUMN expected_payoff TEXT NOT NULL DEFAULT ''");
  },
  // v9：涌现机制。世界公理（约束基座）、候选推演（runs，candidates 存 JSON）、正典事件流（events）。
  (db) => {
    db.exec(EMERGENCE_SCHEMA);
  },
  // v10：涌现第二阶段——角色隐性层与认知记忆。角色开始基于自己的（而非作者的）视角行动。
  (db) => {
    const columns = columnsOf(db, "characters");
    const add = (column: string, ddl: string) => {
      if (!columns.has(column)) db.exec(`ALTER TABLE characters ADD COLUMN ${column} ${ddl}`);
    };
    add("self_narrative", "TEXT NOT NULL DEFAULT ''");
    add("fear", "TEXT NOT NULL DEFAULT ''");
    add("obsession", "TEXT NOT NULL DEFAULT ''");
    add("bias", "TEXT NOT NULL DEFAULT ''");
    add("cognition", "TEXT NOT NULL DEFAULT '[]'");
    add("memories", "TEXT NOT NULL DEFAULT '[]'");
  },
  // v11：涌现机制的完整闭环——逐角色提议（proposals）、干预档位（mode）、
  // 事件因果锚点（parent_event_id）与回写清单（effects / effects_applied_at）。
  (db) => {
    const runColumns = columnsOf(db, "emergence_runs");
    if (!runColumns.has("proposals")) db.exec("ALTER TABLE emergence_runs ADD COLUMN proposals TEXT NOT NULL DEFAULT '[]'");
    if (!runColumns.has("mode")) db.exec("ALTER TABLE emergence_runs ADD COLUMN mode TEXT NOT NULL DEFAULT 'balanced'");
    const eventColumns = columnsOf(db, "emergence_events");
    if (!eventColumns.has("parent_event_id")) db.exec("ALTER TABLE emergence_events ADD COLUMN parent_event_id TEXT");
    if (!eventColumns.has("effects")) db.exec("ALTER TABLE emergence_events ADD COLUMN effects TEXT NOT NULL DEFAULT '[]'");
    if (!eventColumns.has("effects_applied_at")) db.exec("ALTER TABLE emergence_events ADD COLUMN effects_applied_at TEXT");
  },
  // v12：角色智能体六层结构——隐性欲望（自己不承认的推力）与关系债（承诺 / 亏欠 / 秘密 / 恩情 / 怨恨）。
  (db) => {
    const columns = columnsOf(db, "characters");
    const add = (column: string, ddl: string) => {
      if (!columns.has(column)) db.exec(`ALTER TABLE characters ADD COLUMN ${column} ${ddl}`);
    };
    add("hidden_desire", "TEXT NOT NULL DEFAULT ''");
    add("debts", "TEXT NOT NULL DEFAULT '[]'");
  },
  // v13：动机分层的短周期层（临时情绪 + 权重）与作者叙事重力锚点（软约束，不是结局）。
  (db) => {
    const columns = columnsOf(db, "characters");
    const add = (column: string, ddl: string) => {
      if (!columns.has(column)) db.exec(`ALTER TABLE characters ADD COLUMN ${column} ${ddl}`);
    };
    add("emotion", "TEXT NOT NULL DEFAULT ''");
    add("emotion_weight", "INTEGER NOT NULL DEFAULT 0");
    db.exec(`CREATE TABLE IF NOT EXISTS emergence_anchors (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      anchor_constraint TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      order_index INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_anchors_novel ON emergence_anchors(novel_id, order_index)");
  },
  // v14：故事时间线 + 网格世界快照。章节排到「第 N 天」，每满一个间隔落一份世界快照，
  // 写作时把当前时间点生效的快照注进上下文。只加表加列，不动既有数据。
  (db) => {
    const chapterColumns = columnsOf(db, "chapters");
    if (!chapterColumns.has("start_day")) db.exec("ALTER TABLE chapters ADD COLUMN start_day INTEGER NOT NULL DEFAULT -1");
    if (!chapterColumns.has("duration_days")) db.exec("ALTER TABLE chapters ADD COLUMN duration_days INTEGER NOT NULL DEFAULT 0");
    db.exec(`CREATE TABLE IF NOT EXISTS story_timelines (
      novel_id TEXT PRIMARY KEY REFERENCES novels(id) ON DELETE CASCADE,
      origin TEXT NOT NULL DEFAULT '',
      unit_days INTEGER NOT NULL DEFAULT 30,
      updated_at TEXT NOT NULL
    )`);
    db.exec(`CREATE TABLE IF NOT EXISTS world_snapshots (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      day INTEGER NOT NULL,
      unit_days INTEGER NOT NULL DEFAULT 30,
      world TEXT NOT NULL DEFAULT '',
      characters TEXT NOT NULL DEFAULT '[]',
      factions TEXT NOT NULL DEFAULT '[]',
      relations TEXT NOT NULL DEFAULT '[]',
      items TEXT NOT NULL DEFAULT '[]',
      events TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'ai',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (novel_id, day)
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_snapshots_novel_day ON world_snapshots(novel_id, day)");
  },
  // v15：记忆修订与产物收据。采纳或撤回候选时各写一条 revision；失败事务不递增。
  // run_id 不建外键：审计要在候选运行记录被清理后仍能回查。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS memory_revisions (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      run_id TEXT,
      revision INTEGER NOT NULL,
      operation TEXT NOT NULL,
      entity_kind TEXT NOT NULL DEFAULT '',
      target_id TEXT,
      summary TEXT NOT NULL DEFAULT '',
      before TEXT NOT NULL DEFAULT '{}',
      after TEXT NOT NULL DEFAULT '{}',
      receipt TEXT NOT NULL DEFAULT '{}',
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (novel_id, revision)
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_revisions_novel ON memory_revisions(novel_id, revision DESC)");
    db.exec(`CREATE TABLE IF NOT EXISTS memory_artifacts (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      revision_id TEXT NOT NULL REFERENCES memory_revisions(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_artifacts_revision ON memory_artifacts(revision_id, kind)");
  },
  // v16：语言基因卡（F5）。角色说话的句式节奏、口头禅、禁说词与标志性小动作，
  // 存 JSON；additive 加列，兼容已有数据库文件，旧角色读出空对象。
  (db) => {
    const columns = columnsOf(db, "characters");
    if (!columns.has("speech_profile")) {
      db.exec("ALTER TABLE characters ADD COLUMN speech_profile TEXT NOT NULL DEFAULT '{}'");
    }
  },
  // v17：章纲分场从「地点字符串数组」升级为 ScenePlan[]；把旧数据就地补成结构化场景。
  (db) => {
    const rows = db.prepare("SELECT id, scenes FROM chapter_blueprints").all() as {
      id: string; scenes: string | null;
    }[];
    const normalize = db.prepare("UPDATE chapter_blueprints SET scenes = ? WHERE id = ?");
    for (const row of rows) {
      let parsed: unknown = [];
      try { parsed = row.scenes ? JSON.parse(row.scenes) : []; } catch { parsed = []; }
      if (!Array.isArray(parsed)) parsed = [];
      const scenes = (parsed as unknown[]).map((entry, index) => {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const scene = entry as Record<string, unknown>;
          return {
            id: typeof scene.id === "string" && scene.id ? scene.id : `scene_${index + 1}`,
            title: typeof scene.title === "string" ? scene.title : "",
            summary: typeof scene.summary === "string" ? scene.summary : "",
            purpose: typeof scene.purpose === "string" ? scene.purpose : "",
            characters: Array.isArray(scene.characters) ? scene.characters.map((c) => String(c)) : [],
            location: typeof scene.location === "string" ? scene.location : "",
            emotion: typeof scene.emotion === "string" ? scene.emotion : "",
          };
        }
        const title = String(entry ?? "");
        return {
          id: `scene_${index + 1}`,
          title,
          summary: "",
          purpose: "",
          characters: [],
          location: title,
          emotion: "",
        };
      });
      normalize.run(JSON.stringify(scenes), row.id);
    }
  },
  // v18：档案抽取队列。章节定稿（status=done）即入队，宿主内串行抽取；
  // 失败/中断的行留在表里可见、可重试，不会因为「作者忘了点提取」而永久缺账。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS archive_jobs (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL UNIQUE REFERENCES chapters(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_archive_jobs_novel ON archive_jobs(novel_id, status)");
  },
  // v19：伏笔绑到章纲的具体节拍（目标 / 情节节点 / 分场 / 章末钩子原文）。
  // 只存原文快照，不存下标——章纲改字后旧绑定会自然失配，界面上提示重绑即可。
  (db) => {
    const columns = new Set(
      (db.prepare("PRAGMA table_info(foreshadows)").all() as { name: string }[]).map((row) => row.name),
    );
    if (!columns.has("planted_beat")) db.exec("ALTER TABLE foreshadows ADD COLUMN planted_beat TEXT NOT NULL DEFAULT ''");
    if (!columns.has("payoff_beat")) db.exec("ALTER TABLE foreshadows ADD COLUMN payoff_beat TEXT NOT NULL DEFAULT ''");
  },
  // v20：正文按需配图。图片文件放在数据库同目录的 illustrations/ 下，
  // 表里只存相对文件名；不把二进制塞进 DB，避免备份与查询被大 BLOB 拖慢。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS illustrations (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      chapter_id TEXT REFERENCES chapters(id) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'scene',
      prompt TEXT NOT NULL DEFAULT '',
      negative_prompt TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      base_url TEXT NOT NULL DEFAULT '',
      width INTEGER NOT NULL DEFAULT 1024,
      height INTEGER NOT NULL DEFAULT 1024,
      file_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ready',
      error TEXT NOT NULL DEFAULT '',
      source_text TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_illustrations_novel ON illustrations(novel_id, chapter_id, created_at)");
  },
  // v21：插图比例可选 + 画风下沉到作品。已生成的插图都是 1024×1024 方形，
  // 尺寸本来就记在 width/height 里，不需要回填；画风留空表示沿用全局默认。
  (db) => {
    const columns = columnsOf(db, "novels");
    if (!columns.has("illustration_style")) {
      db.exec("ALTER TABLE novels ADD COLUMN illustration_style TEXT NOT NULL DEFAULT ''");
    }
  },
  // v22：成本账加阶段（规划/起草/打磨/审查/记忆/设定同步/配图/对话）。
  // 存量行按 feature 回填同一套映射，避免「升级后旧数据全落 other」让分布图不可信；
  // 映射写在 SQL 里是刻意的——迁移必须能独立跑完，不依赖 JS 侧的 feature 表。
  (db) => {
    const columns = columnsOf(db, "ai_logs");
    if (!columns.has("stage")) {
      db.exec("ALTER TABLE ai_logs ADD COLUMN stage TEXT NOT NULL DEFAULT ''");
    }
    db.exec(`UPDATE ai_logs SET stage = CASE
      WHEN feature IN ('outline-novel','outline-volume','outline-chapter','imitate','titles','synopsis','emergence') THEN 'planning'
      WHEN feature IN ('continue','expand') THEN 'draft'
      WHEN feature IN ('polish','rewrite','deai','style-extract','style-merge') THEN 'polish'
      WHEN feature IN ('diagnose','consistency-check','pacing') THEN 'review'
      WHEN feature IN ('chapter-summary','chapter-sync','world-snapshot') THEN 'memory'
      WHEN feature IN ('character-card','world-card','foreshadow-card','archive-extract') THEN 'entities'
      WHEN feature = 'illustration' THEN 'illustration'
      WHEN feature IN ('chat','custom') THEN 'conversation'
      ELSE 'other' END
      WHERE stage = ''`);
  },
  // v23：正文检索走 FTS5（trigram），不再对 chapters.content 做全表 LIKE。
  // 外部内容表：正文只存一份，索引用触发器跟着 chapters 增删改同步；
  // 老库升级后先 rebuild 一次，把已有正文灌进索引。
  (db) => {
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS chapters_fts USING fts5(
      title, content,
      content='chapters', content_rowid='rowid',
      tokenize='trigram'
    )`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS chapters_fts_ai AFTER INSERT ON chapters BEGIN
      INSERT INTO chapters_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
    END`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS chapters_fts_ad AFTER DELETE ON chapters BEGIN
      INSERT INTO chapters_fts(chapters_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
    END`);
    db.exec(`CREATE TRIGGER IF NOT EXISTS chapters_fts_au AFTER UPDATE OF title, content ON chapters BEGIN
      INSERT INTO chapters_fts(chapters_fts, rowid, title, content) VALUES ('delete', old.rowid, old.title, old.content);
      INSERT INTO chapters_fts(rowid, title, content) VALUES (new.rowid, new.title, new.content);
    END`);
    db.exec("INSERT INTO chapters_fts(chapters_fts) VALUES ('rebuild')");
  },
  // v24：按作品的字数流水（写作统计「按作品切分」与 CSV 导出靠它）
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS novel_word_snapshots (
      date TEXT NOT NULL,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      words INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (date, novel_id)
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_novel_word_snapshots_novel ON novel_word_snapshots(novel_id, date)");
  },
  // v25：目标截止日期（写作目标提醒用它算「今天该写到哪儿」）
  (db) => {
    const novelColumns = columnsOf(db, "novels");
    if (!novelColumns.has("deadline")) db.exec("ALTER TABLE novels ADD COLUMN deadline TEXT NOT NULL DEFAULT ''");
  },
  // v26：推演起点落库。此前「从此节点重推」的起点只活在面板的组件状态里，
  // 推演一成功就被清空，于是采纳时写不进 parentEventId——因果链接不上。
  // 起点必须跟着 run 一起存，采纳时从 run 上读。老库全是 NULL（等价旧行为）。
  (db) => {
    const runColumns = columnsOf(db, "emergence_runs");
    if (!runColumns.has("from_event_id")) db.exec("ALTER TABLE emergence_runs ADD COLUMN from_event_id TEXT");
  },
  // v27：世界涌现的时空一致性——角色有了生/死/失踪与当前位置，
  // 正典事件记下「在哪里、故事内什么时候」发生。老数据默认在场、位置为空。
  (db) => {
    const charColumns = columnsOf(db, "characters");
    if (!charColumns.has("status")) db.exec("ALTER TABLE characters ADD COLUMN status TEXT NOT NULL DEFAULT 'active'");
    if (!charColumns.has("location")) db.exec("ALTER TABLE characters ADD COLUMN location TEXT NOT NULL DEFAULT ''");
    const eventColumns = columnsOf(db, "emergence_events");
    if (!eventColumns.has("place")) db.exec("ALTER TABLE emergence_events ADD COLUMN place TEXT NOT NULL DEFAULT ''");
    if (!eventColumns.has("story_time")) db.exec("ALTER TABLE emergence_events ADD COLUMN story_time TEXT NOT NULL DEFAULT ''");
  },
  // v28：投稿口径——平台 / 读者 / 对标 / 更新节奏。
  // 此前这些只在作者脑子里，每次开新会话都要重新交代，AI 也就拿不到「按平台尺度写」的输入。
  (db) => {
    const columns = columnsOf(db, "novels");
    if (!columns.has("platform")) db.exec("ALTER TABLE novels ADD COLUMN platform TEXT NOT NULL DEFAULT ''");
    if (!columns.has("target_reader")) db.exec("ALTER TABLE novels ADD COLUMN target_reader TEXT NOT NULL DEFAULT ''");
    if (!columns.has("benchmark_books")) db.exec("ALTER TABLE novels ADD COLUMN benchmark_books TEXT NOT NULL DEFAULT '[]'");
    if (!columns.has("update_freq")) db.exec("ALTER TABLE novels ADD COLUMN update_freq TEXT NOT NULL DEFAULT ''");
  },
  // v29：卷纲补四个连载刻度——卷主题 / 卷收获 / 实力上限 / 换地图。
  // 战力膨胀与「换地图没交代」是长篇最常见的两种崩法，只靠简介一句话记不住。
  (db) => {
    const columns = columnsOf(db, "volume_outlines");
    if (!columns.has("theme")) db.exec("ALTER TABLE volume_outlines ADD COLUMN theme TEXT NOT NULL DEFAULT ''");
    if (!columns.has("gain")) db.exec("ALTER TABLE volume_outlines ADD COLUMN gain TEXT NOT NULL DEFAULT ''");
    if (!columns.has("power_ceiling")) db.exec("ALTER TABLE volume_outlines ADD COLUMN power_ceiling TEXT NOT NULL DEFAULT ''");
    if (!columns.has("map_change")) db.exec("ALTER TABLE volume_outlines ADD COLUMN map_change TEXT NOT NULL DEFAULT ''");
  },
  // v30：过审追加词表——平台退稿回传的具体词，粘作品设置里就参与全稿扫描。
  // 内置词表只收通用高风险词，每家平台的雷区不同，退稿之后要能复盘。
  (db) => {
    const columns = columnsOf(db, "novels");
    if (!columns.has("compliance_words")) db.exec("ALTER TABLE novels ADD COLUMN compliance_words TEXT NOT NULL DEFAULT '[]'");
  },
  // v31：读者数据快照——平台后台的追读 / 完读 / 收藏，手动录入后用相邻章追读差算弃书点。
  // 一本书每章一条，重录即覆盖（UNIQUE novel_id + chapter_id）。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS reader_snapshots (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      chapter_id TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
      readers INTEGER NOT NULL DEFAULT 0,
      completion_rate INTEGER NOT NULL DEFAULT 0,
      favorites INTEGER NOT NULL DEFAULT 0,
      recorded_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      UNIQUE(novel_id, chapter_id)
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_reader_snapshots_novel ON reader_snapshots(novel_id)");
  },
  // v32：发布台账——定稿不等于发布，上架日期单独记，存稿天数与断更预警都从这里算。
  (db) => {
    const columns = columnsOf(db, "chapters");
    if (!columns.has("published_at")) db.exec("ALTER TABLE chapters ADD COLUMN published_at TEXT NOT NULL DEFAULT ''");
  },
  // v33：角色行为红线——「绝不会做」的事逐条写下来，审校的 P0 检查才有对照物。
  (db) => {
    const columns = columnsOf(db, "characters");
    if (!columns.has("red_lines")) db.exec("ALTER TABLE characters ADD COLUMN red_lines TEXT NOT NULL DEFAULT '[]'");
  },
  // v34：字数口径统一为「含标点」，并把存量重算一遍。
  // 旧口径只数汉字与西文词，3000 字的成稿读作 2750 左右，而平台后台按含标点计——
  // 作者拿本机的数字去对「还差多少字」永远对不上，只能自己加回去。
  // 重算是覆盖写，天然幂等；`chapter_versions` 一起算，历史快照的字数才和新正文可比。
  // 两处刻意不动：`word_snapshots` / `novel_word_snapshots` 是逐日增量，凭空补一笔
  // 等于宣称今天写了几十万字；`story_archives.source_word_count` 记录的是抽取当时的
  // 正文规模，档案对应的正文可能已经被改过，用今天的章节字数重算会把历史写错。
  (db) => {
    const recount = (table: "chapters" | "chapter_versions") => {
      const rows = db.prepare(`SELECT id, content, word_count AS wordCount FROM ${table}`).all() as {
        id: string;
        content: string | null;
        wordCount: number;
      }[];
      const update = db.prepare(`UPDATE ${table} SET word_count = ? WHERE id = ?`);
      for (const row of rows) {
        const next = countChars(String(row.content ?? ""));
        if (next !== Number(row.wordCount)) update.run(next, row.id);
      }
    };
    recount("chapters");
    recount("chapter_versions");
  },
  // v35：认知账本——这一章谁对「什么」由不知到知 / 由知到误 / 忘掉 / 纠正，逐章记账。
  // 存进档案而不是单开一张表：账本本来就是「一章一章读出来的」，档案重抽一次账就跟着重算一次，
  // 不会出现「正文改了、账本还留着旧事件」的双写不一致。旧档案按空数组读入。
  // knowledge_use 记的是正文里角色动用某条认知的地方（逐字引文），供知情权越界比对。
  (db) => {
    const columns = columnsOf(db, "story_archives");
    if (!columns.has("knowledge")) db.exec("ALTER TABLE story_archives ADD COLUMN knowledge TEXT NOT NULL DEFAULT '[]'");
    if (!columns.has("knowledge_use")) db.exec("ALTER TABLE story_archives ADD COLUMN knowledge_use TEXT NOT NULL DEFAULT '[]'");
  },
  // v36：设定断言——作者亲手签的「某主体在某个属性上是什么」，是自由文本设定里唯一能被机器
  // 确定性比对的一块：两条同主体同谓词、值不同的断言必然互斥，存疑的一律交作者裁决。
  // 表由基础 schema 的 CREATE TABLE IF NOT EXISTS 一并建好，这里再补一次是为了让迁移本身
  // 可独立执行（备份恢复会先灌数据再跑迁移，缺表时旧备份也能补上）。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS setting_assertions (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      subject_kind TEXT NOT NULL DEFAULT 'custom',
      subject_name TEXT NOT NULL DEFAULT '',
      predicate TEXT NOT NULL DEFAULT '',
      value TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
      quote TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'confirmed',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_assertions_novel ON setting_assertions(novel_id, created_at)");
  },
  // v37：物品账本——记录「谁在第几章拿到 / 丢掉什么」，持有量按章序累加投影，
  // 不缓存总数（缓存就会和正文脱节）。重复获得检查靠这张账本 + 闭集触发词，
  // 没有账本就无从比对，这也是它此前一直标 🔴 的原因。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS item_ledger (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      item_name TEXT NOT NULL DEFAULT '',
      holder_name TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL DEFAULT 'acquired',
      quantity INTEGER NOT NULL DEFAULT 1,
      chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
      quote TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_item_ledger_novel ON item_ledger(novel_id, created_at)");
  },
  // v38：章节封存版本——追加式快照，入库即算 sha256，之后每次读取都能复算证明没被改过。
  // 同一章可以有多份（改稿后再封），旧的一份既不删除也不改写：不可变靠的是「只增不改」，
  // 不是靠一张 CHECK 约束喊口号。
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS chapter_seals (
      id TEXT PRIMARY KEY,
      novel_id TEXT NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
      chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
      chapter_title TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      word_count INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      sealed_at TEXT NOT NULL
    )`);
    db.exec("CREATE INDEX IF NOT EXISTS idx_chapter_seals_novel ON chapter_seals(novel_id, sealed_at)");
    db.exec("CREATE INDEX IF NOT EXISTS idx_chapter_seals_chapter ON chapter_seals(chapter_id, sealed_at)");
  },
];

export const SCHEMA_VERSION = MIGRATIONS.length;

function readUserVersion(db: DB): number {
  return Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
}

/** Scratch database for validating backup rows against the actual schema. */
export function openBackupDatabase(): DB {
  const db = new DatabaseSync(":memory:");
  // 外键必须在这里就打开：备份导入用 `PRAGMA defer_foreign_keys = ON` 把校验推迟到
  // 事务末尾（行是乱序插入的，父级可能后到），而 defer_foreign_keys 只在
  // foreign_keys 已启用时才有意义。不开的话那条语句是空操作，
  // 全靠后面 verifyLinks() 的 foreign_key_check 兜底——现在是两道一起挡。
  db.exec("PRAGMA foreign_keys = ON");
  db.exec(SCHEMA);
  applySchemaMigrations(db, 0);
  return db;
}

export function applySchemaMigrations(db: DB, from: number): void {
  for (let step = from; step < SCHEMA_VERSION; step += 1) MIGRATIONS[step](db);
}

const KEEP_MIGRATION_BACKUPS = 3;
const NEWER_DATABASE_ERROR = "数据库由更新版本的小说写作台创建，请升级小说写作台后再打开";

/** VACUUM INTO includes committed changes in the WAL. */
function backupBeforeMigrate(db: DB, dbPath: string, from: number): void {
  const dir = path.dirname(dbPath);
  const base = path.basename(dbPath, path.extname(dbPath));
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  const target = path.join(dir, `${base}.backup-v${from}-${stamp}-${randomUUID()}.db`);
  try {
    db.prepare("VACUUM INTO ?").run(target);
  } catch {
    throw new Error("无法创建升级前的数据库备份，升级已停止。请检查磁盘空间和数据库目录的写入权限后重试");
  }
}

function pruneMigrationBackups(dbPath: string): void {
  const dir = path.dirname(dbPath);
  const base = path.basename(dbPath, path.extname(dbPath));
  try {
    const prefix = `${base}.backup-v`;
    const stale = fs
      .readdirSync(dir)
      .filter((name) => name.startsWith(prefix) && /^\d+-\d{8}(?:-\d{6}|T\d{9}Z-[a-f0-9-]{36})\.db$/.test(name.slice(prefix.length)))
      .map((name) => ({ name, time: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.time - a.time)
      .slice(KEEP_MIGRATION_BACKUPS);
    for (const file of stale) fs.unlinkSync(path.join(dir, file.name));
  } catch {
    /* 清理旧备份失败无所谓，下次迁移再清 */
  }
}

function migrate(db: DB, dbPath: string): void {
  const current = readUserVersion(db);
  if (current > SCHEMA_VERSION) {
    throw new Error(NEWER_DATABASE_ERROR);
  }
  db.exec("PRAGMA foreign_keys = ON");
  if (current === SCHEMA_VERSION) return;

  const fresh = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1").get();
  if (!fresh) backupBeforeMigrate(db, dbPath, current);

  db.exec("PRAGMA journal_mode = WAL");
  db.exec("BEGIN IMMEDIATE");
  try {
    // Another process may have completed the upgrade while this process was taking a backup.
    const version = readUserVersion(db);
    if (version > SCHEMA_VERSION) {
      throw new Error(NEWER_DATABASE_ERROR);
    }
    if (version < SCHEMA_VERSION) {
      db.exec(SCHEMA);
      applySchemaMigrations(db, version);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  if (!fresh) pruneMigrationBackups(dbPath);
}

/** 当前进程实际使用的数据库文件绝对路径 */
let pluginDbPath: { file: string; custom: boolean } | undefined;

export function setPluginDbPath(file: string, custom: boolean): void {
  pluginDbPath = { file, custom };
}

export function hasCustomDbPath(): boolean {
  return pluginDbPath?.custom ?? Boolean(process.env.XXZZTAI_DB_PATH?.trim());
}

/**
 * 关闭单例连接（测试收尾、宿主退出）。
 * Windows 上文件被连接占着就删不掉临时库，收尾时得先关。
 */
export function closeDb(): void {
  if (!dbInstance) return;
  try {
    dbInstance.close();
  } catch {
    /* 已经关了就不用管 */
  }
  dbInstance = null;
}

export function getDbPath(): string {
  return pluginDbPath?.file ?? resolveDbPath();
}

export function getDb(): DB {
  if (dbInstance) return dbInstance;
  const dbPath = getDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  // 两个 Harness 窗口/进程共用一个 DSH_HOME 时，写事务会立刻撞 SQLITE_BUSY；
  // 给 SQLite 五秒等待窗口，别让一次并发写入直接变成 500。迁移里的 BEGIN IMMEDIATE 也吃这个设置。
  db.exec("PRAGMA busy_timeout = 5000");
  try {
    migrate(db, dbPath);
  } catch (err) {
    db.close();
    throw err;
  }
  dbInstance = db;
  return db;
}

/* ---------------- 查询辅助 ---------------- */

export type Row = Record<string, unknown>;

export function all<T = Row>(sql: string, params: unknown[] = []): T[] {
  const stmt = getDb().prepare(sql);
  return stmt.all(...(params as never[])) as T[];
}

export function get<T = Row>(sql: string, params: unknown[] = []): T | undefined {
  const stmt = getDb().prepare(sql);
  return stmt.get(...(params as never[])) as T | undefined;
}

export function run(sql: string, params: unknown[] = []) {
  const stmt = getDb().prepare(sql);
  return stmt.run(...(params as never[]));
}

export function exec(sql: string) {
  getDb().exec(sql);
}

/**
 * 简单事务包装。
 *
 * 可重入：已经在事务里时直接执行函数体，不再开第二个事务。
 * 否则「删示例书」这类调用（内部再调带事务的 repo 函数）会因为
 * "cannot start a transaction within a transaction" 整条失败。
 */
let txDepth = 0;
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) return fn();
  const db = getDb();
  // IMMEDIATE：立刻拿写锁，避免 deferred 事务在升级为写事务时撞上 SQLITE_BUSY。
  db.exec("BEGIN IMMEDIATE");
  txDepth += 1;
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    // 事务可能已经被 SQLite 自己回滚过了，这里再 ROLLBACK 会抛
    // "cannot rollback - no transaction is active"，把原始错误盖掉。
    try {
      db.exec("ROLLBACK");
    } catch {
      /* 已经没有活动事务，保留原始错误 */
    }
    throw err;
  } finally {
    txDepth -= 1;
  }
}

/* ---------------- 序列化辅助 ---------------- */

export function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.length === 0) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function toJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function boolOf(value: unknown): boolean {
  return value === 1 || value === true || value === "1";
}

export function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
