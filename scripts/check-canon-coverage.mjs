/**
 * 覆盖地图 ↔ 反例考卷 的双向闸门。
 *
 * 为什么需要它：地图很容易变成「写完就烂」的文档——代码收紧了、测试没跟上，或者反过来
 * 测试被跳过却仍标 🟢。这个脚本把两边的 ID、检测等级、是否真的执行绑在一起：
 * - 地图（中英两版）与 test/canon-cases.mjs 的 ID 集合必须完全一致；
 * - 同一 ID 在中文、英文、考卷里的检测等级必须一致；
 * - 🟢 行必须在考卷里真的有 run()，不能是 todo；🔴/🟡 行必须是 todo 并写明原因；
 * - 地图里引用的 `src/...ts:行号` 文件必须真实存在。
 *
 * 运行：node scripts/check-canon-coverage.mjs
 */
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const failures = []
const fail = (message) => failures.push(message)

const GRADE_EMOJI = { "🟢": "hard", "🟡": "soft", "🔴": "none" }
const DOCS = ["docs/consistency-coverage.md", "docs/en/consistency-coverage.md"]
const TEST_FILE = "test/canon-cases.mjs"
const ID_PATTERN = /`(R-CANON-[a-z0-9-]+)`/

/** 从地图的表格行里抽 ID / 等级 / 依据。 */
async function readDoc(file) {
  const text = await readFile(path.join(root, file), "utf8")
  const rows = new Map()
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("|")) continue
    const cells = line.split("|").map((cell) => cell.trim())
    const idMatch = cells[1]?.match(ID_PATTERN)
    if (!idMatch) continue
    const id = idMatch[1]
    const gradeEmoji = Object.keys(GRADE_EMOJI).find((emoji) => cells[3]?.includes(emoji))
    if (!gradeEmoji) {
      fail(`${file} 的 ${id} 缺少检测等级标记（🟢/🟡/🔴）`)
      continue
    }
    if (rows.has(id)) fail(`${file} 里 ${id} 重复出现`)
    rows.set(id, { grade: GRADE_EMOJI[gradeEmoji], evidence: cells[4] ?? "" })
  }
  for (const ref of text.matchAll(/(src\/[\w./-]+\.(?:ts|tsx)):\d+/g)) {
    const file2 = ref[1]
    try {
      await stat(path.join(root, file2))
    } catch {
      fail(`${file} 引用了不存在的文件 ${file2}`)
    }
  }
  return rows
}

/** 从考卷里抽每个用例的等级与实际实现状态。 */
async function readCases() {
  const text = await readFile(path.join(root, TEST_FILE), "utf8")
  const cases = new Map()
  let current = null
  for (const line of text.split(/\r?\n/)) {
    const idMatch = line.match(/id: "(R-CANON-[a-z0-9-]+)"/)
    if (idMatch) {
      current = idMatch[1]
      if (cases.has(current)) fail(`${TEST_FILE} 里 ${current} 重复定义`)
      cases.set(current, { grade: null, todo: false, runnable: false })
      continue
    }
    if (!current) continue
    const gradeMatch = line.match(/grade: "(hard|soft|none)"/)
    if (gradeMatch) cases.get(current).grade = gradeMatch[1]
    if (/^\s*todo:/.test(line)) cases.get(current).todo = true
    if (/^\s*run\(/.test(line)) cases.get(current).runnable = true
    if (/^\s*\},\s*$/.test(line)) current = null
  }
  return cases
}

const zh = await readDoc(DOCS[0])
const en = await readDoc(DOCS[1])
const cases = await readCases()

const ids = [...zh.keys()].sort()
if (ids.length === 0) fail(`${DOCS[0]} 里没有找到任何反例行（R-CANON-*）`)

for (const id of ids) {
  const zhRow = zh.get(id)
  const enRow = en.get(id)
  const testCase = cases.get(id)

  if (!enRow) {
    fail(`${DOCS[1]} 缺少反例 ${id}（中英必须同步）`)
  } else if (enRow.grade !== zhRow.grade) {
    fail(`${id} 的等级不一致：中文 ${zhRow.grade} / 英文 ${enRow.grade}`)
  }
  if (!testCase) {
    fail(`${TEST_FILE} 缺少反例 ${id} 的用例`)
    continue
  }
  if (testCase.grade !== zhRow.grade) {
    fail(`${id} 的等级不一致：地图 ${zhRow.grade} / 考卷 ${testCase.grade}`)
  }
  if (zhRow.grade === "hard") {
    if (testCase.todo) fail(`${id} 在地图里标 🟢 硬检测，考卷里却是 todo（不许用 todo 冒充已覆盖）`)
    if (!testCase.runnable) fail(`${id} 在地图里标 🟢 硬检测，考卷里没有 run()`)
    if (!/src\/[\w./-]+\.(?:ts|tsx):\d+/.test(zhRow.evidence)) fail(`${id} 是 🟢 行，但没有给出 src/文件:行号 依据`)
  } else if (!testCase.todo) {
    fail(`${id} 在地图里标的是「${zhRow.grade}」（未硬检），考卷里必须留 todo 并写明原因`)
  }
}

for (const id of cases.keys()) {
  if (!zh.has(id)) fail(`${TEST_FILE} 里的 ${id} 在覆盖地图里没有登记（先改地图再写测试）`)
}
for (const id of en.keys()) {
  if (!zh.has(id)) fail(`${DOCS[1]} 里的 ${id} 在中文地图里没有登记`)
}

const hard = ids.filter((id) => zh.get(id).grade === "hard").length
const soft = ids.filter((id) => zh.get(id).grade === "soft").length
const none = ids.filter((id) => zh.get(id).grade === "none").length

if (failures.length) {
  console.error(failures.map((item) => `- ${item}`).join("\n"))
  process.exit(1)
}
console.log(`[dsh-xxzztai] canon coverage ok：${ids.length} 条反例（🟢 ${hard} 硬检 / 🟡 ${soft} 软审 / 🔴 ${none} 无检测），地图与考卷一致`)
