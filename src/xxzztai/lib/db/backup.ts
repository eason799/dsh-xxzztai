import { randomUUID } from "node:crypto"
import { closeSync, openSync, readFileSync, unlinkSync } from "node:fs"
import path from "node:path"
import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { ApiError } from "@/lib/api-utils"
import { baseUrlError } from "@/lib/ai/provider"
import type { BackupImportResult, BackupPreferences, BackupPreview } from "@/lib/backup-format"
import type { AgentRun } from "@/lib/ai/agent/types"
import type { AiAction } from "@/lib/types"
import { uid } from "@/lib/ui/cn"
import { illustrationsDir, pruneIllustrationFiles, sniffImageMime, writeIllustrationFileSync } from "@/lib/illustrations/storage"
import { applySchemaMigrations, getDb, getDbPath, openBackupDatabase, SCHEMA_VERSION, tx, type DB } from "./index"
import { invalidBackup } from "./backup-file"
import { remapId, restoreActions, restoreAgentRun, restoreRelations } from "./backup-references"
import { sanitizeBackupPreferences, remapBackupPreferences } from "@/lib/backup-preferences"

type Cell = string | number | null
type Row = Record<string, Cell>
type Rows = Record<Table, Row[]>
type Column = { name: string; type: "TEXT" | "INTEGER" | "REAL"; pk: number; notnull: number }

// 单张图上限 8MB、合计上限 24MB：base64 之后 +gzip 大致还原成原尺寸，
// 再大就会撞上 MAX_BACKUP_FILE（31MB），那时提示分批导出更诚实。
const maxImageFileBytes = 8 * 1024 * 1024
const maxEmbeddedImagesBytes = 24 * 1024 * 1024

// Parent tables precede dependents. Book scope follows the owning novel even for chat messages.
const tables = [
  "novels", "novel_word_snapshots", "volumes", "chapters", "illustrations", "chapter_versions", "novel_outlines", "volume_outlines", "chapter_blueprints",
  "characters", "world_settings", "locations", "foreshadows", "world_axioms", "emergence_anchors", "emergence_runs", "emergence_events",
  "story_archives", "setting_assertions", "item_ledger", "chapter_seals", "story_timelines", "world_snapshots", "reader_snapshots", "chat_sessions", "chat_messages", "prompt_presets", "ai_logs", "agent_runs", "codex_order",
  "memory_revisions", "memory_artifacts",
  "providers", "app_settings", "word_snapshots",
] as const
type Table = typeof tables[number]
const globalTables = new Set<Table>(["providers", "app_settings", "word_snapshots"])

interface Snapshot {
  version: 1
  schema: number
  scope: "all" | "books"
  createdAt: string
  includesKeys: boolean
  preferences: BackupPreferences
  rows: Rows
  /** 插图二进制，键是 illustrations.file_name，值是 base64。老备份没有这个键。 */
  files?: Record<string, string>
}

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value))
}

function columns(db: DB, table: Table): Column[] {
  return db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Column[]
}

function withoutImageKey(value: unknown): unknown {
  if (typeof value !== "string" || !value.includes("apiKey")) return value
  try {
    const parsed = JSON.parse(value) as { image?: Record<string, unknown> } | null
    if (!parsed || typeof parsed !== "object" || !parsed.image || typeof parsed.image !== "object") return value
    if (!parsed.image.apiKey) return value
    return JSON.stringify({ ...parsed, image: { ...parsed.image, apiKey: "" } })
  } catch {
    return value
  }
}

/** 备份里的 app_settings 是否还带着明文图像 Key。 */
function hasImageKey(value: unknown): boolean {
  if (typeof value !== "string" || !value.includes("apiKey")) return false
  try {
    const parsed = JSON.parse(value) as { image?: Record<string, unknown> } | null
    const key = parsed && typeof parsed === "object" ? parsed.image?.apiKey : undefined
    return typeof key === "string" && key.trim().length > 0
  } catch {
    return false
  }
}

