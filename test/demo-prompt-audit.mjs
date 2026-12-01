/**
 * 用《雾港无灯》真实章节拼装三步产出的 prompt，做静态校验。
 *
 * 目的：环境里没有模型 Key，无法验证「模型输出好不好」，
 * 但可以验证「喂给模型的东西是否成立」——清单是否完整、
 * 占位符是否被真实内容替换（不是残留 {{...}}）、
 * 拼出来的长度是否在模型窗口内、结构是否自洽。
 *
 * 拼装调用的是产品真实的组装函数（resolvePreset / assembleContext），
 * 不是在本脚本里重新手写一遍 prompt，否则验的就不是产品了。
 *
 * 用法：node test/demo-prompt-audit.mjs          # 只校验
 *       node test/demo-prompt-audit.mjs --emit   # 额外写出可直接试跑的 prompt 文件
 */
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Readable } from "node:stream"
import assert from "node:assert/strict"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const emit = process.argv.includes("--emit")
const outDir = path.join(root, ".tmp-review", "prompts")

const dir = await mkdtemp(path.join(tmpdir(), "xxzztai-prompt-"))
process.env.XXZZTAI_DB_PATH = path.join(dir, "prompt.db")
process.env.DSH_HOME = dir
delete process.env.DEEPSEEK_API_KEY
delete process.env.XXZZTAI_IN_DSH

// 用产品自己的转换：{{chapter}} 在真实路径上是 htmlToText 后的纯文本，
// 手工塞 HTML 会验出一个产品根本不会发出的 prompt。
const { build: esbuildBuild } = await import("esbuild")
const helpersBuilt = await esbuildBuild({
  entryPoints: [path.join(root, "src", "xxzztai", "lib", "ai", "prompts.ts")],
  bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent",
})
const helpers = await import(`data:text/javascript;base64,${Buffer.from(helpersBuilt.outputFiles[0].text).toString("base64")}`)
const htmlToText = helpers.htmlToText
const tailText = helpers.tailText
const renderTemplate = helpers.renderTemplate

const host = await import(pathToFileURL(path.join(root, "dist", "host.js")).href)
const plugin = host.default ?? host
const ctx = { get: (name) => (name === "connection" ? { requestRejection: () => null } : undefined) }
plugin.apply(ctx)
const handler = host.createHttpHandler(ctx)

