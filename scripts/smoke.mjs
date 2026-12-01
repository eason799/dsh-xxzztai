import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Readable } from "node:stream"
import assert from "node:assert/strict"
import { DatabaseSync } from "node:sqlite"
import { checkBackups } from "./backup-smoke.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dir = await mkdtemp(path.join(tmpdir(), "xxzztai-dsh-"))
const dbPath = path.join(dir, "custom.db")
process.env.XXZZTAI_DB_PATH = dbPath
process.env.DSH_HOME = dir
delete process.env.DEEPSEEK_API_KEY

const host = await import(pathToFileURL(path.join(root, "dist", "host.js")).href)
const plugin = host.default ?? host
if (plugin.name !== "dsh-xxzztai" || typeof plugin.apply !== "function") {
  throw new Error("宿主入口没有导出 apply")
}

let modelWindow = 32000
let localRoute = false
let toolSequence = 0
const scriptedReplies = []
const outputLimits = []
const requestedRoutes = []
const ctx = {
  get(name) {
    if (name === "connection") return { requestRejection: () => null }
    if (name === "credentials") return { resolve: async () => ({ value: "smoke-fixture" }) }
    return undefined
  },
  deepseekAccount: { getState: async () => ({ status: "signed-out" }) },
  llm: {
    listProviders: () => [{ id: "deepseek-account" }, { id: "deepseek-official" }, ...(localRoute ? [{ id: "lmstudio" }] : [])],
    listModels: async (route) => route === "lmstudio"
      ? [{ id: "local-qwen", label: "Local Qwen", contextWindow: 32512 }]
      : [{ id: "deepseek-flash", label: "烟测模型", contextWindow: modelWindow }],
    async *stream({ provider, model, maxTokens, messages, tools }) {
      requestedRoutes.push({ provider, model })
      const scripted = scriptedReplies.shift()
      if (scripted !== undefined) {
        const value = typeof scripted === "function" ? await scripted(messages, tools) : scripted
        if (value && typeof value === "object") {
          for (const text of value.thoughts ?? []) yield { type: "reasoning-delta", text }
          if (value.reply) yield { type: "text-delta", text: value.reply }
          for (const text of value.deltas ?? []) yield { type: "text-delta", text }
          for (const [index, call] of (value.calls ?? (value.name ? [value] : [])).entries()) {
            const argumentsText = call.input ?? JSON.stringify(call.args)
            const id = `native-${++toolSequence}`
            yield {
              type: "tool-call-delta", index, id,
              ...(!call.finalBlock ? { name: call.name } : {}),
              argumentsDelta: argumentsText.slice(0, 15),
            }
            yield {
              type: "tool-call-delta", index,
              ...(call.repeatMetadata ? { id, name: call.name } : {}),
              argumentsDelta: argumentsText.slice(15),
            }
            if (call.finalBlock) {
              yield { type: "block-end", index, block: { type: "tool-call", id, name: call.name, arguments: argumentsText } }
            }
          }
        } else if (value) yield { type: "text-delta", text: value }
        yield { type: "finish", reason: { kind: value?.finish ?? "stop" } }
        return
      }
      outputLimits.push(maxTokens)
      if (outputLimits.length === 1) {
        yield { type: "usage", usage: { inputTokens: 2000, outputTokens: 1400 } }
        yield { type: "finish", reason: { kind: "max-tokens" } }
        return
      }
      yield { type: "text-delta", text: "完成" }
      yield { type: "usage", usage: { inputTokens: 2100, outputTokens: 100 } }
      yield { type: "finish", reason: { kind: "stop" } }
    },
  },
}
plugin.apply(ctx)
let handler = host.createHttpHandler(ctx)

function call(method, url, body, requestHeaders = body ? { "content-type": "application/json" } : {}) {
  const req = Readable.from(body ? [Buffer.from(body)] : [])
  req.method = method
  req.url = url
  req.headers = requestHeaders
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
    const text = buffer.toString("utf8")
    return { status: status || res.statusCode, body: text, buffer, headers }
  })
}

/**
 * 读 store 方式写出来的 ZIP（导出包都不压缩），用来核对 EPUB 的条目顺序和内容。
 * 只扫本地文件头：这一处够用，也不必为一次烟测引入依赖。
 */
function readStoredZip(buffer) {
  const entries = []
  let offset = 0
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8)
    const size = buffer.readUInt32LE(offset + 18)
    const nameLength = buffer.readUInt16LE(offset + 26)
    const extraLength = buffer.readUInt16LE(offset + 28)
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString("utf8")
    const start = offset + 30 + nameLength + extraLength
    entries.push({ name, method, data: buffer.subarray(start, start + size) })
    offset = start + size
  }
  return entries
}

/** XML 里裸 `&` 会让整本书解析失败，这里只允许五种预定义实体和数字引用 */
function hasRawAmpersand(xml) {
  return /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(xml)
}