/** 备份里的 app_settings 是否带着非 http(s) 的图像服务地址（同样会被服务端 fetch）。 */
function settingsBaseUrlError(value: unknown): string | null {
  if (typeof value !== "string" || !value.includes("baseUrl")) return null
  try {
    const parsed = JSON.parse(value) as { image?: Record<string, unknown> } | null
    return parsed && typeof parsed === "object" ? baseUrlError(parsed.image?.baseUrl) : null
  } catch {
    return null
  }
}

/**
 * 恢复不设密码的备份时，若备份里的图像服务与本机现用的一致，
 * 就把本机已有的 Key 填回去，免得恢复一次就得重填密钥（与 providers 的处理对称）。
 */
function withRestoredImageKey(value: unknown, current: unknown): unknown {
  if (typeof value !== "string" || typeof current !== "string") return withoutImageKey(value)
  try {
    const next = JSON.parse(value) as { image?: Record<string, unknown> } | null
    const previous = JSON.parse(current) as { image?: Record<string, unknown> } | null
    if (!next?.image || !previous?.image) return withoutImageKey(value)
    const key = previous.image.apiKey
    if (!key || next.image.apiKey || next.image.baseUrl !== previous.image.baseUrl) return withoutImageKey(value)
    return JSON.stringify({ ...next, image: { ...next.image, apiKey: key } })
  } catch {
    return withoutImageKey(value)
  }
}

function collect(db: DB, novelIds: string[] | null, includesKeys: boolean): Rows {  const ids = novelIds === null ? [] : [JSON.stringify(novelIds)]
  const selected = "SELECT value FROM json_each(?)"
  return Object.fromEntries(tables.map(table => {
    if (novelIds && globalTables.has(table)) return [table, []]
    const filter = novelIds === null ? "" : table === "novels" ? `WHERE id IN (${selected})` :
      table === "chat_messages" ? `WHERE session_id IN (SELECT id FROM chat_sessions WHERE novel_id IN (${selected}))` :
        `WHERE novel_id IN (${selected})`
    // rowid retains the insertion order of rows with equal timestamps (chat history, for example).
    const fields = table === "providers" && !includesKeys
      ? columns(db, table).map(({ name }) => name === "api_key" ? "'' AS api_key" : name).join(",")
      : "*"
    const rows = db.prepare(`SELECT ${fields} FROM ${table} ${filter} ORDER BY rowid`).all(...ids) as Row[]
    if (table !== "app_settings" || includesKeys) return [table, rows]
    return [table, rows.map(row => ({ ...row, value: withoutImageKey(row.value) }))]
  })) as Rows
}

/**
 * 收集插图二进制。文件名就是 `${插图id}.${ext}`（见 illustrations/storage.ts），
 * 文件名在数据库里，字节在磁盘上，所以备份要么连字节一起带走，要么恢复后是空壳。
 * 读不到文件（磁盘上已丢）就跳过：行照旧导出，恢复后显示缺图，不因此让整次备份失败。
 */
function collectIllustrationFiles(rows: Rows): Record<string, string> {
  const files: Record<string, string> = {}
  let total = 0
  for (const row of rows.illustrations) {
    const name = path.basename(String(row.file_name ?? ""))
    if (!name || Object.hasOwn(files, name)) continue
    let bytes: Buffer
    try {
      bytes = readFileSync(path.join(illustrationsDir(), name))
    } catch {
      continue
    }
    total += bytes.length
    if (total > maxEmbeddedImagesBytes) {
      throw new ApiError("插图总量超过单个备份的上限（24MB），请分批导出作品，或用「连同插图导出 ZIP」", 413)
    }
    files[name] = bytes.toString("base64")
  }
  return files
}

/** 校验备份里的图片负载：文件名不许带路径，单张与总量都要限额，base64 必须能还原成图片。 */
function readBackupFiles(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined
  if (!object(value)) throw invalidBackup()
  const files: Record<string, string> = {}
  let total = 0
  for (const [name, data] of Object.entries(value)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/.test(name)) throw invalidBackup()
    if (typeof data !== "string" || !data) throw invalidBackup()
    const bytes = Buffer.from(data, "base64")
    if (!bytes.length || bytes.length > maxImageFileBytes) throw invalidBackup()
    const sniffed = sniffImageMime(new Uint8Array(bytes.subarray(0, 16)))
    if (!/^image\/(png|jpeg|webp)$/.test(sniffed.mime) || !bytes.length) throw invalidBackup()
    total += bytes.length
    if (total > maxEmbeddedImagesBytes) throw invalidBackup()
    files[name] = data
  }
  return files
}