function call(method, url, payload) {
  const body = payload === undefined || payload === null ? undefined
    : typeof payload === "string" ? payload : JSON.stringify(payload)
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)])
  req.method = method
  req.url = url
  req.headers = body === undefined ? {} : { "content-type": "application/json" }
  const chunks = []
  let status = 0
  const res = {
    statusCode: 0, setHeader() {},
    write(c) { chunks.push(Buffer.from(c)); return true },
    end(c) { if (c) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c))); status = this.statusCode },
    on() {}, off() {},
    get destroyed() { return false }, get headersSent() { return false },
  }
  return handler(req, res).then(() => {
    const buffer = Buffer.concat(chunks)
    return { status: status || res.statusCode, body: buffer.toString("utf8"), buffer }
  })
}
async function ok(method, url, payload) {
  const r = await call(method, url, payload)
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${url} -> ${r.status}: ${r.body.slice(0, 240)}`)
  return r.body ? JSON.parse(r.body) : null
}

let passed = 0
let failed = 0
const failures = []
async function check(name, fn) {
  try { await fn(); passed++; console.log(`ok    ${name}`) }
  catch (e) {
    failed++
    failures.push({ name, message: e instanceof Error ? e.message : String(e) })
    console.error(`FAIL  ${name}\n      ${e instanceof Error ? e.message : String(e)}`)
  }
}
const section = (t) => console.log(`\n== ${t} ==`)

// 估算 token 的粗口径（中文约 1 字 1 token，英文约 4 字符 1 token）
function roughTokens(text) {
  const cjk = (text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) ?? []).length
  const rest = text.length - cjk
  return cjk + Math.ceil(rest / 4)
}

const PLACEHOLDER_RE = /\{\{\w+\}\}/g

try {
  const novels = await ok("GET", "/xxzztai/api/novels")
  const novelId = novels.items[0].id
  const presets = await ok("GET", "/xxzztai/api/presets")
  const tree = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)

  // 选一章有对话、有环境、有推进的中段章
  const chapters = [...tree.volumes.flatMap((v) => v.chapters), ...tree.looseChapters]
  // 选字数最多的一章：反套路检查要看真实篇幅里有没有惯性写法，
  // 太短的章（几百字）本来就不可能重复出现同一套路，验不出东西。
  const target = chapters.slice().sort((a, b) => b.wordCount - a.wordCount)[0]
  const chapter = await ok("GET", `/xxzztai/api/chapters/${target.id}`)
  console.log(`\n样本章节：${chapter.title}（${chapter.wordCount} 字）`)

  /* ============ 1. cliche-check：清单完整性与真实内容填充 ============ */
  section("反套路检查（cliche-check）")
  const cliche = presets.items.find((p) => p.feature === "cliche-check")
  assert.ok(cliche, "cliche-check 预设必须存在")

  await check("十类廉价操作在 systemPrompt 里逐条齐全", async () => {
    const nums = ["一、", "二、", "三、", "四、", "五、", "六、", "七、", "八、", "九、", "十、"]
    for (const n of nums) {
      assert.ok(cliche.systemPrompt.includes(n), `缺少第 ${n} 条`)
    }
  })

  await check("两条附加判断标准存在", async () => {
    assert.ok(cliche.systemPrompt.includes("反转必须可追溯"), "缺可追溯性标准")
    assert.ok(cliche.systemPrompt.includes("允许什么都不发生"), "缺「允许什么都不发生」")
  })

  await check("可追溯性有判定边界（不被后文走向误导）", async () => {
    // 上下文里会注入结局构想 / 人物弧光 / 主线走向，那是给模型理解全书用的。
    // 若不加边界，模型会拿结局去核对当前章的铺垫，把「还没写到」误判成「硬转」。
    assert.ok(cliche.systemPrompt.includes("判定边界"),
      "必须写明可追溯性的判定边界")
    assert.ok(cliche.systemPrompt.includes("不能当成读者此刻已经读到的铺垫"),
      "必须点明后文信息不算已有铺垫")
    assert.ok(cliche.systemPrompt.includes("那是「还没铺」，不是「硬转」"),
      "必须区分「还没铺」与「硬转」")
  })

  await check("输出格式与纪律约束存在", async () => {
    for (const m of ["命中清单", "原文证据", "如果只改一处", "不要评价文笔", "没有问题就明确说没有"]) {
      assert.ok(cliche.systemPrompt.includes(m), `缺少「${m}」`)
    }
  })

  // 用真实正文 + 真实上下文渲染 userTemplate
  const context = await ok("POST", "/xxzztai/api/ai/context", {
    novelId, chapterId: chapter.id,
    context: { includeNovelOutline: true, includeChapterBlueprint: true, includeArchives: true, includeCharacters: true, includeWorld: true, includeForeshadows: true, includeAxioms: true },
  })
  const renderedClicheUser = renderTemplate(cliche.userTemplate, {
    chapter: htmlToText(chapter.content),
    context: context.text ?? "",
  })

  await check("userTemplate 占位符被真实内容填满，无残留", async () => {
    const leftover = renderedClicheUser.match(PLACEHOLDER_RE)
    assert.equal(leftover, null, `残留占位符：${leftover}`)
    assert.ok(renderedClicheUser.includes("鱼市后头的冰窖") || renderedClicheUser.includes(chapter.title) || renderedClicheUser.length > 1000,
      "正文必须真的进到 prompt 里")
    assert.ok(renderedClicheUser.length > chapter.content.length, "上下文应让 prompt 比正文更长")
  })

  await check("拼装后长度在模型窗口内", async () => {
    const tokens = roughTokens(cliche.systemPrompt + renderedClicheUser)
    assert.ok(tokens < 60000, `估算 ${tokens} token，对 1M 窗口无压力，但超过 60k 说明上下文注入过多`)
    console.log(`      system ${roughTokens(cliche.systemPrompt)} + user ${roughTokens(renderedClicheUser)} ≈ ${tokens} token`)
  })

  /* ============ 2. 四个正文类预设：反模板清单 + 真实章节 ============ */
  section("正文类预设（反模板纪律）")
  const proseFeatures = [
    { feature: "continue", label: "承接续写", vars: { chapterGoal: "找出冰窖里那只木箱的来历。", tail: tailText(htmlToText(chapter.content), 1600), words: 600 } },
    { feature: "expand", label: "扩写细节", vars: { selection: htmlToText(chapter.content).slice(0, 900), ratio: 1.6 } },
    { feature: "polish", label: "润色语言", vars: { selection: htmlToText(chapter.content).slice(0, 900) } },
    { feature: "rewrite", label: "换角度改写", vars: { selection: htmlToText(chapter.content).slice(0, 900), instruction: "改成从瘸七的视角看这一幕。" } },
  ]

  for (const spec of proseFeatures) {
    const preset = presets.items.find((p) => p.feature === spec.feature)
    await check(`${spec.label}：带反模板清单且占位符全填满`, async () => {
      assert.ok(preset, `${spec.feature} 预设必须存在`)
      assert.ok(preset.systemPrompt.includes("反模板纪律"), "必须带反模板清单")
      assert.ok(preset.systemPrompt.includes("治的是表达惯性"), "必须标明治表达不治密度")
      assert.ok(preset.systemPrompt.includes("以上都不构成"), "必须有「不构成拖更理由」的硬约束")
      assert.ok(preset.systemPrompt.includes("这里的「段」指场景段落，不是整章"), "必须澄清段落/整章层级")

      const user = renderTemplate(preset.userTemplate, spec.vars)
      const leftover = user.match(PLACEHOLDER_RE)
      assert.equal(leftover, null, `残留占位符：${leftover}`)
      assert.ok(user.length > spec.vars[Object.keys(spec.vars)[0]].length * 0.5, "变量必须真的填进去")
      const tokens = roughTokens(preset.systemPrompt + user)
      assert.ok(tokens < 30000, `估算 ${tokens} token 偏高`)
      console.log(`      ${spec.feature}: ≈${tokens} token`)
    })
  }

  /* ============ 3. 反模板清单不与正面方法论冲突 ============ */
  section("清单与灌水警报的分工")
  const pacing = presets.items.find((p) => p.name === "爽点节奏教练")
  await check("灌水警报仍在，且写明与反模板的分工", async () => {
    assert.ok(pacing.systemPrompt.includes("灌水警报"), "灌水警报必须保留（爽文定位）")
    assert.ok(pacing.systemPrompt.includes("与「反模板纪律」的分工"), "必须写明分工")
    assert.ok(pacing.systemPrompt.includes("灌水"), "必须仍把灌水定义为要处理的问题")
  })

  await check("反模板不放松信息密度（双向约束成立）", async () => {
    const cont = presets.items.find((p) => p.feature === "continue")
    assert.ok(cont.systemPrompt.includes("不是降低信息密度"))
    assert.ok(cont.systemPrompt.includes("每章仍要有信息量变化"))
    // 灌水警报不应被削弱
    assert.ok(pacing.systemPrompt.includes("砍或并"))
  })

  /* ============ 4. 语言切换后清单仍在 ============ */
  section("英文侧（preset-en）")
  await check("英文正文预设也带反模板清单（不因 locale 丢失）", async () => {
    const en = await ok("GET", "/xxzztai/api/presets?locale=en")
    void en
    // preset-en 不进 API 响应（服务端按 locale 解析），这里直接读源文件验证
    const { readFileSync } = await import("node:fs")
    const enSrc = readFileSync(path.join(root, "src", "xxzztai", "lib", "ai", "preset-en.ts"), "utf8")
    const occurrences = (enSrc.match(/Anti-template discipline/g) ?? []).length
    assert.equal(occurrences, 4, `英文侧反模板清单应出现 4 次，实际 ${occurrences}`)
    assert.ok(enSrc.includes("treats expression habits, not information density"))
    assert.ok(enSrc.includes("reason for a chapter not to advance"))
  })

  /* ============ 输出可试跑文件 ============ */
  if (emit) {
    await mkdir(outDir, { recursive: true })
    const write = async (name, system, user) => {
      const text = [
        `# ${name}`,
        ``,
        `> 用《雾港无灯》真实章节拼装的完整 prompt，可直接复制到任意模型里试跑。`,
        `> 样本章节：${chapter.title}（${chapter.wordCount} 字）`,
        ``,
        `## SYSTEM`,
        ``,
        "```text",
        system,
        "```",
        ``,
        `## USER`,
        ``,
        "```text",
        user,
        "```",
        ``,
      ].join("\n")
      await writeFile(path.join(outDir, `${name}.md`), text, "utf8")
    }
    await write("cliche-check", cliche.systemPrompt, renderedClicheUser)
    for (const spec of proseFeatures) {
      const preset = presets.items.find((p) => p.feature === spec.feature)
      await write(spec.feature, preset.systemPrompt, renderTemplate(preset.userTemplate, spec.vars))
    }
    console.log(`\n已写出可试跑 prompt：${path.relative(root, outDir)}/（5 个 .md）`)
  }

  console.log(`\n${"=".repeat(62)}`)
  if (failed) {
    console.error(`prompt 静态校验：通过 ${passed} / 失败 ${failed}`)
    for (const f of failures) console.error(`  - ${f.name}: ${f.message}`)
    process.exitCode = 1
  } else {
    console.log(`prompt 静态校验：全部通过（${passed} 项）`)
  }
} finally {
  try { await rm(dir, { recursive: true, force: true }) } catch { /* 清理失败不影响结论 */ }
}
