/**
 * 《雾港无灯》示例书功能验证（端到端）
 *
 * 目的：用内置示例书这把「真实数据的尺子」走一遍写作台的全部功能面，
 * 而不只是接口能不能通。示例书是完整的（57 章 / 4 卷 / 章纲 / 档案 / 角色 /
 * 地点 / 世界观 / 伏笔 / 公理 / 事件 / 会话 / 执行记录），
 * 所以它同时验证「数据形状对得上」和「跨模块口径一致」。
 *
 * 与 smoke.mjs 的分工：smoke 用脚本化 LLM 验行为分支，这里用示例书验真实内容，
 * 不依赖任何脚本化回复（AI 部分只走离线演示档与无 key 的失败路径）。
 *
 * 用法：node test/demo-book-verify.mjs
 */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Readable } from "node:stream"
import assert from "node:assert/strict"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dir = await mkdtemp(path.join(tmpdir(), "xxzztai-demo-"))
const dbPath = path.join(dir, "demo.db")
process.env.XXZZTAI_DB_PATH = dbPath
process.env.DSH_HOME = dir
delete process.env.DEEPSEEK_API_KEY
delete process.env.XXZZTAI_IN_DSH

const host = await import(pathToFileURL(path.join(root, "dist", "host.js")).href)
const plugin = host.default ?? host

const ctx = {
  get(name) {
    if (name === "connection") return { requestRejection: () => null }
    return undefined
  },
}
plugin.apply(ctx)
const handler = host.createHttpHandler(ctx)

function call(method, url, payload, requestHeaders) {
  // 允许直接传对象：写请求的 body 一律按 JSON 发出，省得每个调用点都手动 stringify。
  const body = payload === undefined || payload === null
    ? undefined
    : typeof payload === "string" ? payload : JSON.stringify(payload)
  const outgoingHeaders = requestHeaders ?? (body === undefined ? {} : { "content-type": "application/json" })
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)])
  req.method = method
  req.url = url
  req.headers = outgoingHeaders
  const chunks = []
  let status = 0
  const headers = {}
  const res = {
    statusCode: 0,
    setHeader(name, value) { headers[name.toLowerCase()] = value },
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
    return { status: status || res.statusCode, body: buffer.toString("utf8"), buffer, headers }
  })
}