function writeBackupFiles(files: Record<string, string>, rename?: (name: string, bytes: Uint8Array) => string): void {
  for (const [name, data] of Object.entries(files)) {
    const bytes = new Uint8Array(Buffer.from(data, "base64"))
    writeIllustrationFileSync(rename ? rename(name, bytes) : name, bytes)
  }
}

export function selectBackupBooks(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.some(id => typeof id !== "string" || !id || id.length > 160)) {
    throw new ApiError("请至少选择一部作品")
  }
  return [...new Set(value)]
}

export function createSnapshot(novelIds: string[] | null, includesKeys: boolean, preferences: unknown): Snapshot {
  const rows = tx(() => collect(getDb(), novelIds, includesKeys))
  if (novelIds && rows.novels.length !== novelIds.length) throw new ApiError("部分作品已不存在，请刷新后重试", 404)
  return {
    version: 1,
    schema: SCHEMA_VERSION,
    scope: novelIds === null ? "all" : "books",
    createdAt: new Date().toISOString(),
    includesKeys,
    preferences: sanitizeBackupPreferences(preferences, rows.novels.map(row => String(row.id)), novelIds === null),
    rows,
    files: collectIllustrationFiles(rows),
  }
}

function insertRows(db: DB, table: Table, rows: Row[], allowDefaults = false): void {
  const definitions = columns(db, table)
  const names = new Set(definitions.map(column => column.name))
  const statements = new Map<string, ReturnType<DB["prepare"]>>()
  for (const row of rows) {
    if (!object(row) || Object.keys(row).some(name => !names.has(name))) throw invalidBackup()
    const present = definitions.filter(column => Object.hasOwn(row, column.name))
    if (!allowDefaults && present.length !== definitions.length) throw invalidBackup()
    const fields = present.map(column => column.name).join(",")
    let statement = statements.get(fields)
    if (!statement) {
      statement = db.prepare(`INSERT INTO ${table} (${fields}) VALUES (${present.map(() => "?").join(",")})`)
      statements.set(fields, statement)
    }
    const values: SQLInputValue[] = present.map(({ name, type, pk, notnull }) => {
      const value = row[name]
      if (value === null && !pk && !notnull) return value
      if (type === "TEXT" && typeof value === "string" && (!pk || value.length > 0)) return value
      if (type === "INTEGER" && typeof value === "number" && Number.isSafeInteger(value)) return value
      if (type === "REAL" && typeof value === "number" && Number.isFinite(value)) return value
      throw invalidBackup()
    })
    statement.run(...values)
  }
}

const scopedLinks = [
  ["chapters", "volume_id", "volumes"],
  ["volume_outlines", "volume_id", "volumes"],
  ["chapter_blueprints", "chapter_id", "chapters"],
  ["chapter_versions", "chapter_id", "chapters"],
  ["world_settings", "parent_id", "world_settings"],
  ["locations", "parent_id", "locations"],
  ["story_archives", "chapter_id", "chapters"],
  ["chat_sessions", "chapter_id", "chapters"],
  ["emergence_runs", "chapter_id", "chapters"],
  ["emergence_events", "run_id", "emergence_runs"],
  ["emergence_events", "chapter_id", "chapters"],
  ["memory_artifacts", "revision_id", "memory_revisions"],
] as const

function verifyLinks(db: DB): void {
  if (db.prepare("PRAGMA foreign_key_check").get()) throw invalidBackup()
  for (const [table, field, target] of scopedLinks) {
    const invalid = db.prepare(`SELECT 1 FROM ${table} AS source JOIN ${target} AS target
      ON source.${field} = target.id WHERE source.novel_id <> target.novel_id LIMIT 1`).get()
    if (invalid) throw invalidBackup()
  }
}

