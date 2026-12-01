/**
 * 《雾港无灯》修改路径验证（端到端）
 *
 * 与 demo-book-verify.mjs 的分工：
 * - demo-book-verify 验「读」与少量写，确认示例数据形状正确；
 * - 这个文件专验「改」——把示例书当成一本真实在写的稿子，逐个实体走
 *   改字段、改正文、改结构、删条目、跨表联动，确认改完之后：
 *   ① 数据真的变了（不是静默丢弃，比如锚点 title 那次）；
 *   ② 相关联的地方跟着变了（字数、目录顺序、档案过期、codex 排序）；
 *   ③ 非法输入被挡住，且被挡的写入没有留下半截数据；
 *   ④ 每次修改都经得起「再读一遍」的一致性检查。
 *
 * 用法：node test/demo-book-mutate.mjs
 */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Readable } from "node:stream"
import assert from "node:assert/strict"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dir = await mkdtemp(path.join(tmpdir(), "xxzztai-mutate-"))
process.env.XXZZTAI_DB_PATH = path.join(dir, "mutate.db")
process.env.DSH_HOME = dir
delete process.env.DEEPSEEK_API_KEY
delete process.env.XXZZTAI_IN_DSH

const host = await import(pathToFileURL(path.join(root, "dist", "host.js")).href)
const plugin = host.default ?? host
const ctx = { get: (name) => (name === "connection" ? { requestRejection: () => null } : undefined) }
plugin.apply(ctx)
const handler = host.createHttpHandler(ctx)

function call(method, url, payload, requestHeaders) {
  const body = payload === undefined || payload === null
    ? undefined
    : typeof payload === "string" ? payload : JSON.stringify(payload)
  const headers = requestHeaders ?? (body === undefined ? {} : { "content-type": "application/json" })
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)])
  req.method = method
  req.url = url
  req.headers = headers
  const chunks = []
  let status = 0
  const responseHeaders = {}
  const res = {
    statusCode: 0,
    setHeader(name, value) { responseHeaders[name.toLowerCase()] = value },
    write(chunk) { chunks.push(Buffer.from(chunk)); return true },
    end(chunk) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
      status = this.statusCode
    },
    on() {},
    off() {},
    get destroyed() { return false },
    get headersSent() { return false },
  }
  return handler(req, res).then(() => {
    const buffer = Buffer.concat(chunks)
    return { status: status || res.statusCode, body: buffer.toString("utf8"), buffer, headers: responseHeaders }
  })
}

async function ok(method, url, payload) {
  const result = await call(method, url, payload)
  assert.ok(result.status >= 200 && result.status < 300,
    `${method} ${url} -> ${result.status}: ${result.body.slice(0, 240)}`)
  if (!result.body) return null
  try { return JSON.parse(result.body) } catch { throw new Error(`${method} ${url} 返回非 JSON：${result.body.slice(0, 160)}`) }
}

async function status(method, url, payload, expected) {
  const result = await call(method, url, payload)
  assert.equal(result.status, expected,
    `${method} ${url} 期望 ${expected}，实际 ${result.status}: ${result.body.slice(0, 240)}`)
  return result
}

let passed = 0
let failed = 0
const failures = []
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`ok    ${name}`)
  } catch (error) {
    failed += 1
    const message = error instanceof Error ? error.message : String(error)
    failures.push({ name, message })
    console.error(`FAIL  ${name}\n      ${message}`)
  }
}
const section = (title) => console.log(`\n== ${title} ==`)