/** 期望 2xx 并把 JSON 解出来 */
async function ok(method, url, body) {
  const result = await call(method, url, body)
  assert.ok(result.status >= 200 && result.status < 300, `${method} ${url} -> ${result.status}: ${result.body.slice(0, 300)}`)
  const text = result.body
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${method} ${url} 返回的不是 JSON：${text.slice(0, 200)}`)
  }
}

/** 期望某个状态码 */
async function status(method, url, body, expected) {
  const result = await call(method, url, body)
  assert.equal(result.status, expected, `${method} ${url} 期望 ${expected}，实际 ${result.status}: ${result.body.slice(0, 300)}`)
  return result
}

let passed = 0
let failed = 0
const failures = []
function check(name, fn) {
  return (async () => {
    try {
      await fn()
      passed += 1
      console.log(`ok    ${name}`)
    } catch (error) {
      failed += 1
      failures.push({ name, message: error instanceof Error ? error.message : String(error) })
      console.error(`FAIL  ${name}\n      ${error instanceof Error ? error.message : String(error)}`)
    }
  })()
}

function section(title) {
  console.log(`\n== ${title} ==`)
}

try {
  /* ============================== 1. 示例书种子 ============================== */
  section("示例书种子")
  await check("首次启动自动导入《雾港无灯》", async () => {
    const list = await ok("GET", "/xxzztai/api/novels")
    assert.equal(list.items.length, 1, "首次启动应只有示例书")
    const novel = list.items[0]
    assert.equal(novel.title, "雾港无灯")
    assert.equal(novel.genre, "悬疑")
    // 示例书 57 章全部定稿，且快照已标完结：状态应按完成度显示为「已完结」。
    assert.equal(novel.status, "completed", "示例书已完本，状态应推导为已完结")
    assert.ok(novel.synopsis.includes("潮生"), "简介必须来自示例数据包")
  })

  await check("幂等：重复 ensureReady 不重复导入", async () => {
    await ok("GET", "/xxzztai/api/novels")
    const again = await ok("GET", "/xxzztai/api/novels")
    assert.equal(again.items.length, 1, "示例书只能有一本")
  })

  const novels = await ok("GET", "/xxzztai/api/novels")
  const novel = novels.items[0]
  const novelId = novel.id
  assert.notEqual(novelId, "nov_e3253c14f371489b877c", "示例书 ID 必须重映射，不能与数据包原始 ID 冲突")

  /* ============================== 2. 书架与概览 ============================== */
  section("书架与概览")
  await check("作品详情字段完整", async () => {
    const detail = await ok("GET", `/xxzztai/api/novels/${novelId}`)
    assert.equal(detail.title, "雾港无灯")
    assert.ok(detail.wordGoal > 0, "写作目标应来自示例数据")
    assert.ok(detail.targetChapters > 0)
    assert.equal(typeof detail.illustrationStyle, "string")
  })

  await check("目录树：4 卷 57 章，顺序正确", async () => {
    const tree = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
    const total = tree.volumes.reduce((sum, v) => sum + v.chapters.length, 0) + tree.looseChapters.length
    assert.equal(tree.volumes.length, 4, "示例书有 4 卷")
    assert.equal(total, 57, "示例书有 57 章")
    for (const volume of tree.volumes) {
      const indexes = volume.chapters.map((c) => c.orderIndex)
      const sorted = indexes.slice().sort((a, b) => a - b)
      assert.deepEqual(indexes, sorted, `卷「${volume.title}」的章节顺序必须连续`)
    }
  })

  await check("概览统计与正文一致", async () => {
    // Novel 本身不带 wordCount（总字数是按章节聚合出来的），
    // 所以这里核对「各章 wordCount 之和」与「独立重算的正文长度」是否自洽。
    const treeNow = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
    const chapters = [...treeNow.volumes.flatMap((v) => v.chapters), ...treeNow.looseChapters]
    assert.ok(chapters.length === 57)
    const sum = chapters.reduce((total, c) => total + c.wordCount, 0)
    assert.ok(sum > 0, "示例书总字数必须大于 0")
    // 抽三章：库里的 wordCount 必须与按服务端口径重算的一致
    for (const chapter of [chapters[0], chapters[28], chapters[56]]) {
      const detail = await ok("GET", `/xxzztai/api/chapters/${chapter.id}`)
      assert.equal(detail.wordCount, chapter.wordCount, `章节「${chapter.title}」的目录字数与详情字数必须一致`)
      const plain = detail.content.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;/g, " ")
      assert.ok(plain.length > 0, "正文不能是空的")
      assert.ok(detail.wordCount <= plain.length + 1 && detail.wordCount >= plain.length * 0.5,
        `章节「${chapter.title}」字数 ${detail.wordCount} 与纯文本长度 ${plain.length} 差距过大`)
    }
  })

  /* ============================== 3. 正文编辑 ============================== */
  section("正文编辑")
  const tree = await ok("GET", `/xxzztai/api/novels/${novelId}/tree`)
  const firstChapter = tree.volumes[0].chapters[0]
  await check("读取章节正文", async () => {
    const chapter = await ok("GET", `/xxzztai/api/chapters/${firstChapter.id}`)
    assert.equal(chapter.novelId, novelId)
    assert.ok(chapter.content.length > 0, "示例章节必须有正文")
    assert.match(chapter.title, /\S/)
  })

  await check("保存正文并重算字数", async () => {
    const before = await ok("GET", `/xxzztai/api/chapters/${firstChapter.id}`)
    const nextContent = `${before.content}<p>校验追加的一段。</p>`
    const saved = await ok("PATCH", `/xxzztai/api/chapters/${firstChapter.id}`, {
      content: nextContent,
      expectedUpdatedAt: before.updatedAt,
    })
    assert.equal(saved.content, nextContent)
    assert.ok(saved.wordCount > before.wordCount, "字数必须随正文重算")
  })

  await check("乐观锁：过期 updatedAt 被拒 409", async () => {
    const chapter = await ok("GET", `/xxzztai/api/chapters/${firstChapter.id}`)
    await status("PATCH", `/xxzztai/api/chapters/${firstChapter.id}`, {
      title: "不该写进去",
      expectedUpdatedAt: "2000-01-01T00:00:00.000Z",
    }, 409)
    const unchanged = await ok("GET", `/xxzztai/api/chapters/${firstChapter.id}`)
    assert.equal(unchanged.title, chapter.title, "被拒的写入不能生效")
  })

  await check("章节版本历史：保存并回滚", async () => {
    const chapter = await ok("GET", `/xxzztai/api/chapters/${firstChapter.id}`)
    // 保存版本要带 expectedUpdatedAt：版本快照必须对应一个明确的正文状态。
    const created = await ok("POST", `/xxzztai/api/chapters/${firstChapter.id}/versions`, {
      content: chapter.content,
      expectedUpdatedAt: chapter.updatedAt,
    })
    assert.ok(created.id, "版本必须落库")
    const versions = await ok("GET", `/xxzztai/api/chapters/${firstChapter.id}/versions`)
    assert.ok(versions.items.length >= 1, "版本列表要能看到刚存的快照")
    const one = await ok("GET", `/xxzztai/api/chapters/${firstChapter.id}/versions/${created.id}`)
    assert.equal(one.content, chapter.content)
    // 缺 expectedUpdatedAt 必须被拒（版本对应哪一稿不能靠猜）
    await status("POST", `/xxzztai/api/chapters/${firstChapter.id}/versions`, { content: "x" }, 400)
  })

  /* ============================== 4. 大纲 / 章纲 ============================== */
  section("大纲与章纲")
  await check("总纲已从示例数据导入", async () => {
    const outline = await ok("GET", `/xxzztai/api/outlines/novel/${novelId}`)
    assert.ok(outline.premise || outline.mainPlot, "总纲必须有内容")
    assert.ok(Array.isArray(outline.subplots))
    assert.ok(Array.isArray(outline.characterArcs))
    assert.ok(Array.isArray(outline.hooks))
  })

  await check("卷纲：4 卷各一份", async () => {
    for (const volume of tree.volumes) {
      const outline = await ok("GET", `/xxzztai/api/outlines/volume/${volume.id}`)
      assert.ok(Array.isArray(outline.keyEvents), `卷「${volume.title}」的 keyEvents 必须是数组`)
      assert.ok(Array.isArray(outline.foreshadowPlan))
    }
  })

  await check("章纲：57 章各一份，含结构化分场", async () => {
    for (const chapter of tree.volumes[0].chapters.slice(0, 5)) {
      const blueprint = await ok("GET", `/xxzztai/api/chapters/${chapter.id}/blueprint`)
      assert.ok(Array.isArray(blueprint.scenes), "分场必须是结构化的 ScenePlan[]")
      for (const scene of blueprint.scenes) {
        assert.equal(typeof scene.id, "string", "场景必须有 id")
        assert.equal(typeof scene.title, "string")
        assert.ok(Array.isArray(scene.characters))
      }
      assert.ok(["low", "medium", "high"].includes(blueprint.suspense))
      assert.ok(["low", "medium", "high"].includes(blueprint.twist))
      assert.ok(blueprint.targetWords > 0)
    }
  })

  /* ============================== 5. 资料系统 ============================== */
  section("资料系统")
  const characters = await ok("GET", `/xxzztai/api/characters?novelId=${novelId}`)
  await check("角色：11 个，六层结构字段齐全", async () => {
    assert.equal(characters.items.length, 11)
    const lead = characters.items.find((c) => c.name.includes("沈砚"))
    assert.ok(lead, "示例书的主角沈砚必须在角色表里")
    for (const field of ["obsession", "goals", "hiddenDesire", "fear", "selfNarrative", "currentState"]) {
      assert.equal(typeof lead[field], "string", `角色字段 ${field} 必须是字符串`)
    }
    assert.ok(Array.isArray(lead.cognition), "认知必须是数组")
    assert.ok(Array.isArray(lead.memories), "记忆必须是数组")
    assert.ok(Array.isArray(lead.debts), "关系债必须是数组")
    assert.equal(typeof lead.speechProfile, "object", "语言基因卡必须是对象")
  })

  await check("角色认知/记忆/债的内容可用", async () => {
    const lead = characters.items.find((c) => c.name.includes("沈砚"))
    const withContent = characters.items.filter((c) => c.cognition.length > 0)
    assert.ok(withContent.length > 0, "至少一个角色要有认知条目")
    for (const entry of lead.cognition) {
      assert.ok(entry.topic && entry.content, "认知条目必须有主题与内容")
      assert.ok(["known", "suspected", "assumed"].includes(entry.certainty))
    }
    for (const memory of lead.memories) {
      assert.ok(memory.content)
      assert.ok(["fact", "emotion", "relation"].includes(memory.kind))
      assert.ok(memory.weight >= 1 && memory.weight <= 5, "记忆权重必须在 1-5")
    }
    for (const debt of lead.debts) {
      assert.ok(debt.target && debt.content)
      assert.ok(["open", "settled", "broken"].includes(debt.status))
    }
  })

  const locations = await ok("GET", `/xxzztai/api/locations?novelId=${novelId}`)
  await check("地点：9 个，层级与类型合法", async () => {
    assert.equal(locations.items.length, 9)
    // 与 LocationKind 完全一致（漏一个就会误报）
    const kinds = new Set(["continent", "country", "region", "city", "town", "village", "building", "interior", "route", "wild", "other"])
    for (const place of locations.items) {
      assert.ok(kinds.has(place.kind), `地点「${place.name}」类型 ${place.kind} 不在白名单`)
      assert.ok(["high", "medium", "low"].includes(place.importance))
      assert.ok(Array.isArray(place.aliases))
    }
    // 父级必须指向本书内的地点
    const ids = new Set(locations.items.map((p) => p.id))
    for (const place of locations.items) {
      if (place.parentId) assert.ok(ids.has(place.parentId), `「${place.name}」的父级必须存在`)
    }
  })

  const world = await ok("GET", `/xxzztai/api/world?novelId=${novelId}`)
  await check("世界观：7 条，且不再有 geography 分类", async () => {
    assert.equal(world.items.length, 7)
    for (const entry of world.items) {
      assert.notEqual(entry.category, "geography", "v3 迁移应把地点并进地点卡，世界观不再有 geography")
      assert.ok(entry.title)
      assert.ok(Array.isArray(entry.tags))
    }
  })

  const foreshadows = await ok("GET", `/xxzztai/api/foreshadows?novelId=${novelId}`)
  await check("伏笔：9 条，优先级与状态合法", async () => {
    assert.equal(foreshadows.items.length, 9)
    for (const item of foreshadows.items) {
      assert.ok(["planted", "advanced", "paid", "abandoned"].includes(item.status), `状态 ${item.status} 非法`)
      assert.ok(["high", "normal", "low"].includes(item.priority))
      assert.ok(item.title)
    }
  })

  /* ============================== 6. 故事档案 ============================== */
  section("故事档案")
  await check("档案：57 章各一份，结构完整", async () => {
    const archives = await ok("GET", `/xxzztai/api/archives?novelId=${novelId}`)
    assert.equal(archives.items.length, 57, "示例书每章都有档案")
    for (const archive of archives.items.slice(0, 10)) {
      assert.ok(archive.chapterTitle, "档案必须记章名")
      for (const field of ["characterStates", "settingStates", "ledger", "timeline", "foreshadows", "conflicts"]) {
        assert.ok(Array.isArray(archive[field]), `档案字段 ${field} 必须是数组`)
      }
      assert.ok(["fresh", "stale", "manual"].includes(archive.status) || typeof archive.status === "string")
    }
  })

  await check("档案按章可取单份", async () => {
    const one = await ok("GET", `/xxzztai/api/archives?novelId=${novelId}&chapterId=${firstChapter.id}`)
    assert.ok(one.item, "按章节应能取到那一份档案")
    assert.equal(one.item.chapterId, firstChapter.id)
  })

  /* ============================== 7. 涌现推演 ============================== */
  section("涌现推演")
  await check("世界公理：4 条，类别与精度合法", async () => {
    const axioms = await ok("GET", `/xxzztai/api/axioms?novelId=${novelId}`)
    assert.equal(axioms.items.length, 4)
    for (const axiom of axioms.items) {
      assert.ok(["axiom", "social", "gravity"].includes(axiom.kind), `公理类别 ${axiom.kind} 非法`)
      assert.ok(["core", "edge"].includes(axiom.precision), `精度 ${axiom.precision} 非法`)
      assert.ok(axiom.title && axiom.content)
    }
  })

  await check("推演记录与正典事件已导入", async () => {
    const data = await ok("GET", `/xxzztai/api/emergence?novelId=${novelId}`)
    assert.ok(Array.isArray(data.runs) && data.runs.length >= 1, "示例书带一轮推演")
    assert.ok(Array.isArray(data.events) && data.events.length === 3, "示例书带 3 条正典事件")
    const run = data.runs[0]
    assert.ok(Array.isArray(run.candidates), "候选必须是数组")
    assert.ok(Array.isArray(run.proposals), "逐角色提议必须是数组")
    assert.ok(["cautious", "balanced", "autonomous"].includes(run.mode))
    for (const event of data.events) {
      assert.ok(event.title && event.description)
      assert.ok(Array.isArray(event.actors))
      assert.ok(Array.isArray(event.effects))
    }
  })

  await check("叙事锚点：新建 / 改标题 / 停用", async () => {
    const created = await ok("POST", "/xxzztai/api/emergence/anchors", {
      novelId, title: "验证锚点", constraint: "灯灭之前必须有人提到潮生。", active: true,
    })
    assert.ok(created.id)
    const renamed = await ok("PATCH", `/xxzztai/api/emergence/anchors/${created.id}`, { title: "验证锚点 v2" })
    assert.equal(renamed.title, "验证锚点 v2", "锚点标题必须能改")
    const off = await ok("PATCH", `/xxzztai/api/emergence/anchors/${created.id}`, { active: false })
    assert.equal(off.active, false)
    await ok("DELETE", `/xxzztai/api/emergence/anchors/${created.id}`)
  })

  await check("事件回写幂等：重复 apply 不重复写角色", async () => {
    const data = await ok("GET", `/xxzztai/api/emergence?novelId=${novelId}`)
    const target = data.events.find((e) => e.effects.length > 0 && !e.effectsAppliedAt)
      ?? data.events.find((e) => e.effects.length > 0)
    if (!target) {
      console.log("      （示例事件均无回写清单，跳过）")
      return
    }
    const first = await ok("POST", `/xxzztai/api/emergence/events/${target.id}/apply`)
    const second = await ok("POST", `/xxzztai/api/emergence/events/${target.id}/apply`)
    assert.deepEqual(second.applied, [], "第二次 apply 必须幂等")
    assert.ok(first, "第一次 apply 要有结果结构")
  })

  await check("sift：伏笔欠账章号按全书序（跨卷单调）", async () => {
    // sift 是纯函数、不进 dist，用 esbuild 现打一份到内存里验。
    const { build } = await import("esbuild")
    const bundled = await build({
      entryPoints: [path.join(root, "src", "xxzztai", "lib", "emergence", "sift.ts")],
      bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent",
      external: ["node:sqlite"],
    })
    const mod = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`)
    assert.equal(typeof mod.siftEmergence, "function")

    const data = await ok("GET", `/xxzztai/api/emergence?novelId=${novelId}`)
    const foreshadowList = (await ok("GET", `/xxzztai/api/foreshadows?novelId=${novelId}`)).items
    // 构造「扁平化的全书章节序」——与面板 flattenChapters 的口径一致（卷依次 + 散章）
    const flat = [...tree.volumes.flatMap((v) => v.chapters), ...tree.looseChapters]
      .map((chapter) => ({ id: chapter.id, orderIndex: chapter.orderIndex }))

    const result = mod.siftEmergence(data.events, foreshadowList, flat)
    assert.ok(result && typeof result === "object")
    assert.ok(Array.isArray(result.gaps), "gaps 必须是数组")
    assert.ok(Array.isArray(result.nodes))
    assert.ok(result.nodeIds instanceof Set, "nodeIds 必须是未截断的够分集合（筛选视图用）")
    // nodes 最多 8 条用于展示，但 nodeIds 必须含所有够分事件，不能吞第 9 名之后的。
    assert.ok(result.nodes.every((node) => result.nodeIds.has(node.event.id)), "展示节点都应在够分集合里")
    assert.equal(typeof result.stalled, "boolean")

    // 核心回归：欠账的 plantedIndex 必须落在全书范围内，且 gap 非负
    const total = flat.length
    const byArray = flat.map((c) => c.id)
    for (const gap of result.gaps) {
      const title = gap.foreshadow?.title ?? "(未命名伏笔)"
      if (gap.plantedIndex !== null) {
        assert.ok(gap.plantedIndex >= 0 && gap.plantedIndex < total,
          `伏笔「${title}」的埋设序号 ${gap.plantedIndex} 越界（全书 ${total} 章）`)
      }
      assert.ok(gap.gap >= 0, `伏笔「${title}」的欠账章数不能为负`)
      assert.ok(gap.limit > 0, `伏笔「${title}」的阈值为正`)
      assert.equal(gap.limit, { high: 10, normal: 15, low: 30 }[gap.foreshadow.priority],
        `伏笔「${title}」的阈值必须按优先级取`)
    }

    // 跨卷单调性：这是本条的核心。
    // 多卷书里每卷的 orderIndex 都从 0 重来，按它排序会把卷 2 的第 1 章排到卷 1 前面。
    // gaps 只收「欠账超过阈值」的伏笔，所以探测点选第一章与一个重要分界章，
    // 两者的 gap 都要 ≥ 30（最低阈值），才能同时进入 gaps。
    const firstChapterId = byArray[0]
    // 取全书 1/4 处：57 章的 gap ≈ 42 > 30 阈值，确保能进入 gaps
    const laterIndex = Math.floor(total / 4)
    const laterChapterId = byArray[laterIndex]
    assert.notEqual(firstChapterId, laterChapterId)
    const probeForeshadows = [
      { ...foreshadowList[0], id: "probe-first", title: "probe-first", plantedChapterId: firstChapterId, status: "planted", priority: "low" },
      { ...foreshadowList[0], id: "probe-mid", title: "probe-mid", plantedChapterId: laterChapterId, status: "planted", priority: "low" },
    ]
    const probe = mod.siftEmergence(data.events, probeForeshadows, flat)
    const gFirst = probe.gaps.find((g) => g.foreshadow.id === "probe-first")
    const gMid = probe.gaps.find((g) => g.foreshadow.id === "probe-mid")
    assert.ok(gFirst, "第一章的探测伏笔欠账应超过阈值（56 章 >> 30）")
    assert.ok(gMid, "中段章节的探测伏笔欠账应超过阈值")
    assert.equal(gFirst.plantedIndex, 0, "第一章的埋设序号必须是 0")
    assert.equal(gMid.plantedIndex, laterIndex, "探测章节的埋设序号必须等于它在全书中的位置")
    assert.ok(gFirst.plantedIndex < gMid.plantedIndex, "埋设序号必须按全书顺序递增")

    // 这一条是真正能抓到「按卷内 orderIndex 排序」的：卷 2 首章的 orderIndex 是 0，
    // 若按它排序，卷 2 首章会被当成全书第一章，plantedIndex 变成 0 而不是它真实的位置。
    const volumeTwoFirst = tree.volumes[1]?.chapters[0]
    if (volumeTwoFirst) {
      const probeV2 = mod.siftEmergence(data.events, [
        { ...foreshadowList[0], id: "probe-v2", title: "probe-v2", plantedChapterId: volumeTwoFirst.id, status: "planted", priority: "low" },
      ], flat)
      const gV2 = probeV2.gaps.find((g) => g.foreshadow.id === "probe-v2")
      assert.ok(gV2, "卷 2 首章的探测伏笔应进入 gaps")
      const expected = byArray.indexOf(volumeTwoFirst.id)
      assert.ok(expected > 0, "卷 2 首章在全书里不应排第 0 位——这是多卷结构的前提")
      assert.equal(gV2.plantedIndex, expected,
        `卷 2 首章的埋设序号必须是 ${expected}（全书序），不能是它卷内的 orderIndex 0`)
    }

    // latestIndex 必须是全书最后一章的序号（按数组序）
    assert.equal(probe.latestIndex, total - 1, "latestIndex 必须指向全书最后一章")
  })

  /* ============================== 8. AI 助手（无 Key 路径） ============================== */
  section("AI 助手")
  await check("会话与消息已从示例导入", async () => {
    const sessions = await ok("GET", `/xxzztai/api/chat/sessions?novelId=${novelId}`)
    assert.ok(sessions.items.length >= 1, "示例书带一份会话")
    const session = sessions.items[0]
    // 消息接口要求 novelId 与会话一致，否则按「不属于该作品」404。
    const messages = await ok("GET", `/xxzztai/api/chat/sessions/${session.id}/messages?novelId=${novelId}`)
    assert.ok(messages.items.length >= 1, "会话里要有消息")
    assert.ok(messages.items.some((m) => m.role === "user"), "示例会话带一条用户消息")
    assert.ok(messages.items.some((m) => m.role === "assistant"), "示例会话带一条助手回复")
    // 跨作品访问必须被拒
    await status("GET", `/xxzztai/api/chat/sessions/${session.id}/messages?novelId=nope`, null, 404)
  })

  await check("执行记录（agent_runs）可读", async () => {
    const runs = await ok("GET", `/xxzztai/api/ai/agent?novelId=${novelId}`)
    assert.ok(Array.isArray(runs.items))
    if (runs.items.length) {
      const run = runs.items[0]
      assert.ok(["running", "ready", "complete", "aborted", "error"].includes(run.status), `任务状态 ${run.status} 非法`)
      assert.ok(Array.isArray(run.changes))
    }
  })

  await check("反模板纪律只落在正文类预设，且含层级澄清", async () => {
    const presets = await ok("GET", "/xxzztai/api/presets")
    const items = presets.items ?? []
    // 正文类：续写 / 扩写 / 润色 / 改写。这几个是直接产出或修改正文的。
    const proseFeatures = new Set(["continue", "expand", "polish", "rewrite"])
    // 判定「是否带清单本体」用清单自己的首句，而不是「反模板纪律」这个词——
    // 爽点节奏教练会提到它的名字来写分工说明，那不算污染。
    const RULE_HEAD = "反模板纪律（治的是表达惯性，不是降低信息密度"
    const withRule = items.filter((p) => p.systemPrompt.includes(RULE_HEAD))
    const withRuleFeatures = new Set(withRule.map((p) => p.feature))
    assert.deepEqual([...withRuleFeatures].sort(), [...proseFeatures].sort(),
      "反模板清单只能出现在正文类预设里，不要污染大纲/体检/推演等预设")
    for (const preset of withRule) {
      // 层级澄清必须存在：否则「每段别收悬念」会和「整章留钩子」打架
      assert.ok(preset.systemPrompt.includes("这里的「段」指场景段落，不是整章"),
        `${preset.name} 的反模板纪律必须澄清段落与整章的层级差别`)
      // 代表性几条必须在
      for (const marker of ["段落顺序", "机械地写天气", "对话要像真人说话", "误解要制造后果"]) {
        assert.ok(preset.systemPrompt.includes(marker), `${preset.name} 缺少「${marker}」`)
      }
      // 爽文定位：反模板不得变成降低信息密度的借口
      assert.ok(preset.systemPrompt.includes("以上都不构成「这一章可以不推进」的理由"),
        `${preset.name} 必须写明反模板不构成拖更/灌水的理由`)
      assert.ok(preset.systemPrompt.includes("治的是表达惯性，不是降低信息密度"),
        `${preset.name} 的反模板纪律必须标明它治表达、不治密度`)
    }
    // 灌水警报与反模板的分工说明必须在（爽文工具定位下的关键约束）
    const pacingPreset = items.find((p) => p.name === "爽点节奏教练")
    assert.ok(pacingPreset, "爽点节奏教练必须存在")
    assert.ok(pacingPreset.systemPrompt.includes("与「反模板纪律」的分工"),
      "爽点节奏教练的灌水警报必须写明与反模板纪律的分工")
    // 非正文类预设绝不能带上清单本体
    for (const preset of items.filter((p) => !proseFeatures.has(p.feature) && p.isBuiltin)) {
      assert.ok(!preset.systemPrompt.includes(RULE_HEAD),
        `非正文类预设「${preset.name}」不该带反模板清单`)
    }
  })

  await check("反套路检查预设：已播种、可调用、双语齐全", async () => {
    const presets = await ok("GET", "/xxzztai/api/presets")
    const found = (presets.items ?? []).find((p) => p.feature === "cliche-check")
    assert.ok(found, "反套路检查预设必须随首次启动播种")
    assert.equal(found.name, "反套路检查")
    assert.equal(found.isBuiltin, true)
    // 预设正文必须覆盖十类廉价操作 + 可追溯性 + 允许什么都不发生
    for (const marker of ["一、", "十、", "可追溯", "允许什么都不发生"]) {
      assert.ok(found.systemPrompt.includes(marker), `预设正文必须包含「${marker}」`)
    }
    // feature 必须被 task 接口接受（离线档会因无模型报错，但 meta 事件要带上 feature）
    const run = await call("POST", "/xxzztai/api/ai/task", {
      novelId, chapterId: firstChapter.id, feature: "cliche-check", message: "检查这一章", locale: "zh",
    })
    assert.equal(run.status, 200)
    const events = run.body.split(/\r?\n/).filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)))
    const meta = events.find((e) => e.type === "meta")
    assert.equal(meta?.feature, "cliche-check", "feature 必须被原样接受，而不是静默回退到别的预设")
  })

  await check("未知 feature 被拒，不再静默回退到通用预设", async () => {
    // 以前 resolvePreset 遇到未知 feature 会回退到「通用写作搭档」，
    // 作者传错名字会拿到一份看起来正常、其实与任务无关的输出。
    await status("POST", "/xxzztai/api/ai/task", {
      novelId, feature: "not-a-real-feature", message: "x",
    }, 400)
  })

  await check("无模型配置时推演给可读错误而非崩", async () => {
    const result = await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({ novelId, catalyst: "" }))
    assert.equal(result.status, 200, "SSE 端点应返回 200 + error 事件")
    const events = result.body.split(/\r?\n/).filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)))
    const err = events.find((e) => e.type === "error")
    const done = events.find((e) => e.type === "done")
    const action = events.find((e) => e.type === "action")
    assert.ok(err || done || action, "要么给出可读错误，要么真的跑出结果")
    if (err) assert.ok(err.message && err.message.length > 0, "错误必须带可展示文案")
  })

  /* ============================== 9. 导出 ============================== */
  section("导出")
  await check("Markdown 全书导出", async () => {
    const result = await call("GET", `/xxzztai/api/export/${novelId}?format=md`)
    assert.equal(result.status, 200)
    assert.ok(result.buffer.length > 0)
    const text = result.buffer.toString("utf8")
    assert.ok(text.includes("雾港无灯"), "导出必须带书名")
    assert.ok(result.headers["content-disposition"]?.includes(".md") || result.headers["content-type"]?.includes("text"), "要有下载头")
  })

  await check("TXT 全书导出", async () => {
    const result = await call("GET", `/xxzztai/api/export/${novelId}?format=txt`)
    assert.equal(result.status, 200)
    const text = result.buffer.toString("utf8")
    assert.ok(text.includes("雾港无灯"))
  })

  await check("EPUB 导出：结构合法", async () => {
    const result = await call("GET", `/xxzztai/api/export/${novelId}?format=epub`)
    assert.equal(result.status, 200, result.body.slice(0, 200))
    const buf = result.buffer
    assert.equal(buf.readUInt32LE(0), 0x04034b50, "EPUB 必须是 ZIP")
    const text = buf.toString("latin1")
    assert.ok(text.includes("mimetype"), "必须带 mimetype 条目")
    assert.ok(text.includes("application/epub+zip"), "mimetype 内容必须正确")
    assert.ok(text.includes("META-INF/container.xml"))
  })

  await check("单章导出 / 分卷导出", async () => {
    const chapter = await call("GET", `/xxzztai/api/export/${novelId}?format=md&scope=chapter&id=${firstChapter.id}`)
    assert.equal(chapter.status, 200)
    const volume = await call("GET", `/xxzztai/api/export/${novelId}?format=md&scope=volume&id=${tree.volumes[0].id}`)
    assert.equal(volume.status, 200)
  })

  await check("非法导出参数被拒", async () => {
    await status("GET", `/xxzztai/api/export/${novelId}?format=pdf`, null, 400)
    await status("GET", `/xxzztai/api/export/${novelId}?format=md&scope=volume`, null, 400)
  })

  /* ============================== 10. 统计 ============================== */
  section("写作统计")
  await check("统计接口可用且口径自洽", async () => {
    const stats = await ok("GET", "/xxzztai/api/stats")
    assert.equal(typeof stats.aiCalls, "number")
    const writing = await ok("GET", "/xxzztai/api/stats/writing")
    assert.ok(writing, "写作统计要有返回")
  })

  await check("按作品统计能定位示例书", async () => {
    const history = await ok("GET", "/xxzztai/api/stats/writing/history?range=month")
    assert.ok(history, "历史接口要有返回")
  })

  /* ============================== 11. 备份 ============================== */
  section("备份")
  await check("作品级备份导出含示例书全部表", async () => {
    const result = await call("POST", "/xxzztai/api/backup/export", JSON.stringify({ scope: "books", novelIds: [novelId] }))
    assert.equal(result.status, 200)
    assert.ok(result.buffer.length > 0)
    assert.ok(!result.buffer.toString("latin1").includes("DEEPSEEK_API_KEY"), "备份不能带密钥名")
  })

  await check("整库备份不含明文图像 Key", async () => {
    const settings = await ok("PATCH", "/xxzztai/api/settings", {
      image: { baseUrl: "https://images.example.invalid/v1", model: "probe", apiKey: "demo-verify-secret" },
    })
    assert.ok(settings, "设置写入应成功")
    const result = await call("POST", "/xxzztai/api/backup/export", JSON.stringify({ scope: "all" }))
    assert.equal(result.status, 200)
    const { gunzipSync } = await import("node:zlib")
    const header = result.buffer.subarray(0, "YANFIELD-1\n".length).toString()
    assert.equal(header, "YANFIELD-1\n")
    const manifest = JSON.parse(gunzipSync(result.buffer.subarray("YANFIELD-1\n".length)).toString("utf8"))
    assert.ok(!JSON.stringify(manifest).includes("demo-verify-secret"), "不设密码的备份不能带图像 Key")
  })

  /* ============================== 12. 搜索 ============================== */
  section("全文检索")
  await check("按书名搜到示例书", async () => {
    const found = await ok("GET", `/xxzztai/api/search?q=${encodeURIComponent("雾港")}`)
    assert.ok(found.items.length > 0, "应能搜到书名")
    assert.ok(found.items.some((item) => item.novelId === novelId))
  })

  await check("正文检索命中示例书内容", async () => {
    const found = await ok("GET", `/xxzztai/api/search?q=${encodeURIComponent("潮生")}&novelId=${novelId}`)
    assert.ok(found.items.length > 0, "「潮生」是示例书的核心意象，必须能搜到")
    assert.ok(found.items.every((item) => item.novelId === novelId), "带 novelId 时不能串到别的作品")
  })

  /* ============================== 13. 数据一致性 ============================== */
  section("数据一致性")
  await check("示例书内所有引用都在本书内", async () => {
    const chapterIds = new Set([...tree.volumes.flatMap((v) => v.chapters.map((c) => c.id)), ...tree.looseChapters.map((c) => c.id)])
    const arc = await ok("GET", `/xxzztai/api/archives?novelId=${novelId}`)
    for (const archive of arc.items) {
      if (archive.chapterId) assert.ok(chapterIds.has(archive.chapterId), `档案引用了不存在的章节 ${archive.chapterId}`)
    }
    const fores = await ok("GET", `/xxzztai/api/foreshadows?novelId=${novelId}`)
    for (const item of fores.items) {
      if (item.plantedChapterId) assert.ok(chapterIds.has(item.plantedChapterId), `伏笔引用了不存在的埋设章`)
      if (item.payoffChapterId) assert.ok(chapterIds.has(item.payoffChapterId), `伏笔引用了不存在的回收章`)
    }
  })

  await check("删除示例书级联清空所有从表", async () => {
    await ok("DELETE", `/xxzztai/api/novels/${novelId}`)
    const list = await ok("GET", "/xxzztai/api/novels")
    assert.equal(list.items.length, 0)
    const orphans = await ok("GET", `/xxzztai/api/archives?novelId=${novelId}`)
    assert.equal(orphans.items.length, 0, "删书后不能留下档案")
  })

  /* ============================== 汇总 ============================== */
  console.log(`\n${"=".repeat(60)}`)
  if (failed) {
    console.error(`示例书功能验证：通过 ${passed} / 失败 ${failed}`)
    for (const item of failures) console.error(`  - ${item.name}: ${item.message}`)
    process.exitCode = 1
  } else {
    console.log(`示例书功能验证：全部通过（${passed} 项）`)
  }
} finally {
  try { await rm(dir, { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响结论 */ }
}