const jsonArrays: Partial<Record<Table, string[]>> = {
  novels: ["tags", "forbidden_words", "benchmark_books", "compliance_words"],
  novel_outlines: ["subplots", "character_arcs", "world_rules", "hooks"],
  volume_outlines: ["key_events", "foreshadow_plan"],
  chapter_blueprints: ["scenes", "plot_points", "hooks"],
  characters: ["aliases", "tags", "relations", "cognition", "memories", "red_lines"],
  locations: ["aliases", "tags"],
  world_settings: ["tags"],
  story_archives: ["character_states", "setting_states", "ledger", "timeline", "foreshadows", "knowledge", "knowledge_use", "conflicts"],
  emergence_runs: ["candidates"],
  emergence_events: ["actors", "consequences"],
  chat_messages: ["actions"],
  codex_order: ["ids"],
  providers: ["models"],
}

function verifyJson(rows: Rows): void {
  for (const [table, fields] of Object.entries(jsonArrays) as [Table, string[]][]) {
    for (const row of rows[table]) {
      for (const field of fields) {
        // 旧备份没有后来新增的列（如 benchmark_books）：缺列走建表默认值，不算坏数据。
        if (row[field] === undefined || row[field] === null) continue
        if (!Array.isArray(JSON.parse(String(row[field])))) throw invalidBackup()
      }
    }
  }
  for (const row of rows.agent_runs) {
    const run = JSON.parse(String(row.data))
    if (!object(run) || run.id !== row.id || run.novelId !== row.novel_id ||
      !Array.isArray(run.steps) || !Array.isArray(run.references) || !Array.isArray(run.changes) ||
      run.steps.some(step => !object(step)) ||
      run.changes.some(change => !object(change) || typeof change.id !== "string" || !object(change.after))) throw invalidBackup()
  }
  for (const row of rows.app_settings) {
    if (row.key === "app" && !object(JSON.parse(String(row.value)))) throw invalidBackup()
  }
}

export function readSnapshot(value: unknown, encrypted: boolean): Snapshot {
  if (!object(value) || value.version !== 1 || typeof value.schema !== "number" ||
    !Number.isInteger(value.schema) || value.schema < 1 || value.schema > SCHEMA_VERSION) {
    throw new ApiError("此备份版本不受支持，请升级小说写作台后重试")
  }
  if (!object(value.rows) || (value.scope !== "all" && value.scope !== "books") ||
    typeof value.createdAt !== "string" || !Number.isFinite(Date.parse(value.createdAt)) ||
    typeof value.includesKeys !== "boolean" || (value.includesKeys && (!encrypted || value.scope !== "all"))) {
    throw invalidBackup()
  }
  const source = value.rows
  const files = readBackupFiles(value.files)
  if (files && value.scope === "books") {
    // 只挑书的备份不该夹带别的作品的图片：按 illustrations 行白名单检查文件名
    const allowed = new Set((((source.illustrations as Row[] | undefined) ?? []))
      .map(row => path.basename(String(row?.file_name ?? ""))).filter(Boolean))
    if (Object.keys(files).some(name => !allowed.has(name))) throw invalidBackup()
  }
  const older = value.schema < SCHEMA_VERSION
  if (Object.keys(source).some(name => !tables.includes(name as Table))) throw invalidBackup()
  const scratch = openBackupDatabase()
  try {
    scratch.exec("BEGIN; PRAGMA defer_foreign_keys = ON")
    for (const table of tables) {
      const rows = source[table] ?? (older ? [] : undefined)
      if (!Array.isArray(rows)) throw invalidBackup()
      if (value.scope === "books" && (globalTables.has(table) && rows.length || table === "prompt_presets" && rows.some(row => row?.novel_id == null))) {
        throw invalidBackup()
      }
      if (table === "providers" && !value.includesKeys && rows.some(row => row?.api_key)) throw invalidBackup()
      // base_url 会被服务端直接 fetch：备份里夹带的非 http(s) 地址不能进库。
      // harness 通道用 `harness:<route>` 作为内部标记，不走 HTTP，放行。
      if (table === "providers" && rows.some(row => baseUrlError(row?.base_url, row?.kind === "harness" ? "harness" : "deepseek"))) throw invalidBackup()
      if (table === "app_settings" && rows.some(row => settingsBaseUrlError(row?.value))) throw invalidBackup()
      // 老版本导出过带明文图像 Key 的备份，这里兜住，不让它再被当成合法备份继续传播。
      if (table === "app_settings" && !value.includesKeys && rows.some(row => hasImageKey(row?.value))) throw invalidBackup()
      insertRows(scratch, table, rows, older)
    }
    if (older) applySchemaMigrations(scratch, value.schema)
    verifyLinks(scratch)
    scratch.exec("COMMIT")
    const rows = collect(scratch, null, value.includesKeys)
    verifyJson(rows)
    if (value.scope === "books" && !rows.novels.length) throw invalidBackup()
    return {
      version: 1, schema: SCHEMA_VERSION, scope: value.scope, createdAt: value.createdAt,
      includesKeys: value.includesKeys, rows, files,
      preferences: sanitizeBackupPreferences(value.preferences, rows.novels.map(row => String(row.id)), value.scope === "all"),
    }
  } catch {
    throw invalidBackup()
  } finally {
    scratch.close()
  }
}

