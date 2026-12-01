import { readFile, readdir, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const failures = []

function fail(message) {
  failures.push(message)
}

const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))
if (manifest.name !== "dsh-xxzztai") fail("package name 必须是 dsh-xxzztai")
if (manifest.author?.name !== "xxzztai") fail("author 必须是 xxzztai")
if (manifest.dsh?.bundle?.patch !== "./cordis.patch.yml") fail("缺少 dsh.bundle.patch")
if (manifest.dsh?.client?.platform !== "web") fail("dsh.client.platform 必须是 web")
if (!manifest.exports?.["./client"]) fail("缺少 ./client 导出")
if (manifest.scripts?.prepare || manifest.scripts?.preinstall || manifest.scripts?.install || manifest.scripts?.postinstall) {
  fail("不要在安装时运行脚本，市场会因此要求构建授权")
}
const patch = await readFile(path.join(root, "cordis.patch.yml"), "utf8")
if (!patch.includes("name: dsh-xxzztai") && !patch.includes('name: "dsh-xxzztai"') && !patch.includes("name: 'dsh-xxzztai'")) {
  fail("cordis.patch.yml 必须插入 name 等于包名的行")
}
for (const file of ["README.md", "README.en.md"]) {
  const readme = await readFile(path.join(root, file), "utf8")
  for (const profile of ["web", "desktop"]) {
    // 原来是「整行完全相等」：README 里给命令加个行尾注释、换个缩进就会误报，
    // 报错还只说「缺少安装命令」。改成行内包含，并把期望命令原样写进错误里。
    const command = `dsh plugin --profile ${profile} add ${manifest.name}`
    if (!readme.includes(command)) fail(`${file} 缺少 ${profile} profile 的安装命令：${command}`)
  }
}
const screenshots = JSON.parse(await readFile(path.join(root, "screenshots.json"), "utf8"))
const validScreenshot = (file) => typeof file === "string" && /^docs\/screenshots\/[\w.-]+\.(png|jpe?g|webp)$/i.test(file)
const screenshotFiles = Array.isArray(screenshots) ? screenshots.filter(validScreenshot) : []
if (!Array.isArray(screenshots) || screenshotFiles.length < 1 || screenshotFiles.length > 8 ||
    screenshotFiles.length !== screenshots.length) {
  fail("screenshots.json 必须包含 1–8 张 docs/screenshots/ 下的图片")
}
for (const file of ["dist/host.js", "dist/client.js", "LICENSE", "icon.svg", "docs/screenshots/market-icon.png", ...screenshotFiles]) {
  try {
    const info = await stat(path.join(root, file))
    if (info.size < 32) fail(`${file} 太小`)
  } catch {
    fail(`缺少 ${file}`)
  }
}
// Localization: plugin metadata for the market, plus the English dictionary.
if (!manifest.exports?.["./locale/*.json"]) fail("package.json 缺少 ./locale/*.json 导出")
if (!manifest.files?.includes("locale/*.json")) fail("package.json files 缺少 locale/*.json")
if (!manifest.dsh?.client?.inject?.includes("@deepseek-ai/dsh-client-locale")) {
  fail("dsh.client.inject 缺少 @deepseek-ai/dsh-client-locale")
}
for (const file of ["locale/zh.json", "locale/en.json"]) {
  try {
    const meta = JSON.parse(await readFile(path.join(root, file), "utf8"))?.meta
    if (!meta?.title || !meta?.description) fail(`${file} 缺少 meta.title / meta.description`)
  } catch {
    fail(`缺少或无法解析 ${file}`)
  }
}
const enDir = path.join(root, "src/xxzztai/lib/i18n/en")
try {
  const modules = (await readdir(enDir)).filter((file) => file.endsWith(".ts"))
  if (modules.length < 10) fail("en/ 字典模块不完整")
  for (const file of modules) {
    const source = await readFile(path.join(enDir, file), "utf8")
    const seen = new Set()
    for (const match of source.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)) {
      if (seen.has(match[1])) fail(`en/${file} 有重复键 ${match[1]}`)
      seen.add(match[1])
    }
  }
} catch {
  fail("缺少 src/xxzztai/lib/i18n/en/")
}

