/**
 * 用真实示例作品跑一次「按章对齐」对照（只读：把库拷到临时目录再查）。
 *
 * 用法：
 *   node scripts/demo-align-check.mjs "C:\Users\Administrator\.dsh\xxzztai\xxzztai.db" "雾港无灯"
 *
 * 做两件事：
 * 1. 对同一角色在不同章，打印「当前（第N章末）」到底取了哪一章的状态、有没有落到未对齐兜底；
 * 2. 在副本上给一条认知加 fromChapter，验证它在早章消失、晚章出现（真库不动）。
 */
import { mkdtemp, copyFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Readable } from "node:stream"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const sourceDb = process.argv[2]
const novelTitle = process.argv[3] ?? "雾港无灯"
if (!sourceDb) {
  console.error("用法：node scripts/demo-align-check.mjs <真实库路径> [作品名]")
  process.exit(1)
}

const dir = await mkdtemp(path.join(tmpdir(), "xxzztai-demo-"))
const dbPath = path.join(dir, "demo.db")
await copyFile(sourceDb, dbPath)
for (const suffix of ["-wal", "-shm"]) {
  try {
    await stat(`${sourceDb}${suffix}`)
    await copyFile(`${sourceDb}${suffix}`, `${dbPath}${suffix}`)
  } catch {
    // 没有 WAL 侧文件就跳过
  }
}

process.env.XXZZTAI_DB_PATH = dbPath
process.env.DSH_HOME = dir
delete process.env.DEEPSEEK_API_KEY

const host = await import(pathToFileURL(path.join(root, "dist", "host.js")).href)
const plugin = host.default ?? host
const ctx = {
  get(name) {
    if (name === "connection") return { requestRejection: () => null }
    if (name === "credentials") return { resolve: async () => ({ value: "demo-check" }) }
    return undefined
  },
}
plugin.apply(ctx)
const handler = host.createHttpHandler(ctx)

function call(method, url, body) {
  const req = Readable.from(body ? [Buffer.from(body)] : [])
  req.method = method
  req.url = url
  req.headers = body ? { "content-type": "application/json" } : {}
  const chunks = []
  const res = {
    statusCode: 0,
    setHeader() {},
    write(chunk) { chunks.push(Buffer.from(chunk)); return true },
    end(chunk) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    },
    on() {},
    off() {},
    get destroyed() { return false },
    get headersSent() { return false },
  }
  return handler(req, res).then(() => ({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }))
}

async function api(method, route, body) {
  const result = await call(method, `/xxzztai/api${route}`, body === undefined ? undefined : JSON.stringify(body))
  return { ...result, data: JSON.parse(result.body || "{}") }
}

function characterSection(text) {
  const blocks = text.split(/\n\n+/)
  const block = blocks.find((item) => item.startsWith("【角色资料】"))
  return block ? block.split("\n").slice(1).filter((line) => line.startsWith("- ")) : []
}

function stateOfLine(line) {
  const archive = line.match(/当前（第([0-9]+)章末）：([^；]*)；?/)
  if (archive) return { kind: "archive", chapter: Number(archive[1]), text: archive[2] }
  if (line.includes("本章之前的档案里没有他的状态记录")) return { kind: "suppressed", text: "" }
  const plain = line.match(/当前：([^；]*)；?/)
  if (plain) return { kind: "card", text: plain[1] }
  return { kind: "none" }
}

function cognitionOfLine(line) {
  const match = line.match(/认知（谁知道什么[^）]*）：(.*)$/)
  return match ? match[1] : ""
}

const novels = (await api("GET", "/novels")).data.items
const novel = novels.find((item) => item.title === novelTitle)
if (!novel) {
  console.error(`书架上没有《${novelTitle}》，现有：${novels.map((item) => item.title).join("、")}`)
  process.exit(1)
}
const tree = (await api("GET", `/novels/${novel.id}/tree`)).data
const chapters = [
  ...tree.volumes.flatMap((volume) => volume.chapters.map((chapter) => ({ chapter, volume: volume.title }))),
  ...tree.looseChapters.map((chapter) => ({ chapter, volume: "未分卷" })),
]
console.log(`《${novel.title}》 章节 ${chapters.length} 卷 ${tree.volumes.length}`)

const config = {
  includeCharacters: true,
  characterDetail: "full",
  includeArchives: true,
  includeChapterSummaries: 1,
  includeAxioms: true,
  includeForeshadows: true,
}

async function promptAt(index) {
  const target = chapters[index - 1]
  const result = await api("POST", "/ai/context", { novelId: novel.id, chapterId: target.chapter.id, context: config })
  const lines = characterSection(result.data.text)
  return { index, title: target.chapter.title, text: result.data.text, chars: lines.map((line) => {
    const name = line.slice(2).split("：")[0]
    return { name, line, state: stateOfLine(line), cognition: cognitionOfLine(line) }
  }) }
}

const picks = [1, 2, 5, 10, 20, 40, chapters.length]
const taken = [...new Set(picks.filter((index) => index >= 1 && index <= chapters.length))]
const snapshots = []
for (const index of taken) snapshots.push(await promptAt(index))

const names = [...new Set(snapshots.flatMap((snapshot) => snapshot.chars.map((char) => char.name)))]