export function previewSnapshot(snapshot: Snapshot, fingerprint: string): BackupPreview {
  const local = getDb().prepare("SELECT id FROM novels").all()
  const currentIds = new Set(local.map(row => row.id))
  const files = snapshot.files ?? {}
  const counts = new Map<string, BackupPreview["books"][number]>()
  for (const { id, title } of snapshot.rows.novels) {
    counts.set(String(id), { id: String(id), title: String(title), chapters: 0, notes: 0, conversations: 0, images: 0, existing: currentIds.has(id) })
  }
  for (const [field, groups] of [
    ["chapters", ["chapters"]],
    ["notes", ["novel_outlines", "volume_outlines", "chapter_blueprints", "characters", "world_settings", "locations", "foreshadows", "world_axioms", "emergence_runs", "emergence_events", "story_archives"]],
    ["conversations", ["chat_sessions"]],
  ] as const) {
    for (const group of groups) {
      for (const row of snapshot.rows[group]) {
        const book = counts.get(String(row.novel_id))
        if (book) book[field]++
      }
    }
  }
  // 只算真的带了字节的插图：行在、文件丢的记录不该让预览吹成"含 12 张图"。
  for (const row of snapshot.rows.illustrations) {
    const book = counts.get(String(row.novel_id))
    if (book && Object.hasOwn(files, path.basename(String(row.file_name ?? "")))) book.images++
  }
  return {
    scope: snapshot.scope, createdAt: snapshot.createdAt, books: [...counts.values()],
    localBooks: local.length, includesKeys: snapshot.includesKeys, images: Object.keys(files).length, fingerprint,
  }
}

function selectRows(rows: Rows, selected: Set<string>): Rows {
  const sessions = new Set(rows.chat_sessions.filter(row => selected.has(String(row.novel_id))).map(row => row.id))
  return Object.fromEntries(tables.map(table => [
    table, globalTables.has(table) ? [] : rows[table].filter(row =>
      table === "chat_messages" ? sessions.has(row.session_id) :
        selected.has(String(table === "novels" ? row.id : row.novel_id))),
  ])) as Rows
}

const rowLinks = ["id", "novel_id", "volume_id", "chapter_id", "parent_id", "session_id", "run_id", "revision_id", "planted_chapter_id", "payoff_chapter_id"]