// 英文预设正文不得混入中文：check-i18n 只扫词典，抓不到 preset-en.ts 正文里漏出来的中文词
// （曾经有一条 "a集中 payoff" 会原样进英文提示词）。键名按约定保留中文，所以只放过键行。
const presetEnSource = await readFile(path.join(root, "src/xxzztai/lib/ai/preset-en.ts"), "utf8")
const presetCjk = presetEnSource
  .split(/\r?\n/)
  .filter(line => /[\u4e00-\u9fff]/.test(line) && !/^\s*"[^"]+"\s*:\s*\{?\s*$/.test(line))
if (presetCjk.length) fail(`preset-en.ts 正文混入中文：${presetCjk[0].trim().slice(0, 50)}`)

// 右栏布局契约：四块「本章」面板必须共用一套手风琴，且不能再出现 46/42vh 的展开上限；
// AI 面板必须留最小高度，否则辅助面板一展开就把主循环压没（见 docs/design/audit-round3-2026-11-27.md §3.1）。
const editorDir = path.join(root, "src/xxzztai/components/editor")
for (const file of ["ChapterLedgerPanel.tsx", "ChapterCognitionPanel.tsx", "ChapterMetricsPanel.tsx", "ChapterIllustrationPanel.tsx"]) {
  const source = await readFile(path.join(editorDir, file), "utf8")
  if (!source.includes("useRailSection(")) fail(`${file} 未接入右栏手风琴`)
  if (/max-h-\[4[26]vh\]/.test(source)) fail(`${file} 仍有 42vh/46vh 的展开上限`)
}
const railSource = await readFile(path.join(editorDir, "EditorRightRail.tsx"), "utf8")
if (!railSource.includes("RailSectionProvider")) fail("EditorRightRail 未包手风琴 Provider")
if (!railSource.includes("min-h-[220px]")) fail("AI 面板缺少最小高度守卫")

