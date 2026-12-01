import { mkdtemp, readFile, rm } from "node:fs/promises"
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
  async function agentRun(message, replies, context = {}, inspectEvents) {
    scriptedReplies.push(...replies.map(script => async (messages, tools) => {
      const value = typeof script === "function" ? await script(messages, tools) : script
      if (!value || typeof value !== "object" || !value.args) return value
      if (["write", "edit_prose", "delete", "split_chapter", "move_chapter", "rename_chapter", "delete_chapter", "merge_chapters", "move_chapter_blocks", "organize_chapters"].includes(value.name)) {
        return { ...value, args: { reason: message, ...value.args } }
      }
      return value
    }))
    const result = await call("POST", "/xxzztai/api/ai/agent", JSON.stringify({ novelId, message, ...context }))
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
  const measuredAppend = await agentRun("Continue with at least six words", [
    tool("edit_prose", { id: repeated.id, mode: "append", instruction: "Continue", minimumWords: 6 }),
    "Short draft.",
    (messages) => {
      const feedback = JSON.parse(messages.at(-1).content[0].text)
      assert.deepEqual([feedback.actualWords, feedback.minimumWords], [2, 6])
      assert.equal(messages.at(-2).content[0].text, "Short draft.")
      return "She reached home before the storm."
    }, reply,
  ], { chapterId: repeated.id })
  assert.equal(measuredAppend.incomplete, undefined)
  assert.equal(measuredAppend.changes.length, 1)
  assert.equal(measuredAppend.changes[0].after.content, repeatedHtml + "<p>She reached home before the storm.</p>")
  const shortDraft = await agentRun("Continue with at least fifty words", [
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
    ...Array.from({ length: 18 }, () => readLocalChapter),
  ], { chapterId: localChapter.id })
  assert.equal(cappedPatch.summary, "本轮已达到处理步数上限。")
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
  })
  assert.equal((await api("GET", `/archives?novelId=${novelId}&chapterId=${archiveChapter.id}`)).data.item.id, archive.id)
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
  // 重排会刷新 updated_at：旧时间戳必须被乐观锁拒绝，避免拿旧快照覆盖新顺序。
  assert.equal((await api("PATCH", `/axioms/${axiomB.id}`, { precision: "edge", expectedUpdatedAt: axiomB.updatedAt })).status, 409)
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
    const { data: alignCh1 } = await api("POST", "/chapters", { novelId: alignNovel.id, title: "First", content: "<p>First scene.</p>" })
    const { data: alignCh2 } = await api("POST", "/chapters", { novelId: alignNovel.id, title: "Second", content: "<p>Second scene.</p>" })
    const { data: alignCh3 } = await api("POST", "/chapters", { novelId: alignNovel.id, title: "Third", content: "<p>Third scene.</p>" })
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
    assert.equal(ledger3.counts.statusMissing, 1, "没被档案覆盖的角色要算进「本章之前没有状态」")
    const available3 = sectionOf(ledger3, "STATUS_AVAILABLE")
    assert.ok(
      available3?.items.some(
        (item) => item.label === "Ledger Keeper" && item.detailParams?.title === "First" && /Caught in the rain/.test(item.note ?? ""),
      ),
      "对账卡要写清状态取自哪份档案，并带上状态原文",
    )
    const missing3 = sectionOf(ledger3, "STATUS_MISSING")
    assert.ok(missing3?.items.some((item) => item.label === "Dock Hand"), "未登记状态的角色要在对账卡里点名")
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
  const { data: canonEvent } = await api("POST", "/emergence/events", {
    novelId, runId: emergenceRun.id, source: "adopted", title: adopted.title,
    actors: ["The keeper"], description: adopted.description, causality: adopted.causality,
    worldDelta: adopted.worldDelta, consequences: adopted.consequences,
  })
  assert.equal(canonEvent.source, "adopted")
  assert.equal((await api("GET", `/emergence/events?novelId=${novelId}`)).data.items[0].id, canonEvent.id)
  const childEvent = await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "The pier reacts", description: "The dark pier draws a crowd.",
    parentEventId: canonEvent.id, chapterId: chapter.id,
  })
  assert.equal(childEvent.status, 201)
  assert.equal(childEvent.data.parentEventId, canonEvent.id, "事件必须能记住父事件")
  assert.equal(childEvent.data.chapterId, chapter.id, "事件必须能绑定章节")
  assert.equal((await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "Orphan cause", description: "No such parent.", parentEventId: "evt-missing",
  })).status, 400, "父事件必须属于同一作品")
  assert.equal((await api("DELETE", `/emergence/events/${childEvent.data.id}`)).status, 200)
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
      return { deltas: [JSON.stringify({
        character: "Tax clerk", stance: "The keeper is hiding something.",
        intent: "secret intent alpha", action: "Rip the ledger page out.", cost: "Lose the tax record.",
        blindSpot: "Assumes the keeper cannot read the tide table.",
      })] }
    }
    assert(user.includes("秘密（只有你知道）：She burned the ledger page."))
    assert(!user.includes("Keeps a second ledger."), "反向也不能看到对方的秘密")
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
  const decayEvent = await api("POST", "/emergence/events", {
    novelId, source: "manual", title: "A quieter hour", description: "Nothing changes for the keeper.",
    effects: [{ character: "Mistborn Keeper", state: "Still hiding" }],
  })
  assert.equal((await api("POST", `/emergence/events/${decayEvent.data.id}/apply`)).status, 200)
  const decayedKeeper = (await api("GET", `/characters/${cogChar.id}`)).data
  assert.equal(decayedKeeper.emotionWeight, 1, "每发生一个正典事件，临时情绪降 1 格")
  assert.equal((await api("DELETE", `/emergence/events/${decayEvent.data.id}`)).status, 200)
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
    tool("edit_prose", { id: retryChapter.id, mode: "append", instruction: "Continue", minimumWords: 6 }),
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

  // ---- 回归：搜索按作品过滤，章节摘要要落在命中处 ----
  const searchBook = (await api("POST", "/novels", { title: "搜索回归书" })).data
  const rivalBook = (await api("POST", "/novels", { title: "搜索干扰书" })).data
  const mark = "琥珀色的旧船票"
  const body = `<p>${"雾在江面上堆成一层灰".repeat(20)}${mark}${"码头边没有人".repeat(10)}</p>`
  await api("POST", "/chapters", { novelId: searchBook.id, title: "搜索章", content: body })
  await api("POST", "/chapters", { novelId: rivalBook.id, title: "干扰章", content: body })
  const scopedHits = (await api("GET", `/search?q=${encodeURIComponent(mark)}&novelId=${searchBook.id}`)).data.items
  assert.equal(scopedHits.length, 1, "带 novelId 的搜索只该命中本作品")
  assert.equal(scopedHits[0].novelId, searchBook.id)
  assert(scopedHits[0].snippet.includes(mark), "章节摘要要带命中词，而不是永远截开头")
  assert.equal((await api("GET", `/search?q=${encodeURIComponent(mark)}`)).data.items.length, 2, "不带 novelId 时按全库检索")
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

  console.log(`[dsh-xxzztai] smoke ok (${payload.items.length} novels, volumes, archives, settings restart, model sync, session retry, local edits, blueprint pagination, candidate revisions, stale review, source evidence, partial apply and undo, emergence proposal levels, event anchors and write-back, archive ordering and stale direction, archive jobs)`)
} finally {
  try {
    await rm(dir, { recursive: true, force: true })
  } catch {
    // Windows 上 SQLite 句柄要等进程退出才放开，临时目录留着无妨。
  }
}