function copyIds(rows: Rows): Map<string, string> {
  const ids = new Map<string, string>()
  const add = (id: string) => {
    // Older backups can omit prefixes. Preserve them when present for existing UI links.
    if (!ids.has(id)) ids.set(id, uid(/^([a-z]+)_/i.exec(id)?.[1] ?? "import"))
  }
  for (const table of tables) {
    for (const row of rows[table]) if (typeof row.id === "string") add(row.id)
  }
  for (const row of rows.agent_runs) {
    const run = JSON.parse(String(row.data)) as AgentRun
    for (const change of run.changes) {
      add(change.id)
      // A deleted chapter is absent from the table but an applied proposal can restore it.
      if (change.chapterDirectory?.kind === "delete" && change.state === "applied" && change.appliedId) add(change.appliedId)
      if (change.chapterPair?.kind === "merge" && change.state === "applied") add(change.chapterPair.second.id)
    }
  }
  return ids
}

function prepareRow(table: Table, source: Row, ids: Map<string, string>): Row {
  const row = { ...source }
  for (const key of rowLinks) {
    const value = row[key]
    if (typeof value === "string") row[key] = remapId(value, ids)
  }
  if (ids.size && table === "characters") row.relations = JSON.stringify(restoreRelations(JSON.parse(String(row.relations)), ids))
  if (ids.size && table === "codex_order") {
    row.ids = JSON.stringify((JSON.parse(String(row.ids)) as string[]).map(id => remapId(id, ids)))
  }
  if (table === "agent_runs") {
    const run = JSON.parse(String(row.data)) as AgentRun
    if (ids.size || run.status === "running") row.data = JSON.stringify(restoreAgentRun(run, ids))
  }
  if (table === "chat_messages") {
    if (ids.size) row.actions = JSON.stringify(restoreActions(JSON.parse(String(row.actions)) as AiAction[], ids))
    if (row.status === "streaming") row.status = "aborted"
  }
  return row
}

function recoverySnapshot(): string {
  const name = `xxzztai-before-restore-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.db`
  const file = path.join(path.dirname(getDbPath()), name)
  const reader = new DatabaseSync(getDbPath(), { readOnly: true })
  let created = false
  try {
    // 恢复前备份在写事务里做，读连接也要给等待窗口，否则并发写会让 VACUUM INTO 直接失败。
    reader.exec("PRAGMA busy_timeout = 5000")
    closeSync(openSync(file, "wx", 0o600))
    created = true
    reader.prepare("VACUUM INTO ?").run(file)
    return name
  } catch {
    if (created) {
      try { unlinkSync(file) } catch { /* best effort */ }
    }
    throw new ApiError("无法创建恢复前备份，恢复已停止", 500)
  } finally {
    reader.close()
  }
}

/**
 * copy 语义：新插入的插图要落在自己的文件名上（`${新id}.${ext}`），
 * 否则两次导入共享同一张图，删掉其中一张会把另一张的文件一起删掉。
 * 备份里没带这张图的字节时清空 file_name——宁可在界面上显示缺图，
 * 也不要留一条指向原作品文件、会被原作品删除动作牵连的引用。
 */
function copyIllustrationFiles(source: Row[], prepared: Row[], files: Record<string, string>): void {
  prepared.forEach((row, index) => {
    const original = path.basename(String(source[index]?.file_name ?? ""))
    const data = original ? files[original] : undefined
    if (!data) {
      row.file_name = ""
      return
    }
    const bytes = new Uint8Array(Buffer.from(data, "base64"))
    const fileName = `${String(row.id)}.${sniffImageMime(bytes).ext}`
    writeIllustrationFileSync(fileName, bytes)
    row.file_name = fileName
  })
}

/**
 * Insert selected books from a validated snapshot. The caller owns the
 * transaction: demo seeding runs inside tx(), while restore wraps the same
 * import in its own transaction together with a recovery snapshot.
 * `importSnapshot` 的 copy 分支必须自己套一层 tx()——否则多书导入写到一半
 * 失败（磁盘满、SQLITE_BUSY）会留下半部书和孤儿行。tx() 可重入，播种路径不受影响。
 */