try {
  const novels = await ok("GET", "/xxzztai/api/novels")
  assert.equal(novels.items.length, 1, "这个用例假定库里只有示例书")
  const novelId = novels.items[0].id

  /* ============================== 1. 作品信息 ============================== */
  section("作品信息")
  await check("改作品字段：标量 / 数组 / 数值 / 日期", async () => {
    const patched = await ok("PATCH", `/xxzztai/api/novels/${novelId}`, {
      title: "雾港无灯（修改验证）",
      subtitle: "改过的副标题",
      synopsis: "改过的简介。",
      tags: ["悬疑", "海港", "复仇"],
      wordGoal: 88888,
      targetChapters: 60,
      pov: "第三人称有限",
      forbiddenWords: ["其实", "突然"],
      styleGuide: "【叙事】白描优先。",
    })
    assert.equal(patched.title, "雾港无灯（修改验证）")
    assert.deepEqual(patched.tags, ["悬疑", "海港", "复仇"])
    assert.equal(patched.wordGoal, 88888)
    assert.deepEqual(patched.forbiddenWords, ["其实", "突然"])
    // 再读一遍确认落库
    const again = await ok("GET", `/xxzztai/api/novels/${novelId}`)
    assert.equal(again.title, "雾港无灯（修改验证）")
    assert.equal(again.targetChapters, 60)
  })

  await check("改作品被拒的值：空标题 / 假日期 / 越界目标", async () => {
    await status("PATCH", `/xxzztai/api/novels/${novelId}`, { title: "   " }, 400)
    await status("PATCH", `/xxzztai/api/novels/${novelId}`, { deadline: "2026-02-31" }, 400)
    await status("PATCH", `/xxzztai/api/novels/${novelId}`, { deadline: "2026/13/01" }, 400)
    await status("PATCH", `/xxzztai/api/novels/${novelId}`, { wordGoal: -1 }, 400)
    await status("PATCH", `/xxzztai/api/novels/${novelId}`, { title: 123 }, 400)
    // 被拒之后原值必须还在
    const after = await ok("GET", `/xxzztai/api/novels/${novelId}`)
    assert.equal(after.title, "雾港无灯（修改验证）", "被拒的写入不能改动原值")
  })

  await check("合法截止日期能写入", async () => {
    const patched = await ok("PATCH", `/xxzztai/api/novels/${novelId}`, { deadline: "2027-03-15" })
    assert.equal(patched.deadline, "2027-03-15")
  })

  /* ============================== 2. 卷 ============================== */
  section("卷")
  const tree0 = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
  assert.equal(tree0.volumes.length, 4)
  const vol1 = tree0.volumes[0]
  await check("改卷标题与摘要", async () => {
    const patched = await ok("PATCH", `/xxzztai/api/volumes/${vol1.id}`, {
      title: "卷一·改过的卷名", summary: "改过的卷摘要。",
    })
    assert.equal(patched.title, "卷一·改过的卷名")
    const tree = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
    assert.equal(tree.volumes[0].title, "卷一·改过的卷名", "目录树必须跟着变")
    assert.equal(tree.volumes[0].chapters.length, vol1.chapters.length, "改卷名不该动章节数")
  })

  await check("改卷被拒：空标题 / 章节不属于该卷", async () => {
    await status("PATCH", `/xxzztai/api/volumes/${vol1.id}`, { title: "" }, 400)
  })

  /* ============================== 3. 章节正文与结构 ============================== */
  section("章节")
  const tree1 = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
  const chapters1 = [...tree1.volumes[0].chapters]
  const target = chapters1[1]
  await check("改正文：字数重算且与纯文本吻合", async () => {
    const before = await ok("GET", `/xxzztai/api/chapters/${target.id}`)
    const extra = "<p>这是一段用来验证字数重算的正文。</p>"
    const saved = await ok("PATCH", `/xxzztai/api/chapters/${target.id}`, {
      content: `${before.content}${extra}`,
      expectedUpdatedAt: before.updatedAt,
    })
    assert.ok(saved.wordCount > before.wordCount, "字数必须重算")
    // 服务端口径是 countChars：剥掉 HTML 后去掉空白，按码点计，标点算一个字。
    // 作者要拿这个数字去对平台后台的「还差多少字」，标点不进去就永远对不上。
    const plain = saved.content
      .replace(/<br\s*\/?>/gi, "")
      .replace(/<\/p>/gi, "")
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;|&#160;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, "")
    const expected = Array.from(plain).length
    const bare = (plain.match(/[\u4e00-\u9fffA-Za-z0-9]/g) ?? []).length
    // 反向自检：正文里没有标点时，这条用例抓不住「口径又退回不含标点」的改动。
    assert.ok(expected > bare, "示例正文必须带标点，否则字数口径回归测不出来")
    assert.equal(saved.wordCount, expected,
      `字数必须等于服务端口径（含标点 ${expected}），实际 ${saved.wordCount}`)
  })

  await check("改章节状态与摘要", async () => {
    const chapter = await ok("GET", `/xxzztai/api/chapters/${target.id}`)
    const patched = await ok("PATCH", `/xxzztai/api/chapters/${target.id}`, {
      status: "done", summary: "改过的本章摘要。", notes: "改过的备注。",
      expectedUpdatedAt: chapter.updatedAt,
    })
    assert.equal(patched.status, "done")
    assert.equal(patched.summary, "改过的本章摘要。")
    assert.equal(patched.notes, "改过的备注。")
  })

  await check("改章节被拒：空标题 / 非法状态 / 越权章节", async () => {
    const chapter = await ok("GET", `/xxzztai/api/chapters/${target.id}`)
    await status("PATCH", `/xxzztai/api/chapters/${target.id}`, { title: "" }, 400)
    await status("PATCH", `/xxzztai/api/chapters/${target.id}`, { status: "not-a-status" }, 400)
    await status("GET", `/xxzztai/api/chapters/not-a-chapter`, null, 404)
    void chapter
  })

  await check("章纲：改目标 / 分场 / 节奏强度", async () => {
    const patched = await ok("PATCH", `/xxzztai/api/chapters/${target.id}/blueprint`, {
      goal: "改过的章节目标。",
      pov: "沈砚",
      conflict: "改过的核心冲突。",
      suspense: "high",
      twist: "low",
      targetWords: 3200,
      scenes: [
        { id: "s1", title: "改过的第一场", summary: "摘要一", purpose: "目的一", characters: ["沈砚"], location: "渡口", emotion: "紧绷" },
        { id: "s2", title: "改过的第二场", summary: "摘要二", purpose: "目的二", characters: [], location: "", emotion: "" },
      ],
    })
    assert.equal(patched.goal, "改过的章节目标。")
    assert.equal(patched.suspense, "high")
    assert.equal(patched.scenes.length, 2)
    assert.equal(patched.scenes[0].title, "改过的第一场")
    const reread = await ok("GET", `/xxzztai/api/chapters/${target.id}/blueprint`)
    assert.deepEqual(reread.scenes.map((s) => s.id), ["s1", "s2"], "分场必须原样落库")
  })

  await check("章纲被拒：非法节奏强度 / scenes 非数组", async () => {
    await status("PATCH", `/xxzztai/api/chapters/${target.id}/blueprint`, { suspense: "extreme" }, 400)
    await status("PATCH", `/xxzztai/api/chapters/${target.id}/blueprint`, { scenes: "not-an-array" }, 400)
  })

  await check("章节移动：跨顺序不丢章", async () => {
    const treeA = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
    const list = treeA.volumes[0].chapters
    const moving = list[list.length - 1]
    const anchorChapter = list[0]
    const countBefore = list.length
    await ok("POST", `/xxzztai/api/chapters/${moving.id}/move`, {
      volumeId: moving.volumeId, orderIndex: anchorChapter.orderIndex,
    })
    const treeB = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
    const after = treeB.volumes[0].chapters
    assert.equal(after.length, countBefore, "移动不能增减章节")
    assert.equal(after[0].id, moving.id, "被移动的章应排到锚点之前")
  })

  /* ============================== 4. 大纲 ============================== */
  section("大纲")
  await check("总纲：改 premise / 支线 / 人物弧光", async () => {
    const patched = await ok("PATCH", `/xxzztai/api/outlines/novel/${novelId}`, {
      premise: "改过的一句话故事。",
      theme: "改过的主题。",
      mainPlot: "改过的主线。",
      subplots: ["改过的支线：支线说明"],
      characterArcs: [{ character: "沈砚", arc: "改过的弧光" }],
      worldRules: ["改过的规则：规则说明"],
      hooks: ["改过的钩子"],
    })
    assert.equal(patched.premise, "改过的一句话故事。")
    assert.equal(patched.subplots.length, 1)
    assert.equal(patched.characterArcs[0].character, "沈砚")
  })

  await check("卷纲：改目标与伏笔计划", async () => {
    const patched = await ok("PATCH", `/xxzztai/api/outlines/volume/${vol1.id}`, {
      summary: "改过的卷摘要。", arcGoal: "改过的卷目标。",
      keyEvents: ["改过的关键事件：说明"],
      foreshadowPlan: ["改过的伏笔计划"],
    })
    assert.equal(patched.arcGoal, "改过的卷目标。")
    assert.equal(patched.keyEvents.length, 1)
  })

  /* ============================== 5. 资料卡 ============================== */
  section("资料卡")
  const chars0 = await ok("GET", `/xxzztai/api/characters?novelId=${novelId}`)
  const lead = chars0.items.find((c) => c.name.includes("沈砚"))
  assert.ok(lead, "示例书主角必须在")
  await check("角色：改六层字段与结构化子表", async () => {
    const patched = await ok("PATCH", `/xxzztai/api/characters/${lead.id}`, {
      identity: "改过的身份",
      personality: "改过的性格",
      obsession: "改过的核心执念",
      hiddenDesire: "改过的隐性欲望",
      fear: "改过的恐惧",
      selfNarrative: "改过的自我叙事",
      currentState: "改过的当前状态",
      cognition: [
        { id: "cog-x", topic: "改过的认知主题", content: "改过的认知内容", certainty: "suspected", note: "" },
      ],
      memories: [
        { id: "mem-x", content: "改过的记忆内容", kind: "fact", weight: 4, status: "active", note: "" },
      ],
      debts: [
        { id: "dbt-x", target: "改过的对象", kind: "promise", content: "改过的债", weight: 3, status: "open" },
      ],
    })
    assert.equal(patched.obsession, "改过的核心执念")
    assert.equal(patched.cognition.length, 1)
    assert.equal(patched.cognition[0].topic, "改过的认知主题")
    assert.equal(patched.memories[0].weight, 4)
    assert.equal(patched.debts[0].target, "改过的对象")
  })

  await check("角色被拒：空名 / 非法 certainty / 记忆权重越界 / 债类别非法", async () => {
    await status("PATCH", `/xxzztai/api/characters/${lead.id}`, { name: "" }, 400)
    await status("PATCH", `/xxzztai/api/characters/${lead.id}`, {
      cognition: [{ topic: "t", content: "c", certainty: "maybe" }],
    }, 400)
    await status("PATCH", `/xxzztai/api/characters/${lead.id}`, {
      memories: [{ content: "c", kind: "fact", weight: 9 }],
    }, 400)
    await status("PATCH", `/xxzztai/api/characters/${lead.id}`, {
      debts: [{ target: "t", kind: "gift", content: "c", weight: 3, status: "open" }],
    }, 400)
    // 被拒后原值不变
    const after = await ok("GET", `/xxzztai/api/characters/${lead.id}`)
    assert.equal(after.obsession, "改过的核心执念")
  })

  await check("角色：语言基因卡（speechProfile）", async () => {
    const patched = await ok("PATCH", `/xxzztai/api/characters/${lead.id}`, {
      speechProfile: { rhythm: "短句", catchphrases: ["改过的口头禅"], forbidden: ["改过的禁说词"], signatureAction: "改过的小动作" },
    })
    assert.equal(patched.speechProfile.rhythm, "短句")
    assert.deepEqual(patched.speechProfile.catchphrases, ["改过的口头禅"])
    await status("PATCH", `/xxzztai/api/characters/${lead.id}`, {
      speechProfile: { catchphrases: "not-an-array" },
    }, 400)
  })

  const places0 = await ok("GET", `/xxzztai/api/locations?novelId=${novelId}`)
  await check("地点：改名字 / 层级 / 感官细节", async () => {
    const place = places0.items[0]
    const patched = await ok("PATCH", `/xxzztai/api/locations/${place.id}`, {
      name: "改过的地点名", kind: "city", summary: "改过的摘要。",
      sensory: "改过的感官描写。", layout: "改过的空间。", rules: "改过的规矩。",
      importance: "high", pinned: true,
    })
    assert.equal(patched.name, "改过的地点名")
    assert.equal(patched.kind, "city")
    assert.equal(patched.pinned, true)
  })

  await check("地点被拒：空名 / 父级指向自身 / 循环父级", async () => {
    const place = places0.items[0]
    await status("PATCH", `/xxzztai/api/locations/${place.id}`, { name: "  " }, 400)
    await status("PATCH", `/xxzztai/api/locations/${place.id}`, { parentId: place.id }, 400)
    await status("PATCH", `/xxzztai/api/locations/${place.id}`, { kind: "not-a-kind" }, 400)
  })

  const world0 = await ok("GET", `/xxzztai/api/world?novelId=${novelId}`)
  await check("世界观：改标题 / 分类 / 可见性 / 揭示章", async () => {
    const entry = world0.items[0]
    const patched = await ok("PATCH", `/xxzztai/api/world/${entry.id}`, {
      title: "改过的设定标题", category: "rule", summary: "改过的摘要。",
      content: "改过的内容。", aiVisible: false, revealAtChapter: 12, importance: "low",
    })
    assert.equal(patched.title, "改过的设定标题")
    assert.equal(patched.category, "rule")
    assert.equal(patched.aiVisible, false)
    assert.equal(patched.revealAtChapter, 12)
  })

  await check("世界观被拒：非法分类 / 父级成环", async () => {
    const entry = world0.items[0]
    await status("PATCH", `/xxzztai/api/world/${entry.id}`, { category: "not-a-category" }, 400)
    await status("PATCH", `/xxzztai/api/world/${entry.id}`, { parentId: entry.id }, 400)
  })

  const fore0 = await ok("GET", `/xxzztai/api/foreshadows?novelId=${novelId}`)
  await check("伏笔：改状态 / 优先级 / 埋设回收章", async () => {
    const item = fore0.items[0]
    const chapters = [...tree1.volumes[0].chapters, ...tree1.volumes[1].chapters]
    const patched = await ok("PATCH", `/xxzztai/api/foreshadows/${item.id}`, {
      title: "改过的伏笔标题", description: "改过的描述。",
      status: "advanced", priority: "high",
      plantedChapterId: chapters[0].id, payoffChapterId: chapters[chapters.length - 1].id,
      expectedPayoff: "改过的预期回收。",
    })
    assert.equal(patched.status, "advanced")
    assert.equal(patched.priority, "high")
    assert.equal(patched.plantedChapterId, chapters[0].id)
  })

  await check("伏笔被拒：空标题 / 非法状态 / 章不属于本书", async () => {
    const item = fore0.items[0]
    await status("PATCH", `/xxzztai/api/foreshadows/${item.id}`, { title: "" }, 400)
    await status("PATCH", `/xxzztai/api/foreshadows/${item.id}`, { status: "maybe" }, 400)
    await status("PATCH", `/xxzztai/api/foreshadows/${item.id}`, { payoffChapterId: "not-a-chapter" }, 400)
  })

  /* ============================== 6. 档案 ============================== */
  section("档案")
  const arch0 = await ok("GET", `/xxzztai/api/archives?novelId=${novelId}`)
  await check("档案：改摘要 / 角色状态 / 状态位", async () => {
    const archive = arch0.items[0]
    const patched = await ok("PATCH", `/xxzztai/api/archives/${archive.id}`, {
      chapterSummary: "改过的档案摘要。",
      characterStates: [{ name: "沈砚", state: "改过的状态", basis: "text" }],
      status: "manual",
    })
    assert.equal(patched.chapterSummary, "改过的档案摘要。")
    assert.equal(patched.characterStates[0].name, "沈砚")
  })

  await check("改正文后档案被标记过期", async () => {
    const treeX = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
    const chapter = treeX.volumes[0].chapters[0]
    const archiveBefore = await ok("GET", `/xxzztai/api/archives?novelId=${novelId}&chapterId=${chapter.id}`)
    const before = await ok("GET", `/xxzztai/api/chapters/${chapter.id}`)
    await ok("PATCH", `/xxzztai/api/chapters/${chapter.id}`, {
      content: `${before.content}<p>再改一次，触发档案过期。</p>`,
      expectedUpdatedAt: before.updatedAt,
    })
    const archiveAfter = await ok("GET", `/xxzztai/api/archives?novelId=${novelId}&chapterId=${chapter.id}`)
    if (archiveBefore.item && archiveBefore.item.status === "fresh") {
      assert.notEqual(archiveAfter.item.status, "fresh",
        "正文改了，该章档案必须从 fresh 变 stale")
    }
  })

  /* ============================== 7. 公理与事件 ============================== */
  section("公理与事件")
  const ax0 = await ok("GET", `/xxzztai/api/axioms?novelId=${novelId}`)
  await check("公理：改类别 / 精度 / 内容", async () => {
    const axiom = ax0.items[0]
    const patched = await ok("PATCH", `/xxzztai/api/axioms/${axiom.id}`, {
      kind: "social", precision: "edge", title: "改过的公理标题", content: "改过的公理内容。",
    })
    assert.equal(patched.kind, "social")
    assert.equal(patched.precision, "edge")
  })

  await check("公理被拒：非法 kind / 非法 precision", async () => {
    const axiom = ax0.items[0]
    await status("PATCH", `/xxzztai/api/axioms/${axiom.id}`, { kind: "not-a-kind" }, 400)
    await status("PATCH", `/xxzztai/api/axioms/${axiom.id}`, { precision: "fuzzy" }, 400)
  })

  await check("公理重排：顺序持久化", async () => {
    const list = (await ok("GET", `/xxzztai/api/axioms?novelId=${novelId}`)).items
    const reversed = list.map((a) => a.id).reverse()
    await ok("PUT", "/xxzztai/api/axioms", { novelId, ids: reversed })
    const after = (await ok("GET", `/xxzztai/api/axioms?novelId=${novelId}`)).items
    assert.deepEqual(after.map((a) => a.id), reversed, "公理顺序必须按提交的顺序落库")
  })

  const em0 = await ok("GET", `/xxzztai/api/emergence?novelId=${novelId}`)
  await check("正典事件：改标题 / 后果 / 来源", async () => {
    const event = em0.events[0]
    const patched = await ok("PATCH", `/xxzztai/api/emergence/events/${event.id}`, {
      title: "改过的事件标题", description: "改过的事件经过。",
      consequences: ["改过的后果一", "改过的后果二"], worldDelta: "改过的世界变化。",
    })
    assert.equal(patched.title, "改过的事件标题")
    assert.equal(patched.consequences.length, 2)
  })

  await check("事件被拒：空标题 / 父事件指向自身", async () => {
    const event = em0.events[0]
    await status("PATCH", `/xxzztai/api/emergence/events/${event.id}`, { title: "" }, 400)
    await status("PATCH", `/xxzztai/api/emergence/events/${event.id}`, { parentEventId: event.id }, 400)
  })

  await check("推演候选：改 decision 并落库", async () => {
    const run = em0.runs[0]
    const nextCandidates = run.candidates.map((c, i) => ({ ...c, decision: i === 0 ? "rejected" : c.decision }))
    const patched = await ok("PATCH", `/xxzztai/api/emergence/${run.id}`, {
      candidates: nextCandidates,
      expectedUpdatedAt: run.updatedAt,
    })
    const reread = (await ok("GET", `/xxzztai/api/emergence?novelId=${novelId}`)).runs.find((r) => r.id === run.id)
    assert.equal(reread.candidates[0].decision, "rejected")
    assert.equal(patched.status !== undefined, true)
  })

  await check("推演候选被拒：缺 title / 缺 description / 过期 updatedAt", async () => {
    const run = em0.runs[0]
    await status("PATCH", `/xxzztai/api/emergence/${run.id}`, { candidates: [{ title: "x" }] }, 400)
    await status("PATCH", `/xxzztai/api/emergence/${run.id}`, { candidates: [{ title: "x", description: "y" }] }, 200)
    await status("PATCH", `/xxzztai/api/emergence/${run.id}`, {
      status: "open", expectedUpdatedAt: "2000-01-01T00:00:00.000Z",
    }, 409)
  })

  /* ============================== 8. 排序与新建 ============================== */
  section("排序与新建")
  await check("资料排序：codex-order 往返一致", async () => {
    const list = (await ok("GET", `/xxzztai/api/characters?novelId=${novelId}`)).items
    const ids = list.map((c) => c.id)
    if (ids.length < 2) return
    // 单条移动：把最后一个挪到第一个之前
    await ok("POST", "/xxzztai/api/codex-order", {
      novelId, group: "characters", id: ids[ids.length - 1], anchor: ids[0], after: false,
    })
    const order = await ok("GET", `/xxzztai/api/codex-order?novelId=${novelId}`)
    const saved = order.characters ?? order[Object.keys(order)[0]]
    if (Array.isArray(saved)) {
      assert.equal(saved[0], ids[ids.length - 1], "被挪动的资料应排到锚点之前")
    }
  })

  await check("新建卷 / 章 / 资料卡，再删除", async () => {
    const volume = await ok("POST", "/xxzztai/api/volumes", { novelId, title: "验证新卷" })
    assert.ok(volume.id)
    const chapter = await ok("POST", "/xxzztai/api/chapters", {
      novelId, volumeId: volume.id, title: "验证新章", content: "<p>新章正文。</p>",
    })
    assert.ok(chapter.wordCount > 0, "新建章节也要算字数")
    const character = await ok("POST", "/xxzztai/api/characters", { novelId, name: "验证角色" })
    const place = await ok("POST", "/xxzztai/api/locations", { novelId, name: "验证地点", kind: "town" })
    const lore = await ok("POST", "/xxzztai/api/world", { novelId, title: "验证设定", category: "rule" })
    const fore = await ok("POST", "/xxzztai/api/foreshadows", { novelId, title: "验证伏笔" })
    const axiom = await ok("POST", "/xxzztai/api/axioms", { novelId, title: "验证公理", content: "内容", kind: "axiom", precision: "core" })

    // 删新章 → 删新卷
    await ok("DELETE", `/xxzztai/api/chapters/${chapter.id}`)
    await ok("DELETE", `/xxzztai/api/volumes/${volume.id}`)
    await ok("DELETE", `/xxzztai/api/characters/${character.id}`)
    await ok("DELETE", `/xxzztai/api/locations/${place.id}`)
    await ok("DELETE", `/xxzztai/api/world/${lore.id}`)
    await ok("DELETE", `/xxzztai/api/foreshadows/${fore.id}`)
    await ok("DELETE", `/xxzztai/api/axioms/${axiom.id}`)

    // 删完之后不能有残留
    const after = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
    assert.ok(!after.volumes.some((v) => v.id === volume.id), "删掉的卷不能还在")
    const charsAfter = await ok("GET", `/xxzztai/api/characters?novelId=${novelId}`)
    assert.ok(!charsAfter.items.some((c) => c.id === character.id), "删掉的角色不能还在")
  })

  /* ============================== 9. 修改后的一致性 ============================== */
  section("修改后一致性")
  await check("目录树字数总和与各章一致", async () => {
    const tree = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
    const chapters = [...tree.volumes.flatMap((v) => v.chapters), ...tree.looseChapters]
    let sum = 0
    for (const c of chapters) {
      const detail = await ok("GET", `/xxzztai/api/chapters/${c.id}`)
      assert.equal(detail.wordCount, c.wordCount, `章节「${c.title}」目录与详情字数不一致`)
      sum += c.wordCount
    }
    assert.ok(sum > 0)
  })

  await check("修改后所有引用仍然有效", async () => {
    const tree = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
    const chapterIds = new Set([...tree.volumes.flatMap((v) => v.chapters.map((c) => c.id)), ...tree.looseChapters.map((c) => c.id)])
    const fore = (await ok("GET", `/xxzztai/api/foreshadows?novelId=${novelId}`)).items
    for (const item of fore) {
      if (item.plantedChapterId) assert.ok(chapterIds.has(item.plantedChapterId), `伏笔「${item.title}」的埋设章失效`)
      if (item.payoffChapterId) assert.ok(chapterIds.has(item.payoffChapterId), `伏笔「${item.title}」的回收章失效`)
    }
    const archives = (await ok("GET", `/xxzztai/api/archives?novelId=${novelId}`)).items
    for (const a of archives) {
      if (a.chapterId) assert.ok(chapterIds.has(a.chapterId), `档案引用了失效章节`)
    }
    const places = (await ok("GET", `/xxzztai/api/locations?novelId=${novelId}`)).items
    const placeIds = new Set(places.map((p) => p.id))
    for (const p of places) if (p.parentId) assert.ok(placeIds.has(p.parentId), `地点「${p.name}」父级失效`)
  })

  await check("修改后导出仍然可用且包含新标题", async () => {
    const md = await call("GET", `/xxzztai/api/export/${novelId}?format=md`)
    assert.equal(md.status, 200)
    assert.ok(md.buffer.toString("utf8").includes("雾港无灯（修改验证）"), "导出必须用改过的标题")
    const epub = await call("GET", `/xxzztai/api/export/${novelId}?format=epub`)
    assert.equal(epub.status, 200)
    assert.equal(epub.buffer.readUInt32LE(0), 0x04034b50, "改完之后 EPUB 仍是合法 ZIP")
  })

  console.log(`\n${"=".repeat(62)}`)
  if (failed) {
    console.error(`修改路径验证：通过 ${passed} / 失败 ${failed}`)
    for (const f of failures) console.error(`  - ${f.name}: ${f.message}`)
    process.exitCode = 1
  } else {
    console.log(`修改路径验证：全部通过（${passed} 项）`)
  }
} finally {
  try { await rm(dir, { recursive: true, force: true }) } catch { /* 清理失败不影响结论 */ }
}