// 配图数据模型契约：比例白名单必须来自 aspect.ts（不能写死在路由里），生成路由不能再出现
// 写死的 1024x1024 与全局画风直取；设置 PATCH 必须真的把比例落库（曾经漏掉 aspect，
// 点「宽幅」返回 200 却仍是方图）；作品列必须能存自己的画风（v21 迁移）。
const aspectSource = await readFile(path.join(root, "src/xxzztai/lib/illustrations/aspect.ts"), "utf8")
for (const aspect of ["1:1", "2:3", "3:2", "16:9"]) {
  if (!aspectSource.includes(`"${aspect}":`)) fail(`aspect.ts 缺少 ${aspect} 档`)
}
if (!aspectSource.includes("ILLUSTRATION_ASPECTS")) fail("aspect.ts 缺少比例白名单（设置 PATCH 要用它校验）")
const settingsMergeSource = await readFile(path.join(root, "src/xxzztai/app/api/_lib/settings.ts"), "utf8")
if (!settingsMergeSource.includes("raw.aspect")) fail("设置 PATCH 漏了 aspect，画幅比例不会落库")
const generateSource = await readFile(
  path.join(root, "src/xxzztai/app/api/novel/[novelId]/illustrations/generate/route.ts"),
  "utf8",
)
if (generateSource.includes('size: "1024x1024"')) fail("生成路由仍写死 1024x1024，应改走 illustrationSize()")
if (!generateSource.includes("illustrationStyle")) fail("生成路由未优先使用本书画风")
if (!generateSource.includes('feature: "illustration"')) fail("生成路由未把配图写进 ai_logs")
const novelsRoute = await readFile(path.join(root, "src/xxzztai/app/api/novels/[id]/route.ts"), "utf8")
if (!novelsRoute.includes("illustrationStyle")) fail("作品 PATCH 未接受 illustrationStyle")
const dbSource = await readFile(path.join(root, "src/xxzztai/lib/db/index.ts"), "utf8")
if (!dbSource.includes("illustration_style")) fail("数据库缺少 novels.illustration_style 列")
// 迁移注释必须与数组下标对齐（MIGRATIONS[i] 就是把库从 v(i) 升到 v(i+1)）。
// 曾经出现 v22/v23 各写两次、末尾注释比真实版本落后两号，之后加迁移的人只能靠猜。
const migrationSource = dbSource.slice(dbSource.indexOf("const MIGRATIONS"), dbSource.indexOf("export const SCHEMA_VERSION"))
const migrationComments = [...migrationSource.matchAll(/^  \/\/ v(\d+)[：:]/gm)].map((match) => Number(match[1]))
const migrationEntries = [...migrationSource.matchAll(/^  \(db\) => \{/gm)].length
if (migrationComments.length !== migrationEntries) {
  fail(`迁移注释与迁移条数不一致：注释 ${migrationComments.length} 条，迁移 ${migrationEntries} 条`)
} else if (migrationComments.some((value, index) => value !== index + 1)) {
  const at = migrationComments.findIndex((value, index) => value !== index + 1)
  fail(`迁移注释编号错位：第 ${at + 1} 条迁移注释写的是 v${migrationComments[at]}，应为 v${at + 1}`)
}

// 字数口径只能有一处实现：界面数字、落库 word_count、迁移重算必须是同一个函数。
// 曾经 cn.ts 自带一份「只数汉字」的实现，作者拿本机字数对平台后台永远差 8%。
const countSource = await readFile(path.join(root, "src/xxzztai/lib/text/count.ts"), "utf8")
if (!countSource.includes("export function countChars")) fail("lib/text/count.ts 缺少权威口径 countChars")
const cnSource = await readFile(path.join(root, "src/xxzztai/lib/ui/cn.ts"), "utf8")
if (/export function countWords/.test(cnSource)) fail("cn.ts 不应再自带字数实现，口径统一在 lib/text/count.ts")
if (!dbSource.includes('from "@/lib/text/count"')) fail("数据库层重算字数必须走统一的 countChars")
if (!dbSource.includes('recount("chapters")') || !dbSource.includes('recount("chapter_versions")')) {
  fail("字数口径迁移必须重算 chapters 与 chapter_versions 的存量字数")
}

// L0 硬契约注入契约：必须按类配额挑（关系债/主线伏笔有保底），不能回到「按收集顺序截前 12 条」，
// 否则历史事件会把未清旧账挤掉（见 docs/design/audit-round3-2026-11-27.md 〇节第四批）。
const hardContractSource = await readFile(path.join(root, "src/xxzztai/lib/ai/hard-contract.ts"), "utf8")
if (!hardContractSource.includes("HARD_CONTRACT_QUOTAS")) fail("hard-contract.ts 缺少按类配额表")
if (!hardContractSource.includes("export function selectHardContracts")) fail("hard-contract.ts 缺少 selectHardContracts")
const contextSource = await readFile(path.join(root, "src/xxzztai/lib/ai/context.ts"), "utf8")
if (!contextSource.includes("selectHardContracts(")) fail("context.ts 未按配额挑硬契约")
if (/contracts\.slice\(0, HARD_CONTRACT_LINE_LIMIT\)/.test(contextSource)) {
  fail("context.ts 仍按收集顺序截前 N 条，会把关系债与伏笔挤掉")
}
const healthSource = await readFile(path.join(root, "src/xxzztai/lib/ai/memory-health.ts"), "utf8")
if (!healthSource.includes("selectHardContracts(structured)")) fail("记忆体检未用同一套配额算「会被挤掉」的条数")

// 成本归因契约：ai_logs 必须有 stage（v22 迁移 + 基线建表），写入必须走 stageOfFeature 兜底，
// 统计必须真的按 stage 聚合；档案条目必须有 claim，且推测/计划不得当硬事实派生。
const stageSource = await readFile(path.join(root, "src/xxzztai/lib/ai/stage.ts"), "utf8")
if (!stageSource.includes("export function stageOfFeature")) fail("缺少 stageOfFeature：feature 与 stage 的映射不能散在调用点")
if (!dbSource.includes("stage TEXT NOT NULL DEFAULT ''")) fail("ai_logs 缺少 stage 列（基线建表或 v22 迁移）")
if (!dbSource.includes("UPDATE ai_logs SET stage = CASE")) fail("v22 迁移未给存量 ai_logs 回填 stage")
// 0.6.1 起 repo.ts 拆成 repo/*.ts 各域模块，这里把所有数据层源码拼起来再断言，
// 免得「按域拆分」一做完，这些结构断言就自动失效。
const repoFiles = [
  path.join(root, "src/xxzztai/lib/repo.ts"),
  ...(await readdir(path.join(root, "src/xxzztai/lib/repo"))).filter(name => name.endsWith(".ts")).map(name => path.join(root, "src/xxzztai/lib/repo", name)),
]
const repoSource = (await Promise.all(repoFiles.map(file => readFile(file, "utf8")))).join("\n")
if (!repoSource.includes("stage ?? stageOfFeature(input.feature)")) fail("addAiLog 未把 stage 落库（或缺省映射）")
if (!repoSource.includes("GROUP BY stage")) fail("getStats 未按 stage 聚合花费")
if (!repoSource.includes("aiLogFailures")) fail("getStats 未暴露写日志失败次数")
// 章节写入的字数必须走统一口径：漏一处就会出现「目录 3000、详情 2750」。
if (!repoSource.includes("countChars(")) fail("章节写入未按统一口径算字数")
const typesSource = await readFile(path.join(root, "src/xxzztai/lib/types.ts"), "utf8")
if (!typesSource.includes("export type ArchiveClaim")) fail("types.ts 缺少 ArchiveClaim")
if (!typesSource.includes("claim?: ArchiveClaim")) fail("角色/设定状态缺少 claim 字段")
if (!hardContractSource.includes("claimIsEstablished")) fail("deriveArchiveContracts 未跳过推测/计划")
if (!contextSource.includes("claimTag(")) fail("档案注入未给推测/计划加标注")
if (!contextSource.includes("claimIsEstablished(item.claim)")) fail("角色状态候选未跳过推测/计划")

// 写手侧写前提醒契约：对话路径的写手（agent/prose.ts）只拿本轮 read 过的对象，
// 拿不到 assembleContext 那一套 L0 硬契约与前情；必须由 chapterRecall 补上，
// 否则「用快捷任务写」和「用对话写」就是两套一致性保障（见 reports/review-novel-craft.md P1-2）。
const recallSource = await readFile(path.join(root, "src/xxzztai/lib/ai/agent/recall.ts"), "utf8")
if (!recallSource.includes("assembleContext(")) fail("agent/recall.ts 未走 assembleContext 的分节口径")
for (const id of ["hard-contracts", "canon-events", "chapter-summaries"]) {
  if (!recallSource.includes(`"${id}"`)) fail(`agent/recall.ts 缺少 ${id} 分节`)
}
if (!recallSource.includes("RECALL_TOKEN_CAP")) fail("agent/recall.ts 缺少 token 上限，会把写作预算吃光")
const proseSource = await readFile(path.join(root, "src/xxzztai/lib/ai/agent/prose.ts"), "utf8")
if (!proseSource.includes("workspace.recall(")) fail("agent/prose.ts 未把写前提醒交给写手")
if (!proseSource.includes("compose(false)")) fail("agent/prose.ts 缺少「提醒挤爆预算先退提醒」的兜底")

const client = await readFile(path.join(root, "dist", "client.js"), "utf8")
if (!client.includes('id:"dsh-xxzztai"') && !client.includes("id:\\\"dsh-xxzztai\\\"")) fail("客户端产物不是 ModuleLoader 格式")
if (!client.includes("sidebar.panellist")) fail("客户端没有注册侧栏入口")
const host = await readFile(path.join(root, "dist", "host.js"), "utf8")
if (!host.includes("dsh-xxzztai")) fail("宿主产物里没有插件名")
if (failures.length) {
  console.error(failures.map((item) => `- ${item}`).join("\n"))
  process.exit(1)
}
console.log("[dsh-xxzztai] check ok")