export function insertSelectedSnapshot(snapshot: Snapshot, selected: string[]): { novelIds: string[]; sourceNovelIds: string[]; books: number; ids: Map<string, string> } {
  const rows = selectRows(snapshot.rows, new Set(selected))
  if (rows.novels.length !== selected.length) throw new ApiError("部分作品已不存在，请刷新后重试", 404)
  const sourceNovelIds = rows.novels.map(row => String(row.id))
  const ids = copyIds(rows)
  const novelIds: string[] = []
  for (const table of tables) {
    const prepared = rows[table].map(source => prepareRow(table, source, ids))
    if (table === "novels") novelIds.push(...prepared.map(row => String(row.id)))
    if (table === "illustrations") copyIllustrationFiles(rows.illustrations, prepared, snapshot.files ?? {})
    insertRows(getDb(), table, prepared)
  }
  return { novelIds, sourceNovelIds, books: rows.novels.length, ids }
}

export function importSnapshot(snapshot: Snapshot, selected: string[] | null): BackupImportResult {
  if (!selected && snapshot.scope !== "all") throw new ApiError("仅整库备份支持整库恢复")
  if (selected) {
    return tx(() => {
      const { sourceNovelIds, books, ids } = insertSelectedSnapshot(snapshot, selected)
      return {
        books,
        preferences: remapBackupPreferences(snapshot.preferences, sourceNovelIds, ids, false),
      }
    })
  }
  const rows = snapshot.rows
  const ids = new Map<string, string>()
  const db = getDb()
  const destinationKeys = new Map<string, Row>()
  let destinationSettings: unknown
  let recoveryFile: string | undefined
  db.exec("BEGIN IMMEDIATE")
  try {
    db.exec("PRAGMA defer_foreign_keys = ON")
    recoveryFile = recoverySnapshot()
    if (!snapshot.includesKeys) {
      for (const row of db.prepare("SELECT id,kind,base_url,api_key FROM providers").all() as Row[]) {
        destinationKeys.set(String(row.id), row)
      }
      // 不设密码的备份不带图像 Key；恢复时按同样的规则把本机 Key 接回去。
      const settingsRow = db.prepare("SELECT value FROM app_settings WHERE key = 'app'").get() as Row | undefined
      if (settingsRow) destinationSettings = settingsRow.value
    }
    for (const table of [...tables].reverse()) db.exec(`DELETE FROM ${table}`)
    // archive_jobs 是派生队列（章节定稿即入队），不随备份导出，所以恢复后要清空：
    // 否则旧队列行会指向已经被这次恢复换掉的章节，界面显示一条永远跑不完的任务。
    db.exec("DELETE FROM archive_jobs")
    for (const table of tables) {
      const prepared = rows[table].map(source => {
        const row = prepareRow(table, source, ids)
        if (table === "providers" && !snapshot.includesKeys) {
          const existing = destinationKeys.get(String(row.id))
          if (existing?.kind === row.kind && existing?.base_url === row.base_url) row.api_key = existing.api_key
        }
        if (table === "app_settings" && !snapshot.includesKeys) {
          row.value = withRestoredImageKey(row.value, destinationSettings) as Cell
        }
        return row
      })
      insertRows(db, table, prepared)
    }
    // 图片在事务内落盘：事务回滚时数据库回到原样，磁盘上新写的图下次恢复会被清掉。
    if (snapshot.files) writeBackupFiles(snapshot.files)
    db.exec("COMMIT")
  } catch (error) {
    db.exec("ROLLBACK")
    if (error instanceof ApiError) throw error
    throw new ApiError("无法写入备份，原有数据已保留", 500)
  }
  if (snapshot.files) {
    // 恢复了带图的整库备份：没人引用的旧图移进 illustrations-retired-<时间戳>（数据目录同级）。
    // 只在这一种情况下动它们——恢复老备份（没有图片负载）不碰任何文件，避免误伤用户手动放进目录的图。
    const keep = new Set((db.prepare("SELECT file_name FROM illustrations").all() as Row[])
      .map(row => path.basename(String(row.file_name ?? ""))).filter(Boolean))
    try {
      pruneIllustrationFiles(keep)
    } catch {
      /* 移不走不影响这次恢复的结果 */
    }
  }
  return {
    books: rows.novels.length,
    recoveryFile,
    preferences: remapBackupPreferences(snapshot.preferences, rows.novels.map(row => String(row.id)), ids, true),
  }
}