console.log("\n== 一、状态取到了哪一章（当前（第N章末））==")
const header = ["角色", ...taken.map((index) => `第${index}章`)].join(" | ")
console.log(header)
for (const name of names) {
  const cells = taken.map((index) => {
    const snapshot = snapshots.find((item) => item.index === index)
    const char = snapshot.chars.find((item) => item.name === name)
    if (!char) return "（不在场）"
    if (char.state.kind === "archive") return `第${char.state.chapter}章末`
    if (char.state.kind === "suppressed") return "未登记"
    if (char.state.kind === "card") return "角色卡原值"
    return "无状态"
  })
  console.log([name, ...cells].join(" | "))
}

const tally = { archive: 0, suppressed: 0, card: 0, none: 0, absent: 0 }
for (const snapshot of snapshots) {
  for (const char of snapshot.chars) {
    if (char.state.kind === "archive") tally.archive += 1
    else if (char.state.kind === "suppressed") tally.suppressed += 1
    else if (char.state.kind === "card") tally.card += 1
    else tally.none += 1
  }
  tally.absent += Math.max(0, names.length - snapshot.chars.length)
}
console.log(`\n样本 ${snapshots.reduce((sum, item) => sum + item.chars.length, 0)} 条角色行：档案状态 ${tally.archive} / 未登记（终态已抑制）${tally.suppressed} / 角色卡原值 ${tally.card} / 无状态 ${tally.none}；未出现在该章 ${tally.absent}`)

const focus = snapshots[0].chars[0]?.name
if (focus) {
  console.log(`\n== 二、${focus} 的状态随章变化（原文）==`)
  for (const snapshot of snapshots) {
    const char = snapshot.chars.find((item) => item.name === focus)
    if (!char) continue
    const stateLine = char.line.split("；").find((part) => part.includes("当前"))
    if (stateLine) console.log(`第${snapshot.index}章 → ${stateLine}`)
  }
}

console.log("\n== 三、副本上给一条认知加 fromChapter，看它在早章消失、晚章出现 ==")
const characters = (await api("GET", `/characters?novelId=${novel.id}`)).data.items
const target = characters.find((item) => item.cognition.length > 0)
if (!target) {
  console.log("（这本示例小说没有带认知条目的角色，跳过）")
} else {
  const entry = target.cognition[0]
  const fromChapter = 12
  const patched = await api("PATCH", `/characters/${target.id}`, {
    cognition: target.cognition.map((item, index) => (index === 0 ? { ...item, fromChapter } : item)),
    expectedUpdatedAt: target.updatedAt,
  })
  console.log(`给 ${target.name} 的「${entry.topic}」加 fromChapter=${fromChapter} → ${patched.status}`)
  const early = await promptAt(5)
  const late = await promptAt(13)
  for (const snapshot of [early, late]) {
    const char = snapshot.chars.find((item) => item.name === target.name)
    const has = char ? char.cognition.includes(entry.topic) : false
    console.log(`第${snapshot.index}章：${has ? "有" : "无"}「${entry.topic}」${has ? `（${char.cognition.slice(0, 80)}）` : ""}`)
  }
  const withMark = late.chars.find((item) => item.name === target.name)?.cognition ?? ""
  console.log(`第13章这一条是否带章号标记：${withMark.includes("〔第12章获知〕") ? "是" : "否"}`)
}

console.log("\n== 四、终态文本有没有漏进早章提示词 ==")
// 角色卡 currentState 记的是全书终态（「已故」「判十五年」）；这些句子出现在第 1 章提示词里就是剧透。
const endgamePhrases = ["已故", "判十五年", "在案，待判", "诊所在门口挂了第二块牌子"]
for (const index of [1, 5, 13, 57]) {
  const snapshot = snapshots.find((item) => item.index === index) ?? (await promptAt(index))
  const leaked = endgamePhrases.filter((phrase) => snapshot.text.includes(phrase))
  console.log(`第${index}章：${leaked.length ? `漏出 → ${leaked.join("、")}` : "终态文本未出现"}`)
}

console.log("\n== 五、档案本身写得多实（as-of 的可信度上限就是档案的可信度）==")
const archives = (await api("GET", `/archives?novelId=${novel.id}`)).data.items
const placeholders = new Set(["在场/被牵动", "在场", "被牵动", ""])
const byName = new Map()
const indexOfChapter = new Map(chapters.map((item, position) => [item.chapter.id, position + 1]))
let stateRows = 0
let placeholderRows = 0
for (const archive of archives) {
  const index = archive.chapterId ? indexOfChapter.get(archive.chapterId) : undefined
  for (const item of archive.characterStates) {
    const name = item.name.trim()
    const state = (item.state ?? "").trim()
    if (!name || placeholders.has(state)) { if (name) placeholderRows += 1; continue }
    stateRows += 1
    const first = byName.get(name)
    if (!first || (index !== undefined && index < first.index)) byName.set(name, { index, state })
  }
}
for (const [name, hit] of byName) {
  console.log(`${name}：首次出现「有用状态」在第${hit.index ?? "?"}章 → ${hit.state}`)
}
console.log(`\n档案 ${archives.length} 份；有内容的状态行 ${stateRows} / 占位状态行 ${placeholderRows}（「在场/被牵动」这类占位不算有效状态）`)
const noState = names.filter((name) => !byName.has(name))
if (noState.length) console.log(`全书没有一份档案写过有效状态：${noState.join("、")}`)

await rm(dir, { recursive: true, force: true }).catch(() => {})