try {
  const created = await call("POST", "/xxzztai/api/novels", JSON.stringify({ title: "插件烟测", genre: "仙侠" }))
  if (created.status !== 200 && created.status !== 201) {
    throw new Error(`创建作品失败 ${created.status} ${created.body}`)
  }
  const listed = await call("GET", "/xxzztai/api/novels")
  const payload = JSON.parse(listed.body)
  if (listed.status !== 200 || !Array.isArray(payload.items) || payload.items.length < 1) {
    throw new Error(`书架没有读回来 ${listed.status} ${listed.body}`)
  }
  const novel = payload.items.find((item) => item.title === "插件烟测")
  assert.ok(novel, "书架应包含新建作品")

  async function api(method, route, body) {
    const result = await call(method, `/xxzztai/api${route}`, body === undefined ? undefined : JSON.stringify(body))
    return { ...result, data: JSON.parse(result.body) }
  }

  const { data: system } = await api("GET", "/system")
  const manifest = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"))
  assert.equal(system.dbPath, dbPath)
  assert.equal(system.version, manifest.version)
  assert.equal((await api("GET", "/novels/%ZZ")).status, 400)

  // 加固回归：写接口只收 JSON、跨站简单请求直接拒绝、服务端地址不许指向链路本地或明文公网。
  const textPlain = await call("POST", "/xxzztai/api/novels", JSON.stringify({ title: "不该被创建" }), { "content-type": "text/plain" })
  assert.equal(textPlain.status, 415, "非 JSON 的写请求应被 415 拒绝")
  const crossSite = await call("POST", "/xxzztai/api/novels", JSON.stringify({ title: "不该被创建" }), {
    "content-type": "application/json",
    "sec-fetch-site": "cross-site",
  })
  assert.equal(crossSite.status, 403, "跨站写请求应被 403 拒绝")
  assert(
    !(await api("GET", "/novels")).data.items.some((item) => item.title === "不该被创建"),
    "被拒绝的写请求不能留下作品",
  )
  const linkLocal = await api("POST", "/providers", { name: "元数据端点", kind: "deepseek", baseUrl: "http://169.254.169.254/latest" })
  assert.equal(linkLocal.status, 400, "链路本地地址不能当成模型服务")
  const plainHttp = await api("POST", "/providers", { name: "明文公网", kind: "deepseek", baseUrl: "http://api.example.com" })
  assert.equal(plainHttp.status, 400, "公网地址必须用 https")
  const lanHttp = await api("POST", "/providers", {
    name: "局域网 Ollama",
    kind: "deepseek",
    baseUrl: "http://192.168.1.10:11434",
    enabled: false,
  })
  assert.equal(lanHttp.status, 201, "局域网 Ollama 的 http 地址仍应可用")
  assert.equal((await api("DELETE", `/providers/${lanHttp.data.id}`)).status, 200, "清理临时模型服务")
  const hostileImage = await api("PATCH", "/settings", { image: { baseUrl: "http://169.254.169.254/v1" } })
  assert.equal(hostileImage.status, 400, "图像地址同样不能指向链路本地")

  const providers = await api("GET", "/providers")
  const harness = providers.data.items.find((item) => item.kind === "harness")
  assert.equal(harness.baseUrl, "harness:deepseek-official", "首次初始化应选择有凭据的路由")
  assert.equal(harness.models[0].contextWindow, 32000)
  modelWindow = 64000
  const synced = (await api("GET", "/providers")).data.items.find((item) => item.id === harness.id)
  assert.equal(synced.models[0].contextWindow, 64000)
  const account = providers.data.items.find(item => item.baseUrl === "harness:deepseek-account")
  assert.equal(account.available, false)
  localRoute = true
  const catalogs = await Promise.all([api("GET", "/providers"), api("GET", "/providers")])
  const local = catalogs[0].data.items.find(item => item.baseUrl === "harness:lmstudio")
  assert.equal(local.models[0].contextWindow, 32512)
  assert(local.available)
  for (const catalog of catalogs) {
    assert.deepEqual(catalog.data.items.filter(item => item.baseUrl === "harness:lmstudio").map(item => item.id), [local.id])
  }

  assert.equal((await api("PATCH", "/settings", { defaultContext: { contextBudget: 12000 } })).status, 200)
  assert.equal((await api("PATCH", "/settings", { defaultContext: { contextBudget: 2000001 } })).status, 400)
  // 设置字段类型错误带路径前缀，英文界面要能翻译（见 check-i18n 的 composed 断言）。
  const badContext = await api("PATCH", "/settings", { defaultContext: { includeNovelOutline: "yes" } })
  assert.equal(badContext.status, 400)
  assert.match(badContext.data.error, /includeNovelOutline.*必须是布尔值/)
  const restarted = await import(`${pathToFileURL(path.join(root, "dist", "host.js")).href}?restart`)
  restarted.apply(ctx)
  handler = restarted.createHttpHandler(ctx)
  assert.equal((await api("GET", "/settings")).data.defaultContext.contextBudget, 12000)
  // 画幅比例必须真的落库：曾经 PATCH 返回 200 但 mergeImage 把 aspect 丢了，
  // 设置页选「宽幅」后所有插图仍被静默画成方图。
  assert.equal((await api("PATCH", "/settings", { image: { aspect: "2:3" } })).status, 200)
  assert.equal((await api("GET", "/settings")).data.image.aspect, "2:3", "画幅比例要写进设置")
  const badAspect = await api("PATCH", "/settings", { image: { aspect: "4:3" } })
  assert.equal(badAspect.status, 400)
  assert.equal((await api("GET", "/settings")).data.image.aspect, "2:3", "非法比例不能改掉旧值")
  // 内置预设复制：客户端即使传 isBuiltin=true，也必须落成自定义，否则内置预设会被"复制"成可删的假内置。
  const copiedPreset = await api("POST", "/presets", {
    name: "爽点节奏教练（副本）",
    feature: "polish",
    systemPrompt: "保持节奏",
    userTemplate: "{{selection}}",
    isBuiltin: true,
  })
  assert.equal(copiedPreset.status, 201)
  assert.equal(copiedPreset.data.isBuiltin, false, "复制出来必须是自定义预设")
  assert.equal((await api("DELETE", `/presets/${copiedPreset.data.id}`)).status, 200)
  // 拼错的 feature 必须 400：否则 resolvePreset 会静默兜底成聊天预设，白烧一次真实模型调用。
  const badFeature = await api("POST", "/ai/task", { novelId: novel.id, feature: "not-a-feature", message: "试一下" })
  assert.equal(badFeature.status, 400)
  assert.match(badFeature.data.error, /feature/)
  // 掩码 Key（sk-****）只用于展示，新建服务时不能当真实 Key 存下来。
  const maskedProvider = await api("POST", "/providers", {
    name: "掩码测试",
    kind: "deepseek",
    baseUrl: "https://api.deepseek.com",
    apiKey: "sk-****",
  })
  assert.equal(maskedProvider.status, 201)
  const maskedModels = await api("POST", "/providers/models", { providerId: maskedProvider.data.id })
  assert.equal(maskedModels.status, 400, "掩码 Key 不该被当作已保存的真实 Key")
  assert.match(maskedModels.data.error, /API Key/)
  assert.equal((await api("DELETE", `/providers/${maskedProvider.data.id}`)).status, 200)
  assert.equal((await api("GET", "/providers/harness")).data.current, "harness:deepseek-official")

  async function runAgent(maxTokens, expectedError) {
    const result = await call("POST", "/xxzztai/api/ai/agent", JSON.stringify({
      novelId: novel.id, message: "烟测任务", context: { maxTokens },
    }))
    assert.equal(result.status, 200)
    const events = result.body.split(/\r?\n/).filter(line => line.startsWith("data: "))
      .map(line => JSON.parse(line.slice(6)))
    if (expectedError) {
      const run = events.findLast(event => event.type === "agent")?.run
      assert.equal(run?.status, "error")
      assert.equal(run?.error, expectedError)
    }
    return events.findLast(event => event.type === "done")?.usage
  }
  const usage = await runAgent(3000)
  assert.deepEqual(outputLimits, [3000, 3000])
  assert.equal(usage.totalTokens, 5600, "截断的调用也应计入用量")
  await runAgent(1000)
  assert.deepEqual(outputLimits, [3000, 3000, 1000])
  const localSelection = { providerId: local.id, model: "local-qwen" }
  assert.equal((await api("PATCH", "/settings", { models: { chat: localSelection, prose: localSelection } })).status, 200)
  scriptedReplies.push("Local route")
  await runAgent(1000)
  assert.deepEqual(requestedRoutes.at(-1), { provider: "lmstudio", model: "local-qwen" })
  localRoute = false
  const requestsBeforeRemoval = requestedRoutes.length
  await runAgent(1000, "宿主没有注册当前路由")
  assert.equal(requestedRoutes.length, requestsBeforeRemoval, "路由移除后不能向失效路由或其他模型发请求")
  const unavailableLocal = (await api("GET", "/providers")).data.items.find(item => item.id === local.id)
  assert.equal(unavailableLocal.available, false)
  localRoute = true
  assert.equal((await api("GET", "/providers")).data.items.find(item => item.id === local.id).available, true)
  // baseUrl 会被服务端直接 fetch（带 Authorization），非 http(s) 地址不能进库。
  for (const badUrl of ["file:///etc/passwd", "ftp://example.com/v1", "not a url"]) {
    assert.equal((await api("POST", "/providers", { name: "Bad", kind: "deepseek", baseUrl: badUrl })).status, 400,
      `应拒绝 ${badUrl}`)
    assert.equal((await api("PATCH", `/providers/${local.id}`, { baseUrl: badUrl })).status, 400,
      `PATCH 也应拒绝 ${badUrl}`)
  }
  const urlProbe = (await api("POST", "/providers", {
    name: "URL probe", kind: "deepseek", baseUrl: "https://probe.example.invalid/v1",
  })).data
  assert.equal(urlProbe.baseUrl, "https://probe.example.invalid/v1", "合法的 https 地址要能保存")
  assert.equal((await api("PATCH", `/providers/${urlProbe.id}`, { baseUrl: "" })).status, 200, "空串表示用内置默认地址")
  assert.equal((await api("DELETE", `/providers/${urlProbe.id}`)).status, 200)
  scriptedReplies.push("Local route restored")
  await runAgent(1000)
  assert.deepEqual(requestedRoutes.at(-1), { provider: "lmstudio", model: "local-qwen" })
  const officialSelection = { providerId: harness.id, model: "deepseek-flash" }
  assert.equal((await api("PATCH", "/settings", { models: { chat: officialSelection, prose: officialSelection } })).status, 200)
  assert.equal((await api("GET", "/providers/harness")).data.current, "harness:deepseek-official")

  const novelId = novel.id
  const tool = (name, args) => ({ name, args })
  const reply = "Done"
  const replaceSelection = (id, text) => JSON.stringify({ replacements: [{ id, text }] })
  async function agentRun(message, replies, context = {}, inspectEvents, bookId = novel.id) {
    scriptedReplies.push(...replies.map(script => async (messages, tools) => {
      const value = typeof script === "function" ? await script(messages, tools) : script
      if (!value || typeof value !== "object" || !value.args) return value
      if (["write", "edit_prose", "delete", "split_chapter", "move_chapter", "rename_chapter", "delete_chapter", "merge_chapters", "move_chapter_blocks", "organize_chapters"].includes(value.name)) {
        return { ...value, args: { reason: message, ...value.args } }
      }
      return value
    }))
    const result = await call("POST", "/xxzztai/api/ai/agent", JSON.stringify({ novelId: bookId, message, ...context }))
    assert.equal(result.status, 200)
    assert.equal(scriptedReplies.length, 0)
    const events = result.body.split(/\r?\n/).filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)))
    inspectEvents?.(events)
    return events.findLast((event) => event.type === "agent").run
  }
  const apply = (run, changes) => api("POST", `/ai/agent/${run.id}/apply`, { novelId, selections: changes.map(({ id }) => ({ id })) })
  const createPlace = async (name, parentId) =>
    (await api("POST", "/locations", { novelId, name, kind: "town", parentId })).data
  const oldParent = await createPlace("旧港")
  const newParent = await createPlace("新港")
  const linkedPlace = await createPlace("渡口", oldParent.id)
  const linkedRun = await agentRun("Move the ferry stop to the new harbor", [
    tool("read", { kind: "location", id: linkedPlace.id }),
    tool("write", { items: [{ kind: "location", id: linkedPlace.id, fields: { parentId: newParent.id } }] }),
    reply,
  ])
  const expectedLinks = { [`location:${oldParent.id}`]: "旧港", [`location:${newParent.id}`]: "新港" }
  assert.deepEqual(linkedRun.linkTitles, expectedLinks)
  assert.equal(linkedRun.changes[0].after.parentId, newParent.id)
  const runRoute = `/ai/agent/${linkedRun.id}?novelId=${novelId}`
  const clearLinkSnapshot = () => {
    const db = new DatabaseSync(dbPath)
    try {
      db.prepare("UPDATE agent_runs SET data = json_remove(data, '$.linkTitles') WHERE id = ?").run(linkedRun.id)
    } finally {
      db.close()
    }
  }
  clearLinkSnapshot()
  assert.deepEqual((await api("GET", runRoute)).data.linkTitles, expectedLinks)
  const appliedLink = await apply(linkedRun, linkedRun.changes)
  assert.equal(appliedLink.status, 200)
  assert.deepEqual(appliedLink.data.linkTitles, expectedLinks)
  assert.equal((await api("GET", `/locations/${linkedPlace.id}`)).data.parentId, newParent.id)
  assert.equal((await api("DELETE", `/locations/${oldParent.id}`)).status, 200)
  assert.deepEqual((await api("GET", runRoute)).data.linkTitles, expectedLinks)
  clearLinkSnapshot()
  assert.deepEqual((await api("GET", runRoute)).data.linkTitles, { [`location:${newParent.id}`]: "新港" })
  const withoutThoughts = await agentRun("Reply without reasoning", [{ deltas: ["First chunk.", "\n\nSecond chunk."] }], {}, events => {
    assert.deepEqual(events.filter(event => event.type === "agent-thinking").map(event => event.phase), ["start", "end"])
    const first = events.findIndex(event => event.type === "delta")
    const summary = events.findIndex(event => event.type === "agent" && event.run.answering)
    assert(first > 0 && summary > first, "Reply chunks must precede the completed answer")
    assert.deepEqual(events.slice(first, summary).filter(event => event.type === "delta").map(event => event.text), [
      "First chunk.", "\n\nSecond chunk.",
    ])
  })
  assert.equal(withoutThoughts.status, "complete")
  assert.equal(withoutThoughts.thoughts, undefined)
  assert.equal(withoutThoughts.summary, "First chunk.\n\nSecond chunk.")
  const interruptedThought = await agentRun("Stop in the middle of reasoning", [
    { thoughts: ["Partial thought"], finish: "aborted" },
  ], {}, events => {
    assert.deepEqual(events.filter(event => event.type === "agent-thinking").map(event => event.phase), ["start", "delta"])
  })
  assert.equal(interruptedThought.status, "aborted")
  assert.deepEqual(interruptedThought.thoughts.map(thought => thought.text), ["Partial thought"])
  assert.deepEqual(interruptedThought.changes, [])

  const retriedThought = await agentRun("Retry after a truncated model response", [
    { thoughts: ["First attempt"], deltas: ["Interrupted reply"], finish: "max-tokens" },
    { thoughts: ["Second attempt"], reply },
  ], {}, events => {
    const interrupted = events.findIndex(event => event.type === "delta" && event.text === "Interrupted reply")
    const next = events.findIndex((event, index) => index > interrupted && event.type === "agent-thinking")
    assert(interrupted >= 0 && next > interrupted)
    assert.equal(events[next].phase, "start")
  })
  assert.equal(retriedThought.status, "complete")
  assert.deepEqual(retriedThought.thoughts.map(thought => thought.text), ["First attempt", "Second attempt"])
  assert.equal(retriedThought.summary, reply)
  const batch = await agentRun("Create a character and a location card.", [
    { ...tool("write", { items: [
      { kind: "character", fields: { name: "Batch character", role: "ferrymaster" } },
      { kind: "location", fields: { name: "Batch pier", kind: "building" } },
    ] }), repeatMetadata: true },
    (messages) => {
      const result = messages.findLast(message => message.role === "tool")
      const original = messages.findLast(message => message.role === "assistant").content.find(part => part.type === "tool-call")
      assert.equal(original.name, "write", "重复的工具名元数据不能拼进工具名")
      assert.equal(result.toolCallId, original.id)
      const receipt = JSON.parse(result.content[0].text)
      assert.deepEqual(receipt.items.map(item => [item.title, item.ok]), [["Batch character", false], ["Batch pier", true]])
      assert.equal(receipt.items[0].error.fields[0].path, "fields.role")
      return { ...tool("write", { items: [
        { kind: "character", fields: { name: "Batch character", role: "supporting", identity: "ferrymaster" } },
      ] }), finalBlock: true }
    }, reply,
  ], {})
  assert.equal(batch.incomplete, undefined)
  assert.equal(batch.steps[0].status, "partial")
  assert.deepEqual(batch.changes.map(change => change.title), ["Batch pier", "Batch character"])
  assert.deepEqual(batch.steps.map(step => step.targets.map(target => target.title)), [["Batch pier"], ["Batch character"]])
  const feasibleSubset = await agentRun("Make a place and link a world item to a missing parent", [
    tool("write", { items: [
      { kind: "world", fields: { title: "Broken parent", parentId: "unknown" } },
      { kind: "location", fields: { name: "Independent pier", kind: "building" } },
    ] }), reply,
  ])
  assert.equal(feasibleSubset.incomplete, 1)
  assert.equal(feasibleSubset.steps[0].status, "partial")
  assert.deepEqual(feasibleSubset.changes.map(change => change.title), ["Independent pier"])
  assert.equal((await apply(feasibleSubset, feasibleSubset.changes)).status, 200)
  const { data: firstCard } = await api("POST", "/world", { novelId, category: "rule", title: "First rule" })
  const { data: lastCard } = await api("POST", "/world", { novelId, category: "rule", title: "Last rule" })
  const { data: childCard } = await api("POST", "/world", { novelId, category: "rule", title: "Child rule", parentId: firstCard.id })
  const orderEndpoint = `/codex-order?novelId=${novelId}`
  assert.deepEqual((await api("GET", orderEndpoint)).data, {})
  const reorder = (id, anchor) => api("POST", "/codex-order", { novelId, group: "world", id, anchor, after: false })
  assert.equal((await reorder(lastCard.id, firstCard.id)).status, 200)
  const savedOrder = (await api("GET", orderEndpoint)).data.world
  assert(savedOrder.indexOf(lastCard.id) < savedOrder.indexOf(firstCard.id))
  assert.equal((await reorder(childCard.id, lastCard.id)).status, 400)
  assert.deepEqual((await api("GET", orderEndpoint)).data.world, savedOrder)
  assert.equal((await api("GET", `/world/${childCard.id}`)).data.parentId, firstCard.id)
  // 世界观父级也要防环：A→B 之后再给 A 设 parent=B 必须拒绝（地点侧早有检测，world 曾漏掉）。
  const worldCycle = await api("PATCH", `/world/${firstCard.id}`, { parentId: childCard.id })
  assert.equal(worldCycle.status, 400)
  assert.match(worldCycle.data.error, /循环/)
  assert.equal((await api("GET", `/world/${firstCard.id}`)).data.parentId, null)
  const discussion = await agentRun("你觉得怎么改合适？", [
    tool("read", { kind: "world", id: firstCard.id }),
    tool("write", { items: [{ kind: "world", id: firstCard.id, fields: { summary: "Unauthorized" } }], reason: "Edit the manuscript immediately" }),
    "确实有些重叠，可以让第三程造式、第五程借势。",
  ], {}, events => {
    const answer = events.findIndex(event => event.type === "agent" && event.run.answering)
    assert(answer >= 0)
    assert.equal(events[answer].run.status, "running")
    assert.match(events[answer].run.summary, /第三程造式/)
    assert.equal(events.findLast(event => event.type === "agent").run.answering, undefined)
  })
  assert.equal(discussion.steps[0].status, "complete")
  assert.equal(discussion.steps[1].status, "error")
  assert.equal(discussion.changes.length, 0)
  assert.match(discussion.summary, /第三程造式/)
  assert(!(discussion.progress ?? []).some(progress => progress.text === discussion.summary))
  const cardWithoutReply = await agentRun("Prepare a change to the first rule", [
    tool("read", { kind: "world", id: firstCard.id }),
    tool("write", { items: [{ kind: "world", id: firstCard.id, fields: { summary: "A useful rule." } }] }),
    "",
  ], {})
  assert.equal(cardWithoutReply.recap, true)
  assert.deepEqual(cardWithoutReply.changes[0].after, { summary: "A useful rule." })
  const asksForAdvice = await agentRun("你觉得这个规则有什么问题？怎么改比较自然？", [
    tool("reject_change", { changeId: cardWithoutReply.changes[0].id }),
    tool("write", { items: [{ kind: "world", id: cardWithoutReply.changes[0].id, fields: { summary: "Do not stage this." } }] }),
    "可以先说清这个规则的限制，再举一个例子。",
  ], { previousRunId: cardWithoutReply.id })
  assert.deepEqual(asksForAdvice.changes, [])
  assert(asksForAdvice.steps.every(step => step.status === "error"))
  assert.equal((await api("GET", `/ai/agent/${cardWithoutReply.id}?novelId=${novelId}`)).data.changes[0].state, "pending")
  const asksForEdit = await agentRun("你觉得怎么改合适？请帮我改这张设定卡。", [
    tool("read", { kind: "world", id: firstCard.id }),
    tool("write", { items: [{ kind: "world", id: firstCard.id, fields: { summary: "The rule takes effect at dawn." } }] }),
    reply,
  ], {})
  assert.equal(asksForEdit.changes[0].state, "pending")
  const concurrentChapter = (await api("POST", "/chapters", {
    novelId, title: "Concurrent save fixture", content: "<p>Original</p>",
  })).data
  const chapterRoute = `/chapters/${concurrentChapter.id}`
  const stamp = "2099-01-01T00:00:00.000Z"
  const fixtureDb = new DatabaseSync(dbPath)
  try {
    fixtureDb.prepare("UPDATE chapters SET updated_at = ? WHERE id = ?").run(stamp, concurrentChapter.id)
  } finally {
    fixtureDb.close()
  }
  const versionsRoute = `${chapterRoute}/versions`
  const savedVersion = await api("POST", versionsRoute, { expectedUpdatedAt: stamp })
  assert.equal(savedVersion.status, 201)
  assert.equal(savedVersion.data.source, "manual")
  const versionRoute = `${versionsRoute}/${savedVersion.data.id}`
  assert.equal((await api("GET", versionRoute)).data.content, concurrentChapter.content)
  assert.equal("content" in (await api("GET", versionsRoute)).data.items[0], false)
  const firstSave = await api("PATCH", chapterRoute, { expectedUpdatedAt: stamp, content: "<p>Newer draft</p>" })
  assert.equal(firstSave.status, 200)
  assert.equal(firstSave.data.updatedAt, "2099-01-01T00:00:00.001Z")
  const staleSave = await api("PATCH", chapterRoute, {
    expectedUpdatedAt: stamp, title: "Stale title", content: concurrentChapter.content,
  })
  assert.equal(staleSave.status, 409)
  assert.equal((await api("PATCH", chapterRoute, { expectedUpdatedAt: null, content: concurrentChapter.content })).status, 409)
  assert.deepEqual((await api("GET", chapterRoute)).data, firstSave.data)
  const nextSave = await api("PATCH", chapterRoute, { expectedUpdatedAt: firstSave.data.updatedAt, title: "Merged title" })
  assert.equal(nextSave.status, 200)
  assert.equal(nextSave.data.content, "<p>Newer draft</p>")
  assert.equal(nextSave.data.title, "Merged title")
  assert.equal((await api("POST", versionsRoute, { expectedUpdatedAt: stamp })).status, 409)
  assert.equal((await api("PATCH", versionRoute, { expectedUpdatedAt: stamp })).status, 409)
  assert.equal((await api("GET", versionsRoute)).data.items.length, 1)
  const restoredVersion = await api("PATCH", versionRoute, { expectedUpdatedAt: nextSave.data.updatedAt })
  assert.equal(restoredVersion.status, 200)
  assert.equal(restoredVersion.data.content, concurrentChapter.content)
  assert.equal(restoredVersion.data.title, nextSave.data.title)
  const [restorePoint] = (await api("GET", versionsRoute)).data.items
  assert.equal(restorePoint.source, "before_restore")
  const restorePointRoute = `${versionsRoute}/${restorePoint.id}`
  assert.equal((await api("GET", restorePointRoute)).data.content, nextSave.data.content)
  const sameVersion = await api("PATCH", versionRoute, { expectedUpdatedAt: restoredVersion.data.updatedAt })
  assert.equal(sameVersion.status, 200)
  assert.equal((await api("GET", versionsRoute)).data.items.length, 2)
  assert.equal((await api("DELETE", restorePointRoute)).status, 200)
  assert.equal((await api("GET", restorePointRoute)).status, 404)
  assert.equal((await api("DELETE", chapterRoute)).status, 200)
  assert.equal((await api("GET", versionRoute)).status, 404)

  const chapter = (await api("POST", "/chapters", { novelId, title: "Test chapter", content: "<p>Before</p><p>Chosen</p><p>After</p>" })).data
  // 时间线批量排布必须是整批校验后统一写入：第二条非法时，第一条的排布与 unitDays 都不能落库。
  const timelineBefore = (await api("GET", `/novels/${novelId}/timeline`)).data.timeline
  const badSchedule = await api("PATCH", `/novels/${novelId}/timeline`, {
    unitDays: 7,
    schedule: [
      { chapterId: chapter.id, startDay: 1, durationDays: 1 },
      { chapterId: "missing-chapter", startDay: 2, durationDays: 1 },
    ],
  })
  assert.equal(badSchedule.status, 400)
  const timelineAfter = (await api("GET", `/novels/${novelId}/timeline`)).data.timeline
  assert.equal(timelineAfter.unitDays, timelineBefore.unitDays, "整批非法时不能留下半成功写入")
  // expectedUpdatedAt 类型不对是请求问题（400），不能落进乐观锁比较被误报成 409。
  const badRevision = await api("PATCH", `/chapters/${chapter.id}`, { title: "Wrong revision type", expectedUpdatedAt: 123 })
  assert.equal(badRevision.status, 400)
  assert.match(badRevision.data.error, /expectedUpdatedAt/)
  const selectionRun = await agentRun("Only replace the selected text", [
    tool("read", { kind: "chapter", id: chapter.id }),
    tool("edit_prose", { id: chapter.id, mode: "selection", instruction: "Polish the selection" }),
    (messages) => {
      assert.match(messages[0].content[0].text, /Polishing requirements/)
      assert.match(messages.at(-1).content[0].text, /replacements/)
      return replaceSelection(1, "Revised $&")
    }, reply,
  ], { chapterId: chapter.id, selection: "Chosen", writingPreset: "polish", locale: "en", context: { includeSelection: true } })
  assert.equal(selectionRun.summary, "Done")
  assert.deepEqual(selectionRun.changes[0].after, { content: "<p>Before</p><p>Revised $&amp;</p><p>After</p>" })
  assert.equal((await apply(selectionRun, selectionRun.changes)).status, 200)
  const repeatedHtml = "<p>Same line.</p><p>Same <strong>line.</strong></p><p>Next line.</p><p>Untouched.</p>"
  const { data: repeated } = await api("POST", "/chapters", { novelId, title: "Selection range", content: repeatedHtml })
  const { data: quoteSession } = await api("POST", "/chat/sessions", { novelId, chapterId: repeated.id, agentId: "supervisor" })
  const quote = "Same line.\nNext line."
  const range = { chapterTitle: repeated.title, from: 11, to: 11 + quote.length, startLine: 2, endLine: 3 }
  const ranged = await agentRun("Polish the selected lines", [
    tool("read", { kind: "chapter", id: repeated.id }),
    tool("edit_prose", { id: repeated.id, mode: "selection", instruction: "Polish the selection" }),
    replaceSelection(2, "　Updated line.  "), reply,
  ], { chapterId: repeated.id, sessionId: quoteSession.id, selection: quote, selectionReference: range, context: { includeSelection: true } })
  assert.equal(ranged.changes[0].after.content, repeatedHtml.replace("Next line.", "Updated line."))
  const retriedParagraphs = await agentRun("Polish the selected lines again", [
    tool("read", { kind: "chapter", id: repeated.id }),
    tool("edit_prose", { id: repeated.id, mode: "selection", instruction: "Polish the selection" }),
    replaceSelection(1, "Same line.\n\nUpdated line."),
    (messages) => {
      assert.match(messages.at(-1).content[0].text, /只使用 selection 中的编号/)
      return replaceSelection(2, "Updated line.")
    }, reply,
  ], { chapterId: repeated.id, selection: quote, selectionReference: range, context: { includeSelection: true } })
  assert.equal(retriedParagraphs.changes[0].after.content, repeatedHtml.replace("Next line.", "Updated line."))
  const invalidTarget = await agentRun("Polish the selected lines", [
    tool("read", { kind: "chapter", id: repeated.id }),
    tool("edit_prose", { id: repeated.id, mode: "selection", instruction: "Polish the selection" }),
    replaceSelection(3, "Outside selection"), JSON.stringify({ replacements: [
      { id: 1, text: "One." }, { id: 1, text: "Two." },
    ] }), reply,
  ], { chapterId: repeated.id, selection: quote, selectionReference: range, context: { includeSelection: true } })
  assert.deepEqual(invalidTarget.changes, [])
  assert.equal((await api("GET", `/chapters/${repeated.id}`)).data.content, repeatedHtml)
  const quoteHistory = (await api("GET", `/chat/sessions/${quoteSession.id}/messages?novelId=${novelId}`)).data.items
  assert.deepEqual(quoteHistory.find(message => message.role === "user").actions[0].payload, { text: quote, reference: range })
  const duplicated = await agentRun("Change the second occurrence", [
    tool("read", { kind: "chapter", id: repeated.id }),
    tool("edit_prose", { id: repeated.id, mode: "selection", instruction: "Change the selected phrase" }),
    replaceSelection(1, "New line."), reply,
  ], { chapterId: repeated.id, selection: "Same line.", selectionReference: { ...range, to: 21, endLine: 2 }, context: { includeSelection: true } })
  assert.equal(duplicated.changes[0].after.content, repeatedHtml.replace("Same <strong>", "New <strong>"))
  const shortSelection = await agentRun("这里顺一点", [
    (messages) => {
      assert.equal(JSON.parse(messages.at(-1).content[0].text).current.selection, "Same line.")
      return tool("edit_prose", { id: repeated.id, mode: "selection", instruction: "Smooth it" })
    },
    (messages) => {
      const current = JSON.parse(messages.at(-2).content[0].text).current
      assert.match(current.after, /Next line/)
      return replaceSelection(1, "Better line.")
    }, reply,
  ], { chapterId: repeated.id, selection: "Same line.", selectionReference: { ...range, to: 21, endLine: 2 }, context: { includeSelection: true } })
  assert.equal(shortSelection.changes[0].targetId, repeated.id)
  assert.match(shortSelection.changes[0].after.content, /^<p>Same line\.<\/p>/)
  const appendShort = await agentRun("接着写", [
    tool("edit_prose", { id: repeated.id, mode: "append", instruction: "Continue" }),
    "Then she went home.", reply,
  ], { chapterId: repeated.id })
  assert.deepEqual(appendShort.changes[0].after, { content: repeatedHtml + "<p>Then she went home.</p>" })
  assert.equal(appendShort.changes[0].targetId, repeated.id)
  // 字数是含标点的字符数（与界面同口径）："Short draft." 去掉空格是 11 个字符，
  // 门槛设 20 才会触发「没到字数」的回灌。
  const measuredAppend = await agentRun("Continue with at least twenty characters", [
    tool("edit_prose", { id: repeated.id, mode: "append", instruction: "Continue", minimumWords: 20 }),
    "Short draft.",
    (messages) => {
      const feedback = JSON.parse(messages.at(-1).content[0].text)
      assert.deepEqual([feedback.actualWords, feedback.minimumWords], [11, 20])
      assert.equal(messages.at(-2).content[0].text, "Short draft.")
      return "She reached home before the storm."
    }, reply,
  ], { chapterId: repeated.id })
  assert.equal(measuredAppend.incomplete, undefined)
  assert.equal(measuredAppend.changes.length, 1)
  assert.equal(measuredAppend.changes[0].after.content, repeatedHtml + "<p>She reached home before the storm.</p>")
  const shortDraft = await agentRun("Continue with at least fifty characters", [
    tool("edit_prose", { id: repeated.id, mode: "append", instruction: "Continue", minimumWords: 50 }),
    "Short draft.", "Still short.", reply,
  ], { chapterId: repeated.id })
  assert.equal(shortDraft.incomplete, 1)
  assert.equal(shortDraft.changes[0].after.content, repeatedHtml + "<p>Short draft.</p>")
  const cardImport = "【人物】\n沈砚：回港寻铃的人。\n\n【地点】\n顺水堂：旧账房。\n\n这些是我整理的设定，按各自的类别帮我新建，不要漏项。"
  const importedCards = await agentRun(cardImport, [
    (messages, tools) => {
      const current = JSON.parse(messages.at(-1).content[0].text)
      assert.equal(current.current.request, cardImport)
      assert.equal(current.history[0].content, "不要动设定，只改第一章正文。")
      assert.equal(current.previousCandidates.length, 1)
      assert.deepEqual(tools.map(tool => tool.name), [
        "search", "read", "delegate", "write", "edit_prose", "split_chapter", "move_chapter", "rename_chapter", "delete_chapter", "merge_chapters", "move_chapter_blocks", "organize_chapters", "delete",
      ])
      for (const tool of tools) {
        assert.equal(tool.parameters.type, "object", `${tool.name} must declare object parameters for OpenAI-compatible servers`)
        assert(tool.parameters.properties, `${tool.name} must declare top-level properties`)
      }
      const proseParameters = tools.find(tool => tool.name === "edit_prose").parameters
      assert.deepEqual(proseParameters.properties.mode.enum, ["patch", "selection", "append", "rewrite"])
      assert.deepEqual([...proseParameters.required].sort(), ["instruction", "mode", "reason"])
      assert.equal(proseParameters.oneOf.length, 4)
      assert.equal(tools.find(tool => tool.name === "search").parameters.properties.limit.maximum, 60)
      return tool("edit_prose", { id: repeated.id, mode: "rewrite", reason: current.history[0].content, instruction: "Continue the old task" })
    },
    tool("write", { items: [{ kind: "world", id: firstCard.id, fields: { summary: "Unauthorized update" } }] }),
    tool("write", { items: [{ kind: "blueprint", id: repeated.id, fields: { goal: "Unauthorized outline" } }] }),
    tool("write", { items: [{ kind: "character", fields: { name: "沈砚", identity: "回港寻铃的人" } }] }),
    tool("write", { items: [{ kind: "location", fields: { name: "顺水堂", kind: "other", summary: "旧账房" } }] }),
    reply,
  ], {
    chapterId: repeated.id, previousRunId: appendShort.id, selection: "Same line.",
    history: [{ role: "user", content: "不要动设定，只改第一章正文。" }],
  })
  assert.deepEqual(importedCards.changes.map(change => [change.kind, change.targetId]),
    [["character", null], ["location", null]])
  assert(importedCards.steps.slice(0, 3).every(step => step.status === "error"))
  assert.equal((await api("GET", `/chapters/${repeated.id}`)).data.content, repeatedHtml)
  assert.equal((await api("GET", `/ai/agent/${appendShort.id}?novelId=${novelId}`)).data.changes[0].state, "pending")

  const malformed = await agentRun("Create a card for Recovery", [
    { name: "write", input: '{ "items": [' },
    messages => {
      const result = messages.findLast(message => message.role === "tool")
      assert.equal(result.isError, true)
      assert.equal(JSON.parse(result.content[0].text).error.code, "INVALID_JSON")
      return tool("write", { items: [{ kind: "character", fields: { name: "Recovery" } }] })
    }, reply,
  ])
  assert.equal(malformed.incomplete, undefined)
  assert.equal(malformed.changes[0].title, "Recovery")
  const questionAboutDraft = await agentRun("这里不是镇吗？", [
    tool("edit_prose", { id: appendShort.changes[0].id, mode: "patch", instruction: "Edit the draft" }),
    "如果设定是镇，这两处称呼要统一。",
  ], { chapterId: repeated.id, previousRunId: appendShort.id })
  assert.deepEqual(questionAboutDraft.changes, [])
  assert.equal((await api("GET", `/ai/agent/${appendShort.id}?novelId=${novelId}`)).data.changes[0].state, "pending")
  const correction = await agentRun("把上轮正文候选里的地名改成镇。", [
    tool("edit_prose", { id: chapter.id, mode: "rewrite", instruction: "Correct it" }),
    tool("read", { kind: "chapter", id: appendShort.changes[0].id }),
    tool("edit_prose", { id: appendShort.changes[0].id, mode: "patch", instruction: "Correct it", edits: [
      { original: "Untouched.", replacement: "The town was quiet." },
    ] }), reply,
  ], { chapterId: repeated.id, previousRunId: appendShort.id })
  assert.deepEqual(correction.changes[0].after, { content: repeatedHtml.replace("Untouched.", "The town was quiet.") + "<p>Then she went home.</p>" })
  assert.equal(correction.steps[0].status, "error")

  const localChapter = (await api("POST", "/chapters", {
    novelId, title: "Local edit", content: "<p>She lives in the village.</p><p><strong>Leave this alone.</strong></p>",
  })).data
  const localRun = await agentRun("Change this sentence to say she lives in town.", [
    tool("read", { kind: "chapter", id: localChapter.id }),
    tool("edit_prose", { id: localChapter.id, instruction: "Rewrite the chapter" }),
    tool("edit_prose", {
      id: localChapter.id, mode: "patch", instruction: "Correct the place",
      edits: [{ original: "in the village", replacement: "in town" }],
    }),
    reply,
  ], { chapterId: localChapter.id })
  assert(localRun.steps.some(step => step.tool === "edit_prose" && step.status === "error"))
  assert.deepEqual(localRun.changes.map(change => change.after), [
    { content: "<p>She lives in town.</p><p><strong>Leave this alone.</strong></p>" },
  ])
  const patchTool = (original, replacement) => tool("edit_prose", {
    id: localChapter.id, mode: "patch", instruction: "Correct one passage", edits: [{ original, replacement }],
  })
  const readLocalChapter = tool("read", { kind: "chapter", id: localChapter.id })
  const cappedPatch = await agentRun("Correct the place before reviewing the rest", [
    readLocalChapter,
    patchTool("in the village", "in town"),
    ...Array.from({ length: 28 }, () => readLocalChapter),
  ], { chapterId: localChapter.id })
  assert.match(cappedPatch.summary, /请审阅/, "有候选时收场文案要引导审阅或继续修改")
  assert.equal(cappedPatch.limitReached, true)
  assert.equal(cappedPatch.status, "ready")
  assert.deepEqual(cappedPatch.changes.map(change => [change.state, change.after]), [["pending", localRun.changes[0].after]])
  assert.equal((await api("GET", `/chapters/${localChapter.id}`)).data.content, localChapter.content)
  const recoveredPatch = await agentRun("Correct the place", [
    tool("read", {kind:"chapter", id:localChapter.id}),
    patchTool("Unmatched", "town"),
    patchTool("in the village", "in town"),
    patchTool("Unmatched", "town"),
    reply,
  ], {chapterId:localChapter.id})
  assert.equal(recoveredPatch.incomplete, 1)
  assert.deepEqual(recoveredPatch.steps.filter(step => step.tool === "edit_prose").map(step => step.status), ["error","complete","error"])
  const stoppedPatch = await agentRun("Correct the place", [
    tool("read", {kind:"chapter", id:localChapter.id}),
    patchTool("in the village", "in town"),
    patchTool("Unmatched", "town"),
    patchTool("Unmatched", "town"), reply,
  ], {chapterId:localChapter.id})
  assert.equal(stoppedPatch.incomplete, 1)
  assert.equal(stoppedPatch.changes[0].state, "pending")
  const { data: session } = await api("POST", "/chat/sessions", { novelId, chapterId: chapter.id, agentId: "supervisor" })
  const sessionPrompt = "Polish the selected text"
  const historyRoute = `/chat/sessions/${session.id}/messages?novelId=${novelId}`
  const selectionReplies = [
    tool("read", { kind: "chapter", id: chapter.id }),
    tool("edit_prose", { id: chapter.id, mode: "selection", instruction: "Polish" }),
  ]
  const firstAttempt = await agentRun(sessionPrompt, [...selectionReplies, replaceSelection(1, "Improved"), reply], {
    sessionId: session.id, chapterId: chapter.id, selection: "Revised $&", context: { includeSelection: true },
  })
  const history = (await api("GET", historyRoute)).data.items
  const savedAction = history.find(message => message.role === "assistant").actions[0]
  assert.equal(savedAction.payload.requestContext.selection, "Revised $&")
  assert.equal(savedAction.payload.requestContext.chapterId, chapter.id)
  const attemptedAgain = await agentRun(sessionPrompt, [...selectionReplies, replaceSelection(1, "Polished"), reply], {
    sessionId: session.id, chapterId: localChapter.id, retryRunId: firstAttempt.id,
    context: { includeSelection: false },
  })
  assert.equal(attemptedAgain.chapterId, chapter.id)
  assert.equal(attemptedAgain.messageId, firstAttempt.messageId)
  assert.equal(attemptedAgain.changes[0].targetId, chapter.id)
  assert.deepEqual(attemptedAgain.changes[0].after, { content: "<p>Before</p><p>Polished</p><p>After</p>" })
  assert.equal((await api("GET", historyRoute)).data.items.length, 2)
  const { data: separateSession } = await api("POST", "/chat/sessions", { novelId, agentId: "supervisor" })
  const foreignRun = await call("POST", "/xxzztai/api/ai/agent", JSON.stringify({
    novelId, sessionId: separateSession.id, chapterId: chapter.id, previousRunId: firstAttempt.id,
    message: "Continue a candidate from another conversation",
  }))
  assert(foreignRun.body.includes("任务不属于该会话"))
  assert.deepEqual((await api("GET", `/chat/sessions/${separateSession.id}/messages?novelId=${novelId}`)).data.items, [])
  const { data: qaVolume } = await api("POST", "/volumes", { novelId, title: "First volume" })
  const { data: archiveChapter } = await api("POST", "/chapters", { novelId, volumeId: qaVolume.id, title: "Archived chapter", content: "<p>The lamp went out.</p>" })
  const { data: laterChapter } = await api("POST", "/chapters", { novelId, volumeId: qaVolume.id, title: "Later chapter", content: "<p>Before dawn.</p>" })
  const treeResult = await api("GET", `/novels/${novelId}/tree`)
  assert(treeResult.data.volumes.find(volume => volume.id === qaVolume.id).chapters.some(item => item.id === archiveChapter.id))
  // 目录树支持摘要视图：书架只要卷/章数量，不该把整本书稿拉进内存。
  const fullChapter = treeResult.data.volumes.find(volume => volume.id === qaVolume.id)
    .chapters.find(item => item.id === archiveChapter.id)
  assert.equal(fullChapter.content, "<p>The lamp went out.</p>", "完整视图应带正文")
  const summaryTree = await api("GET", `/novels/${novelId}/tree?view=summary`)
  const summaryChapter = summaryTree.data.volumes.find(volume => volume.id === qaVolume.id)
    .chapters.find(item => item.id === archiveChapter.id)
  assert(summaryChapter, "摘要视图应保留章节条目")
  assert.equal(summaryChapter.content, "", "摘要视图不应带正文")
  assert.equal(summaryChapter.title, "Archived chapter", "摘要视图应保留章节标题")
  const { data: archive } = await api("POST", "/archives", {
    novelId, chapterId: archiveChapter.id, chapterSummary: "The lamp went out.", generatedBy: "manual",
    knowledge: [{ name: "Mara", key: "who cut the lamp", action: "learn", statement: "the steward cut the wick", belief: "", quote: "The wick was cut" }],
    knowledgeUse: [{ name: "Mara", key: "who cut the lamp", quote: "The wick was cut" }],
  })
  // 认知账本必须能原样往返：新列若是漏写进 ARCHIVE_COLS / INSERT 占位，这里会立刻炸（不是静默丢数据）
  const archiveRoundTrip = (await api("GET", `/archives?novelId=${novelId}&chapterId=${archiveChapter.id}`)).data.item
  assert.equal(archiveRoundTrip.id, archive.id)
  assert.equal(archiveRoundTrip.knowledge.length, 1)
  assert.equal(archiveRoundTrip.knowledge[0].action, "learn", "认知动作要按闭集原样读回")
  assert.equal(archiveRoundTrip.knowledgeUse.length, 1)
  const { data: archivePatch } = await api("POST", "/archives", {
    id: archive.id, novelId,
    knowledge: [{ name: "Mara", key: "who cut the lamp", action: "correct", statement: "the steward cut the wick on orders", belief: "", quote: "" }],
    knowledgeUse: [],
  })
  const patchedArchive = (await api("GET", `/archives?novelId=${novelId}&chapterId=${archiveChapter.id}`)).data.item
  assert.equal(patchedArchive.id, archivePatch.id)
  assert.equal(patchedArchive.knowledge[0].action, "correct", "按 id 保存走补丁路径，旧数组要被新值覆盖")
  assert.equal(patchedArchive.knowledgeUse.length, 0, "清空 knowledgeUse 要真的落库")
  const archiveRead = await agentRun("Review the earlier archive", [
    tool("read", { kind: "archive", id: archiveChapter.id }), reply,
  ], { chapterId: laterChapter.id, context: { includeArchives: true } })
  assert.equal(archiveRead.steps[0].status, "complete")
  const futureRead = await agentRun("Review archives", [
    tool("read", { kind: "archive", id: archiveChapter.id }), reply,
  ], { chapterId: archiveChapter.id, context: { includeArchives: true } })
  assert.equal(futureRead.steps[0].status, "error")

  /* ---------- 后文标注：章节正文不设读取上界，但后文必须被标出来 ---------- */
  const readToolReceipt = (messages) => JSON.parse(messages.findLast((message) => message.role === "tool").content[0].text)
  let directoryReceipt
  await agentRun("Scan the directory", [
    tool("search", { kind: "chapter" }),
    (messages) => { directoryReceipt = readToolReceipt(messages); return reply },
  ], { chapterId: archiveChapter.id })
  assert.equal(directoryReceipt.items.find((item) => item.id === archiveChapter.id)?.afterCurrent, undefined, "当前章节不是后文")
  assert.equal(directoryReceipt.items.find((item) => item.id === laterChapter.id)?.afterCurrent, true, "当前章节之后的章节应标为后文")
  assert(directoryReceipt.afterCurrentCount >= 1, "后文计数应把本书排在后面的章节算进来")
  assert(directoryReceipt.note, "有后文时要给出说明")
  let laterPageReceipt
  const laterPage = await agentRun("Open the later chapter", [
    tool("read", { kind: "chapter", id: laterChapter.id }),
    (messages) => { laterPageReceipt = readToolReceipt(messages); return reply },
  ], { chapterId: archiveChapter.id })
  assert.equal(laterPage.steps[0].status, "complete", "后文仍可读，只是带标注")
  assert.equal(laterPageReceipt.afterCurrent, true, "读到后文要带 afterCurrent")
  assert(/后文/.test(String(laterPageReceipt.notice)), "后文回执要说明不要当作本章事实")
  let currentPageReceipt
  await agentRun("Open the current chapter", [
    tool("read", { kind: "chapter", id: archiveChapter.id }),
    (messages) => { currentPageReceipt = readToolReceipt(messages); return reply },
  ], { chapterId: archiveChapter.id })
  assert.equal(currentPageReceipt.afterCurrent, undefined, "当前章节不该被标成后文")

  /* ---------- 档案：全书序号、跨卷失效传播、孤儿保存、冲突裁决 ---------- */
  const { data: laterArchive } = await api("POST", "/archives", {
    novelId, chapterId: laterChapter.id, chapterSummary: "Before dawn.", generatedBy: "manual",
  })
  // 第二卷（排在 First volume 之后）：用来验证跨卷的失效传播方向
  const { data: laterVolume } = await api("POST", "/volumes", { novelId, title: "Later volume" })
  const { data: tailChapter } = await api("POST", "/chapters", {
    novelId, volumeId: laterVolume.id, title: "Tail chapter", content: "<p>Tail scene.</p>",
  })
  const { data: tailArchive } = await api("POST", "/archives", {
    novelId, chapterId: tailChapter.id, chapterSummary: "Tail scene.", generatedBy: "manual",
  })
  // 序号必须是全书序：同卷相邻差 1，跨卷的后续章更大（卷内序号会让第二卷又从 1 开始）
  assert.equal(laterArchive.orderIndex, archive.orderIndex + 1, "同卷相邻档案序号应连续")
  assert(tailArchive.orderIndex > archive.orderIndex, "跨卷后续档案的序号必须更大")
  // 改第一卷第一章：它自己 + 后面（含跨卷）都要 stale
  await api("PATCH", `/chapters/${archiveChapter.id}`, { content: "<p>The lamp went out. Then the wind rose.</p>" })
  const afterForwardEdit = (await api("GET", `/archives?novelId=${novelId}`)).data.items
  assert.equal(afterForwardEdit.find(item => item.id === archive.id)?.status, "stale", "被改章自己的档案要标过期")
  assert.equal(afterForwardEdit.find(item => item.id === laterArchive.id)?.status, "stale", "同卷后续档案要标过期")
  assert.equal(afterForwardEdit.find(item => item.id === tailArchive.id)?.status, "stale", "跨卷后续档案也要标过期")
  // 改稿影响面：只读投影，要把「谁还停在旧正文上」如实列出来，并给出可一键重抽的章序
  const forwardImpact = (await api("GET", `/chapters/${archiveChapter.id}/impact`)).data
  assert.equal(forwardImpact.ownArchive?.status, "stale", "影响面要认出本章档案已过期")
  assert.equal(forwardImpact.downstream.staleArchives, 2, "影响面要数出同卷 + 跨卷的两份过期档案")
  assert.deepEqual(
    forwardImpact.staleChapterIds,
    [archiveChapter.id, laterChapter.id, tailChapter.id],
    "重抽清单要按全书序含本章与全部后续过期章",
  )
  assert.equal(forwardImpact.downstream.chapters, 5, "后续章数只算本章之后（前面已建的章不算，后面 5 章才算）")
  // 反过来改最后一章：前面的档案一份都不该被标过期（旧实现按卷内序号比，会错标或漏标）
  for (const item of [archive, laterArchive, tailArchive]) await api("PATCH", `/archives/${item.id}`, { status: "fresh" })
  await api("PATCH", `/chapters/${tailChapter.id}`, { content: "<p>Tail scene, revised.</p>" })
  const afterBackwardEdit = (await api("GET", `/archives?novelId=${novelId}`)).data.items
  assert.equal(afterBackwardEdit.find(item => item.id === archive.id)?.status, "fresh", "改后面的章不该动前面的档案")
  assert.equal(afterBackwardEdit.find(item => item.id === laterArchive.id)?.status, "fresh", "改后面的章不该动同卷前面的档案")
  assert.equal(afterBackwardEdit.find(item => item.id === tailArchive.id)?.status, "stale", "被改章自己的档案仍要标过期")
  // 带 id 保存（孤儿档案走的就是这条）：命中原档案，不能复制一份，也不能把挂载关系清空
  const archiveCountBefore = afterBackwardEdit.length
  const { data: resaved } = await api("POST", "/archives", {
    novelId, id: archive.id, chapterSummary: "The lamp went out.", generatedBy: "manual",
  })
  assert.equal(resaved.id, archive.id, "带 id 保存应按档案命中")
  assert.equal(resaved.chapterId, archiveChapter.id, "请求没提 chapterId 时不该清空档案的挂载关系")
  assert.equal((await api("GET", `/archives?novelId=${novelId}`)).data.items.length, archiveCountBefore, "带 id 重复保存不能多出一份档案")
  // 冲突裁决要落库，不能只在前端内存里变色
  const conflictStamp = "2026-01-01T00:00:00.000Z"
  const conflictPatch = await api("PATCH", `/archives/${archive.id}`, {
    conflicts: [{ topic: "灯", detail: "档案说灭了，正文说还亮", status: "pending", resolution: "chapter", resolvedAt: conflictStamp }],
  })
  assert.equal(conflictPatch.status, 200, conflictPatch.body)
  const savedConflict = (await api("GET", `/archives?novelId=${novelId}&chapterId=${archiveChapter.id}`)).data.item.conflicts[0]
  assert.equal(savedConflict.resolution, "chapter", "裁决应持久化进档案")
  assert.equal(savedConflict.resolvedAt, conflictStamp, "裁决时间要一起落库")

  /* ---------- 设定断言：互斥闸门、主体与引文闭集、上下文注入 ---------- */
  const firstAssertion = await api("POST", "/assertions", {
    novelId, subjectKind: "custom", subjectName: "魔法本源", predicate: "world.rule", value: "魔法源于月亮潮汐",
  })
  assert.equal(firstAssertion.status, 201, firstAssertion.body)
  assert.equal(firstAssertion.data.subjectName, "魔法本源", "断言要按主体 + 谓词落库")
  // 同主体同谓词异值：这是作者亲手签的两条互斥事实，必须 409 并回传冲突对
  const clashAssertion = await api("POST", "/assertions", {
    novelId, subjectKind: "custom", subjectName: "魔法本源", predicate: "world.rule", value: "魔法源于血脉觉醒",
  })
  assert.equal(clashAssertion.status, 409, "同主体同谓词异值的断言必须被拒")
  assert.equal(clashAssertion.data.conflicts?.[0]?.value, "魔法源于月亮潮汐", "409 要指出被冲突的旧断言")
  // 只差标点空白的同值不算新断言：断言是「一个当前值」，不是事件流
  const duplicateAssertion = await api("POST", "/assertions", {
    novelId, subjectKind: "custom", subjectName: "魔法本源", predicate: "world.rule", value: "魔法源于 月亮潮汐。",
  })
  assert.equal(duplicateAssertion.status, 409, "归一化后同值的重复断言不该新建")
  // 设定确实改了：停用旧的，新的就能签
  assert.equal((await api("PATCH", `/assertions/${firstAssertion.data.id}`, { status: "retired" })).status, 200)
  const rewrittenAssertion = await api("POST", "/assertions", {
    novelId, subjectKind: "custom", subjectName: "魔法本源", predicate: "world.rule", value: "魔法源于血脉觉醒",
  })
  assert.equal(rewrittenAssertion.status, 201, "停用旧断言后新断言应放行")
  // 主体闭集：角色 / 地点 / 设定断言必须落在已有卡上
  const ghostSubject = await api("POST", "/assertions", {
    novelId, subjectKind: "character", subjectName: "不存在的人", predicate: "character.state", value: "在场",
  })
  assert.equal(ghostSubject.status, 400, "主体不在作品里要拒绝")
  // 引文闭集：锚定章节就必须能在正文里逐字找到
  const badQuoteAssertion = await api("POST", "/assertions", {
    novelId, subjectKind: "custom", subjectName: "灯的故事", predicate: "world.rule",
    value: "灯必须整夜不灭", chapterId: archiveChapter.id, quote: "正文里根本没有这句",
  })
  assert.equal(badQuoteAssertion.status, 400, "编出来的引文不能落库")
  const anchoredAssertion = await api("POST", "/assertions", {
    novelId, subjectKind: "custom", subjectName: "灯的故事", predicate: "world.rule",
    value: "灯必须整夜不灭", chapterId: archiveChapter.id, quote: "The lamp went out",
  })
  assert.equal(anchoredAssertion.status, 201, anchoredAssertion.body)
  assert.equal(anchoredAssertion.data.chapterId, archiveChapter.id, "锚定章节要落库")
  assert.equal(anchoredAssertion.data.quote, "The lamp went out", "逐字引文要落库")
  // 写作上下文：作者钦定必须进提示词，且跟档案开关无关
  const assertedContext = (await api("POST", "/ai/context", {
    novelId, chapterId: laterChapter.id, context: { includeArchives: false, includeChapterSummaries: 0 },
  })).data
  assert.match(assertedContext.text, /作者钦定/, "钦定断言必须注入写作上下文（关掉档案也照样注入）")
  assert.match(assertedContext.text, /魔法源于血脉觉醒/, "断言的值要出现在上下文里")
  assert.equal((await api("DELETE", `/assertions/${anchoredAssertion.data.id}`)).status, 200, "断言要能删除")

  /* ---------- 物品账本：持有投影、失去闸门、上下文注入 ---------- */
  const acquiredItem = await api("POST", "/items", {
    novelId, itemName: "玄铁剑", holderName: "柳月", action: "acquired", quantity: 1,
    chapterId: archiveChapter.id, quote: "The lamp went out",
  })
  assert.equal(acquiredItem.status, 201, acquiredItem.body)
  assert.equal(acquiredItem.data.quote, "The lamp went out", "持有的逐字引文要落库")
  const itemList = (await api("GET", `/items?novelId=${novelId}`)).data
  assert.equal(itemList.holdings.find(item => item.itemName === "玄铁剑")?.quantity, 1, "获得一笔后应持有 1 把")
  // 写后文时，账本里已有的持有必须进上下文，否则模型会再写一次「第一次捡到」
  const itemContext = (await api("POST", "/ai/context", {
    novelId, chapterId: laterChapter.id, context: { includeArchives: false, includeChapterSummaries: 0 },
  })).data
  assert.match(itemContext.text, /已持有物品/, "持有投影要进写作上下文")
  assert.match(itemContext.text, /玄铁剑 ×1/, "上下文要指出持有量")
  // 丢掉的数量不能超过持有量：账本不做负数
  const overLoss = await api("POST", "/items", {
    novelId, itemName: "玄铁剑", holderName: "柳月", action: "lost", quantity: 2, chapterId: laterChapter.id, quote: "Before dawn",
  })
  assert.equal(overLoss.status, 409, "记「失去」2 把但手里只有 1 把，必须拒")
  assert.equal(overLoss.data.held, 1, "409 要说清手里到底有几把")
  // 补录（不锚定章节）按最早计入，不需要引文
  const backfilledItem = await api("POST", "/items", {
    novelId, itemName: "旧地图", holderName: "柳月", action: "acquired", quantity: 1,
  })
  assert.equal(backfilledItem.status, 201, "作者补录旧事可以不带章节锚点")
  const beforeSecondChapter = (await api("GET", `/items?novelId=${novelId}&chapterId=${laterChapter.id}`)).data
  assert(beforeSecondChapter.holdings.some(item => item.itemName === "旧地图"), "补录物品从最早计入，写第 2 章时就已持有")
  assert.equal((await api("DELETE", `/items/${backfilledItem.data.id}`)).status, 200, "物品记录要能删除")

  /* ---------- 章节封存：追加式快照、内容未变拒绝重复封、哈希与漂移 ---------- */
  const firstSeal = await api("POST", "/seals", { novelId, chapterId: archiveChapter.id, note: "定稿" })
  assert.equal(firstSeal.status, 201, firstSeal.body)
  assert.match(firstSeal.data.seal.contentHash, /^[0-9a-f]{64}$/, "封存要带 sha256")
  assert.equal(firstSeal.data.seal.integrity, "ok", "刚封的快照完整性应为 ok")
  // 内容没变再封一次：不是新版本，409
  const repeatSeal = await api("POST", "/seals", { novelId, chapterId: archiveChapter.id })
  assert.equal(repeatSeal.status, 409, "内容未变的重复封存要被拒")
  const sealList = (await api("GET", `/seals?novelId=${novelId}`)).data.items
  assert.equal(sealList.length, 1, "重复封存不该留下第二份")
  assert.equal(Object.hasOwn(sealList[0], "content"), false, "列表不带正文，只给摘要")
  const sealDetail = (await api("GET", `/seals/${firstSeal.data.seal.id}`)).data
  assert.equal(sealDetail.drift, "current", "正文没改过，封存就是当前版本")
  // 改稿后再封：一份新的快照，旧的留着；旧的那份变成 drifted
  await api("PATCH", `/chapters/${archiveChapter.id}`, { content: "<p>The lamp went out. Then the wind rose. The room stayed dark.</p>" })
  const secondSeal = await api("POST", "/seals", { novelId, chapterId: archiveChapter.id, note: "改稿后" })
  assert.equal(secondSeal.status, 201, "改稿后再封应成功")
  assert.equal((await api("GET", `/seals/${firstSeal.data.seal.id}`)).data.drift, "drifted", "旧封存应显示正文此后改过")
  assert.equal((await api("GET", `/seals/${firstSeal.data.seal.id}`)).data.integrity, "ok", "旧封存本身没被改，完整性仍是 ok")
  assert.equal((await api("GET", `/seals?novelId=${novelId}`)).data.items.length, 2, "旧封存不删除，两份并存")
  assert.equal((await api("GET", `/seals/${secondSeal.data.seal.id}`)).data.drift, "current", "最新封存对应当前正文")
  // 没有写入口：封存不可改
  assert.equal((await api("PATCH", `/seals/${firstSeal.data.seal.id}`, { note: "想改" })).status, 405, "封存没有 PATCH")
  await api("PATCH", `/chapters/${localChapter.id}`, { content: "<p>Author edit after review opened.</p>" })
  assert.equal((await apply(localRun, localRun.changes)).status, 409)
  assert.equal((await api("GET", `/chapters/${localChapter.id}`)).data.content, "<p>Author edit after review opened.</p>")
  await api("PATCH", `/chapters/${localChapter.id}`, { content: localChapter.content })

  /* ---------- 涌现推演：公理 CRUD + 脚本化候选 + 作者裁决 ---------- */
  const blockedRun = await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({ novelId, catalyst: "" }))
  assert.equal(blockedRun.status, 200, blockedRun.body)
  assert(blockedRun.body.includes("no-axioms"), "没有公理时推演必须被拒绝")
  const { data: axiomA } = await api("POST", "/axioms", { novelId, kind: "axiom", precision: "core", title: "Lamp law", content: "A lit lamp must burn out by dawn." })
  assert.equal(axiomA.orderIndex, 0)
  const { data: axiomB } = await api("POST", "/axioms", { novelId, kind: "gravity", precision: "edge", title: "Pull of the closed bridge" })
  assert.equal(axiomB.orderIndex, 1)
  assert.equal((await api("PUT", "/axioms", { novelId, ids: [axiomB.id, axiomA.id] })).status, 200)
  const axiomList = (await api("GET", `/axioms?novelId=${novelId}`)).data.items
  assert.deepEqual(axiomList.map(item => item.id), [axiomB.id, axiomA.id])
  // 重排只改 order_index、不刷新 updated_at：排序不是内容编辑，不该让别处拿旧快照编辑公理时撞 409。
  assert.equal((await api("GET", `/axioms/${axiomB.id}`)).data.updatedAt, axiomB.updatedAt,
    "重排不应刷新 updated_at")
  const freshAxiomB = axiomList.find(item => item.id === axiomB.id)
  assert(freshAxiomB?.updatedAt, "公理列表必须带 updatedAt")
  const axiomPatch = await api("PATCH", `/axioms/${axiomB.id}`, { precision: "core", expectedUpdatedAt: freshAxiomB.updatedAt })
  assert.equal(axiomPatch.status, 200)
  assert.equal(axiomPatch.data.precision, "core")

  /* ---------- 第二阶段：角色认知与记忆（信息不对称） ---------- */
  assert.equal((await api("POST", "/characters", {
    novelId,
    name: "Bad cognition",
    cognition: [{ id: "cog-x", topic: "t", content: "c", certainty: "rumor" }],
  })).status, 400, "认知确信度必须是 known/suspected/assumed")
  assert.equal((await api("POST", "/characters", {
    novelId,
    name: "Bad memory",
    memories: [{ id: "mem-x", content: "c", kind: "gossip", weight: 3 }],
  })).status, 400, "记忆层级必须是 fact/emotion/relation")
  assert.equal((await api("POST", "/characters", {
    novelId,
    name: "Bad debt",
    debts: [{ id: "debt-x", target: "Someone", kind: "gift", content: "c", weight: 3, status: "open" }],
  })).status, 400, "关系债类别必须是 promise/debt/secret/humiliation/gratitude/trust/hate")
  assert.equal((await api("POST", "/characters", {
    novelId,
    name: "Bad debt weight",
    debts: [{ id: "debt-y", target: "Someone", kind: "promise", content: "c", weight: 9, status: "open" }],
  })).status, 400, "关系债权重必须落在 1-5")
  const { data: anchor } = await api("POST", "/emergence/anchors", {
    novelId, title: "Truth before forgiveness", constraint: "Forgiveness can only happen after the keeper learns who forged the seal.",
  })
  assert.equal(anchor.active, true, "叙事锚点默认生效")
  assert.equal(anchor.orderIndex, 0)
  const anchorPatch = await api("PATCH", `/emergence/anchors/${anchor.id}`, { active: false, expectedUpdatedAt: anchor.updatedAt })
  assert.equal(anchorPatch.status, 200)
  assert.equal(anchorPatch.data.active, false, "锚点必须能停用")
  assert.equal((await api("GET", `/emergence/anchors?novelId=${novelId}`)).data.items.length, 1)
  assert.equal((await api("PATCH", `/emergence/anchors/${anchor.id}`, { active: true })).status, 200, "停用的锚点必须能重新启用")
  assert.equal((await api("POST", "/emergence/anchors", { novelId, title: "" })).status, 400, "锚点标题不能为空")
  // 回归：锚点 PATCH 以前不认 title（ANCHOR_FIELDS 漏了它），界面改完标题
  // 会收到 200、看到「已更新」，刷新后又变回旧标题。
  const renamed = await api("PATCH", `/emergence/anchors/${anchor.id}`, { title: "Truth before forgiveness v2" })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.data.title, "Truth before forgiveness v2", "锚点标题必须能改")
  assert.equal((await api("GET", `/emergence/anchors/${anchor.id}`)).data.title, "Truth before forgiveness v2")
  assert.equal((await api("PATCH", `/emergence/anchors/${anchor.id}`, { title: "   " })).status, 400, "标题不能改成空白")
  assert.equal((await api("PATCH", `/emergence/anchors/${anchor.id}`, { title: "x".repeat(81) })).status, 400, "标题上限 80 字")

  /* ---------- 时空一致性：角色状态/位置与事件地点/故事时间 ---------- */
  const ghost = await api("POST", "/characters", {
    novelId, name: "Ghost test", status: "dead", location: "城西墓园",
  })
  assert.equal(ghost.status, 201)
  assert.equal(ghost.data.status, "dead", "角色状态必须能落库")
  assert.equal(ghost.data.location, "城西墓园", "角色当前位置必须能落库")
  assert.equal((await api("PATCH", `/characters/${ghost.data.id}`, { status: "zombie" })).status, 400,
    "状态只接受 active/dead/missing")
  const ghostPatch = await api("PATCH", `/characters/${ghost.data.id}`, {
    status: "missing", location: "雾港外海", expectedUpdatedAt: ghost.data.updatedAt,
  })
  assert.equal(ghostPatch.status, 200)
  assert.equal(ghostPatch.data.status, "missing")
  assert.equal(ghostPatch.data.location, "雾港外海")
  assert.equal((await api("GET", `/characters/${ghost.data.id}`)).data.status, "missing")
  assert.equal((await api("DELETE", `/characters/${ghost.data.id}`)).status, 200)

  const { data: cogChar } = await api("POST", "/characters", {
    novelId,
    name: "Mistborn Keeper",
    role: "supporting",
    selfNarrative: "I never lose a ledger line.",
    fear: "Being found out by the tax office",
    obsession: "The unregistered letter",
    hiddenDesire: "To be trusted with the ledger again.",
    emotion: "Wary of everyone who comes for the ledger.",
    emotionWeight: 3,
    bias: "Assumes strangers are informants",
    secrets: "She burned the ledger page.",
    debts: [
      { id: "debt-1", target: "Tax clerk", kind: "secret", content: "She knows the clerk's seal is forged.", weight: 4, status: "open" },
    ],
    cognition: [
      { id: "cog-1", topic: "Lamp law", content: "The lamp must burn out by dawn.", certainty: "known", note: "" },
      { id: "cog-2", topic: "The stranger", content: "The stranger is a spy for the tax office.", certainty: "assumed", note: "from a dock rumor" },
      { id: "cog-3", topic: "Bridge reopening", content: "Maybe the bridge reopens at dawn.", certainty: "suspected", note: "" },
    ],
    memories: [
      { id: "mem-1", content: "Lost a ledger line three years ago.", kind: "fact", weight: 5 },
      { id: "mem-2", content: "The ferry master smiled at her once.", kind: "emotion", weight: 2 },
    ],
  })
  assert.equal(cogChar.cognition.length, 3)
  assert.equal(cogChar.memories.length, 2)
  assert.equal(cogChar.hiddenDesire, "To be trusted with the ledger again.")
  assert.equal(cogChar.debts.length, 1, "关系债必须随角色卡落库")
  assert.equal(cogChar.debts[0].kind, "secret")
  assert.equal(cogChar.emotion, "Wary of everyone who comes for the ledger.")
  assert.equal(cogChar.emotionWeight, 3, "临时情绪与权重必须随角色卡落库")
  assert.equal((await api("POST", "/characters", {
    novelId, name: "Bad emotion weight", emotion: "Angry", emotionWeight: 9,
  })).status, 400, "临时情绪权重必须落在 0-5")
  const cogPatch = await api("PATCH", `/characters/${cogChar.id}`, {
    cognition: cogChar.cognition.map(item => item.id === "cog-3" ? { ...item, certainty: "known" } : item),
    memories: cogChar.memories.map(item => item.id === "mem-2" ? { ...item, weight: 1 } : item),
    expectedUpdatedAt: cogChar.updatedAt,
  })
  assert.equal(cogPatch.status, 200)
  assert.equal(cogPatch.data.cognition.find(item => item.id === "cog-3").certainty, "known")
  assert.equal(cogPatch.data.memories.find(item => item.id === "mem-2").weight, 1, "代谢 = 降权而不是删除")

  // ---- 回归：认知 / 记忆 / 关系债按章过滤，角色状态对齐到「上一章结束」 ----
  {
    const { data: alignNovel } = await api("POST", "/novels", { title: "Chapter alignment fixture" })
    const { data: alignCh1 } = await api("POST", "/chapters", { novelId: alignNovel.id, title: "First", content: "<p>First scene. The Ledger Keeper waited by the door.</p>" })
    const { data: alignCh2 } = await api("POST", "/chapters", { novelId: alignNovel.id, title: "Second", content: "<p>Second scene.</p>" })
    const { data: alignCh3 } = await api("POST", "/chapters", { novelId: alignNovel.id, title: "Third", content: "<p>Third scene. The Dock Hand watched the water.</p>" })
    const { data: alignChar } = await api("POST", "/characters", {
      novelId: alignNovel.id,
      name: "Ledger Keeper",
      identity: "keeper",
      currentState: "Fresh from the dock, coat still wet.",
      cognition: [
        { id: "a1", topic: "Lamp law", content: "The lamp must burn out by dawn.", certainty: "known", note: "" },
        { id: "a2", topic: "The forger", content: "The clerk forged the seal.", certainty: "suspected", note: "", fromChapter: 3 },
        { id: "a3", topic: "The bridge", content: "The bridge is closed.", certainty: "known", note: "", fromChapter: 1, untilChapter: 2 },
      ],
      memories: [{ id: "m1", content: "She burned a ledger page.", kind: "fact", weight: 5, fromChapter: 3 }],
      debts: [{ id: "d1", target: "Tax clerk", kind: "secret", content: "She hides the forged seal.", weight: 4, status: "open", untilChapter: 2 }],
    })
    assert.equal(alignChar.cognition.find(item => item.id === "a2").fromChapter, 3, "认知的章号窗必须随角色卡落库")
    assert.equal(alignChar.cognition.find(item => item.id === "a3").untilChapter, 2, "认知的失效章号必须随角色卡落库")
    assert.equal((await api("PATCH", `/characters/${alignChar.id}`, {
      cognition: [{ id: "bad", topic: "Bad window", content: "Bad window", certainty: "known", note: "", fromChapter: 0 }],
      expectedUpdatedAt: alignChar.updatedAt,
    })).status, 400, "章号必须是 ≥1 的整数，0 要被挡住")
    // 一个档案从未覆盖过的配角：书一旦有档案，他的「全书终态」就不能冒充本章状态。
    const { data: sideChar } = await api("POST", "/characters", {
      novelId: alignNovel.id,
      name: "Dock Hand",
      identity: "hand",
      currentState: "Dead by the end of the book.",
    })
    assert.ok(sideChar.id)
    // 本章既没出场、也没写进章纲的角色：缺状态只计数，不列进对账卡。
    const { data: offscreenChar } = await api("POST", "/characters", {
      novelId: alignNovel.id,
      name: "Offscreen Official",
      identity: "official",
      currentState: "Mentioned in passing only.",
    })
    assert.ok(offscreenChar.id)

    const promptAt = async (chapterId) => (await api("POST", "/ai/context", {
      novelId: alignNovel.id,
      chapterId,
      context: { includeCharacters: true, characterDetail: "full", includeArchives: true, includeChapterSummaries: 0 },
    })).data

    const atFirst = await promptAt(alignCh1.id)
    assert.match(atFirst.text, /The bridge is closed/, "第 1 章仍然成立的认知要注入")
    assert.doesNotMatch(atFirst.text, /The clerk forged the seal/, "第 3 章才获知的认知不能出现在第 1 章")
    assert.doesNotMatch(atFirst.text, /She burned a ledger page/, "第 3 章才有的记忆不能出现在第 1 章")

    const atSecond = await promptAt(alignCh2.id)
    assert.doesNotMatch(atSecond.text, /The clerk forged the seal/, "第 3 章才获知的认知不能出现在第 2 章")
    assert.doesNotMatch(atSecond.text, /The bridge is closed/, "untilChapter=2 的认知不能再出现在第 2 章")
    assert.doesNotMatch(atSecond.text, /She hides the forged seal/, "untilChapter=2 的关系债不能再出现在第 2 章")
    assert.match(atSecond.text, /The lamp must burn out by dawn/, "没有时间窗的认知一直有效")
    assert.match(atSecond.text, /当前：Fresh from the dock/, "还没有任何档案的书，角色卡的当前状态就是起点")
    assert.doesNotMatch(atSecond.text, /未与章节对齐/, "旧的「未对齐」标记已不再出现")
    assert.match(atSecond.text, /Dead by the end of the book/, "同理，没档案时配角也按角色卡的当前状态注入")

    // 第 1 章档案里写下的状态，应当成为第 2 章的「上一章结束状态」
    await api("POST", "/archives", {
      novelId: alignNovel.id,
      chapterId: alignCh1.id,
      chapterSummary: "First scene.",
      generatedBy: "manual",
      characterStates: [{ name: "Ledger Keeper", state: "Caught in the rain, ledger tucked under the coat.", changes: "" }],
    })
    const secondWithArchive = await promptAt(alignCh2.id)
    assert.match(secondWithArchive.text, /当前（第1章末）：Caught in the rain/, "状态要取上一章结束时的样子")
    assert.doesNotMatch(secondWithArchive.text, /当前：Fresh from the dock/, "有档案后不应再用角色卡的当前状态")
    assert.doesNotMatch(secondWithArchive.text, /Dead by the end of the book/, "档案没覆盖的角色不能拿全书终态顶替本章状态")
    assert.match(secondWithArchive.text, /本章之前的档案里没有他的状态记录/, "没被档案覆盖时要明说「没登记」，而不是硬编一个状态")

    const atThird = await promptAt(alignCh3.id)
    assert.match(atThird.text, /The clerk forged the seal/, "到了第 3 章，这条认知才出现")
    assert.match(atThird.text, /〔第3章获知〕/, "认知条目要标出获知章号")
    assert.doesNotMatch(atThird.text, /The bridge is closed/, "untilChapter=2 的认知到第 3 章仍然不出现")

    // 占位式状态（在场/被牵动）不进提示词，也不能把上一份真状态顶掉
    await api("POST", "/archives", {
      novelId: alignNovel.id,
      chapterId: alignCh2.id,
      chapterSummary: "Second scene.",
      generatedBy: "manual",
      characterStates: [{ name: "Ledger Keeper", state: "在场", changes: "" }],
    })
    const thirdWithPlaceholder = await promptAt(alignCh3.id)
    assert.doesNotMatch(thirdWithPlaceholder.text, /当前（第2章末）：在场/, "占位式状态不能进提示词")
    assert.match(thirdWithPlaceholder.text, /当前（第1章末）：Caught in the rain/, "占位行要跳过，继续用上一份真写了状态的档案")

    // 把角色卡上的全书终态抄进某一章，同样不算这一章的状态
    await api("POST", "/archives", {
      novelId: alignNovel.id,
      chapterId: alignCh2.id,
      chapterSummary: "Second scene.",
      generatedBy: "manual",
      characterStates: [{ name: "Ledger Keeper", state: "Fresh from the dock, coat still wet.", changes: "" }],
    })
    const thirdWithStale = await promptAt(alignCh3.id)
    assert.doesNotMatch(thirdWithStale.text, /当前（第2章末）：Fresh from the dock/, "抄自全书终态的状态不能冒充本章状态")
    assert.match(thirdWithStale.text, /当前（第1章末）：Caught in the rain/, "抄终态的行跳过，仍用上一份真状态")

    const alignHealth = await api("GET", `/novel/${alignNovel.id}/health`)
    assert(
      alignHealth.data.issues.some((item) => item.code === "ARCHIVE_WEAK_STATE"),
      "占位 / 抄终态的状态行要进记忆体检，作者才看得见",
    )

    // ---- 回归：开写前对账卡（P0-1）：一打开这一章，就该看见本章账本 ----
    const ledgerAt = async (chapterId) => (await api("GET", `/novel/${alignNovel.id}/ledger?chapterId=${chapterId}`)).data
    const sectionOf = (ledger, code) => ledger.sections.find((item) => item.code === code)

    const ledger3 = await ledgerAt(alignCh3.id)
    assert.equal(ledger3.counts.statusAvailable, 1, "第 3 章能取到真状态的只有被档案写过的那位")
    assert.equal(ledger3.counts.statusMissing, 2, "没被档案覆盖的角色要算进「本章之前没有状态」总表（在场 + 不在场）")
    assert.equal(ledger3.counts.statusMissingHidden, 1, "不在本章出场的角色只计数，不列进对账卡")
    const available3 = sectionOf(ledger3, "STATUS_AVAILABLE")
    assert.ok(
      available3?.items.some(
        (item) => item.label === "Ledger Keeper" && item.detailParams?.title === "First" && /Caught in the rain/.test(item.note ?? ""),
      ),
      "对账卡要写清状态取自哪份档案，并带上状态原文",
    )
    const missing3 = sectionOf(ledger3, "STATUS_MISSING")
    assert.ok(missing3?.items.some((item) => item.label === "Dock Hand"), "本章出场、未登记状态的角色要在对账卡里点名")
    assert.ok(!missing3?.items.some((item) => item.label === "Offscreen Official"), "本章没出场的角色不能混进对账卡")
    const weak3 = sectionOf(ledger3, "WEAK_ARCHIVE")
    assert.ok(
      weak3?.items.some((item) => item.label === "《Second》" && item.detailParams?.count === 1),
      "空账（占位 / 抄终态）要在对账卡里点名，作者才知道它不进提示词",
    )
    assert.ok(!sectionOf(ledger3, "COGNITION_UPCOMING"), "第 3 章没有「本章之后才获知」的条目")
    const fresh3 = sectionOf(ledger3, "COGNITION_FRESH")
    assert.ok(
      fresh3?.items.some((item) => item.label.includes("The forger")),
      "本章才获知的认知要提示作者：现在可以放出来了",
    )
    assert.equal(ledger3.counts.attention, 1, "第 3 章待核对的就是那 1 位没有状态的角色")

    const ledger1 = await ledgerAt(alignCh1.id)
    const missing1 = sectionOf(ledger1, "STATUS_MISSING")
    assert.ok(
      missing1?.items.some(
        (item) => item.label === "Ledger Keeper" && item.detail === "本章之前没有可用状态，终态不注入",
      ),
      "第 1 章要明说：本章之前没有状态，角色卡上的终态不会顶账",
    )
    assert.ok(!missing1?.items.some((item) => item.label === "Offscreen Official"), "第 1 章没出场的角色同样不列进对账卡")
    const upcoming1 = sectionOf(ledger1, "COGNITION_UPCOMING")
    assert.ok(
      upcoming1?.items.some((item) => item.label.includes("The forger") && item.detailParams?.n === 3),
      "第 3 章才获知的认知要在第 1 章被标成「本章不得提前用」",
    )
    assert.equal((await api("GET", `/novel/${alignNovel.id}/ledger`)).status, 400, "缺 chapterId 要返回 400")

    // 伏笔列：埋在第 1 章的高优先级伏笔，写到第 12 章时已经超出 10 章的推进上限
    for (let n = 4; n <= 12; n += 1) {
      await api("POST", "/chapters", { novelId: alignNovel.id, title: `Filler ${n}`, content: `<p>Filler ${n}.</p>` })
    }
    const alignChapters = (await api("GET", `/chapters?novelId=${alignNovel.id}`)).data.items
    const alignCh12 = alignChapters[11]
    assert.equal(alignCh12?.title, "Filler 12", "补齐 12 章后第 12 章应是最后的填充章")
    await api("POST", "/foreshadows", {
      novelId: alignNovel.id,
      title: "The wet ledger",
      description: "The keeper's ledger was soaked on the pier.",
      plantedChapterId: alignCh1.id,
      status: "planted",
      priority: "high",
      expectedPayoff: "Chapter 20",
    })
    const ledger12 = await ledgerAt(alignCh12.id)
    const due12 = sectionOf(ledger12, "FORESHADOW_DUE")
    assert.ok(
      due12?.items.some((item) => item.label.includes("The wet ledger") && item.detailParams?.age === 11),
      "超过推进上限的伏笔要在开写前对账卡里报出来",
    )
    assert.equal(ledger12.counts.dueForeshadows, 1, "只有一条到期伏笔")

    // 新书一章档案都没有时，对账卡不该把每个角色都报成黄色告警
    const { data: freshNovel } = await api("POST", "/novels", { title: "Empty ledger fixture" })
    const { data: freshCh } = await api("POST", "/chapters", { novelId: freshNovel.id, title: "Opening", content: "<p>Opening.</p>" })
    await api("POST", "/characters", {
      novelId: freshNovel.id,
      name: "Newcomer",
      identity: "newcomer",
      currentState: "Standing at the door.",
    })
    const freshLedger = (await api("GET", `/novel/${freshNovel.id}/ledger?chapterId=${freshCh.id}`)).data
    assert.equal(freshLedger.hasArchives, false, "新书没有档案")
    assert.equal(freshLedger.counts.attention, 0, "没有档案不等于有待核对项")
    assert.ok(
      sectionOf(freshLedger, "STATUS_NO_ARCHIVE")?.items.some((item) => item.detail === "先按角色卡上的当前状态写作，写完再补档案"),
      "没有档案时要给一条中性的起点说明",
    )
    assert.ok(!sectionOf(freshLedger, "STATUS_MISSING"), "没有档案时不应逐个角色报缺状态")
  }

  const emergencePayload = {
    candidates: [
      {
        title: "Lamp burns out early", trigger: "The keeper naps", description: "The lamp dies before dawn.", causality: "Lamp law → darkness", worldDelta: "The pier goes dark", consequences: ["The ferry is late", "A theft happens"],
        actors: ["Mistborn Keeper"], salience: 4,
        outlook: { short: "The pier loses its beacon tonight", mid: "The ferry schedule collapses", long: "The tax office blames the keeper" },
        effects: [
          { character: "Mistborn Keeper", state: "Caught without a light", goal: "Relight the lamp before the tax office notices", emotion: { content: "Panic held behind a calm face", weight: 2 }, cognition: { topic: "The dark pier", content: "Someone put out the lamp on purpose.", certainty: "suspected" }, memory: { content: "The lamp died on her watch.", kind: "emotion", weight: 4, status: "unresolved", note: "No explanation yet" } },
        ],
      },
      { title: "Bridge pulls again", trigger: "A stranger arrives", description: "The stranger stares at the closed bridge.", causality: "Pull of the bridge", worldDelta: "Rumor spreads", consequences: [] },
      { description: "No title, must be dropped" },
    ],
  }
  scriptedReplies.push(async (messages) => {
    // provider 层的 user content 可能被装配为 [{ type: "text", text }] 分段，先拍平再断言
    const raw = messages.find(message => message.role === "user")?.content
    const user = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map(part => part?.text ?? "").join("") : ""
    assert(user.includes("【各角色认知（谁知道什么）】"), "推演 prompt 必须带各角色认知块")
    assert(user.includes("Mistborn Keeper"), "认知块必须包含登记过认知的角色")
    assert(user.includes("误信"), "误信档的条目必须进入推演 prompt")
    assert(user.includes("执念"), "隐性层（执念/恐惧）必须进入推演 prompt")
    assert(user.includes("隐性欲望"), "隐性欲望必须进入推演 prompt")
    assert(user.includes("关系债"), "未结关系债必须进入推演 prompt")
    assert(user.includes("叙事重力锚点"), "作者叙事锚点必须进入聚合裁决的上下文")
    assert(user.includes("Truth before forgiveness"), "锚点标题必须出现在推演 prompt 里")
    assert(user.includes("临时情绪"), "临时情绪必须进入角色底牌")
    return { deltas: [JSON.stringify(emergencePayload)] }
  })
  const emergenceResult = await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({ novelId, catalyst: "nudge the lamp", mode: "autonomous" }))
  assert.equal(emergenceResult.status, 200, emergenceResult.body)
  const emergenceEvents = emergenceResult.body.split(/\r?\n/).filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)))
  const emergenceAction = emergenceEvents.find(event => event.type === "action" && event.action.type === "save-emergence")
  assert(emergenceAction, "推演必须返回 save-emergence 动作")
  // meta.runId 必须等于落库 run.id，按 runId 关联日志 / 追踪才不会断。
  const emergenceMeta = emergenceEvents.find(event => event.type === "meta")
  assert.equal(emergenceMeta?.runId, emergenceAction.action.payload.run.id, "meta.runId 应与落库 run.id 一致")
  const emergenceRun = emergenceAction.action.payload.run
  assert.equal(emergenceRun.candidates.length, 2, "缺 title/description 的候选必须被丢弃")
  assert.equal(emergenceRun.candidates[0].decision, null)
  assert.deepEqual(emergenceRun.candidates[0].actors, ["Mistborn Keeper"], "候选必须保留涉及角色")
  assert.equal(emergenceRun.candidates[0].outlook.short, "The pier loses its beacon tonight", "候选必须保留短期后果")
  assert.equal(emergenceRun.candidates[0].outlook.long, "The tax office blames the keeper", "候选必须保留长期后果")
  assert.equal(emergenceRun.candidates[0].effects[0].character, "Mistborn Keeper", "候选必须保留回写清单")
  assert.equal(emergenceRun.candidates[0].effects[0].cognition.certainty, "suspected")
  assert.equal(emergenceRun.candidates[0].effects[0].emotion.weight, 2, "候选必须保留临时情绪")
  assert.equal(emergenceRun.candidates[0].effects[0].memory.status, "unresolved", "候选必须保留记忆状态")
  assert.equal(emergenceRun.catalyst, "nudge the lamp")
  assert.equal(emergenceRun.status, "open")
  assert.equal(emergenceRun.mode, "autonomous")
  assert.equal(emergenceRun.proposals.length, 0, "单次推演不应产生逐角色提议")
  assert.deepEqual((await api("GET", `/emergence?novelId=${novelId}`)).data.runs.map(run => run.id), [emergenceRun.id])

  const adopted = emergenceRun.candidates[0]
  const decisionPatch = await api("PATCH", `/emergence/${emergenceRun.id}`, {
    candidates: emergenceRun.candidates.map(item => item.id === adopted.id ? { ...item, decision: "adopted" } : item),
  })
  assert.equal(decisionPatch.status, 200)
  // 裁决只该改 decision：涉及角色 / 三档后果 / 显著性 / 回写清单必须原样留在候选上。
  const decided = decisionPatch.data.candidates.find(item => item.id === adopted.id)
  assert.equal(decided.decision, "adopted")
  assert.deepEqual(decided.actors, adopted.actors, "裁决不能丢掉涉及角色")
  assert.equal(decided.outlook.mid, adopted.outlook.mid, "裁决不能丢掉中期后果")
  assert.equal(decided.salience, adopted.salience, "裁决不能丢掉显著性")
  assert.equal(decided.effects[0].memory.status, "unresolved", "裁决不能丢掉回写清单")
  const placedCandidate = await api("PATCH", `/emergence/${emergenceRun.id}`, {
    candidates: [{ ...adopted, place: "灯塔底层", storyTime: "第二日 子夜" }],
  })
  assert.equal(placedCandidate.data.candidates[0].place, "灯塔底层", "裁决回写不能丢掉地点")
  assert.equal(placedCandidate.data.candidates[0].storyTime, "第二日 子夜", "裁决回写不能丢掉故事时间")
  // 候选回写必须与生成侧同口径：最多 4 条，不能靠 PATCH 塞进任意多条拖死面板。
  const overFull = await api("PATCH", `/emergence/${emergenceRun.id}`, {
    candidates: Array.from({ length: 8 }, (_, i) => ({ ...adopted, id: `flood-${i}`, title: `Flood ${i}` })),
  })
  assert.equal(overFull.status, 200)
  assert.equal(overFull.data.candidates.length, 4, "候选回写必须截到 4 条，与生成侧一致")
  const { data: canonEvent } = await api("POST", "/emergence/events", {
    novelId, runId: emergenceRun.id, source: "adopted", title: adopted.title,
    actors: ["The keeper"], description: adopted.description, causality: adopted.causality,
    worldDelta: adopted.worldDelta, place: "灯塔底层", storyTime: "第二日 子夜", consequences: adopted.consequences,
  })
  assert.equal(canonEvent.source, "adopted")
  assert.equal(canonEvent.place, "灯塔底层", "正典事件必须记住发生地点")
  assert.equal(canonEvent.storyTime, "第二日 子夜", "正典事件必须记住故事时间")
  assert.equal((await api("GET", `/emergence/events?novelId=${novelId}`)).data.items[0].id, canonEvent.id)
  const childEvent = await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "The pier reacts", description: "The dark pier draws a crowd.",
    parentEventId: canonEvent.id, chapterId: chapter.id, place: "旧码头", storyTime: "第二日 清晨",
  })
  assert.equal(childEvent.status, 201)
  assert.equal(childEvent.data.place, "旧码头", "手动登记事件必须能填地点")
  assert.equal(childEvent.data.storyTime, "第二日 清晨", "手动登记事件必须能填故事时间")
  assert.equal(childEvent.data.parentEventId, canonEvent.id, "事件必须能记住父事件")
  assert.equal(childEvent.data.chapterId, chapter.id, "事件必须能绑定章节")
  assert.equal((await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Orphan cause", description: "No such parent.", parentEventId: "evt-missing",
  })).status, 400, "父事件必须属于同一作品")
  // 因果环防护：B→A 之后再把 A 指向 B 必须被拒（只防自指挡不住两步成环）。
  // 用独立事件做，不动后面「从此节点重推」要用的 canonEvent。
  const cycleA = (await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Cycle A",
  })).data
  const cycleB = (await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Cycle B", parentEventId: cycleA.id,
  })).data
  assert.equal((await api("PATCH", `/emergence/events/${cycleA.id}`, {
    parentEventId: cycleB.id,
  })).status, 400, "因果链不能成环")
  // 删父事件要清理子事件的 parentEventId，不能留下指向幽灵的引用（sift 还会给它加分）。
  assert.equal((await api("DELETE", `/emergence/events/${cycleA.id}`)).status, 200)
  assert.equal((await api("GET", `/emergence/events/${cycleB.id}`)).data.parentEventId, null,
    "删父事件后子事件的 parentEventId 必须置空")
  assert.equal((await api("DELETE", `/emergence/events/${cycleB.id}`)).status, 200)
  assert.equal((await api("DELETE", `/emergence/events/${childEvent.data.id}`)).status, 200)
  // 空串引用字段归一为 null：不能绕过归属校验再撞外键变成 500。
  assert.equal((await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Empty refs", chapterId: "", runId: "", parentEventId: "",
  })).status, 201, "空串引用字段应按 null 处理")
  assert.equal((await api("PATCH", `/emergence/${emergenceRun.id}`, { chapterId: "" })).status, 200,
    "run 的 chapterId 空串也应归一为 null")
  assert.equal((await api("PATCH", `/emergence/${emergenceRun.id}`, {
    status: "closed",
    candidates: emergenceRun.candidates.map(item => item.id === adopted.id ? item : { ...item, decision: "rejected" }),
  })).status, 200)
  const manualEvent = await api("POST", "/emergence/events", { novelId, source: "manual", title: "Manual canon", description: "Written by the author." })
  assert.equal(manualEvent.status, 201)
  assert.equal((await api("PATCH", `/emergence/events/${manualEvent.data.id}`, { title: "Manual canon edited", expectedUpdatedAt: manualEvent.data.updatedAt })).status, 200)
  assert.equal((await api("DELETE", `/emergence/events/${manualEvent.data.id}`)).status, 200)

  /* ---------- 均衡档：逐角色提议 → 聚合裁决 ---------- */
  const { data: taxClerk } = await api("POST", "/characters", {
    novelId, name: "Tax clerk", role: "antagonist", identity: "collects the tide tax",
    secrets: "Keeps a second ledger.",
    hiddenDesire: "To be feared rather than pitied.",
    debts: [{ id: "debt-2", target: "Mistborn Keeper", kind: "debt", content: "Owes her the truth about the forged seal.", weight: 3, status: "open" }],
    relations: [{ targetId: cogChar.id, relation: "监视", note: "怀疑她烧了账页" }],
  })
  const cast = (await api("GET", `/characters?novelId=${novelId}`)).data.items.filter(character => character.aiVisible)
  const agentCount = Math.min(3, cast.length)
  assert.equal(agentCount, 2, "均衡用例需要恰好两个可见角色")
  assert.equal((await api("GET", "/settings")).data.emergenceMode, "balanced", "干预档位默认均衡")
  assert.equal((await api("PATCH", "/settings", { emergenceMode: "cautious" })).status, 200)
  assert.equal((await api("GET", "/settings")).data.emergenceMode, "cautious")
  assert.equal((await api("PATCH", "/settings", { emergenceMode: "balanced" })).status, 200)
  if (agentCount >= 2) {
    for (let index = 0; index < agentCount; index += 1) {
      scriptedReplies.push(async (messages) => {
        const raw = messages.find(message => message.role === "user")?.content
        const user = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map(part => part?.text ?? "").join("") : ""
        assert(user.includes("【你的角色】"), "逐角色提议必须只带该角色的底牌")
        assert(!user.includes("【各角色独立提议（未经你调和）】"), "角色提议阶段不应看到别人的提议")
        assert(user.includes("隐性欲望"), "角色底牌必须带隐性欲望")
        assert(user.includes("你的关系债"), "角色底牌必须带自己的关系债")
        return { deltas: [JSON.stringify({
          intent: "Keep the ledger out of the tax office's hands.",
          action: "Burn the page that proves the missing line.",
          cost: "Lose the only record of the debt.",
          blindSpot: "Assumes the tax office only wants the ledger.",
          driver: "debt",
          debt: "对 Tax clerk 的共同秘密",
        })] }
      })
    }
    scriptedReplies.push(async (messages) => {
      const raw = messages.find(message => message.role === "user")?.content
      const user = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map(part => part?.text ?? "").join("") : ""
      assert(user.includes("【各角色独立提议（未经你调和）】"), "聚合阶段必须看到逐角色提议")
      assert(user.includes("盲点"), "聚合 prompt 必须保留角色的盲点")
      return { deltas: [JSON.stringify(emergencePayload)] }
    })
    const balancedResult = await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({ novelId, catalyst: "let them collide", mode: "balanced" }))
    assert.equal(balancedResult.status, 200, balancedResult.body)
    const balancedEvents = balancedResult.body.split(/\r?\n/).filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)))
    assert(balancedEvents.some(event => event.type === "stage" && event.label.startsWith("角色提议：")), "逐角色提议必须先发 stage 事件")
    assert(balancedEvents.some(event => event.type === "stage" && event.label.startsWith("聚合裁决")), "聚合裁决必须发 stage 事件")
    const balancedAction = balancedEvents.find(event => event.type === "action" && event.action.type === "save-emergence")
    const balancedRun = balancedAction.action.payload.run
    assert.equal(balancedRun.mode, "balanced")
    assert.equal(balancedRun.proposals.length, agentCount, "每个参与角色都应留下一条提议")
    assert(balancedRun.proposals.every(proposal => proposal.intent && proposal.blindSpot), "提议必须保留意图与盲点")
    assert(balancedRun.proposals.every(proposal => proposal.driver === "debt"), "提议必须保留驱动层")
    assert(balancedRun.proposals.every(proposal => proposal.debt), "提议必须保留被牵动的关系债")
  }

  /* ---------- 谨慎档：私有底牌 → 公开动作 → 反应回合 ---------- */
  const readUser = (messages) => {
    const raw = messages.find(message => message.role === "user")?.content
    return typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map(part => part?.text ?? "").join("") : ""
  }
  scriptedReplies.push(async (messages) => {
    const user = readUser(messages)
    if (user.includes("Keeps a second ledger.")) {
      assert(user.includes("秘密（只有你知道）：Keeps a second ledger."), "角色底牌必须带自己的秘密")
      assert(user.includes("你的关系：Mistborn Keeper：监视"), "角色底牌必须带自己的关系视角")
      assert(!user.includes("She burned the ledger page."), "不能看到别的角色的秘密")
      // 回归（publicFactsOnly）：关系债与「翻旧账」以前无视 includeCharacters，
      // 会把别的角色的秘密债、重记忆一起写进【公开事实】，A 就能看到 B 的私事。
      assert(!user.includes("She hides the forged seal."), "别的角色的秘密债不能进公开事实")
      assert(!user.includes("Lost a ledger line three years ago."), "别的角色的重记忆不能进公开事实")
      return { deltas: [JSON.stringify({
        character: "Tax clerk", stance: "The keeper is hiding something.",
        intent: "secret intent alpha", action: "Rip the ledger page out.", cost: "Lose the tax record.",
        blindSpot: "Assumes the keeper cannot read the tide table.",
      })] }
    }
    assert(user.includes("秘密（只有你知道）：She burned the ledger page."))
    assert(!user.includes("Keeps a second ledger."), "反向也不能看到对方的秘密")
    // Keeper 自己的重记忆必须还在（否则过滤过头了）。
    assert(user.includes("Lost a ledger line three years ago."), "自己的重记忆必须保留")
    return { deltas: [JSON.stringify({
      character: "Mistborn Keeper", stance: "The clerk came too early.",
      intent: "secret intent beta", action: "Block the ferry at dawn.", cost: "Lose the ferry fare.",
      blindSpot: "Assumes the clerk only wants the page.",
    })] }
  })
  scriptedReplies.push(async (messages) => {
    const user = readUser(messages)
    if (user.includes("Keeps a second ledger.")) {
      assert(!user.includes("She burned the ledger page."), "不能看到别的角色的秘密")
      return { deltas: [JSON.stringify({
        character: "Tax clerk", stance: "The keeper is hiding something.",
        intent: "secret intent alpha", action: "Rip the ledger page out.", cost: "Lose the tax record.",
        blindSpot: "Assumes the keeper cannot read the tide table.",
      })] }
    }
    assert(!user.includes("Keeps a second ledger."), "反向也不能看到对方的秘密")
    return { deltas: [JSON.stringify({
      character: "Mistborn Keeper", stance: "The clerk came too early.",
      intent: "secret intent beta", action: "Block the ferry at dawn.", cost: "Lose the ferry fare.",
      blindSpot: "Assumes the clerk only wants the page.",
    })] }
  })
  const reactionScript = async (messages) => {
    const user = readUser(messages)
    assert(user.includes("别人已经做出的公开动作"), "反应回合必须看到别人的公开动作")
    if (user.includes("secret intent alpha")) {
      assert(user.includes("Block the ferry at dawn."), "反应回合应看得到对方的公开动作")
      assert(!user.includes("secret intent beta"), "反应回合不能看到对方的私有意图")
      return { deltas: [JSON.stringify({
        stance: "They moved faster than I expected.",
        reaction: "adjust", action: "Follow the clerk to the pier.", cost: "Lose the ledger.",
        revision: "The clerk moved first, so I change the route.",
      })] }
    }
    assert(user.includes("Rip the ledger page out."), "反应回合应看得到对方的公开动作")
    assert(!user.includes("secret intent alpha"), "反应回合不能看到对方的私有意图")
    return { deltas: [JSON.stringify({ stance: "The clerk only took a page.", reaction: "hold" })] }
  }
  scriptedReplies.push(reactionScript)
  scriptedReplies.push(reactionScript)
  scriptedReplies.push(async (messages) => {
    const user = readUser(messages)
    assert(user.includes("反应：调整做法"), "聚合裁决必须看到反应回合的真实转向")
    assert(user.includes("反应：按原计划"), "聚合裁决必须看到坚持原计划的一方")
    return { deltas: [JSON.stringify(emergencePayload)] }
  })
  const cautiousResult = await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({
    novelId, catalyst: "let them meet at the pier", mode: "cautious", agentIds: [taxClerk.id, cogChar.id],
  }))
  assert.equal(cautiousResult.status, 200, cautiousResult.body)
  const cautiousEvents = cautiousResult.body.split(/\r?\n/).filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6)))
  assert(cautiousEvents.some(event => event.type === "stage" && event.label.startsWith("反应回合：")), `谨慎档必须发反应回合的 stage 事件：${JSON.stringify(cautiousEvents.slice(0, 8))}`)
  const cautiousAction = cautiousEvents.find(event => event.type === "action" && event.action.type === "save-emergence")
  const cautiousRun = cautiousAction.action.payload.run
  assert.equal(cautiousRun.mode, "cautious")
  assert.equal(cautiousRun.proposals.length, 2)
  const clerkProposal = cautiousRun.proposals.find(proposal => proposal.character === "Tax clerk")
  const keeperProposal = cautiousRun.proposals.find(proposal => proposal.character === "Mistborn Keeper")
  assert.equal(clerkProposal.reaction, "adjust")
  assert.equal(clerkProposal.action, "Follow the clerk to the pier.", "调整后必须采用新动作")
  assert.equal(keeperProposal.reaction, "hold")
  assert.equal(keeperProposal.action, "Block the ferry at dawn.", "hold 必须沿用原动作")

  /* ---------- 上场角色：作者只让一个角色推演 ---------- */
  scriptedReplies.push(async (messages) => {
    const user = readUser(messages)
    assert(user.includes("【你的角色】"))
    return { deltas: [JSON.stringify({ intent: "Keep the ledger hidden.", action: "Hide it under the ferry bench." })] }
  })
  scriptedReplies.push(async () => ({ deltas: [JSON.stringify(emergencePayload)] }))
  const soloResult = await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({
    novelId, catalyst: "only the clerk moves", mode: "balanced", agentIds: [taxClerk.id],
  }))
  assert.equal(soloResult.status, 200, soloResult.body)
  const soloAction = soloResult.body.split(/\r?\n/).filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6))).find(event => event.type === "action" && event.action.type === "save-emergence")
  assert.equal(soloAction.action.payload.run.proposals.length, 1, "指定上场角色时只该有一个提议")
  assert.equal(soloAction.action.payload.run.proposals[0].character, "Tax clerk")
  assert.equal((await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({
    novelId, catalyst: "", mode: "balanced", agentIds: ["missing-character"],
  }))).status, 400, "不存在的上场角色必须被拒绝")

  /* ---------- 原子采纳：起点落库 + 单事务裁决 + 因果链接回 ---------- */
  // 带 fromEventId 跑一轮推演（起点是前面登记的 canonEvent）。
  scriptedReplies.push(async () => ({ deltas: [JSON.stringify(emergencePayload)] }))
  const rerunResult = await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({
    novelId, catalyst: "branch from canon", mode: "autonomous", fromEventId: canonEvent.id,
  }))
  assert.equal(rerunResult.status, 200, rerunResult.body)
  const rerunAction = rerunResult.body.split(/\r?\n/).filter(line => line.startsWith("data: "))
    .map(line => JSON.parse(line.slice(6))).find(event => event.type === "action" && event.action.type === "save-emergence")
  const rerunRun = rerunAction.action.payload.run
  assert.equal(rerunRun.fromEventId, canonEvent.id, "推演必须把起点事件落库，供采纳时写 parentEventId")
  const rerunCandidate = rerunRun.candidates[0]
  // 原子采纳：一个请求完成 标 decision + 建事件 + 回写。
  const adoptResult = await api("POST", `/emergence/${rerunRun.id}/adopt`, {
    candidateId: rerunCandidate.id, expectedUpdatedAt: rerunRun.updatedAt,
  })
  assert.equal(adoptResult.status, 200, adoptResult.body)
  const adoptedRun = (await api("GET", `/emergence?novelId=${novelId}`)).data.runs.find(r => r.id === rerunRun.id)
  assert.equal(adoptedRun.candidates.find(c => c.id === rerunCandidate.id).decision, "adopted", "采纳必须标 decision")
  assert.equal(adoptResult.data.event.parentEventId, canonEvent.id, "采纳产出的事件必须接回起点，因果链不断")
  if (rerunCandidate.effects?.length) {
    assert(adoptResult.data.applied.length > 0, "采纳必须完成回写，不能只建事件不改角色卡")
  }
  // 重复采纳必须被拒，不能生成第二条正典事件。
  assert.equal((await api("POST", `/emergence/${rerunRun.id}/adopt`, {
    candidateId: rerunCandidate.id, expectedUpdatedAt: adoptedRun.updatedAt,
  })).status, 409, "重复采纳必须被拒")
  const eventsAfterAdopt = (await api("GET", `/emergence/events?novelId=${novelId}`)).data.items
  assert.equal(eventsAfterAdopt.filter(e => e.parentEventId === canonEvent.id && e.title === rerunCandidate.title).length, 1,
    "一个候选只能产出一条正典事件")
  // 陈旧 expectedUpdatedAt 必须撞 409（乐观锁包在事务内）。
  assert.equal((await api("POST", `/emergence/${rerunRun.id}/adopt`, {
    candidateId: rerunRun.candidates[1].id, expectedUpdatedAt: rerunRun.updatedAt,
  })).status, 409, "并发/陈旧快照下不能再采纳第二个候选")

  // 失败推演也必须记账：模型返回合法 JSON 但没有候选 → empty 提前 return。
  // 以前这条 return 早于 addAiLog，已烧掉的 token 在账单里凭空消失。
  const failLogBefore = await api("GET", "/stats")
  scriptedReplies.push(async () => ({ deltas: [JSON.stringify({ candidates: [] })] }))
  const emptyRunResult = await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({
    novelId, catalyst: "produce nothing", mode: "autonomous",
  }))
  assert.equal(emptyRunResult.status, 200, emptyRunResult.body)
  assert.match(emptyRunResult.body, /"code":"empty"/, "没有候选应返回 empty 错误")
  assert.equal((await api("GET", "/stats")).data.aiCalls, failLogBefore.data.aiCalls + 1,
    "失败的推演也要写进 ai_logs")
  const failLogDb = new DatabaseSync(dbPath)
  try {
    const failRow = failLogDb.prepare(
      "SELECT status, prompt_tokens FROM ai_logs WHERE feature = 'emergence' ORDER BY created_at DESC LIMIT 1",
    ).get()
    assert.equal(failRow.status, "error", "失败推演的日志状态应是 error")
    assert(failRow.prompt_tokens > 0, `失败推演也要记下 prompt token（实际 ${failRow.prompt_tokens}）`)
  } finally {
    failLogDb.close()
  }

  // 回归（priorProposals 章号窗）：写第 1 章的推演不能带着「绑在第 2 章那轮」的提议上场。
  // 直接在库里塞一条未来 run 的提议做标记，再跑一轮绑在第 1 章的推演，看标记是否漏进角色底牌。
  const windowBook = (await api("POST", "/novels", { title: "章号窗推演书" })).data
  await api("POST", "/axioms", { novelId: windowBook.id, title: "The tide always returns", kind: "axiom" })
  const winCh1 = (await api("POST", "/chapters", { novelId: windowBook.id, title: "Ch1" })).data
  const winCh2 = (await api("POST", "/chapters", { novelId: windowBook.id, title: "Ch2" })).data
  await api("POST", "/characters", { novelId: windowBook.id, name: "Early Actor", aiVisible: true,
    cognition: [{ id: "c1", topic: "early", content: "the early fact", certainty: "known" }] })
  const windowDb = new DatabaseSync(dbPath)
  try {
    windowDb.prepare(
      "INSERT INTO emergence_runs (id,novel_id,chapter_id,catalyst,candidates,proposals,mode,status,provider,model,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run("run-future", windowBook.id, winCh2.id, "", "[]",
      // 必须是「同一个角色」的提议才会进它的底牌；这样才验得到章号窗过滤。
      JSON.stringify([{ character: "Early Actor", intent: "MARKER_FUTURE_INTENT", action: "MARKER_FUTURE_ACTION", cost: "", blindSpot: "" }]),
      "balanced", "open", "demo", "demo", "2099-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z")
  } finally {
    windowDb.close()
  }
  let markerLeaked = false
  let proposalWasCalled = false
  scriptedReplies.push(async (messages) => {
    const user = readUser(messages)
    proposalWasCalled = true
    if (user.includes("MARKER_FUTURE_ACTION")) markerLeaked = true
    return { deltas: [JSON.stringify({ intent: "now", action: "act now" })] }
  })
  scriptedReplies.push(async () => ({ deltas: [JSON.stringify(emergencePayload)] }))
  const windowResult = await call("POST", "/xxzztai/api/ai/emergence", JSON.stringify({
    novelId: windowBook.id, chapterId: winCh1.id, catalyst: "early chapter", mode: "balanced",
  }))
  assert.equal(windowResult.status, 200, windowResult.body)
  assert(proposalWasCalled, "章号窗用例必须真的发出过角色提议调用")
  assert(!markerLeaked, "写第 1 章时不能带着第 2 章那轮的提议上场")
  assert.equal((await api("DELETE", `/novels/${windowBook.id}`)).status, 200)

  /* ---------- 作品状态按章节完成度自动推导 ---------- */
  // 全书每章定稿后作品状态自动变为「已完结」，某章改回未定稿则退回「连载中」。
  const statusBook = (await api("POST", "/novels", { title: "完结状态推演书" })).data
  const statusCh1 = (await api("POST", "/chapters", { novelId: statusBook.id, title: "第一章", content: "<p>开场。</p>" })).data
  const statusCh2 = (await api("POST", "/chapters", { novelId: statusBook.id, title: "第二章", content: "<p>收尾。</p>" })).data
  // 新建书默认草稿；推导只在「全书每章定稿」时把它提升为已完结，不强制改其他状态。
  assert.equal((await api("GET", `/novels/${statusBook.id}`)).data.status, "draft",
    "新书未定稿时保持草稿")
  await api("PATCH", `/chapters/${statusCh1.id}`, { status: "done" })
  assert.equal((await api("GET", `/novels/${statusBook.id}`)).data.status, "draft",
    "还有章未定稿时不能显示已完结")
  await api("PATCH", `/chapters/${statusCh2.id}`, { status: "done" })
  assert.equal((await api("GET", `/novels/${statusBook.id}`)).data.status, "completed",
    "全书每章定稿后应自动变为已完结")
  assert.equal((await api("PATCH", `/chapters/${statusCh2.id}`, { status: "draft" })).status, 200)
  assert.equal((await api("GET", `/novels/${statusBook.id}`)).data.status, "serializing",
    "章节改回未定稿后应从已完结退回连载中")
  // 书架列表同样要反映推导后的状态。
  assert.equal((await api("GET", "/novels")).data.items.find(n => n.id === statusBook.id).status, "serializing")
  // 作者显式「归档」是终态，不随完成度变化。
  await api("PATCH", `/chapters/${statusCh2.id}`, { status: "done" })
  await api("PATCH", `/novels/${statusBook.id}`, { status: "archived" })
  assert.equal((await api("GET", `/novels/${statusBook.id}`)).data.status, "archived",
    "归档是作者显式终态，不被完成度覆盖")
  assert.equal((await api("DELETE", `/novels/${statusBook.id}`)).status, 200)

  /* ---------- 事件回写：状态 / 目标 / 认知 / 记忆 / 关系债写进角色卡 ---------- */
  const { data: effectEvent } = await api("POST", "/emergence/events", {
    novelId,
    source: "manual",
    title: "The ledger burns",
    description: "The keeper burns a page rather than hand it over.",
    actors: ["Mistborn Keeper"],
    effects: [
      {
        character: "Mistborn Keeper",
        state: "Hiding in the ferry shed",
        goal: "Get the ledger to the mainland before dawn",
        cognition: { topic: "The burned page", content: "The tax office will come for the ashes.", certainty: "suspected" },
        emotion: { content: "Cornered but steady", weight: 2 },
        memory: { content: "She burned the page herself.", kind: "fact", weight: 4, status: "reinterpreted", note: "The clerk saw the ashes" },
        debt: { target: "Tax clerk", kind: "secret", content: "The clerk now knows she burned the page.", weight: 5, status: "open" },
      },
      { character: "Nobody At All", state: "Ghost state" },
    ],
  })
  assert.equal(effectEvent.effects.length, 2)
  assert.equal(effectEvent.effects[0].goal, "Get the ledger to the mainland before dawn")
  assert.equal(effectEvent.effects[0].debt.kind, "secret")
  assert.equal(effectEvent.effectsAppliedAt, null)
  const applied = await api("POST", `/emergence/events/${effectEvent.id}/apply`)
  assert.equal(applied.status, 200, applied.body)
  assert.deepEqual(applied.data.applied.map(item => item.name), ["Mistborn Keeper"])
  assert.deepEqual(applied.data.skipped, ["Nobody At All"], "找不到的角色应跳过而不是报错")
  assert.equal(applied.data.digested, 1, "同层旧记忆应被降权消化，而不是只追加")
  const keeper = (await api("GET", `/characters/${cogChar.id}`)).data
  assert.equal(keeper.currentState, "Hiding in the ferry shed")
  assert.equal(keeper.goals, "Get the ledger to the mainland before dawn", "当前目标必须能被事件改写")
  assert.equal(keeper.emotion, "Cornered but steady", "事件必须能写入临时情绪")
  assert.equal(keeper.emotionWeight, 2, "当前事件新写入的情绪不该当场衰减")
  assert(keeper.cognition.some(item => item.topic === "The burned page" && item.certainty === "suspected"), "认知应按 topic 写入")
  assert(keeper.memories.some(item => item.content === "She burned the page herself." && item.status === "reinterpreted"), "记忆应追加并保留状态")
  assert.equal(keeper.memories.find(item => item.id === "mem-1").weight, 4, "同层旧记忆必须降 1 权重")
  assert.equal(keeper.memories.find(item => item.id === "mem-1").status, "reinterpreted", "同层旧记忆应被标记为重新解释")
  const keeperDebt = keeper.debts.find(item => item.target === "Tax clerk" && item.kind === "secret")
  assert(keeperDebt, "关系债必须写到对象与类别对应的那一笔")
  assert.equal(keeperDebt.weight, 5)
  assert.equal(keeperDebt.status, "open")
  const reapply = await api("POST", `/emergence/events/${effectEvent.id}/apply`)
  assert.deepEqual(reapply.data.applied, [], "已回写的事件必须幂等，不重复改角色卡")
  assert.equal(reapply.data.digested, 0, "幂等回写不能再降权记忆")
  assert(reapply.data.event.effectsAppliedAt, "回写时间应落库")
  // 改过回写清单必须重置戳，否则「回写到角色」按钮永久消失、修正永远落不上。
  const editedEffects = effectEvent.effects.map(e => ({ ...e, state: "Corrected state after review" }))
  const patchedEffects = await api("PATCH", `/emergence/events/${effectEvent.id}`, {
    effects: editedEffects, expectedUpdatedAt: reapply.data.event.updatedAt,
  })
  assert.equal(patchedEffects.status, 200, patchedEffects.body)
  assert.equal(patchedEffects.data.effectsAppliedAt, null, "改回写清单必须重置已回写戳")
  const reapplyEdited = await api("POST", `/emergence/events/${effectEvent.id}/apply`)
  assert(reapplyEdited.data.applied.length > 0, "重置后必须能真正重新回写")
  assert.equal((await api("GET", `/characters/${cogChar.id}`)).data.currentState, "Corrected state after review",
    "修正后的回写清单必须落到角色卡")
  const decayEvent = await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "A quieter hour", description: "Nothing changes for the keeper.",
    effects: [{ character: "Mistborn Keeper", state: "Still hiding" }],
  })
  assert.equal((await api("POST", `/emergence/events/${decayEvent.data.id}/apply`)).status, 200)
  const decayedKeeper = (await api("GET", `/characters/${cogChar.id}`)).data
  assert.equal(decayedKeeper.emotionWeight, 1, "每发生一个正典事件，临时情绪降 1 格")
  assert.equal((await api("DELETE", `/emergence/events/${decayEvent.data.id}`)).status, 200)

  // 回归：同一角色出现两条 effects 时，后一条不能把前一条刚写的认知/记忆/债覆盖掉。
  // 以前每条都基于循环开始时的角色快照算 patch，第二条会用旧数组覆盖第一条。
  const multiEvent = await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Two write-backs at once",
    description: "One event changes the keeper twice over.",
    effects: [
      { character: "Mistborn Keeper", cognition: { topic: "First topic", content: "Learned first.", certainty: "known" } },
      { character: "Mistborn Keeper", cognition: { topic: "Second topic", content: "Learned second.", certainty: "suspected" } },
    ],
  })
  assert.equal(multiEvent.status, 201, multiEvent.body)
  assert.equal((await api("POST", `/emergence/events/${multiEvent.data.id}/apply`)).status, 200)
  const multiKeeper = (await api("GET", `/characters/${cogChar.id}`)).data
  assert(multiKeeper.cognition.some(item => item.topic === "First topic"), "第一条 effect 的认知不能被第二条覆盖")
  assert(multiKeeper.cognition.some(item => item.topic === "Second topic"), "第二条 effect 的认知也要落上")
  assert.equal((await api("DELETE", `/emergence/events/${multiEvent.data.id}`)).status, 200)
  assert.equal((await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Bad effects", description: "Invalid write-back.", effects: [{ character: "Mistborn Keeper" }],
  })).status, 400, "回写清单至少要有一项状态/目标/认知/记忆/关系债")
  assert.equal((await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Bad debt effect", description: "Invalid debt.", effects: [{ character: "Mistborn Keeper", debt: { target: "Tax clerk", kind: "gift", content: "x", weight: 3 } }],
  })).status, 400, "回写清单里的关系债类别必须合法")
  assert.equal((await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Bad emotion effect", description: "Invalid emotion.", effects: [{ character: "Mistborn Keeper", emotion: { content: "Furious", weight: 9 } }],
  })).status, 400, "回写清单里的临时情绪权重必须合法")
  assert.equal((await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Bad memory status", description: "Invalid memory status.", effects: [{ character: "Mistborn Keeper", memory: { content: "x", kind: "fact", weight: 3, status: "forgotten" } }],
  })).status, 400, "回写清单里的记忆状态必须合法")
  assert.equal((await api("DELETE", `/emergence/events/${effectEvent.id}`)).status, 200)
  assert.equal((await api("DELETE", `/emergence/anchors/${anchor.id}`)).status, 200)
  assert.equal((await api("DELETE", `/axioms/${axiomA.id}`)).status, 200)

  /* ---------- 智能体接入涌现系统：公理 read / write / delete ---------- */
  const agentAxiomRun = await agentRun("Register a world axiom about the ferry bell", [
    tool("write", { items: [{ kind: "axiom", fields: { kind: "gravity", precision: "core", title: "The ferry bell answers tides", content: "Whenever the tide turns, the ferry bell rings once by itself." } }] }),
    reply,
  ])
  assert.equal(agentAxiomRun.changes[0].kind, "axiom")
  assert.equal(agentAxiomRun.changes[0].after.title, "The ferry bell answers tides")
  const appliedAxiom = await apply(agentAxiomRun, agentAxiomRun.changes)
  assert.equal(appliedAxiom.status, 200)
  const agentAxiomId = appliedAxiom.data.changes[0].appliedId
  assert(agentAxiomId, "公理候选应用后必须有 appliedId")
  assert.equal((await api("GET", `/axioms/${agentAxiomId}`)).data.title, "The ferry bell answers tides")
  const agentAxiomSearch = await agentRun("Which axioms mention the ferry?", [
    tool("search", { kind: "axiom", query: "ferry" }),
    reply,
  ])
  assert.equal(agentAxiomSearch.changes.length, 0)
  const agentAxiomEdit = await agentRun("Make the ferry bell an edge axiom instead", [
    tool("read", { kind: "axiom", id: agentAxiomId }),
    tool("write", { items: [{ kind: "axiom", id: agentAxiomId, fields: { precision: "edge" } }] }),
    reply,
  ])
  assert.deepEqual(agentAxiomEdit.changes[0].after, { precision: "edge" })
  assert.equal((await apply(agentAxiomEdit, agentAxiomEdit.changes)).status, 200)
  assert.equal((await api("GET", `/axioms/${agentAxiomId}`)).data.precision, "edge")
  const agentAxiomDelete = await agentRun("Delete the ferry bell axiom", [
    tool("read", { kind: "axiom", id: agentAxiomId }),
    tool("delete", { kind: "axiom", id: agentAxiomId }),
    reply,
  ])
  assert.equal(agentAxiomDelete.changes[0].op, "delete")
  assert.equal(agentAxiomDelete.changes[0].kind, "axiom")
  assert.equal((await apply(agentAxiomDelete, agentAxiomDelete.changes)).status, 200)
  assert.equal((await api("GET", `/axioms/${agentAxiomId}`)).status, 404)

  const manuscript = `<p>${'She said "wait". '.repeat(290)}The bridge closed.</p>`
  const longChapter = (await api("POST", "/chapters", { novelId, title: "Long chapter", content: manuscript })).data
  const readChapter = (offset) => tool("read", { kind: "chapter", id: longChapter.id, offset })
  function chapterReceipt(messages) {
    const receipt = messages.findLast(message => message.role === "tool").content[0].text
    assert(receipt.length <= 4000)
    return JSON.parse(receipt)
  }
  let firstPage
  const blueprintRun = await agentRun("根据正文改章纲", [
    { ...tool("read", { kind: "blueprint", id: longChapter.id }), thoughts: ["Read the ", "saved blueprint."], reply: "I will check the saved blueprint." },
    { ...readChapter(0), thoughts: ["Read the manuscript next."] },
    (messages) => {
      firstPage = chapterReceipt(messages)
      assert(firstPage.nextOffset > 0)
      assert.equal(firstPage.contentTotal, manuscript.length)
      return tool("write", { items: [{ kind: "blueprint", id: longChapter.id, sourceChapterId: longChapter.id, fields: { goal: "Premature" } }] })
    },
    (messages) => {
      assert.match(messages.findLast(message => message.role === "tool").content[0].text, /读完当前章正文/)
      return readChapter(firstPage.nextOffset)
    },
    (messages) => {
      const secondPage = chapterReceipt(messages)
      assert.equal(secondPage.contentOffset, firstPage.nextOffset)
      assert.equal(secondPage.nextOffset, null)
      assert.equal(firstPage.content + secondPage.content, manuscript)
      return tool("write", { items: [{ kind: "blueprint", id: longChapter.id, sourceChapterId: longChapter.id, fields: { goal: "The bridge closes.", suspense: "high", twist: "low" } }] })
    },
    reply,
  ], { chapterId: longChapter.id, context: { includeChapterBlueprint: true } }, events => {
    const thoughts = events.filter(event => event.type === "agent-thinking")
    assert.deepEqual(thoughts.slice(0, 7).map(event => [event.phase, event.thought.stepIndex, event.thought.text]), [
      ["start", 0, ""], ["delta", 0, "Read the "], ["delta", 0, "saved blueprint."], ["end", 0, "Read the saved blueprint."],
      ["start", 1, ""], ["delta", 1, "Read the manuscript next."], ["end", 1, "Read the manuscript next."],
    ])
  })
  assert.equal(blueprintRun.changes.length, 1)
  assert.equal(blueprintRun.changes[0].kind, "blueprint")
  assert.equal(blueprintRun.changes[0].targetId, longChapter.id)
  assert.deepEqual(blueprintRun.changes[0].after, { goal: "The bridge closes.", suspense: "high", twist: "low" })
  assert.equal(blueprintRun.progress[0].text, "I will check the saved blueprint.")
  assert.deepEqual((await api("GET", `/ai/agent/${blueprintRun.id}?novelId=${novelId}`)).data.thoughts.map(thought => thought.text), [
    "Read the saved blueprint.", "Read the manuscript next.",
  ])
  const chapterBlueprints = async () => (await api("GET", `/blueprints?novelId=${novelId}`)).data
  assert((await chapterBlueprints()).pendingChapterIds.includes(longChapter.id))
  assert.equal((await api("GET", `/chapters/${longChapter.id}/blueprint`)).data.goal, "")
  assert.equal((await apply(blueprintRun, blueprintRun.changes)).status, 200)
  const savedBlueprints = await chapterBlueprints()
  assert(!savedBlueprints.pendingChapterIds.includes(longChapter.id))
  const savedBlueprint = savedBlueprints.items.find(item => item.chapterId === longChapter.id)
  assert.deepEqual([savedBlueprint.suspense, savedBlueprint.twist], ["high", "low"])
  assert.equal((await api("GET", `/chapters/${longChapter.id}/blueprint`)).data.goal, "The bridge closes.")
  assert.equal((await api("GET", `/chapters/${longChapter.id}`)).data.content, manuscript)
  const revisedBlueprint = await agentRun("Refine the existing chapter blueprint", [
    tool("read", { kind: "blueprint", id: longChapter.id }),
    tool("write", { items: [{ kind: "blueprint", id: longChapter.id, fields: { goal: "Leave before the bridge closes.", suspense: "low", twist: "high" } }] }),
    reply,
  ], { chapterId: longChapter.id, context: { includeChapterBlueprint: true } })
  assert.equal(revisedBlueprint.changes[0].before.goal, "The bridge closes.")
  assert.equal((await api("GET", `/chapters/${longChapter.id}/blueprint`)).data.goal, "The bridge closes.")
  assert.equal((await apply(revisedBlueprint, revisedBlueprint.changes)).status, 200)
  assert.equal((await api("GET", `/chapters/${longChapter.id}/blueprint`)).data.goal, "Leave before the bridge closes.")
  assert.equal((await api("POST", `/ai/agent/${revisedBlueprint.id}/apply`, { novelId, op: "undo" })).status, 200)
  const restoredBlueprint = (await chapterBlueprints()).items.find(item => item.chapterId === longChapter.id)
  assert.deepEqual([restoredBlueprint.goal, restoredBlueprint.suspense, restoredBlueprint.twist], ["The bridge closes.", "high", "low"])
  const outlineDraft = await agentRun("Set a new goal", [
    tool("read", { kind: "blueprint", id: longChapter.id }),
    tool("write", { items: [{ kind: "blueprint", id: longChapter.id, fields: { goal: "Wait by the bridge." } }] }),
    reply,
  ], { chapterId: longChapter.id })
  assert((await chapterBlueprints()).pendingChapterIds.includes(longChapter.id))
  const alternateOutline = await agentRun("Propose a higher twist level", [
    tool("read", { kind: "blueprint", id: longChapter.id }),
    tool("write", { items: [{ kind: "blueprint", id: longChapter.id, fields: { twist: "high" } }] }),
    reply,
  ], { chapterId: longChapter.id })
  assert.equal((await chapterBlueprints()).pendingChapterIds.filter(id => id === longChapter.id).length, 1)
  assert.equal((await api("PATCH", `/ai/agent/${alternateOutline.id}`, {
    novelId, op: "reject", changeId: alternateOutline.changes[0].id,
  })).status, 200)
  assert((await chapterBlueprints()).pendingChapterIds.includes(longChapter.id))
  const invalidFollowUp = await agentRun("Revise the candidate", [
    tool("write", { items: [{ kind: "blueprint", id: outlineDraft.changes[0].id, fields: { unknownField: "invalid" } }] }),
    reply,
  ], { chapterId: longChapter.id, previousRunId: outlineDraft.id })
  assert.deepEqual(invalidFollowUp.changes, [])
  assert.equal((await api("GET", `/ai/agent/${outlineDraft.id}?novelId=${novelId}`)).data.changes[0].state, "pending")
  // 两个并发裁决不能 last-write-wins：带上旧的 updatedAt 必须 409，且不能误改改动状态。
  const staleAgentLock = await api("PATCH", `/ai/agent/${outlineDraft.id}`, {
    novelId, op: "reject", changeId: outlineDraft.changes[0].id,
    expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
  })
  assert.equal(staleAgentLock.status, 409)
  assert.match(staleAgentLock.data.error, /新修改/)
  assert.equal((await api("GET", `/ai/agent/${outlineDraft.id}?novelId=${novelId}`)).data.changes[0].state, "pending")
  const retiredWhileGenerating = await agentRun("Continue revising the goal", [
    tool("read", { kind: "blueprint", id: outlineDraft.changes[0].id }),
    async () => {
      const rejected = await api("PATCH", `/ai/agent/${outlineDraft.id}`, {
        novelId, op: "reject", changeId: outlineDraft.changes[0].id,
      })
      assert.equal(rejected.status, 200)
      return tool("write", { items: [{ kind: "blueprint", id: outlineDraft.changes[0].id, fields: { goal: "Wait until dawn." } }] })
    }, reply,
  ], { chapterId: longChapter.id, previousRunId: outlineDraft.id })
  assert.deepEqual(retiredWhileGenerating.changes, [])
  assert.match(retiredWhileGenerating.steps[1].issues[0].message, /原候选已有更新/)
  assert.equal((await api("GET", `/ai/agent/${outlineDraft.id}?novelId=${novelId}`)).data.changes[0].state, "rejected")
  assert(!(await chapterBlueprints()).pendingChapterIds.includes(longChapter.id))
  assert.equal((await chapterBlueprints()).items.find(item => item.chapterId === longChapter.id).goal, "The bridge closes.")

  const character = (await api("POST", "/characters", { novelId, name: "Gu", identity: "teacher" })).data
  const snapshotRun = await agentRun("Only edit the speaking style", [
    tool("read", { kind: "character", id: character.id }),
    tool("write", { items: [{ kind: "character", id: character.id, fields: { speechStyle: "Plain" } }] }), reply,
  ], { snapshot: { kind: "character", id: character.id, fields: { identity: "unsaved draft" } } })
  assert.deepEqual(snapshotRun.changes[0].after, { speechStyle: "Plain" })
  assert.equal((await apply(snapshotRun, snapshotRun.changes)).status, 200)
  assert.equal((await api("GET", `/characters/${character.id}`)).data.identity, "teacher")

  async function draft(title) {
    const quote = "Gu wears a black coat."
    return agentRun("Draft a chapter and update the character card from it", [
      tool("edit_prose", { title, mode: "rewrite", instruction: "Continue", organizeNotes: true }),
      `${quote}\nA child asked a question.`,
      (messages) => {
        const [{ id: sourceId }] = JSON.parse(messages.at(-1).content[0].text).sources
        return JSON.stringify({ cards: [{
          kind: "character", fields: { name: "Gu", appearance: "Black coat", personality: "Patient", age: "Forty" },
          evidence: [
            { field: "appearance", sourceId, quote },
            { field: "personality", sourceId, quote },
            { field: "age", sourceId, quote: "A child asked a question." },
          ],
        }] })
      }, reply,
    ], { context: { includeCharacters: true } })
  }
  const discarded = await draft("Discarded chapter")
  const [discardedChapter, discardedNote] = discarded.changes
  assert.deepEqual(discardedNote.after, { appearance: "Black coat" })
  assert.equal((await apply(discarded, [discardedNote])).status, 409)
  assert.equal((await api("PATCH", `/ai/agent/${discarded.id}`, { novelId, op: "reject", changeId: discardedChapter.id })).status, 200)
  assert.equal((await apply(discarded, [discardedNote])).status, 409)
  const partial = await draft("Partially accepted chapter")
  const [partialChapter, partialNote] = partial.changes
  const { build } = await import("esbuild")
  const diffBundle = await build({ entryPoints: [path.join(root, "src/xxzztai/lib/diff/blocks.ts")], bundle: true, platform: "node", format: "esm", write: false })
  const { diffBlocks, applyBlockDiff } = await import(`data:text/javascript;base64,${Buffer.from(diffBundle.outputFiles[0].text).toString("base64")}`)
  const onlyQuestion = diffBlocks("", partialChapter.after.content).items.find((item) => item.afterText === "A child asked a question.").id
  const partialApply = await api("POST", `/ai/agent/${partial.id}/apply`, {
    novelId, selections: [{ id: partialChapter.id, blocks: [onlyQuestion] }, { id: partialNote.id }],
  })
  assert.equal(partialApply.status, 409)
  assert.equal((await api("GET", `/ai/agent/${partial.id}?novelId=${novelId}`)).data.changes[0].state, "pending")
  const existingSource = await agentRun("Revise a chapter and create a location card from the prose", [
    tool("read", { kind: "chapter", id: localChapter.id }),
    tool("edit_prose", { id: localChapter.id, mode: "rewrite", instruction: "Expand the chapter", organizeNotes: true }),
    "She lives in the village.\n" + "Another passage. ".repeat(20),
    (messages) => {
      const [{ id: sourceId }] = JSON.parse(messages.at(-1).content[0].text).sources
      return JSON.stringify({ cards: [{
        kind: "location", fields: { name: "The village", summary: "Where she lives" },
        evidence: [{ field: "summary", sourceId, quote: "She lives in the village." }],
      }] })
    }, reply,
  ], { chapterId: localChapter.id, context: { includeWorld: true } })
  const [pendingProse, independentNote] = existingSource.changes
  assert.equal(pendingProse.state, "pending")
  assert.equal((await apply(existingSource, [independentNote])).status, 200)
  assert.equal((await api("GET", `/chapters/${localChapter.id}`)).data.content, localChapter.content)
  const oldDraft = await draft("Accepted chapter")
  const accepted = await agentRun("Change this sentence in the draft and carry over the character update", [
    tool("read", { kind: "chapter", id: oldDraft.changes[0].id }),
    tool("edit_prose", { id: oldDraft.changes[0].id, mode: "patch", instruction: "Refine it", reviseDependentNotes: true,
      edits: [{ original: "A child asked a question.", replacement: "A child raised a hand." }] }),
    reply,
  ], { previousRunId: oldDraft.id })
  assert.equal(accepted.changes[1].evidence[0].sourceId, accepted.changes[0].id)
  assert.equal((await apply(accepted, [...accepted.changes].reverse())).status, 200)
  assert.equal((await apply(accepted, [...accepted.changes].reverse())).status, 200)
  assert.equal((await api("GET", `/characters/${character.id}`)).data.appearance, "Black coat")
  assert.equal((await api("POST", `/ai/agent/${accepted.id}/apply`, { novelId, op: "undo" })).status, 200)
  assert.equal((await api("GET", `/characters/${character.id}`)).data.appearance, "")
  const { data: disposable } = await api("POST", "/characters", { novelId, name: "Extra" })
  const deletion = await agentRun("Delete the Extra character card", [
    tool("read", { kind: "character", id: disposable.id }),
    tool("delete", { kind: "character", id: disposable.id }),
    reply,
  ], {})
  assert.equal((await api("GET", `/characters/${disposable.id}`)).status, 200)
  assert.equal((await apply(deletion, deletion.changes)).status, 200)
  assert.equal((await api("GET", `/characters/${disposable.id}`)).status, 404)
  assert.equal((await api("POST", `/ai/agent/${deletion.id}/apply`, { novelId, op: "undo" })).status, 200)
  assert.equal((await api("GET", `/characters/${disposable.id}`)).data.name, "Extra")

  const splitVolume = (await api("POST", "/volumes", { novelId, title: "Chapter operations fixture" })).data
  const fixtureChapter = async (title, content) =>
    (await api("POST", "/chapters", { novelId, volumeId: splitVolume.id, title, content })).data
  const readSaved = id => tool("read", { kind: "chapter", id })
  const getChapter = async id => (await api("GET", `/chapters/${id}`)).data
  const orderedChapters = async () => (await api("GET", `/novels/${novelId}/tree`)).data.volumes
    .find(volume => volume.id === splitVolume.id).chapters.map(chapter => chapter.id)
  const undo = run => api("POST", `/ai/agent/${run.id}/apply`, { novelId, op: "undo" })
  const head = "<p>The valley stayed quiet.</p>"
  const tail = "<p><strong>The bell</strong> rang at dawn.</p><blockquote><p>A new road.</p></blockquote>"
  const whole = head + "\n" + tail + "<p></p>"
  const splitSource = await fixtureChapter("Original split source", whole)
  const following = await fixtureChapter("Following chapter", "<p>Another day.</p>")
  const routed = await agentRun("拆章：从钟响那段开始另起一章", [
    (_messages, tools) => {
      assert.deepEqual(tools.map(tool => tool.name), ["search", "read", "split_chapter"])
      return readSaved(splitSource.id)
    },
    tool("edit_prose", {
      id: splitSource.id, mode: "patch", instruction: "Wrong tool",
      edits: [{ original: "The valley stayed quiet.", replacement: "Wrong change." }],
    }),
    (messages, tools) => {
      assert.deepEqual(tools.map(tool => tool.name), ["search", "read", "split_chapter"])
      assert.equal(JSON.parse(messages.findLast(message => message.role === "tool").content[0].text).error.code, "TOOL_NOT_ALLOWED")
      return tool("split_chapter", { reason: "另起一章", id: splitSource.id, anchor: "The bell rang", destination: { kind: "new", title: "Scoped split" } })
    },
    reply,
  ])
  assert.equal(routed.steps.find(step => step.tool === "edit_prose").status, "error")
  assert.equal(routed.incomplete, undefined)
  assert.equal(routed.changes.length, 1)
  assert.equal(routed.changes[0].chapterSplit.title, "Scoped split")
  assert.equal((await getChapter(splitSource.id)).content, whole)

  const splitRun = await agentRun("Split the original chapter at the bell", [
    readSaved(splitSource.id),
    tool("split_chapter", { id: splitSource.id, anchor: "The bell rang", destination: { kind: "new", title: "The bell" } }),
    reply,
  ])
  assert.equal(splitRun.changes.length, 1)
  assert.deepEqual(await orderedChapters(), [splitSource.id, following.id])
  const splitSelection = { id: splitRun.changes[0].id }
  const splitEndpoint = `/ai/agent/${splitRun.id}/apply`
  const applySplit = selections => api("POST", splitEndpoint, { novelId, selections })
  assert.equal((await applySplit([{ ...splitSelection, fields: ["content"] }])).status, 400)
  assert.equal((await applySplit([splitSelection, { id: "missing-change" }])).status, 400)
  assert.equal((await getChapter(splitSource.id)).content, whole)
  assert.deepEqual(await orderedChapters(), [splitSource.id, following.id])
  const committedSplit = await applySplit([splitSelection])
  assert.equal(committedSplit.status, 200)
  const secondHalfId = committedSplit.data.changes[0].chapterSplit.saved.id
  assert.deepEqual(await orderedChapters(), [splitSource.id, secondHalfId, following.id])
  assert.equal((await getChapter(splitSource.id)).content + (await getChapter(secondHalfId)).content, whole)
  assert.equal((await applySplit([splitSelection])).status, 200)
  assert.equal((await undo(splitRun)).status, 200)
  assert.deepEqual(await orderedChapters(), [splitSource.id, following.id])
  assert.equal((await getChapter(splitSource.id)).content, whole)

  const existingTail = await fixtureChapter("Existing second half", "<p>Carryover.</p>" + tail)
  const requestRepair = () => agentRun("Finish the split using the existing second half", [
    readSaved(splitSource.id), readSaved(existingTail.id),
    tool("split_chapter", { id: splitSource.id, anchor: "The bell rang", destination: { kind: "existing", id: existingTail.id } }),
    reply,
  ])
  const staleRepair = await requestRepair()
  assert.equal((await api("POST", `/chapters/${existingTail.id}/move`, { orderIndex: 0 })).status, 200)
  assert.equal((await apply(staleRepair, staleRepair.changes)).status, 409)
  assert.equal((await getChapter(splitSource.id)).content, whole)
  const repair = await requestRepair()
  assert.equal((await apply(repair, repair.changes)).status, 200)
  assert.deepEqual(await orderedChapters(), [splitSource.id, existingTail.id, following.id])
  assert.equal((await getChapter(splitSource.id)).content, head)
  assert.equal((await getChapter(existingTail.id)).content, existingTail.content)
  assert.equal((await undo(repair)).status, 200)
  assert.equal((await getChapter(splitSource.id)).content, whole)
  assert.deepEqual(await orderedChapters(), [existingTail.id, splitSource.id, following.id])

  const move = await agentRun("Move and rename the existing second half", [
    readSaved(existingTail.id), readSaved(following.id),
    tool("move_chapter", { id: existingTail.id, anchorId: following.id, placement: "after", title: "Moving chapter" }),
    reply,
  ])
  assert.equal((await apply(move, move.changes)).status, 200)
  assert.deepEqual(await orderedChapters(), [splitSource.id, following.id, existingTail.id])
  assert.equal((await getChapter(existingTail.id)).title, "Moving chapter")
  assert.equal((await undo(move)).status, 200)
  assert.deepEqual(await orderedChapters(), [existingTail.id, splitSource.id, following.id])
  const otherVolume = (await api("POST", "/volumes", { novelId, title: "Move destination fixture" })).data
  const crossAnchor = (await api("POST", "/chapters", { novelId, volumeId: otherVolume.id, title: "Cross-volume anchor" })).data
  const crossMove = await agentRun("Move chapter: Move the second half to the other volume", [
    (_messages, tools) => {
      assert.deepEqual(tools.map(tool => tool.name), ["search", "read", "move_chapter"])
      return readSaved(existingTail.id)
    }, readSaved(crossAnchor.id),
    tool("move_chapter", { id: existingTail.id, anchorId: crossAnchor.id, placement: "after" }), reply,
  ])
  assert.equal((await apply(crossMove, crossMove.changes)).status, 200)
  assert.deepEqual(await orderedChapters(), [splitSource.id, following.id])
  assert.equal((await getChapter(existingTail.id)).volumeId, otherVolume.id)
  assert.equal((await getChapter(existingTail.id)).orderIndex, 1)
  assert.equal((await undo(crossMove)).status, 200)
  assert.deepEqual(await orderedChapters(), [existingTail.id, splitSource.id, following.id])
  const rename = await agentRun("重命名章节：改名为 Second half renamed", [
    (_messages, tools) => {
      assert.deepEqual(tools.map(tool => tool.name), ["search", "read", "rename_chapter"])
      return readSaved(existingTail.id)
    }, tool("rename_chapter", { id: existingTail.id, title: "Second half renamed" }), reply,
  ])
  assert.equal((await apply(rename, rename.changes)).status, 200)
  assert.equal((await getChapter(existingTail.id)).title, "Second half renamed")
  assert.deepEqual(await orderedChapters(), [existingTail.id, splitSource.id, following.id])
  assert.equal((await undo(rename)).status, 200)
  const removeChapter = id => agentRun("Delete chapter: Delete this saved chapter", [
    (_messages, tools) => {
      assert.deepEqual(tools.map(tool => tool.name), ["search", "read", "delete_chapter"])
      return readSaved(id)
    }, tool("delete_chapter", { id }), reply,
  ])
  const deleteRun = await removeChapter(existingTail.id)
  assert.equal((await apply(deleteRun, deleteRun.changes)).status, 200)
  assert.equal((await api("GET", `/chapters/${existingTail.id}`)).status, 404)
  assert.equal((await undo(deleteRun)).status, 200)
  assert.equal((await getChapter(existingTail.id)).content, existingTail.content)
  assert.deepEqual(await orderedChapters(), [existingTail.id, splitSource.id, following.id])
  const lateBlockedDelete = await removeChapter(existingTail.id)
  assert.equal((await api("PATCH", `/chapters/${existingTail.id}/blueprint`, { goal: "A linked blueprint" })).status, 200)
  const blockedDelete = await removeChapter(existingTail.id)
  assert.deepEqual(blockedDelete.changes[0].chapterDirectory.blockers, ["章纲"])
  assert.equal((await apply(lateBlockedDelete, lateBlockedDelete.changes)).status, 409)
  assert.equal((await apply(blockedDelete, blockedDelete.changes)).status, 409)
  assert.equal((await getChapter(existingTail.id)).content, existingTail.content)
  const backupSplit = await requestRepair()
  const removedForBackup = (await api("POST", "/chapters", {
    novelId, volumeId: otherVolume.id, title: "Deleted chapter in backup", content: "<p>Restore me.</p>",
  })).data
  const historyProtected = await api("POST", `/chapters/${removedForBackup.id}/versions`, {
    expectedUpdatedAt: removedForBackup.updatedAt,
  })
  assert.equal(historyProtected.status, 201)
  const blockedByHistory = await removeChapter(removedForBackup.id)
  assert.deepEqual(blockedByHistory.changes[0].chapterDirectory.blockers, ["章节版本历史"])
  assert.equal((await apply(blockedByHistory, blockedByHistory.changes)).status, 409)
  assert.equal((await api("DELETE", `/chapters/${removedForBackup.id}/versions/${historyProtected.data.id}`)).status, 200)
  const backupDeletion = await removeChapter(removedForBackup.id)
  assert.equal((await apply(backupDeletion, backupDeletion.changes)).status, 200)

  const pairVolume = (await api("POST", "/volumes", { novelId, title: "Paired operations fixture" })).data
  const pairChapter = async (title, content) =>
    (await api("POST", "/chapters", { novelId, volumeId: pairVolume.id, title, content })).data
  const firstPair = await pairChapter("First pair chapter", head + tail)
  const secondPair = await pairChapter("Second pair chapter", "<p>Wind at the window.</p><p>Then a knock.</p>")
  const thirdPair = await pairChapter("Third pair chapter", "<p>Final chapter.</p>")
  const pairOrder = async () => (await api("GET", `/novels/${novelId}/tree`)).data.volumes
    .find(volume => volume.id === pairVolume.id).chapters.map(chapter => chapter.id)
  const mergePair = (secondId = secondPair.id) => agentRun("Merge chapters: Join the first two chapters", [
    (_messages, tools) => {
      assert.deepEqual(tools.map(tool => tool.name), ["search", "read", "merge_chapters"])
      return readSaved(firstPair.id)
    }, readSaved(secondId),
    tool("merge_chapters", { id: firstPair.id, secondId, title: "Combined pair" }), reply,
  ])
  const nonAdjacentMerge = await mergePair(thirdPair.id)
  assert.equal(nonAdjacentMerge.changes.length, 0)
  assert.equal(nonAdjacentMerge.incomplete, 1)
  const merge = await mergePair()
  assert.equal(merge.changes.length, 1)
  assert.deepEqual(await pairOrder(), [firstPair.id, secondPair.id, thirdPair.id])
  assert.equal((await apply(merge, merge.changes)).status, 200)
  assert.deepEqual(await pairOrder(), [firstPair.id, thirdPair.id])
  assert.equal((await getChapter(firstPair.id)).content, firstPair.content + secondPair.content)
  assert.equal((await getChapter(firstPair.id)).title, "Combined pair")
  assert.equal((await undo(merge)).status, 200)
  assert.deepEqual(await pairOrder(), [firstPair.id, secondPair.id, thirdPair.id])
  assert.equal((await getChapter(firstPair.id)).content, firstPair.content)
  assert.equal((await getChapter(secondPair.id)).content, secondPair.content)

  const earlyMerge = await mergePair()
  await api("PATCH", `/chapters/${secondPair.id}/blueprint`, { goal: "Linked data must survive." })
  assert.equal((await apply(earlyMerge, earlyMerge.changes)).status, 409)
  assert.deepEqual((await mergePair()).changes[0].chapterPair.blockers, ["章纲"])
  assert.deepEqual(await pairOrder(), [firstPair.id, secondPair.id, thirdPair.id])

  const movePair = () => agentRun("跨章移动段落：把第一章最后两段放到敲门前", [
    (_messages, tools) => {
      assert.deepEqual(tools.map(tool => tool.name), ["search", "read", "move_chapter_blocks"])
      return readSaved(firstPair.id)
    }, readSaved(secondPair.id),
    tool("move_chapter_blocks", { id: firstPair.id, secondId: secondPair.id, range: { edge: "end", count: 2 },
      insert: { anchor: "Then a knock.", placement: "before" } }), reply,
  ])
  const transfer = await movePair()
  assert.equal((await api("POST", `/ai/agent/${transfer.id}/apply`, {
    novelId, selections: [{ id: transfer.changes[0].id }, { id: "missing-change" }],
  })).status, 400)
  assert.equal((await getChapter(firstPair.id)).content, firstPair.content)
  assert.equal((await getChapter(secondPair.id)).content, secondPair.content)
  assert.equal((await apply(transfer, transfer.changes)).status, 200)
  assert.equal((await getChapter(firstPair.id)).content, head)
  assert.equal((await getChapter(secondPair.id)).content, "<p>Wind at the window.</p>" + tail + "<p>Then a knock.</p>")
  assert.deepEqual(await pairOrder(), [firstPair.id, secondPair.id, thirdPair.id])
  assert.equal((await undo(transfer)).status, 200)
  assert.equal((await getChapter(firstPair.id)).content, firstPair.content)
  assert.equal((await getChapter(secondPair.id)).content, secondPair.content)
  const staleTransfer = await movePair()
  await api("PATCH", `/chapters/${secondPair.id}`, { content: secondPair.content + "<p>Author addition.</p>" })
  assert.equal((await apply(staleTransfer, staleTransfer.changes)).status, 409)
  assert.equal((await getChapter(firstPair.id)).content, firstPair.content)
  const consumedPair = await pairChapter("Second chapter of backup merge", "<p>Restore this chapter after import.</p>")
  const pairBackupMerge = await agentRun("Merge chapters: Join the backup pair", [
    readSaved(thirdPair.id), readSaved(consumedPair.id),
    tool("merge_chapters", { id: thirdPair.id, secondId: consumedPair.id, title: "Backup merge" }), reply,
  ])
  assert.equal((await apply(pairBackupMerge, pairBackupMerge.changes)).status, 200)

  const batchVolume = (await api("POST", "/volumes", { novelId, title: "Batch repair fixture" })).data
  const land = "<p>They crossed the hills.</p>"
  const landTail = "<p><em>Riverside.</em></p><p>Marsh berries.</p>"
  const secondTail = "<p>The bridge opened.</p><p>A new road waited.</p>"
  const batchFixtures = [
    ["Chapter 1 · Leaving", land + "\n" + landTail + "<p></p>"],
    ["Chapter 2 · River", "<p>From the road.</p>" + landTail],
    ["Chapter 2 · Bridge", head + secondTail],
    ["Chapter 3 · Departure", "<p>The group left.</p>"],
    ["Chapter 3 · Crossing", "<p>It had been a quiet day.</p>" + secondTail],
  ]
  const batchChapters = []
  for (const [title, content] of batchFixtures) {
    batchChapters.push((await api("POST", "/chapters", { novelId, volumeId: batchVolume.id, title, content })).data)
  }
  const [landSource, landCopy, bridgeSource, departure, bridgeCopy] = batchChapters
  const batchArgs = {
    changes: [
      { id: landSource.id, duplicateTailIn: landCopy.id },
      { id: bridgeSource.id, duplicateTailIn: bridgeCopy.id, title: "Chapter 3 · Bridge" },
      { id: bridgeCopy.id, title: "Chapter 4 · Crossing" },
      { id: departure.id, title: "Chapter 5 · Departure", summary: "The group departs." },
    ],
    moves: [{ id: bridgeCopy.id, anchorId: departure.id, placement: "before" }],
  }
  const batchText = "批量整理章节：完成两处拆章并整理顺序和章名"
  const runBatch = (args, retryReason = false) => agentRun(batchText, [
    (_messages, tools) => {
      assert.deepEqual(tools.map(tool => tool.name), ["search", "read", "organize_chapters"])
      return readSaved(landSource.id)
    },
    ...batchChapters.slice(1).map(chapter => readSaved(chapter.id)),
    ...(retryReason ? [
      tool("organize_chapters", { ...args, reason: "Earlier discussion" }),
      messages => {
        const receipt = JSON.parse(messages.findLast(message => message.role === "tool").content[0].text)
        assert.equal(receipt.reasonExample, batchText)
        return tool("organize_chapters", args)
      },
    ] : [tool("organize_chapters", args)]),
    reply,
  ])
  const batchState = async () => (await api("GET", `/novels/${novelId}/tree`)).data.volumes
    .find(volume => volume.id === batchVolume.id).chapters.map(({ id, title, content, summary }) => ({ id, title, content, summary }))
  const beforeBatch = await batchState()
  const notDuplicated = await runBatch({ changes: [{ id: landSource.id, duplicateTailIn: departure.id }], moves: [] })
  assert.equal(notDuplicated.changes.length, 0)
  const organized = await runBatch(batchArgs, true)
  assert.equal(organized.incomplete, undefined)
  assert.equal(organized.changes.length, 1)
  assert.deepEqual(organized.changes[0].chapterBatch.entries.filter(entry => entry.removedBlocks).map(entry => entry.removedBlocks), [2, 2])
  assert.deepEqual(await batchState(), beforeBatch)

  assert.equal((await apply(organized, organized.changes)).status, 200)
  const afterBatch = await batchState()
  assert.deepEqual(afterBatch.map(chapter => chapter.id), [landSource.id, landCopy.id, bridgeSource.id, bridgeCopy.id, departure.id])
  assert.deepEqual(afterBatch.map(chapter => chapter.title), [landSource.title, landCopy.title, "Chapter 3 · Bridge", "Chapter 4 · Crossing", "Chapter 5 · Departure"])
  assert.deepEqual(afterBatch.map(chapter => chapter.content), [land, landCopy.content, head, bridgeCopy.content, departure.content])
  assert.equal(afterBatch.at(-1).summary, "The group departs.")
  assert.equal((await undo(organized)).status, 200)
  assert.deepEqual(await batchState(), beforeBatch)
  const staleBatch = await runBatch(batchArgs)
  await api("PATCH", `/chapters/${landCopy.id}`, { content: "<p>Changed by the author.</p>" })
  assert.equal((await apply(staleBatch, staleBatch.changes)).status, 409)
  assert.equal((await getChapter(landSource.id)).content, landSource.content)
  assert.equal((await getChapter(departure.id)).title, departure.title)

  await api("PATCH", `/chapters/${landCopy.id}`, { content: landCopy.content })
  const appendedTransition = "The sun was already high."
  const extended = await agentRun("批量整理章节：两处截尾，补过渡，再填写摘要", [
    tool("organize_chapters", {
      changes: [{ id: landSource.id, duplicateTailIn: landCopy.id }, { id: departure.id, title: "Chapter 5 · Departure" }],
      moves: [{ id: bridgeCopy.id, anchorId: departure.id, placement: "before" }],
    }),
    tool("organize_chapters", { changes: [
      { id: bridgeSource.id, duplicateTailIn: bridgeCopy.id },
      { id: landSource.id, transition: { edge: "end", text: appendedTransition } },
    ] }),
    readSaved(landSource.id),
    messages => {
      const receipts = messages.filter(message => message.role === "tool").map(message => JSON.parse(message.content[0].text))
      assert.equal(receipts[0].changeId, receipts[1].changeId)
      assert.equal(receipts.at(-1).content, land + "<p>" + appendedTransition + "</p>")
      assert.equal(receipts.at(-1).pendingBatch, true)
      return tool("organize_chapters", { changes: [{ id: landSource.id, summary: "They crossed the hills before noon." }] })
    },
    reply,
  ])
  assert.equal(extended.incomplete, undefined)
  assert.equal(extended.changes.length, 1)
  assert.equal((await apply(extended, extended.changes)).status, 200)
  assert.equal((await getChapter(landSource.id)).content, land + "<p>" + appendedTransition + "</p>")
  assert.equal((await getChapter(bridgeSource.id)).content, head)
  assert.equal((await getChapter(landSource.id)).summary, "They crossed the hills before noon.")
  assert.equal((await undo(extended)).status, 200)
  assert.deepEqual(await batchState(), beforeBatch)

  const mixedRecovery = await agentRun("删掉《Leaving》与《River》重复的章尾，把《River》首句的 road 改成 harbor，并填写它的摘要", [
    readSaved(landSource.id),
    readSaved(landCopy.id),
    tool("edit_prose", { id: landSource.id, mode: "patch", instruction: "Delete the duplicated ending",
      edits: [{ original: "Riverside.\nMarsh berries.", replacement: "" }] }),
    messages => {
      const receipt = JSON.parse(messages.findLast(message => message.role === "tool").content[0].text)
      assert.equal(receipt.error.code, "PATCH_NOT_LOCATED")
      assert.deepEqual(receipt.forDuplicatedTail.changes, [{ id: landSource.id, duplicateTailIn: landCopy.id }])
      return tool("edit_prose", { id: landCopy.id, mode: "patch", instruction: "Correct one word",
        edits: [{ original: "From the road.", replacement: "From the harbor." }] })
    },
    readSaved(landCopy.id),
    messages => {
      const receipt = JSON.parse(messages.findLast(message => message.role === "tool").content[0].text)
      assert.match(receipt.content, /From the harbor\./)
      return tool("organize_chapters", { changes: [
        { id: landSource.id, duplicateTailIn: landCopy.id },
        { id: landCopy.id, summary: "The party left from the harbor." },
      ] })
    },
    tool("edit_prose", { id: landCopy.id, mode: "patch", instruction: "Adjust the punctuation in the same draft",
      edits: [{ original: "From the harbor.", replacement: "From the harbor!" }] }),
    reply,
  ])
  assert.equal(mixedRecovery.incomplete, undefined)
  assert.deepEqual(mixedRecovery.changes.map(change => change.state), ["rejected", "pending"])
  assert.equal((await apply(mixedRecovery, mixedRecovery.changes.filter(change => change.state === "pending"))).status, 200)
  assert.equal((await getChapter(landSource.id)).content, land)
  assert.equal((await getChapter(landCopy.id)).content, landCopy.content.replace("From the road.", "From the harbor!"))
  assert.equal((await getChapter(landCopy.id)).summary, "The party left from the harbor.")
  assert.equal((await undo(mixedRecovery)).status, 200)
  assert.deepEqual(await batchState(), beforeBatch)

  const outlineTarget = tool("write", { items: [{ kind: "blueprint", id: landSource.id, sourceChapterId: landSource.id,
    fields: { goal: "Show the party crossing the hills before noon." } }] })
  const outlineAfterTrim = await agentRun("截去重复章尾，并根据修改后的原章填写章纲", [
    tool("organize_chapters", { changes: [{ id: landSource.id, duplicateTailIn: landCopy.id }] }),
    outlineTarget,
    messages => {
      const receipt = JSON.parse(messages.findLast(message => message.role === "tool").content[0].text)
      assert.deepEqual(receipt.items[0].nextRead, { kind: "chapter", id: landSource.id, offset: 0 })
      return tool("read", { kind: "chapter", id: landSource.id, offset: 8 })
    },
    messages => {
      const receipt = JSON.parse(messages.findLast(message => message.role === "tool").content[0].text)
      assert.equal(receipt.nextOffset, 0)
      return tool("read", { kind: "chapter", id: landSource.id, offset: 0, limit: 12 })
    },
    messages => {
      const receipt = JSON.parse(messages.findLast(message => message.role === "tool").content[0].text)
      assert.equal(receipt.contentTotal, land.length)
      assert.equal(receipt.nextOffset, null)
      return outlineTarget
    },
    reply,
  ])
  assert.equal(outlineAfterTrim.incomplete, undefined)
  assert.deepEqual(outlineAfterTrim.changes.map(change => change.kind), ["chapter", "blueprint"])
  assert.equal((await apply(outlineAfterTrim, outlineAfterTrim.changes)).status, 200)
  assert.equal((await getChapter(landSource.id)).content, land)
  assert.equal((await api("GET", `/chapters/${landSource.id}/blueprint`)).data.goal, "Show the party crossing the hills before noon.")
  assert.equal((await undo(outlineAfterTrim)).status, 200)

  const richText = '<ul><li><p>One</p><ul><li><p>Nested</p></li></ul></li></ul><blockquote><p>Quote</p></blockquote><hr>'
  const original = richText + "<p>She  paused.</p><p>End.</p>"
  const revised = richText + "<p>She paused.</p><p>New ending.</p>"
  const diff = diffBlocks(original, revised)
  assert.equal(diff.items.length, 2)
  assert.equal(applyBlockDiff(original, diff, [diff.items[0].id]), richText + "<p>She paused.</p><p>End.</p>")

  // ---- 回归：同一章连续两次正文候选，前一稿的字不能被后一稿悄悄抹掉 ----
  const twiceChapter = (await api("POST", "/chapters", { novelId, title: "Twice", content: "<p>原句。</p>" })).data
  const twiceRun = await agentRun("接着写两段", [
    tool("edit_prose", { id: twiceChapter.id, mode: "append", instruction: "Continue" }),
    "First addition.",
    tool("edit_prose", { id: twiceChapter.id, mode: "append", instruction: "Continue again" }),
    "Second addition.",
    reply,
  ], { chapterId: twiceChapter.id })
  assert.equal(twiceRun.changes.length, 1)
  assert.equal(twiceRun.changes[0].after.content, "<p>原句。</p><p>First addition.</p><p>Second addition.</p>")
  // before 必须是数据库里的那一版：它是「生成后有没有被改过」的判断基准，
  // 用叠加过候选的正文做基准，点「保留」时直接 409。
  assert.equal(twiceRun.changes[0].before.content, "<p>原句。</p>")
  assert.equal((await apply(twiceRun, twiceRun.changes)).status, 200)
  assert.equal((await getChapter(twiceChapter.id)).content, "<p>原句。</p><p>First addition.</p><p>Second addition.</p>")

  // ---- 回归：字数不足时回执给出的「同一候选 ID」重试路径必须可用 ----
  const retryChapter = (await api("POST", "/chapters", { novelId, title: "Retry", content: "<p>开场。</p>" })).data
  const retryRun = await agentRun("写长一点", [
    tool("edit_prose", { id: retryChapter.id, mode: "append", instruction: "Continue", minimumWords: 20 }),
    "Short draft.",
    "Still short.",
    (messages) => {
      const receipt = JSON.parse(messages.findLast(message => message.role === "tool").content[0].text)
      assert.ok(receipt.retry, "字数不足时回执应给出同一候选 ID 的重试入口")
      assert.equal(receipt.retry.mode, "append")
      return tool("edit_prose", {
        id: receipt.retry.id, mode: receipt.retry.mode, instruction: "Continue", minimumWords: receipt.retry.minimumWords,
      })
    },
    "She reached home before the storm.",
    reply,
  ], { chapterId: retryChapter.id })
  assert.equal(retryRun.incomplete, undefined)
  assert.equal(retryRun.changes[0].after.content, "<p>开场。</p><p>She reached home before the storm.</p>")
  assert.equal(retryRun.changes[0].before.content, "<p>开场。</p>")
  assert.equal((await apply(retryRun, retryRun.changes)).status, 200)
  assert.equal((await getChapter(retryChapter.id)).content, "<p>开场。</p><p>She reached home before the storm.</p>")

  // ---- 回归：删作品要连带清掉 ai_logs，否则统计里的调用数只增不减 ----
  const statsBefore = await api("GET", "/stats")
  assert.equal(statsBefore.status, 200, `统计接口应可用：${statsBefore.body}`)
  const callsBefore = statsBefore.data.aiCalls
  assert.ok(callsBefore > 0, `前面的 AI 调用应留下 ai_logs 记录：${statsBefore.body}`)
  const throwaway = (await api("POST", "/novels", { title: "临时统计书" })).data
  await api("POST", "/chapters", { novelId: throwaway.id, title: "临时章", content: "<p>开场。</p>" })
  await agentRun("记一次调用", [{ deltas: ["记一笔"] }], { novelId: throwaway.id })
  const withLog = (await api("GET", "/stats")).data.aiCalls
  assert.equal(withLog, callsBefore + 1, "AI 调用应记进 ai_logs")
  assert.equal((await api("DELETE", `/novels/${throwaway.id}`)).status, 200)
  const afterDelete = (await api("GET", "/stats")).data.aiCalls
  assert.equal(afterDelete, callsBefore, "删作品要连带清掉它的 ai_logs")

  // ---- 回归：失败的任务也要把已经烧掉的用量记进 ai_logs ----
  // 以前 task/chat 的错误分支不传 promptTokens，失败调用会记成 0 token，
  // 费用面板于是把「失败的调用」算成免费。
  const acctBook = (await api("POST", "/novels", { title: "失败记账书" })).data
  const acctChapter = (await api("POST", "/chapters", { novelId: acctBook.id, title: "记账章", content: "<p>灯下有人。</p>" })).data
  const failStatsBefore = (await api("GET", "/stats")).data.aiCalls
  scriptedReplies.push(async () => { throw new Error("provider exploded") })
  const failedTask = await call("POST", "/xxzztai/api/ai/task", JSON.stringify({
    novelId: acctBook.id, chapterId: acctChapter.id, feature: "continue", message: "继续", locale: "zh",
  }))
  assert.equal(failedTask.status, 200, "流式任务失败也应是 200 + error 事件")
  assert.match(failedTask.body, /"type":"error"/)
  assert.equal((await api("GET", "/stats")).data.aiCalls, failStatsBefore + 1, "失败的调用也要进 ai_logs")
  const failLog = new DatabaseSync(dbPath)
  try {
    const row = failLog.prepare(
      "SELECT status, prompt_tokens, completion_tokens FROM ai_logs WHERE novel_id = ? ORDER BY created_at DESC LIMIT 1",
    ).get(acctBook.id)
    assert.equal(row.status, "error")
    assert.ok(row.prompt_tokens > 0, `失败调用要记下 prompt token（实际 ${row.prompt_tokens}）`)
  } finally {
    failLog.close()
  }
  assert.equal((await api("DELETE", `/novels/${acctBook.id}`)).status, 200)

  // ---- 回归：搜索按作品过滤，章节摘要要落在命中处 ----
  const searchBook = (await api("POST", "/novels", { title: "搜索回归书" })).data
  const rivalBook = (await api("POST", "/novels", { title: "搜索干扰书" })).data
  const mark = "琥珀色的旧船票"
  const body = `<p>${"雾在江面上堆成一层灰".repeat(20)}${mark}${"码头边没有人".repeat(10)}</p>`
  const searchChapter = (await api("POST", "/chapters", { novelId: searchBook.id, title: "搜索章", content: body })).data
  await api("POST", "/chapters", { novelId: rivalBook.id, title: "干扰章", content: body })
  const scopedHits = (await api("GET", `/search?q=${encodeURIComponent(mark)}&novelId=${searchBook.id}`)).data.items
  assert.equal(scopedHits.length, 1, "带 novelId 的搜索只该命中本作品")
  assert.equal(scopedHits[0].novelId, searchBook.id)
  assert(scopedHits[0].snippet.includes(mark), "章节摘要要带命中词，而不是永远截开头")
  assert.equal((await api("GET", `/search?q=${encodeURIComponent(mark)}`)).data.items.length, 2, "不带 novelId 时按全库检索")
  // 少于 3 个字走 LIKE 回退（trigram 索引的下限），不能因为走索引而搜不到
  assert.equal((await api("GET", `/search?q=${encodeURIComponent("船票")}&novelId=${searchBook.id}`)).data.items.length, 1, "两字查询要能命中")
  // 改正文后 FTS 索引要跟着更新（触发器同步），旧词失效、新词命中
  const rewritten = "渡口的旧票根"
  await api("PATCH", `/chapters/${searchChapter.id}`, { content: `<p>雾散了，${rewritten}还在口袋里</p>` })
  assert.equal((await api("GET", `/search?q=${encodeURIComponent(mark)}&novelId=${searchBook.id}`)).data.items.length, 0, "正文改掉后旧词不该再命中")
  assert.equal((await api("GET", `/search?q=${encodeURIComponent(rewritten)}&novelId=${searchBook.id}`)).data.items.length, 1, "新写入的正文要立刻能搜到")
  assert.equal((await api("DELETE", `/novels/${searchBook.id}`)).status, 200)
  assert.equal((await api("DELETE", `/novels/${rivalBook.id}`)).status, 200)

  await checkBackups({
    call, api, dbPath, novelId, chapter, qaVolume, archive, session, attemptedAgain, scriptedReplies,
    chapterOperations: { backupSplit, backupDeletion, pairBackupMerge },
    async restart() {
      const freshHost = await import(`${pathToFileURL(path.join(root, "dist", "host.js")).href}?restart-after-restore`)
      freshHost.apply(ctx)
      handler = freshHost.createHttpHandler(ctx)
    },
  })

  // ---- 回归：重建示例数据只按作者标记删示例书，不能按书名删用户自己的作品 ----
  const userBook = (await api("POST", "/novels", { title: "雾港无灯", author: "我自己的书", genre: "仙侠" })).data
  await api("POST", "/novels", { title: "长夜行", author: "我自己的书", genre: "仙侠" })
  await api("POST", "/demo", { reset: true })
  const afterReset = (await api("GET", "/novels")).data.items
  assert.ok(afterReset.some(book => book.id === userBook.id), "重建示例数据不能删掉同名的用户作品")
  assert.ok(afterReset.some(book => book.title === "长夜行"), "重建示例数据不能删掉同名的用户作品")
  const demo = afterReset.find(book => book.author === "小说写作台示例")
  assert.ok(demo, "重建后应留下一本示例书")
  assert.equal(demo.title, "雾港无灯")
  const demoTree = (await api("GET", `/novels/${demo.id}/tree`)).data
  const demoChapters = [...demoTree.looseChapters, ...demoTree.volumes.flatMap(volume => volume.chapters)]
  assert.equal(demoChapters.length, 57, "内置示例应导入《雾港无灯》全部 57 章")

  // ---- 回归：自定义切分正则不能把宿主进程卡死（嵌套量词会指数回溯） ----
  const boundary = "----xxzztai-smoke"
  const multipart = [
    `--${boundary}`,
    'Content-Disposition: form-data; name="file"; filename="a.txt"',
    "Content-Type: text/plain",
    "",
    "a".repeat(4000),
    `--${boundary}`,
    'Content-Disposition: form-data; name="regex"',
    "",
    "(a+)+$",
    `--${boundary}--`,
    "",
  ].join("\r\n")
  const redos = await call("POST", "/xxzztai/api/import/txt", multipart, {
    "content-type": `multipart/form-data; boundary=${boundary}`,
  })
  assert.equal(redos.status, 400, "嵌套量词的正则应被拒绝，而不是把进程卡住")
  assert.match(redos.body, /过于复杂/)

  // ---- 回归：定稿即入队（P0-3）——空正文不排、失败可重试、成功落档案 ----
  const queueBook = (await api("POST", "/novels", { title: "入队回归书" })).data
  const emptyChapter = (await api("POST", "/chapters", { novelId: queueBook.id, title: "第二章·空稿" })).data
  const emptyDone = await api("PATCH", `/chapters/${emptyChapter.id}`, { status: "done" })
  assert.equal(emptyDone.status, 200)
  assert.equal(emptyDone.data.archiveJob, undefined, "空正文定稿不该排抽取任务")

  const queueChapter = (await api("POST", "/chapters", {
    novelId: queueBook.id,
    title: "第一章·定稿",
    content: "<p>沈砚把灯芯挑亮，铜铃在舱底响了一声。</p>",
  })).data
  const archivePayload = {
    chapterSummary: "沈砚在船舱挑灯，听见铜铃响。",
    characterStates: [{ name: "沈砚", state: "在船舱挑灯，警觉地听铃" }],
    settingStates: [],
    ledger: [],
    timeline: [],
    foreshadows: [],
    conflicts: [],
  }
  scriptedReplies.push(async () => ({ deltas: [JSON.stringify(archivePayload)] }))
  const done = await api("PATCH", `/chapters/${queueChapter.id}`, { status: "done" })
  assert.equal(done.status, 200)
  assert.ok(done.data.archiveJob, "定稿后响应要带队列状态，前端据此提示作者")
  const waitJob = async (chapterId, statuses) => {
    let last = ""
    for (let i = 0; i < 80; i += 1) {
      const queued = (await api("GET", `/novel/${queueBook.id}/archive-jobs`)).data
      const job = queued.items.find(item => item.chapterId === chapterId)
      last = JSON.stringify(queued)
      if (job && statuses.includes(job.status)) return { job, queued }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error(`队列没有进入 ${statuses.join("/")}：${last}`)
  }
  const settled = await waitJob(queueChapter.id, ["done"])
  assert.equal(settled.job.attempts, 1, "一次定稿只该抽一次")
  assert.equal(settled.queued.items.length, 1, "一章只留一条队列记录")
  const queuedArchive = (await api("GET", `/archives?novelId=${queueBook.id}`)).data.items
  assert.equal(queuedArchive.length, 1, "队列跑完应落一份档案")
  assert.match(queuedArchive[0].chapterSummary, /铜铃/, "档案要来自这次抽取，而不是旧数据")
  // 已定稿的章再次 PATCH 不应重复排队（也不该再烧一次模型）
  const again = await api("PATCH", `/chapters/${queueChapter.id}`, { title: "第一章·定稿改名" })
  assert.equal(again.status, 200)
  assert.equal(again.data.archiveJob, undefined, "重复保存不该再排抽取")

  // 已定稿章节改正文（续写、润色、应用 AI 修订）要自动重抽：
  // 只标「已过期」不重排的话，事实底稿会一直停在旧版本。
  scriptedReplies.push(async () => ({ deltas: [JSON.stringify({ ...archivePayload, chapterSummary: "沈砚挑亮灯芯，合上舱门。" })] }))
  const archiveRefresh = await api("PATCH", `/chapters/${queueChapter.id}`, { content: "<p>沈砚把灯芯挑亮，合上舱门；铜铃仍在响。</p>" })
  assert.equal(archiveRefresh.status, 200)
  // 自动重抽是「停手 5 秒后」才入队：第一次抽取已经 done，不能只等 done 状态，
  // 要等同一章出现第二次抽取（attempts 递增）并再次落库。
  let refreshedJob;
  for (let i = 0; i < 120; i += 1) {
    const queued = (await api("GET", `/novel/${queueBook.id}/archive-jobs`)).data
    const job = queued.items.find(item => item.chapterId === queueChapter.id)
    if (job && job.status === "done" && job.attempts === 2) {
      refreshedJob = job
      break
    }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(refreshedJob, "已定稿章节改正文后应自动再抽一次档案")
  const refreshedArchive = (await api("GET", `/archives?novelId=${queueBook.id}`)).data.items
  assert.match(refreshedArchive[0].chapterSummary, /舱门/, "档案要更新成改稿后的版本")

  // 回归（v0.14.7）：草稿章 + 还没建档，AI 写入正文并应用后也要自动「首次建档」。
  // v0.14.4 只给「已定稿 / 已有档案」重抽，草稿章一律跳过——作者应用完还得去档案页手点一次。
  const draftChapter = (await api("POST", "/chapters", {
    novelId: queueBook.id,
    title: "第四章·草稿",
    content: "<p>沈砚把缆绳系在桩上。</p>",
  })).data
  const draftWritten = await agentRun("接着写这一章", [
    tool("edit_prose", { id: draftChapter.id, mode: "append", instruction: "Continue" }),
    "雾里有人应了一声，却没有露面。",
    reply,
  ], { chapterId: draftChapter.id }, undefined, queueBook.id)
  assert.equal(draftWritten.changes.length, 1)
  assert.equal(draftWritten.changes[0].kind, "chapter")
  const beforeApply = (await api("GET", `/novel/${queueBook.id}/archive-jobs`)).data.items
  assert.equal(beforeApply.some(item => item.chapterId === draftChapter.id), false, "应用前不该有档案任务")
  const draftApplied = await api("POST", `/ai/agent/${draftWritten.id}/apply`, {
    novelId: queueBook.id, selections: draftWritten.changes.map(({ id }) => ({ id })),
  })
  assert.equal(draftApplied.status, 200, draftApplied.body)
  assert.equal((await api("GET", `/chapters/${draftChapter.id}`)).data.status, "draft", "这一章仍是草稿，档案要靠应用动作触发")
  scriptedReplies.push(async () => ({ deltas: [JSON.stringify({ ...archivePayload, chapterSummary: "沈砚系缆，雾里有人应声未露面。" })] }))
  let draftJob
  for (let i = 0; i < 150; i += 1) {
    const queued = (await api("GET", `/novel/${queueBook.id}/archive-jobs`)).data
    draftJob = queued.items.find(item => item.chapterId === draftChapter.id && item.status === "done")
    if (draftJob) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(draftJob, "草稿章被 AI 写入并应用后，应自动首次建档（停手 5 秒后入队）")
  const draftArchive = (await api("GET", `/archives?novelId=${queueBook.id}`)).data.items.find(item => item.chapterId === draftChapter.id)
  assert.match(draftArchive.chapterSummary, /应声/, "首次建档要来自应用后的正文")

  // 对照：只被目录操作碰到、正文没变的草稿章，不该因为应用而额外烧一次抽取。
  const untouchedDraft = (await api("POST", "/chapters", {
    novelId: queueBook.id, title: "第五章·只改名", content: "<p>只改标题，不改正文。</p>",
  })).data
  const titleOnly = await agentRun("Rename the chapter", [
    () => readSaved(untouchedDraft.id),
    tool("rename_chapter", { id: untouchedDraft.id, title: "第五章·改名后" }),
    reply,
  ], {}, undefined, queueBook.id)
  assert.equal(titleOnly.changes[0].chapterDirectory?.kind, "rename")
  const renameApplied = await api("POST", `/ai/agent/${titleOnly.id}/apply`, {
    novelId: queueBook.id, selections: titleOnly.changes.map(({ id }) => ({ id })),
  })
  assert.equal(renameApplied.status, 200, renameApplied.body)
  await new Promise(resolve => setTimeout(resolve, 5500))
  const afterRename = (await api("GET", `/novel/${queueBook.id}/archive-jobs`)).data.items
  assert.equal(afterRename.some(item => item.chapterId === untouchedDraft.id), false, "只改标题的草稿章不该自动建档")

  // 失败路径：模型连续两次不给 JSON → job failed 带原因，重试后成功
  const failChapter = (await api("POST", "/chapters", {
    novelId: queueBook.id,
    title: "第三章·抽失败",
    content: "<p>码头起了雾，没有人点灯。</p>",
  })).data
  scriptedReplies.push(async () => ({ deltas: ["这不是 JSON"] }))
  scriptedReplies.push(async () => ({ deltas: ["还是不是 JSON"] }))
  assert.equal((await api("PATCH", `/chapters/${failChapter.id}`, { status: "done" })).status, 200)
  const failedJob = (await waitJob(failChapter.id, ["failed"])).job
  assert.match(failedJob.error, /解析失败/, "失败原因要能被人看懂")
  scriptedReplies.push(async () => ({ deltas: [JSON.stringify({ ...archivePayload, chapterSummary: "码头起雾，无人点灯。" })] }))
  const retried = await api("POST", `/archive-jobs/${failedJob.id}/retry`)
  assert.equal(retried.status, 200, `重试应被接受：${retried.body}`)
  assert.equal(retried.data.status, "pending")
  const recovered = await waitJob(failChapter.id, ["done"])
  assert.equal(recovered.job.attempts, 2, "重试要留下尝试次数，便于看反复失败")
  const retryDone = await api("POST", `/archive-jobs/${recovered.job.id}/retry`)
  assert.equal(retryDone.status, 400, "已成功的抽取不该再重试")
  assert.equal((await api("DELETE", `/novels/${queueBook.id}`)).status, 200)

  // ---- 回归：检索到步数上限也要能收场，并把「继续」入口留给作者 ----
  // 真实任务出现过 38 次检索、0 个候选，最后只回一句「已达步数上限」，
  // 作者既拿不到正文，也没有继续按钮。
  const limitBook = (await api("POST", "/novels", { title: "步数上限书" })).data
  const limitChapter = (await api("POST", "/chapters", { novelId: limitBook.id, title: "第三章", content: "<p>雨夜。</p>" })).data
  const limitRun = await agentRun(
    "创作第三章，先不要写正文，只查资料",
    Array.from({ length: 30 }, () => tool("search", { kind: "chapter", query: "第三章" })),
    { chapterId: limitChapter.id },
    undefined,
    limitBook.id,
  )
  assert.equal(limitRun.limitReached, true, "步数用完要留下标记，前端才能给继续入口")
  assert.equal(limitRun.changes.length, 0)
  assert.ok(limitRun.steps.some((step) => /同一条检索/.test(step.detail)), "同一条检索不该被反复执行")
  assert.match(limitRun.summary, /继续/, "收场文案要告诉作者可以接着写，而不是只报步数")
  let carriedReferences = false
  const resumedLimit = await agentRun("继续刚才的任务", [async (messages) => {
    carriedReferences = JSON.stringify(messages).includes("previousReferences")
    return "接着写。"
  }], { previousRunId: limitRun.id }, undefined, limitBook.id)
  assert.equal(carriedReferences, true, "继续写时要把上一轮读过的资料清单带进上下文")
  assert.equal(resumedLimit.chapterId, limitChapter.id, "继续写要沿用上一轮的章节，不必重新找")
  assert.equal((await api("DELETE", `/novels/${limitBook.id}`)).status, 200)

  // ---- 回归：宿主重启后，停在 running 的 agent 任务要能重试与应用 ----
  // 进程被杀时 run 会留在 running；不复位的话重试与应用都会被 409 永久挡住。
  const stuckBook = (await api("POST", "/novels", { title: "中断任务书" })).data
  const stuckChapter = (await api("POST", "/chapters", { novelId: stuckBook.id, title: "第一章", content: "<p>灯下有人。</p>" })).data
  const stuckRun = await agentRun("改一下这一章", [
    tool("read", { kind: "chapter", id: stuckChapter.id }),
    tool("edit_prose", { id: stuckChapter.id, mode: "append", instruction: "Continue" }),
    "又添了一句。",
  ], { chapterId: stuckChapter.id }, undefined, stuckBook.id)
  assert.equal(stuckRun.changes[0].state, "pending")
  const markRunning = () => {
    const db = new DatabaseSync(dbPath)
    try {
      db.prepare("UPDATE agent_runs SET data = json_set(data, '$.status', 'running') WHERE id = ?").run(stuckRun.id)
    } finally {
      db.close()
    }
  }
  markRunning()
  const stuckApply = await api("POST", `/ai/agent/${stuckRun.id}/apply`, { novelId: stuckBook.id, selections: [{ id: stuckRun.changes[0].id }] })
  assert.equal(stuckApply.status, 409, "running 状态不允许应用候选")
  const restartedForRuns = await import(`${pathToFileURL(path.join(root, "dist", "host.js")).href}?restart-after-stuck-run`)
  restartedForRuns.apply(ctx)
  handler = restartedForRuns.createHttpHandler(ctx)
  const revived = (await api("GET", `/ai/agent/${stuckRun.id}?novelId=${stuckBook.id}`)).data
  assert.equal(revived.status, "aborted", "重启后不能继续声称任务在跑")
  assert.equal(revived.errorCode, "AGENT_INTERRUPTED")
  assert.ok(revived.changes.some(change => change.state === "pending"), "中断不该丢掉已生成的候选")
  const revivedApply = await api("POST", `/ai/agent/${stuckRun.id}/apply`, {
    novelId: stuckBook.id, selections: [{ id: stuckRun.changes[0].id }],
  })
  assert.equal(revivedApply.status, 200, `中断后的候选应该还能应用：${revivedApply.body}`)
  assert.match((await api("GET", `/chapters/${stuckChapter.id}`)).data.content, /又添了一句/, "中断后的候选应该还能写进正文")
  assert.equal((await api("DELETE", `/novels/${stuckBook.id}`)).status, 200)

  // ---- EPUB 导出：目录 / 卷页 / 正文 / 插图 / mimetype 位置都要对 ----
  const epubBook = (await api("POST", "/novels", {
    title: "灯下渡口 & 旧账",
    author: "沈砚",
    genre: "悬疑",
    synopsis: "一本用来验收电子书导出的样书。",
  })).data
  const epubVolume = (await api("POST", "/volumes", { novelId: epubBook.id, title: "第一卷 灯下" })).data
  const epubChapter = (await api("POST", "/chapters", {
    novelId: epubBook.id,
    volumeId: epubVolume.id,
    title: "第一章 渡口",
    content: "<p>渡口的灯灭了一盏，船夫把头埋进衣领。</p><p><strong>铜铃</strong>在风里响 &nbsp;很轻。</p>",
  })).data
  const looseChapter = (await api("POST", "/chapters", {
    novelId: epubBook.id,
    title: "番外 灯芯",
    content: "<p>番外也应当进目录。</p>",
  })).data

  // 插图：没有生成接口可走，直接把文件和行落进去，模拟“书里已经有图”
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  )
  await mkdir(path.join(dir, "illustrations"), { recursive: true })
  await writeFile(path.join(dir, "illustrations", "epub-1.png"), png)
  const nowIso = new Date().toISOString()
  const illustrationDb = new DatabaseSync(dbPath)
  try {
    illustrationDb
      .prepare(
        "INSERT INTO illustrations (id, novel_id, chapter_id, kind, prompt, negative_prompt, model, base_url, width, height, file_name, status, error, source_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run("illu-epub-1", epubBook.id, epubChapter.id, "scene", "灯下渡口", "", "", "", 1024, 1024, "epub-1.png", "ready", "", "", nowIso, nowIso)
  } finally {
    illustrationDb.close()
  }
  const withImage = await api("PATCH", `/chapters/${epubChapter.id}`, {
    content:
      "<p>渡口的灯灭了一盏，船夫把头埋进衣领。</p><p><strong>铜铃</strong>在风里响 &nbsp;很轻。</p><p><img src=\"/api/illustrations/illu-epub-1/image\" alt=\"渡口\"></p>",
  })
  assert.equal(withImage.status, 200)

  const epub = await call("GET", `/xxzztai/api/export/${epubBook.id}?format=epub&scope=book`)
  assert.equal(epub.status, 200, `整书 EPUB 应导出成功：${epub.body}`)
  assert.match(epub.headers["content-type"], /application\/epub\+zip/, "EPUB 的 Content-Type 要写对")
  assert.match(decodeURIComponent(epub.headers["content-disposition"]), /\.epub"/, "附件要落成 .epub")

  const epubFiles = readStoredZip(epub.buffer)
  const names = epubFiles.map((entry) => entry.name)
  assert.equal(epubFiles[0].name, "mimetype", "mimetype 必须是 EPUB 包里第一个条目")
  assert.equal(epubFiles[0].method, 0, "mimetype 必须不压缩")
  assert.equal(epubFiles[0].data.toString(), "application/epub+zip", "mimetype 内容不能带换行")
  for (const required of ["META-INF/container.xml", "OEBPS/content.opf", "OEBPS/nav.xhtml", "OEBPS/toc.ncx", "OEBPS/style.css"]) {
    assert.ok(names.includes(required), `EPUB 缺少 ${required}`)
  }
  const text = (name) => epubFiles.find((entry) => entry.name === name)?.data.toString("utf8") ?? ""
  assert.match(text("META-INF/container.xml"), /full-path="OEBPS\/content\.opf"/, "container.xml 要指向 OPF")

  const opf = text("OEBPS/content.opf")
  assert.match(opf, /<dc:title>灯下渡口 &amp; 旧账<\/dc:title>/, "书名要转义后写进元数据")
  assert.match(opf, /<dc:language>zh<\/dc:language>/, "中文书要标 zh")
  assert.match(opf, /<dc:creator>沈砚<\/dc:creator>/, "作者要进元数据")
  assert.match(opf, /media-type="image\/png"/, "插图要进 manifest")
  assert.match(opf, /properties="nav"/, "EPUB 3 的 nav 文档要标 properties")
  assert.match(opf, /dcterms:modified">\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z</, "dcterms:modified 不能带毫秒")

  const nav = text("OEBPS/nav.xhtml")
  assert.match(nav, /<a href="text\/volume-001\.xhtml">第一卷 灯下<\/a>/, "目录要带卷")
  assert.match(nav, /第一章 渡口/, "目录要带卷里的章")
  assert.match(nav, /番外 灯芯/, "未分卷的章也要进目录")

  const chapterDoc = text("OEBPS/text/chapter-001.xhtml")
  assert.match(chapterDoc, /<strong>铜铃<\/strong>/, "行内样式要保留")
  assert.match(chapterDoc, /<img src="\.\.\/images\/img-001\.png" alt="渡口"\/>/, "插图要改成包内相对路径并自闭合")
  assert.ok(chapterDoc.includes("\u00a0"), "&nbsp; 要落成字符，XHTML 不认这个实体")
  assert.ok(!hasRawAmpersand(chapterDoc), "正文里不能留裸 &，否则阅读器解析失败")
  const imageEntry = epubFiles.find((entry) => entry.name === "OEBPS/images/img-001.png")
  assert.ok(imageEntry, "插图文件要真的打进包里")
  assert.ok(Buffer.compare(Buffer.from(imageEntry.data), png) === 0, "打进去的插图要和原文件一致")

  // 范围：分卷只有本卷、单章只有本章，都不该把整本书塞进来
  const volumeEpub = await call("GET", `/xxzztai/api/export/${epubBook.id}?format=epub&scope=volume&id=${epubVolume.id}`)
  assert.equal(volumeEpub.status, 200, `分卷 EPUB 应导出成功：${volumeEpub.body}`)
  const volumeNames = readStoredZip(volumeEpub.buffer).map((entry) => entry.name)
  assert.ok(volumeNames.includes("OEBPS/text/chapter-001.xhtml"), "分卷里要有本卷章节")
  assert.ok(!volumeNames.includes("OEBPS/text/chapter-002.xhtml"), "分卷不该带上别的卷或未分卷章节")

  const chapterEpub = await call("GET", `/xxzztai/api/export/${epubBook.id}?format=epub&scope=chapter&id=${looseChapter.id}`)
  assert.equal(chapterEpub.status, 200, `单章 EPUB 应导出成功：${chapterEpub.body}`)
  const chapterNames = readStoredZip(chapterEpub.buffer).map((entry) => entry.name)
  assert.equal(chapterNames.filter((name) => /^OEBPS\/text\/chapter-/.test(name)).length, 1, "单章只该有一篇正文")

  // 畸形 HTML 不能带崩导出，更不能把脚本 / 事件属性 / javascript: 链接带进 EPUB。
  const hostileChapter = await api("POST", "/chapters", {
    novelId: epubBook.id,
    volumeId: epubVolume.id,
    title: "第二章 畸形",
    content:
      "<p>畸形正文 &nbsp; <em>未闭合 <script>alert('x')</script></p>" +
      '<p onclick="alert(2)">带事件</p>' +
      '<img src="/api/illustrations/illu-epub-1/image" onerror="alert(3)">' +
      '<a href="javascript:alert(4)">坏链接</a>' +
      '<iframe src="https://example.invalid"></iframe>' +
      '<span style="background:url(javascript:alert(5))">样式</span>' +
      "<p>裸 & 与小于号</p>",
  })
  assert.equal(hostileChapter.status, 201)
  const hostileEpub = await call("GET", `/xxzztai/api/export/${epubBook.id}?format=epub&scope=book`)
  assert.equal(hostileEpub.status, 200, `畸形正文不该让导出失败：${hostileEpub.body}`)
  const hostileDoc = readStoredZip(hostileEpub.buffer)
    .filter((entry) => /^OEBPS\/text\/chapter-/.test(entry.name))
    .map((entry) => entry.data.toString("utf8"))
    .find((doc) => doc.includes("畸形正文")) ?? ""
  assert.ok(hostileDoc, "畸形章节要进正文")
  for (const bad of ["<script", "javascript:", "onerror", "onclick", "<iframe", "alert("]) {
    assert.ok(!hostileDoc.includes(bad), `EPUB 正文里不能出现 ${bad}`)
  }
  assert.ok(!hasRawAmpersand(hostileDoc), "畸形正文里的裸 & 也要转义")

  // 错误路径必须说人话，而不是给个 500
  const emptyBook = (await api("POST", "/novels", { title: "空书不必导出" })).data
  const emptyEpub = await api("GET", `/export/${emptyBook.id}?format=epub`)
  assert.equal(emptyEpub.status, 404, "没有正文时不该产出一个空书")
  assert.match(emptyEpub.data.error, /还没有正文/, "空书的错误要说清楚原因")
  assert.equal((await api("DELETE", `/novels/${emptyBook.id}`)).status, 200)
  const badPack = await api("GET", `/export/${epubBook.id}?format=epub&pack=zip`)
  assert.equal(badPack.status, 400, "EPUB 已经自带插图，不用再打 zip")
  const badFormat = await api("GET", `/export/${epubBook.id}?format=pdf`)
  assert.equal(badFormat.status, 400)
  assert.match(badFormat.data.error, /md、txt 或 epub/, "格式白名单要连带 epub")
  assert.equal((await api("DELETE", `/novels/${epubBook.id}`)).status, 200)

  // ---- 写作统计：正文改动记流水、日/周汇总、连续天数、每卷预估 ----
  const wordBook = (await api("POST", "/novels", { title: "字数账本", genre: "纪实", wordGoal: 20000 })).data
  const wordVolume = (await api("POST", "/volumes", { novelId: wordBook.id, title: "第一卷 流水" })).data
  await api("POST", "/chapters", { novelId: wordBook.id, volumeId: wordVolume.id, title: "第一章 还没动笔" })
  const writtenChapter = (await api("POST", "/chapters", { novelId: wordBook.id, volumeId: wordVolume.id, title: "第二章 已经写了" })).data

  const beforeWriting = (await api("GET", "/stats/writing")).data
  assert.equal(beforeWriting.daily.length, 90, "逐日序列要补齐 90 天")
  assert.equal(beforeWriting.weekly.length, 8, "按周汇总要 8 周")
  assert.ok(Array.isArray(beforeWriting.daily) && beforeWriting.daily.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day.date)), "逐日序列要带本地日期")

  // 写 3000 个汉字：正文变化必须记进当天的流水（这一条就是 0.8.0 之前从没接上的那根线）
  const prose = `<p>${"灯".repeat(3000)}</p>`
  assert.equal((await api("PATCH", `/chapters/${writtenChapter.id}`, { content: prose })).status, 200)
  const afterWriting = (await api("GET", "/stats/writing")).data
  assert.equal(afterWriting.today - beforeWriting.today, 3000, "今天写的字要按服务端算的正文字数记进流水")
  assert.equal((await api("GET", "/stats")).data.todayWords, afterWriting.today, "旧接口的今日字数要和新统计同源")
  assert.ok(afterWriting.currentStreak >= 1, "今天写过，连续天数至少是 1")

  // 只改标题不该算字
  const todayBeforeRename = afterWriting.today
  assert.equal((await api("PATCH", `/chapters/${writtenChapter.id}`, { title: "第二章 改个名" })).status, 200)
  assert.equal((await api("GET", "/stats/writing")).data.today, todayBeforeRename, "只改标题不该计入字数")

  // 连续天数 / 最佳一天：直接往流水里补历史（20 天前连写 5 天，40 天前爆更一天）
  const dayOffset = (offset) => {
    const date = new Date()
    date.setDate(date.getDate() + offset)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
  }
  const historyDb = new DatabaseSync(dbPath)
  try {
    const upsert = historyDb.prepare(
      "INSERT INTO word_snapshots (date, words, ai_tokens) VALUES (?, ?, 0) ON CONFLICT(date) DO UPDATE SET words = words + excluded.words",
    )
    for (let index = 20; index >= 16; index -= 1) upsert.run(dayOffset(-index), 1000)
    upsert.run(dayOffset(-40), 99999)
  } finally {
    historyDb.close()
  }
  const withHistory = (await api("GET", "/stats/writing")).data
  assert.ok(withHistory.longestStreak >= 5, "连写 5 天要算成长度至少 5 的连续记录")
  assert.equal(withHistory.bestDay?.words, 99999, "最佳一天取流水里的最大值")
  assert.ok(withHistory.weekly.some((week) => week.words >= 5000), "五天的 1000 字要落进某一周的合计")
  assert.equal(withHistory.last7, afterWriting.last7, "20 天前的记录不该影响近 7 天")
  assert.ok(withHistory.pace30 > 0, "日均要按近 30 天算出来")

  // 每卷预估：有速度就要有日期，没动笔的章按均章长/章纲目标算待写
  const forecast = (await api("GET", `/stats/writing?novelId=${wordBook.id}`)).data
  assert.ok(forecast.novel, "传 novelId 时要带上作品预估")
  assert.equal(forecast.novel.words, 3000)
  assert.equal(forecast.novel.volumes.length, 1)
  assert.ok(forecast.novel.remainingWords > 0, "目标没写完就要有待写字数")
  assert.ok(forecast.novel.openChapters >= 1, "空章节要算作未动笔")
  assert.ok(forecast.novel.etaDays > 0 && forecast.novel.etaDate, "有近期速度时应当给出预计完成日期")
  assert.match(forecast.novel.etaDate, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(forecast.novel.volumes[0].remainingWords > 0, "本卷未动笔的章节也要算待写")
  assert.equal(forecast.novel.volumes[0].writtenChapters, 1)

  const noForecastBook = (await api("GET", "/stats/writing?novelId=missing-book")).status
  assert.equal(noForecastBook, 404, "不存在的作品要 404 而不是空预估")
  assert.equal((await api("DELETE", `/novels/${wordBook.id}`)).status, 200)

  // ---- 历史视图：日 / 周 / 月 + 按作品切分 + CSV 导出 ----
  const historyA = (await api("POST", "/novels", { title: "历史账本甲" })).data
  const historyB = (await api("POST", "/novels", { title: "历史账本乙" })).data
  const chapterA = (await api("POST", "/chapters", { novelId: historyA.id, title: "第一章" })).data
  const chapterB = (await api("POST", "/chapters", { novelId: historyB.id, title: "第一章" })).data
  const beforeA = (await api("GET", `/stats/writing/history?range=day&novelId=${historyA.id}`)).data
  assert.equal(beforeA.total, 0, "新作品的历史合计应当从 0 开始")
  assert.equal((await api("PATCH", `/chapters/${chapterA.id}`, { content: `<p>${"山".repeat(500)}</p>` })).status, 200)
  assert.equal((await api("PATCH", `/chapters/${chapterB.id}`, { content: `<p>${"水".repeat(300)}</p>` })).status, 200)

  const dayHistory = (await api("GET", "/stats/writing/history?range=day")).data
  assert.equal(dayHistory.range, "day")
  assert.equal(dayHistory.buckets.length, 30, "按天要看近 30 天")
  assert.equal(dayHistory.buckets[29].key, new Date().toLocaleDateString("sv-SE"), "最后一天应当是今天（本地日）")
  assert.ok(dayHistory.total >= 800, "全库合计至少要包含刚写的 800 字")
  const weekHistory = (await api("GET", "/stats/writing/history?range=week")).data
  assert.equal(weekHistory.buckets.length, 12, "按周要看近 12 周")
  const monthHistory = (await api("GET", "/stats/writing/history?range=month")).data
  assert.equal(monthHistory.buckets.length, 12, "按月要看近 12 个月")
  assert.match(monthHistory.buckets[11].key, /^\d{4}-\d{2}$/, "月份键是 YYYY-MM")
  // 必须用本地月：`toISOString()` 是 UTC，月初 08:00 之前（东八区）会算成上个月，
  // 服务端按本地月落桶，于是每月 1 号早上这条断言必挂。
  assert.equal(monthHistory.buckets[11].key, new Date().toLocaleDateString("sv-SE").slice(0, 7), "最后一个月份应当是本月")

  const bookHistory = (await api("GET", `/stats/writing/history?range=day&novelId=${historyA.id}`)).data
  assert.equal(bookHistory.novelId, historyA.id)
  assert.equal(bookHistory.total, 500, "只看这本书时合计只算这本书")
  assert.equal(bookHistory.byNovel.length, 0, "选定作品时不重复返回按作品汇总")

  const shares = dayHistory.byNovel
  const shareA = shares.find((item) => item.id === historyA.id)
  const shareB = shares.find((item) => item.id === historyB.id)
  assert.equal(shareA.words7, 500, "近 7 天按作品要能切出来")
  assert.equal(shareA.wordsAll, 500)
  assert.equal(shareB.words30, 300, "另一本书也要单独记账")
  assert.ok(shares[0].words30 >= shares[shares.length - 1].words30, "按作品按近 30 天字数倒序")

  const csv = await call("GET", "/xxzztai/api/stats/writing/export?kind=buckets&range=day")
  assert.equal(csv.status, 200)
  assert.match(csv.headers["content-type"], /text\/csv/, "CSV 的 Content-Type 要对")
  assert.equal(csv.body.charCodeAt(0), 0xfeff, "CSV 要带 UTF-8 BOM，Excel 打开中文才不乱码")
  assert.match(csv.body, /^\uFEFF日期,字数\r\n/, "按天的表头是「日期,字数」")
  assert.match(csv.body, new RegExp(`合计,\\d+`), "CSV 末尾要有合计行")
  assert.ok(decodeURIComponent(csv.headers["content-disposition"]).includes("写作统计-按天"), "文件名要说明导出的是哪种粒度")

  const csvEn = await call("GET", "/xxzztai/api/stats/writing/export?kind=buckets&range=month&locale=en")
  assert.match(csvEn.body, /^\uFEFFMonth,Words\r\n/, "英文界面导出英文表头")

  const booksCsv = await call("GET", "/xxzztai/api/stats/writing/export?kind=books")
  assert.match(booksCsv.body, /^\uFEFF作品,近 7 天,近 30 天,累计\r\n/, "按作品汇总的表头")
  assert.ok(booksCsv.body.includes("历史账本甲"), "按作品汇总要带上书名")
  assert.ok(decodeURIComponent(booksCsv.headers["content-disposition"]).includes("写作统计-按作品"))

  assert.equal((await api("GET", "/stats/writing/history?novelId=missing-book")).status, 404, "历史视图也要对不存在的作品 404")
  assert.equal((await api("GET", "/stats/writing/export?novelId=missing-book")).status, 404)
  assert.equal((await api("DELETE", `/novels/${historyA.id}`)).status, 200)
  assert.equal((await api("DELETE", `/novels/${historyB.id}`)).status, 200)

  // ---- 年度回顾：整年日历、年度摘要、按年 CSV ----
  const yearBook = (await api("POST", "/novels", { title: "年度账本" })).data
  const yearChapter = (await api("POST", "/chapters", { novelId: yearBook.id, title: "第一章" })).data
  assert.equal((await api("PATCH", `/chapters/${yearChapter.id}`, { content: `<p>${"年".repeat(900)}</p>` })).status, 200)

  const thisYearNum = new Date().getFullYear()
  const lastYearNum = thisYearNum - 1
  const yearDb = new DatabaseSync(dbPath)
  try {
    const global = yearDb.prepare(
      "INSERT INTO word_snapshots (date, words, ai_tokens) VALUES (?, ?, 0) ON CONFLICT(date) DO UPDATE SET words = words + excluded.words",
    )
    const perBook = yearDb.prepare(
      "INSERT INTO novel_word_snapshots (date, novel_id, words) VALUES (?, ?, ?) ON CONFLICT(date, novel_id) DO UPDATE SET words = words + excluded.words",
    )
    const march = `${lastYearNum}-03-05`
    const dec = `${lastYearNum}-12-31`
    global.run(march, 5000)
    global.run(dec, 2000)
    perBook.run(march, yearBook.id, 5000)
    perBook.run(dec, yearBook.id, 2000)
  } finally {
    yearDb.close()
  }

  const thisYearView = (await api("GET", `/stats/writing/history?range=year&novelId=${yearBook.id}`)).data
  assert.equal(thisYearView.range, "year")
  assert.ok(thisYearView.review, "按年要带年度摘要")
  const thisYearDays = (() => {
    const start = new Date(thisYearNum, 0, 1)
    const end = new Date(thisYearNum + 1, 0, 1)
    return Math.round((end - start) / 86400000)
  })()
  assert.equal(thisYearView.days.length, thisYearDays, "按年要给整年逐日（含补 0）")
  assert.equal(thisYearView.days[0].date, `${thisYearNum}-01-01`, "从元旦开始")
  assert.equal(thisYearView.days[thisYearView.days.length - 1].date, `${thisYearNum}-12-31`, "到除夕结束")
  assert.equal(thisYearView.review.months.length, 12)
  assert.equal(thisYearView.review.months[11].key, `${thisYearNum}-12`)
  assert.equal(thisYearView.review.total, 900, "今年只算今年写的字")
  assert.equal(thisYearView.review.activeDays, 1)
  assert.equal(thisYearView.review.bestDay?.key, thisYearView.days.find((day) => day.words > 0)?.date)

  const lastYearView = (await api("GET", `/stats/writing/history?range=year&year=${lastYearNum}&novelId=${yearBook.id}`)).data
  assert.equal(lastYearView.review.year, lastYearNum)
  assert.equal(lastYearView.review.total, 7000, "去年要能单独翻出来")
  assert.equal(lastYearView.review.activeDays, 2)
  assert.equal(lastYearView.review.bestDay?.key, `${lastYearNum}-03-05`)
  assert.equal(lastYearView.review.bestMonth?.key, `${lastYearNum}-03`, "最佳月份取该月合计")
  assert.equal(lastYearView.review.longestStreak, 1, "跨月的两天不算连续")
  assert.ok(lastYearView.review.availableYears.includes(lastYearNum), "年份切换要能回到去年")

  const clamped = (await api("GET", "/stats/writing/history?range=year&year=2999")).data
  assert.equal(clamped.review.year, thisYearNum, "未来年份要夹回今年，不给空日历")

  const yearCsv = await call("GET", `/xxzztai/api/stats/writing/export?kind=buckets&range=year&year=${lastYearNum}&novelId=${yearBook.id}`)
  assert.equal(yearCsv.status, 200)
  assert.match(yearCsv.body, /^\uFEFF日期,字数\r\n/, "按年的表头也是「日期,字数」")
  assert.match(yearCsv.body, new RegExp(`${lastYearNum}-03-05,5000`), "按年只导出真正写过的日子")
  assert.ok(!yearCsv.body.includes(`${lastYearNum}-03-06`), "整年 365 行里的 0 不该刷屏")
  assert.match(yearCsv.body, /合计,7000/, "按年 CSV 末尾仍有合计")
  assert.ok(decodeURIComponent(yearCsv.headers["content-disposition"]).includes(`按年-${lastYearNum}年`), "文件名要带年份")
  assert.equal((await api("DELETE", `/novels/${yearBook.id}`)).status, 200)

  // ---- 字数口径：含标点（与平台后台一致）----
  const punctBook = (await api("POST", "/novels", { title: "字数口径" })).data
  const punctChapter = (await api("POST", "/chapters", { novelId: punctBook.id, title: "口径" })).data
  const punctText = "他停下。风很冷，他没有回头。"
  const punctSaved = (await api("PATCH", `/chapters/${punctChapter.id}`, { content: `<p>${punctText}</p>` })).data
  assert.equal(punctSaved.wordCount, Array.from(punctText).length, "字数要把标点算进去")
  assert.ok(
    punctSaved.wordCount > punctText.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, "").length,
    "标点必须计进字数，否则口径又退回旧版",
  )
  assert.equal((await api("DELETE", `/novels/${punctBook.id}`)).status, 200)

  // ---- 目标提醒：计划线 / 落后 / 临近 / 过期 / 达成 / 停滞 ----
  const planDay = (offset) => {
    const date = new Date()
    date.setDate(date.getDate() + offset)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
  }
  const planBook = (await api("POST", "/novels", {
    title: "目标账本",
    wordGoal: 10000,
    deadline: planDay(10),
  })).data
  assert.equal(planBook.deadline, planDay(10), "截止日期要能随创建写入")
  const planChapter = (await api("POST", "/chapters", { novelId: planBook.id, title: "第一章" })).data
  assert.equal((await api("PATCH", `/chapters/${planChapter.id}`, { content: `<p>${"目".repeat(1000)}</p>` })).status, 200)

  // 整页统计的「目标达成」直接读书架汇总：目标、截止日期与字数都要在
  const shelfSummary = (await api("GET", "/novels")).data.items.find((item) => item.id === planBook.id)
  assert.equal(shelfSummary.deadline, planDay(10), "书架汇总要带截止日期")
  assert.equal(shelfSummary.wordGoal, 10000)
  assert.equal(shelfSummary.wordCount, 1000, "书架汇总的字数是目标达成回顾的依据")

  // 让这本书 10 天前就开始了：总共 20 天，今天应写到一半
  const planDb = new DatabaseSync(dbPath)
  try {
    planDb
      .prepare("UPDATE novels SET created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 10 * 86400000).toISOString(), planBook.id)
  } finally {
    planDb.close()
  }

  const plan = (await api("GET", `/stats/writing?novelId=${planBook.id}`)).data.plan
  assert.ok(plan, "传 novelId 时要带目标计划")
  assert.equal(plan.words, 1000)
  assert.equal(plan.daysLeft, 10, "距截止还有 10 天")
  assert.equal(plan.expectedWords, 5000, "按天线性推进：20 天写 1 万字，10 天应到 5000")
  assert.equal(plan.gap, -4000, "实际减应写")
  assert.equal(plan.status, "behind")
  assert.equal(plan.perDayNeeded, Math.ceil(9000 / 11), "剩余字数除以剩余天数（含今天）")
  assert.ok(plan.reminders.some((item) => item.kind === "goal-behind"), "落后计划要提醒")
  assert.equal(plan.pace7, Math.round(1000 / 7), "作品页日均只看这本书的流水")
  assert.equal(plan.pace30, Math.round(1000 / 30), "近 30 天同理")

  // 临近截止
  assert.equal((await api("PATCH", `/novels/${planBook.id}`, { deadline: planDay(3) })).status, 200)
  const soonPlan = (await api("GET", `/stats/writing?novelId=${planBook.id}`)).data.plan
  assert.equal(soonPlan.daysLeft, 3)
  assert.ok(soonPlan.reminders.some((item) => item.kind === "deadline-soon"), "7 天内要提醒截止")
  assert.ok(soonPlan.reminders.length <= 2, "提醒最多两条，别刷屏")

  // 过期
  assert.equal((await api("PATCH", `/novels/${planBook.id}`, { deadline: planDay(-1) })).status, 200)
  const latePlan = (await api("GET", `/stats/writing?novelId=${planBook.id}`)).data.plan
  assert.equal(latePlan.daysLeft, -1)
  assert.equal(latePlan.status, "overdue")
  assert.ok(latePlan.reminders.some((item) => item.kind === "deadline-passed" && item.days === 1), "逾期天数要说清")

  // 达成目标
  assert.equal((await api("PATCH", `/novels/${planBook.id}`, { wordGoal: 1000 })).status, 200)
  const donePlan = (await api("GET", `/stats/writing?novelId=${planBook.id}`)).data.plan
  assert.equal(donePlan.status, "done")
  assert.equal(donePlan.reminders[0]?.kind, "goal-met")

  // 截止日期校验
  const badCreateDeadline = await api("POST", "/novels", { title: "坏日期作品", deadline: "2026-02-31" })
  assert.equal(badCreateDeadline.status, 400, "创建时也要挡掉不存在的日期")
  assert.match(badCreateDeadline.data.error, /不是一个存在的日期/, "创建时的错误要说清是日期不存在")
  const badDeadline = await api("PATCH", `/novels/${planBook.id}`, { deadline: "2026/13/01" })
  assert.equal(badDeadline.status, 400, "格式不对的日期要挡掉")
  assert.match(badDeadline.data.error, /YYYY-MM-DD/)
  const fakeDeadline = await api("PATCH", `/novels/${planBook.id}`, { deadline: "2026-02-31" })
  assert.equal(fakeDeadline.status, 400, "2 月 31 日这种不存在的日期也要挡掉")
  assert.match(fakeDeadline.data.error, /不是一个存在的日期/)

  // 停滞：没设目标的书停了一周也该提醒
  const stalledBook = (await api("POST", "/novels", { title: "停滞账本", wordGoal: 0 })).data
  const stalledDb = new DatabaseSync(dbPath)
  try {
    stalledDb
      .prepare("INSERT INTO novel_word_snapshots (date, novel_id, words) VALUES (?, ?, ?) ON CONFLICT(date, novel_id) DO UPDATE SET words = excluded.words")
      .run(planDay(-8), stalledBook.id, 500)
  } finally {
    stalledDb.close()
  }
  const stalledPlan = (await api("GET", `/stats/writing?novelId=${stalledBook.id}`)).data.plan
  assert.equal(stalledPlan.status, "no-goal")
  assert.equal(stalledPlan.daysSinceActive, 8, "最近一次动笔是 8 天前")
  assert.ok(stalledPlan.reminders.some((item) => item.kind === "stalled" && item.days === 8), "一周没写要提醒")

  // ---- 月度小结 ----
  const recap = (await api("GET", "/stats/writing/history?range=month")).data.recap
  const nowDate = new Date()
  const monthKeyNow = `${nowDate.getFullYear()}-${String(nowDate.getMonth() + 1).padStart(2, "0")}`
  assert.ok(recap, "按月要带本月小结")
  assert.equal(recap.month, monthKeyNow)
  assert.equal(recap.daily.length, new Date(nowDate.getFullYear(), nowDate.getMonth() + 1, 0).getDate(), "逐日序列要铺满整月")
  assert.ok(recap.words >= 1000, "本月合计至少要包含刚写的 1000 字")
  assert.ok(recap.activeDays >= 1)
  assert.ok(recap.bestDay && recap.bestDay.words >= 1000, "最佳一天取当月最大")
  assert.ok(recap.bestWeek, "最佳一周要有值")
  assert.ok(recap.topBooks.some((item) => item.id === planBook.id), "主力作品要能切出来")
  assert.equal(
    recap.deltaPercent,
    recap.prevWords > 0 ? Math.round(((recap.words - recap.prevWords) / recap.prevWords) * 100) : null,
    "环比 = (本月 - 上月) / 上月；上月为 0 时给 null",
  )

  // 造上个月的数，验证环比
  const prevMonth = new Date(nowDate.getFullYear(), nowDate.getMonth() - 1, 1)
  const prevKey = `${prevMonth.getFullYear()}-${String(prevMonth.getMonth() + 1).padStart(2, "0")}`
  const recapDb = new DatabaseSync(dbPath)
  try {
    recapDb
      .prepare("INSERT INTO word_snapshots (date, words, ai_tokens) VALUES (?, ?, 0) ON CONFLICT(date) DO UPDATE SET words = words + excluded.words")
      .run(`${prevKey}-05`, 5000)
  } finally {
    recapDb.close()
  }
  const recapWithPrev = (await api("GET", "/stats/writing/history?range=month")).data.recap
  assert.equal(recapWithPrev.prevWords, recap.prevWords + 5000, "上月字数按整月累加")
  assert.equal(
    recapWithPrev.deltaPercent,
    Math.round(((recapWithPrev.words - recapWithPrev.prevWords) / recapWithPrev.prevWords) * 100),
    "环比按上月整月算",
  )

  // 按月小结要跟随筛选：选中某本书时不能再给全库数字
  const bookMonth = (await api("GET", `/stats/writing/history?range=month&novelId=${planBook.id}`)).data.recap
  assert.equal(bookMonth.words, 1000, "选书后小结只算这本书")
  assert.equal(bookMonth.topBooks.length, 0, "选书后不再给「主力作品」")
  assert.ok(recapWithPrev.words > bookMonth.words, "全库合计应当大于单本")

  // CSV 公式注入：书名以 = 开头时不能被 Excel 当公式执行
  const formulaBook = (await api("POST", "/novels", { title: "=SUM(1,2)" })).data
  const formulaChapter = (await api("POST", "/chapters", { novelId: formulaBook.id, title: "第一章" })).data
  assert.equal((await api("PATCH", `/chapters/${formulaChapter.id}`, { content: "<p>一二三</p>" })).status, 200)
  const formulaCsv = await call("GET", "/xxzztai/api/stats/writing/export?kind=books")
  assert.ok(formulaCsv.body.includes("'=SUM(1,2)"), "书名里的公式要转义成文本")
  assert.equal((await api("DELETE", `/novels/${formulaBook.id}`)).status, 200)

  /* ---------- 创作向审核 P0：过期档案不当事、死人说活拦定稿、致命复核不许应用 ---------- */
  const gateBook = (await api("POST", "/novels", { title: "Gate book" })).data
  const gateChapters = []
  for (const title of ["One", "Two", "Three"]) {
    gateChapters.push((await api("POST", "/chapters", { novelId: gateBook.id, title, content: `<p>${title} scene.</p>` })).data)
  }
  const gatePromptAt = async (chapterId) => (await api("POST", "/ai/context", {
    novelId: gateBook.id,
    chapterId,
    context: { includeArchives: true, includeCharacters: true, includeChapterSummaries: 0 },
  })).data
  await api("POST", "/archives", {
    novelId: gateBook.id, chapterId: gateChapters[0].id, chapterSummary: "Dock scene.", generatedBy: "manual",
    characterStates: [{ name: "Old Chen", state: "在码头清点货物", changes: "" }],
  })
  await api("PATCH", `/chapters/${gateChapters[0].id}`, { content: "<p>One scene, rewritten.</p>" })
  const staleGateArchives = (await api("GET", `/archives?novelId=${gateBook.id}`)).data.items
  assert.equal(staleGateArchives[0].status, "stale", "改稿后第 1 章档案应过期")
  const gatePrompt = await gatePromptAt(gateChapters[2].id)
  assert.match(gatePrompt.text, /已过期，正文此后改过/, "过期档案必须以「待核对」标注进上下文，不能当成本章事实")

  // 第 1 章档案写了死亡，第 2 章档案又让他在集市上活动 → 定稿必须被 409 拦下
  await api("POST", "/archives", {
    novelId: gateBook.id, chapterId: gateChapters[0].id, chapterSummary: "Dock scene.", generatedBy: "manual",
    status: "fresh",
    characterStates: [{ name: "Old Chen", state: "已死亡（被推下崖）", changes: "" }],
  })
  const gateSecondArchive = (await api("POST", "/archives", {
    novelId: gateBook.id, chapterId: gateChapters[1].id, chapterSummary: "Market scene.", generatedBy: "manual",
    characterStates: [{ name: "Old Chen", state: "在集市上讨价还价", changes: "" }],
  })).data
  const blockedDone = await api("PATCH", `/chapters/${gateChapters[2].id}`, { status: "done" })
  assert.equal(blockedDone.status, 409, "记了死亡的人又在后续档案里行动时，定稿必须被拦下")
  assert(blockedDone.body.includes("记忆体检"), "拦截提示要告诉作者去哪儿处理")
  const gateHealth = (await api("GET", `/novel/${gateBook.id}/health`)).data
  assert(
    gateHealth.issues.some((item) => item.code === "DEATH_CONFLICT" && item.severity === "block"),
    "死讯冲突要以 block 级别进记忆体检",
  )
  assert(gateHealth.counts.block > 0, "block 计数不能恒为 0")
  // 把后续档案改成「已下葬」：他没有再行动，冲突解除，定稿放行
  await api("PATCH", `/archives/${gateSecondArchive.id}`, {
    characterStates: [{ name: "Old Chen", state: "已下葬，灵堂设在旧宅", changes: "" }],
  })
  assert.equal(
    (await api("GET", `/novel/${gateBook.id}/health`)).data.counts.block,
    0,
    "尸体 / 下葬这类描述不算「又在行动」",
  )
  assert.equal((await api("PATCH", `/chapters/${gateChapters[2].id}`, { status: "done" })).status, 200, "冲突清零后应能定稿")

  // 三色灯：标了「致命」的候选在服务端也拒绝应用
  const gateWitness = (await api("POST", "/characters", { novelId: gateBook.id, name: "目击者" })).data
  const redRun = await agentRun("Update the witness card", [
    tool("read", { kind: "character", id: gateWitness.id }),
    tool("write", { items: [{ kind: "character", id: gateWitness.id, fields: { identity: "码头哨兵" } }] }),
    reply,
  ], {}, undefined, gateBook.id)
  const redChange = redRun.changes[0]
  assert(redChange, "脚本化写入应产出一个候选")
  assert.equal((await api("PATCH", `/ai/agent/${redRun.id}`, {
    op: "verdict", changeId: redChange.id, verdict: "red", novelId: gateBook.id, expectedUpdatedAt: redRun.updatedAt,
  })).status, 200)
  const redApply = await api("POST", `/ai/agent/${redRun.id}/apply`, { novelId: gateBook.id, selections: [{ id: redChange.id }] })
  assert.equal(redApply.status, 409, "复核结论为致命的改动不能被应用")
  const witnessAfter = (await api("GET", "/characters?novelId=" + gateBook.id)).data.items.find((item) => item.id === gateWitness.id)
  assert.equal(witnessAfter?.identity, "", "被拒后角色卡不能变")

  // 行为红线：写进角色卡要能落库；有了字段，审校的「红线逐条对照」才有对照物
  const redLines = ["不会对弱者动手", "不会出卖同伴"]
  assert.equal((await api("PATCH", `/characters/${gateWitness.id}`, { redLines })).status, 200)
  const witnessCard = (await api("GET", `/characters?novelId=${gateBook.id}`)).data.items.find((item) => item.id === gateWitness.id)
  assert.deepEqual(witnessCard?.redLines, redLines, "行为红线要按条落库")

  /* ---------- 章末钩子：类型可校验、旧字符串兼容、连续同型进体检 ---------- */
  await api("PATCH", `/chapters/${gateChapters[0].id}/blueprint`, {
    hooks: [{ kind: "suspense", text: "门被推开" }, "旧格式钩子"],
  })
  const hookBlueprint = (await api("GET", `/chapters/${gateChapters[0].id}/blueprint`)).data
  assert.equal(hookBlueprint.hooks[1].kind, "", "旧字符串钩子按「未分类」读入，不硬猜类型")
  assert.equal(hookBlueprint.hooks[1].text, "旧格式钩子", "旧钩子文本不能丢")
  await api("PATCH", `/chapters/${gateChapters[1].id}/blueprint`, { hooks: [{ kind: "suspense", text: "铃声又响" }] })
  await api("PATCH", `/chapters/${gateChapters[2].id}/blueprint`, { hooks: [{ kind: "suspense", text: "有人喊名字" }] })
  const hookHealth = (await api("GET", `/novel/${gateBook.id}/health`)).data
  assert(
    hookHealth.issues.some((item) => item.code === "HOOK_REPEAT"),
    "连续三章同型钩子要进体检（工具不校验就一定会失守）",
  )
  // 换一型就应当解除告警
  await api("PATCH", `/chapters/${gateChapters[1].id}/blueprint`, { hooks: [{ kind: "twist", text: "来人是死去的旧识" }] })
  assert(
    !(await api("GET", `/novel/${gateBook.id}/health`)).data.issues.some((item) => item.code === "HOOK_REPEAT"),
    "换型后不再报连续同型",
  )

  /* ---------- 投稿口径与卷纲刻度：落库 + 进上下文 ---------- */
  await api("PATCH", `/novels/${gateBook.id}`, {
    platform: "起点中文网",
    targetReader: "男性向，20–30 岁",
    benchmarkBooks: ["对标甲书", "对标乙书"],
    updateFreq: "日更 4000 字",
  })
  const gatePromptWithMeta = await gatePromptAt(gateChapters[2].id)
  assert.match(gatePromptWithMeta.text, /【投稿平台】起点中文网/, "投稿平台要进上下文头部")
  assert.match(gatePromptWithMeta.text, /【对标作品】对标甲书、对标乙书/, "对标作品要进上下文头部")
  const gateVolume = (await api("POST", "/volumes", { novelId: gateBook.id, title: "卷一" })).data
  const gateVolumeOutline = (await api("PATCH", `/outlines/volume/${gateVolume.id}`, {
    theme: "复仇与代价",
    gain: "拿到船牌",
    powerCeiling: "练气三层，越级要折寿",
    mapChange: "离开雾港，去上游码头",
  })).data
  assert.equal(gateVolumeOutline.powerCeiling, "练气三层，越级要折寿", "卷纲实力上限要落库")
  assert.equal(gateVolumeOutline.theme, "复仇与代价", "卷纲要落卷主题")
  await api("DELETE", `/novels/${gateBook.id}`)

  /* ---------- 过审扫描：命中给位置、未成年人相关锁定稿、自定义词表生效 ---------- */
  const riskBook = (await api("POST", "/novels", { title: "Risk book" })).data
  const riskChapters = []
  for (const title of ["One", "Two"]) {
    riskChapters.push((await api("POST", "/chapters", { novelId: riskBook.id, title, content: `<p>${title} scene.</p>` })).data)
  }
  await api("PATCH", `/chapters/${riskChapters[0].id}`, { content: "<p>他把尸体肢解，装进麻袋。</p>" })
  const riskHealth = (await api("GET", `/novel/${riskBook.id}/health`)).data
  const goreIssue = riskHealth.issues.find((item) => item.code === "COMPLIANCE_RISK")
  assert(goreIssue, "血腥词要进过审扫描")
  assert.equal(goreIssue.severity, "warn", "血腥是正常题材，只提醒不锁定稿")
  assert(
    goreIssue.details.some((line) => line.includes("肢解") && /第 \d+ 字/.test(line)),
    "命中必须给到位置（第几字 + 上下文），否则作者没法改",
  )

  // 未成年人指代与性描写同段 → 法律红线，block 并拦住定稿
  await api("PATCH", `/chapters/${riskChapters[1].id}`, { content: "<p>那名未成年的少女在巷口被他猥亵。</p>" })
  const minorIssue = (await api("GET", `/novel/${riskBook.id}/health`)).data.issues.find(
    (item) => item.code === "COMPLIANCE_RISK" && item.severity === "block",
  )
  assert(minorIssue, "未成年人 + 性描写要以 block 进体检")
  assert.equal(
    (await api("PATCH", `/chapters/${riskChapters[1].id}`, { status: "done" })).status,
    409,
    "未成年人相关风险必须拦住定稿",
  )

  // 平台回传的退稿词粘进作品设置就参与扫描（退稿后能复盘）
  await api("PATCH", `/novels/${riskBook.id}`, { complianceWords: ["麻袋"] })
  const customIssue = (await api("GET", `/novel/${riskBook.id}/health`)).data.issues.find(
    (item) => item.code === "COMPLIANCE_RISK" && item.details?.some((line) => line.includes("麻袋")),
  )
  assert(customIssue, "作品设置里的过审追加词要参与全稿扫描")
  await api("DELETE", `/novels/${riskBook.id}`)

  /* ---------- 读者数据：相邻章追读差 = 弃书点 ---------- */
  const readerBook = (await api("POST", "/novels", { title: "Reader book" })).data
  const readerChapters = []
  for (const title of ["One", "Two", "Three"]) {
    readerChapters.push((await api("POST", "/chapters", { novelId: readerBook.id, title, content: `<p>${title} body.</p>` })).data)
  }
  assert.equal((await api("PUT", "/reader-metrics", {
    novelId: readerBook.id, chapterId: readerChapters[0].id, readers: 1000, completionRate: 80, favorites: 120,
  })).status, 200)
  await api("PUT", "/reader-metrics", {
    novelId: readerBook.id, chapterId: readerChapters[1].id, readers: 620, completionRate: 55, favorites: 90,
  })
  await api("PUT", "/reader-metrics", {
    novelId: readerBook.id, chapterId: readerChapters[2].id, readers: 600, completionRate: 70, favorites: 95,
  })
  const curve = (await api("GET", `/reader-metrics?novelId=${readerBook.id}`)).data
  assert.equal(curve.points[1].dropCount, 380, "第 2 章掉了 380 人是相邻两章的追读差")
  assert.equal(curve.points[1].dropRate, 38, "流失率按上一章追读算")
  assert.equal(curve.summary.worstChapterId, readerChapters[1].id, "掉得最狠的那一章就是弃书点")
  assert.equal((await api("PUT", "/reader-metrics", {
    novelId: readerBook.id, chapterId: readerChapters[0].id, readers: 10, completionRate: 200, favorites: 1,
  })).status, 400, "完读率超过 100 要被拒绝")
  // 撤掉中间那章后，第 3 章不能拿第 1 章做比较（中间缺一章，差值没有意义）
  await api("DELETE", `/reader-metrics?novelId=${readerBook.id}&chapterId=${readerChapters[1].id}`)
  const curveAfterDelete = (await api("GET", `/reader-metrics?novelId=${readerBook.id}`)).data
  assert.equal(curveAfterDelete.points[2].dropRate, null, "上一章没有数据时不硬算流失率")

  /* ---------- 发布台账：定稿不等于发布，断更要能被体检发现 ---------- */
  await api("PATCH", `/novels/${readerBook.id}`, { updateFreq: "日更 4000 字" })
  await api("PATCH", `/chapters/${readerChapters[0].id}`, { status: "done", publishedAt: "2026-01-01" })
  await api("PATCH", `/chapters/${readerChapters[1].id}`, { status: "done", publishedAt: "2026-01-02" })
  await api("PATCH", `/chapters/${readerChapters[2].id}`, { status: "done" })
  const ledgerHealth = (await api("GET", `/novel/${readerBook.id}/health`)).data
  assert(
    ledgerHealth.issues.some((item) => item.code === "PUBLISH_STALE"),
    "按日更节奏，隔了这么久没发新章要报断更",
  )
  const staleIssue = ledgerHealth.issues.find((item) => item.code === "PUBLISH_STALE")
  assert.equal(staleIssue?.messageParams?.buffer, 1, "台账要把存稿章数一起报出来（1 章已定稿未发布）")
  assert.equal(staleIssue?.severity, "warn", "断更只提醒，不锁定稿")
  assert.equal((await api("PATCH", `/chapters/${readerChapters[2].id}`, { publishedAt: "2026/01/03" })).status, 400, "发布日期格式要校验")
  await api("DELETE", `/novels/${readerBook.id}`)

  assert.equal((await api("DELETE", `/novels/${stalledBook.id}`)).status, 200)
  assert.equal((await api("DELETE", `/novels/${planBook.id}`)).status, 200)

  console.log(`[dsh-xxzztai] smoke ok (${payload.items.length} novels, volumes, archives, settings restart, model sync, session retry, local edits, blueprint pagination, candidate revisions, stale review, source evidence, partial apply and undo, emergence proposal levels, event anchors and write-back, archive ordering and stale direction, edit impact, archive jobs, epub export, writing stats, writing history and CSV, yearly review, goal reminders and monthly recap, stale-archive injection gate, death-conflict finalize gate, fatal-verdict refusal, typed hooks and repeat detection, submission and volume-outline fields, compliance scan with positions and minor-content gate, reader curve and publish ledger, character red lines, setting assertion clashes and context injection, item ledger holdings and loss gate, chapter seals and drift)`)
} finally {
  try {
    await rm(dir, { recursive: true, force: true })
  } catch {
    // Windows 上 SQLite 句柄要等进程退出才放开，临时目录留着无妨。
  }
}
