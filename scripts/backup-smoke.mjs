import assert from "node:assert/strict"
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { gzipSync, gunzipSync } from "node:zlib"

const backupHeader = Buffer.from("YANFIELD-1\n")

export async function checkBackups({ call, api, dbPath, novelId, chapter, qaVolume, archive, session, attemptedAgain, scriptedReplies, restart, chapterOperations }) {
  const novelRoute = `/novels/${novelId}`
  const original = (await api("GET", novelRoute)).data
  const other = (await api("POST", "/novels", { title: "Unrelated manuscript" })).data
  const characters = []
  for (const name of ["Backup character A", "Backup character B"]) {
    const created = await api("POST", "/characters", { novelId, name })
    assert.equal(created.status, 201)
    characters.push(created.data)
  }
  const [a, b] = characters
  assert.equal((await api("PATCH", `/characters/${a.id}`, { relations: [{ targetId: b.id, relation: "ally", note: "" }] })).status, 200)
  assert.equal((await api("POST", "/codex-order", {
    novelId, group: "characters", id: a.id, anchor: b.id, after: true,
  })).status, 200)
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare("INSERT INTO word_snapshots(date,words,ai_tokens) VALUES ('2000-01-01',12,3)").run()
    const providerKey = "fixture-backup-private-key"
    const provider = (await api("POST", "/providers", {
      name: "Backup test provider", kind: "deepseek", baseUrl: "https://example.invalid/v1", apiKey: providerKey,
      models: [{ id: "fixture-model", label: "Fixture model" }],
    })).data
    // 图像 Key 存在 app_settings 的整份 AppSettings 里：不设密码的备份不能把它带走。
    const imageKey = "fixture-image-private-key"
    assert.equal((await api("PATCH", "/settings", {
      image: { baseUrl: "https://images.example.invalid/v1", model: "fixture-image", apiKey: imageKey },
    })).status, 200)
    for (const [name, id] of [["Library preset", null], ["Book preset", novelId]]) {
      assert.equal((await api("POST", "/presets", { name, novelId: id, feature: "custom", systemPrompt: "Keep the voice." })).status, 201)
    }
    const preferences = {
      global: { "xxzztai:theme": "dark", "foreign-key": "must not travel" },
      books: { [novelId]: { chapter: JSON.stringify(chapter.id), collapsed: JSON.stringify({ [qaVolume.id]: true }) } },
    }
    const exportFile = async (data) => {
      const result = await call("POST", "/xxzztai/api/backup/export", JSON.stringify(data))
      assert.equal(result.status, 200, result.body)
      assert.match(result.headers["content-disposition"], /filename="xxzztai-.*\.xxzztai"/)
      assert.equal(result.headers["cache-control"], "no-store")
      return result.buffer
    }
    const importFile = async (file, { mode = "preview", ids = [], fingerprint, password, authorized = true } = {}) => {
      const form = new FormData()
      form.set("file", new Blob([file]), "fixture.xxzztai")
      form.set("mode", mode)
      if (fingerprint) form.set("fingerprint", fingerprint)
      if (password) form.set("password", password)
      for (const id of ids) form.append("novelId", id)
      const request = new Request("http://localhost", { method: "POST", body: form })
      const result = await call("POST", "/xxzztai/api/backup/import", Buffer.from(await request.arrayBuffer()), {
        "content-type": request.headers.get("content-type"),
        ...(authorized ? { "x-xxzztai-backup": "1" } : {}),
      })
      return { status: result.status, data: JSON.parse(result.body) }
    }
    const decode = file => JSON.parse(gunzipSync(file.subarray(backupHeader.length)).toString("utf8"))
    const encode = manifest => Buffer.concat([backupHeader, gzipSync(JSON.stringify(manifest))])
    const savedChapter = (await api("GET", `/chapters/${chapter.id}`)).data
    // 插图：元数据在库里、字节在 illustrations/ 目录。备份必须两者一起带走，
    // 否则整库恢复后只剩一排指向缺失文件的记录。
    const imageBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")
    const imageName = "ill_backup_fixture.png"
    const imageDir = path.join(path.dirname(dbPath), "illustrations")
    await mkdir(imageDir, { recursive: true })
    await writeFile(path.join(imageDir, imageName), imageBytes)
    db.prepare("INSERT INTO illustrations (id, novel_id, chapter_id, kind, prompt, file_name, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run("ill_backup_fixture", novelId, chapter.id, "scene", "fixture prompt", imageName, "2000-01-01T00:00:00.000Z", "2000-01-01T00:00:00.000Z")
    const version = await api("POST", `/chapters/${chapter.id}/versions`, { expectedUpdatedAt: savedChapter.updatedAt })
    assert.equal(version.status, 201)
    const plain = await exportFile({ scope: "all", preferences })
    const manifest = decode(plain)
    const tableNames = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
    assert.ok(tableNames.some(row => row.name === "archive_jobs"), "v18 迁移应建出 archive_jobs")
    // 抽取队列是瞬时状态：不导出（备份里带 pending 会在恢复后重跑并覆盖刚恢复的档案），
    // 恢复时 chapters 被清空会由外键级联清掉队列行。
    // 插图连元数据带字节一起导出（字节放在 manifest.files 里），恢复时写回 illustrations/ 目录。
    // FTS 索引（chapters_fts 及其 shadow 表）是 chapters 的派生数据，不导出，恢复后由触发器重建。
    const exportedTables = tableNames.filter(row => !row.name.startsWith("chapters_fts") && row.name !== "archive_jobs")
    assert.deepEqual(Object.keys(manifest.rows).sort(), exportedTables.map(row => row.name), "Every persistent table must be exported")
    assert.equal(manifest.rows.providers.find(row => row.id === provider.id).api_key, "")
    assert.equal(JSON.stringify(manifest).includes(imageKey), false, "不设密码的备份不能带图像 Key")
    assert.equal(JSON.parse(manifest.rows.app_settings.find(row => row.key === "app").value).image.apiKey, "")
    assert(manifest.rows.illustrations.some(row => row.file_name === imageName), "插图元数据要进备份")
    assert.deepEqual(Buffer.from(manifest.files[imageName], "base64"), imageBytes, "插图字节要进备份")
    assert.equal(manifest.rows.word_snapshots.find(row => row.date === "2000-01-01").words, 12)
    assert.equal(manifest.preferences.global["foreign-key"], undefined)

    const password = "fixture-backup-password"
    const encrypted = await exportFile({ scope: "all", password, preferences })
    assert.equal(encrypted.includes(providerKey), false)
    assert.equal((await importFile(encrypted)).status, 400)
    assert.equal((await importFile(encrypted, { password: "wrong password" })).status, 400)
    assert.equal((await importFile(encrypted, { password, authorized: false })).status, 415)
    // 备份里的地址也要过策略：链路本地（云元数据端点）不能跟着备份进库，
    // 否则导入之后只等作者发起一次 AI 请求，服务端就会带着 Key 去访问它。
    const hostileProvider = structuredClone(manifest)
    hostileProvider.rows.providers.find(row => row.id === provider.id).base_url = "http://169.254.169.254/latest"
    assert.equal((await importFile(encode(hostileProvider))).status, 400)
    const hostileImageUrl = structuredClone(manifest)
    const appRow = hostileImageUrl.rows.app_settings.find(row => row.key === "app")
    const appValue = JSON.parse(appRow.value)
    appRow.value = JSON.stringify({ ...appValue, image: { ...appValue.image, baseUrl: "http://169.254.169.254/v1" } })
    assert.equal((await importFile(encode(hostileImageUrl))).status, 400)
    const full = await importFile(encrypted, { password })
    assert.equal(full.status, 200, JSON.stringify(full.data))
    assert.equal(full.data.includesKeys, true)

    const selectedFile = await exportFile({ scope: "books", novelIds: [novelId, other.id], preferences })
    const selectedManifest = decode(selectedFile)
    for (const table of ["providers", "app_settings", "word_snapshots"]) assert.deepEqual(selectedManifest.rows[table], [])
    const selectedPreview = await importFile(selectedFile)
    assert.equal(selectedPreview.status, 200, JSON.stringify(selectedPreview.data))
    assert.equal(selectedPreview.data.books.length, 2)
    const book = selectedPreview.data.books.find(book => book.id === novelId)
    assert(book.existing && book.chapters > 0 && book.notes > 0 && book.conversations > 0)
    assert.equal(selectedPreview.data.images, 1, "预览要报出备份里带了几张插图")
    assert.equal(book.images, 1)
    const options = { fingerprint: selectedPreview.data.fingerprint, ids: [novelId] }
    assert.equal((await importFile(selectedFile, { ...options, mode: "restore" })).status, 400)
    assert.equal((await importFile(plain, { ...options, mode: "copy" })).status, 409)
    const copied = await importFile(selectedFile, { ...options, mode: "copy" })
    assert.equal(copied.status, 200, JSON.stringify(copied.data))
    assert.equal(copied.data.books, 1)
    assert.equal(copied.data.preferences.global, undefined)
    const copyId = Object.keys(copied.data.preferences.books)[0]
    assert.notEqual(copyId, novelId)
    const copyTree = (await api("GET", `/novels/${copyId}/tree`)).data
    const copyChapter = [...copyTree.looseChapters, ...copyTree.volumes.flatMap(volume => volume.chapters)].find(item => item.title === chapter.title)
    assert.notEqual(copyChapter.id, chapter.id)
    const copiedVersions = `/chapters/${copyChapter.id}/versions`
    const [copyVersion] = (await api("GET", copiedVersions)).data.items
    assert.notEqual(copyVersion.id, version.data.id)
    assert.equal((await api("GET", `${copiedVersions}/${copyVersion.id}`)).data.content, savedChapter.content)
    assert.equal((await api("GET", `${copiedVersions}/${version.data.id}`)).status, 404)
    assert.equal(copyChapter.content, (await api("GET", `/chapters/${chapter.id}`)).data.content)
    // copy 出来的插图必须落在自己的文件名上：跟原作品共用一张，删掉其中一张会把另一张的文件一起删掉。
    const copyIllustration = db.prepare("SELECT id, file_name FROM illustrations WHERE novel_id = ?").get(copyId)
    assert(copyIllustration, "副本要带插图记录")
    assert.equal(copyIllustration.file_name, `${copyIllustration.id}.png`)
    assert.deepEqual(await readFile(path.join(imageDir, copyIllustration.file_name)), imageBytes, "副本的图要真落盘")
    assert.deepEqual(await readFile(path.join(imageDir, imageName)), imageBytes, "原作品的图不能被副本挤掉")
    assert.equal(JSON.parse(copied.data.preferences.books[copyId].chapter), copyChapter.id)
    const copyVolume = copyTree.volumes.find(volume => volume.title === qaVolume.title)
    assert.deepEqual(JSON.parse(copied.data.preferences.books[copyId].collapsed), { [copyVolume.id]: true })
    const copyArchive = (await api("GET", `/archives?novelId=${copyId}&chapterId=${copyVolume.chapters[0].id}`)).data.item
    assert.equal(copyArchive.chapterSummary, archive.chapterSummary)
    const cardRows = (await api("GET", `/characters?novelId=${copyId}`)).data.items
    const [copyA, copyB] = ["Backup character A", "Backup character B"].map(name => cardRows.find(row => row.name === name))
    assert.equal(copyA.relations[0].targetId, copyB.id)
    const order = (await api("GET", `/codex-order?novelId=${copyId}`)).data.characters
    assert(order.indexOf(copyB.id) < order.indexOf(copyA.id))
    assert((await api("GET", `/presets?novelId=${copyId}`)).data.items.some(item => item.novelId === copyId && item.name === "Book preset"))

    const copySessions = (await api("GET", `/chat/sessions?novelId=${copyId}`)).data.items
    const currentSession = (await api("GET", `/chat/sessions?novelId=${novelId}`)).data.items.find(item => item.id === session.id)
    const copySession = copySessions.find(item => item.chapterId === copyChapter.id && item.title === currentSession.title)
    assert.notEqual(copySession.id, session.id)
    const messagesRoute = `/chat/sessions/${copySession.id}/messages?novelId=${copyId}`
    const copyMessages = (await api("GET", messagesRoute)).data.items
    const copyRunId = copyMessages.find(item => item.role === "assistant").actions[0].payload.runId
    assert.notEqual(copyRunId, attemptedAgain.id)
    const copyRun = (await api("GET", `/ai/agent/${copyRunId}?novelId=${copyId}`)).data
    assert.equal(copyRun.sessionId, copySession.id)
    assert.equal(copyRun.changes[0].targetId, copyChapter.id)
    assert.notEqual(copyRun.changes[0].id, attemptedAgain.changes[0].id)
    assert.equal(copyRun.changes[0].state, "pending")
    assert.equal(copyRun.requestContext.selection, attemptedAgain.requestContext.selection)
    const applied = await api("POST", `/ai/agent/${copyRunId}/apply`, { novelId: copyId, selections: [{ id: copyRun.changes[0].id }] })
    assert.equal(applied.status, 200, JSON.stringify(applied.data))
    assert.match((await api("GET", `/chapters/${copyChapter.id}`)).data.content, /Polished/)
    assert.doesNotMatch((await api("GET", `/chapters/${chapter.id}`)).data.content, /Polished/)
    const copiedRuns = db.prepare("SELECT data FROM agent_runs WHERE novel_id = ?").all(copyId).map(row => JSON.parse(row.data))
    const copiedSplit = copiedRuns.find(run => run.request === chapterOperations.backupSplit.request && run.changes[0]?.state === "pending")
    const split = copiedSplit.changes[0]
    assert.notEqual(split.chapterSplit.existing.id, chapterOperations.backupSplit.changes[0].chapterSplit.existing.id)
    const appliedSplit = await api("POST", `/ai/agent/${copiedSplit.id}/apply`, { novelId: copyId, selections: [{ id: split.id }] })
    assert.equal(appliedSplit.status, 200, JSON.stringify(appliedSplit.data))
    const deleted = copiedRuns.find(run => run.changes[0]?.title === chapterOperations.backupDeletion.changes[0].title)
    const undoDeletion = await api("POST", `/ai/agent/${deleted.id}/apply`, { novelId: copyId, op: "undo" })
    assert.equal(undoDeletion.status, 200, JSON.stringify(undoDeletion.data))
    const restoredChapterId = undoDeletion.data.changes[0].appliedId
    assert.notEqual(restoredChapterId, chapterOperations.backupDeletion.changes[0].targetId)
    assert.equal((await api("GET", `/chapters/${restoredChapterId}`)).data.content, "<p>Restore me.</p>")
    const copiedMerge = copiedRuns.find(run => run.request === chapterOperations.pairBackupMerge.request)
    const mergedAwayId = copiedMerge.changes[0].chapterPair.second.id
    assert.notEqual(mergedAwayId, chapterOperations.pairBackupMerge.changes[0].chapterPair.second.id)
    const undoMerge = await api("POST", `/ai/agent/${copiedMerge.id}/apply`, { novelId: copyId, op: "undo" })
    assert.equal(undoMerge.status, 200, JSON.stringify(undoMerge.data))
    assert.equal((await api("GET", `/chapters/${mergedAwayId}`)).data.content, "<p>Restore this chapter after import.</p>")
    scriptedReplies.push("The restored conversation continues.")
    const continued = await call("POST", "/xxzztai/api/ai/agent", JSON.stringify({
      novelId: copyId, sessionId: copySession.id, chapterId: copyChapter.id, previousRunId: copyRunId, message: "Continue",
    }))
    assert.match(continued.body, /The restored conversation continues/)
    assert.equal((await api("GET", messagesRoute)).data.items.length, 4)
    const repeated = await importFile(selectedFile, { ...options, mode: "copy" })
    assert.equal(repeated.status, 200)
    assert.notEqual(Object.keys(repeated.data.preferences.books)[0], copyId)

    // copy 导入也必须是整批提交：写第二本书时失败，前面插进去的书和行都要回滚。
    // 用触发器强制在 chapters 插入时报错（此时 novels / volumes / 卡片行已经写进去了）。
    const booksBeforeFailedCopy = (await api("GET", "/novels")).data.items.length
    const plainPreviewForRollback = await importFile(plain)
    db.exec("CREATE TRIGGER backup_copy_fixture_abort BEFORE INSERT ON chapters BEGIN SELECT RAISE(ABORT, 'fixture'); END")
    try {
      const failedCopy = await importFile(plain, {
        mode: "copy", ids: [novelId, other.id], fingerprint: plainPreviewForRollback.data.fingerprint,
      })
      assert.equal(failedCopy.status, 500)
      assert.equal((await api("GET", "/novels")).data.items.length, booksBeforeFailedCopy, "copy 导入失败必须整批回滚")
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
    } finally {
      db.exec("DROP TRIGGER backup_copy_fixture_abort")
    }

    const migrated = structuredClone(selectedManifest)
    migrated.schema = 5
    delete migrated.rows.codex_order
    delete migrated.rows.chapter_versions
    assert.equal((await importFile(encode(migrated))).status, 200, "Older snapshot schemas are migrated")
    // v34：字数口径从「只数汉字」改成「含标点」。旧备份里的 word_count 是旧口径，
    // 导入时必须整体重算——否则作者恢复备份后全书字数凭空少 8%，还得自己加回去。
    // 这里把所有章节的字数写成 1，导入后必须等于按正文重算的值。
    const recountSnapshot = structuredClone(selectedManifest)
    recountSnapshot.schema = 33
    for (const row of recountSnapshot.rows.chapters) row.word_count = 1
    const recountFile = encode(recountSnapshot)
    const recountPreview = await importFile(recountFile)
    const recounted = await importFile(recountFile, {
      mode: "copy", ids: [novelId], fingerprint: recountPreview.data.fingerprint,
    })
    assert.equal(recounted.status, 200, JSON.stringify(recounted.data))
    const recountBookId = Object.keys(recounted.data.preferences.books)[0]
    const recountRows = db.prepare("SELECT content, word_count FROM chapters WHERE novel_id = ?").all(recountBookId)
    assert.ok(recountRows.length > 0, "重算断言要有章节可查")
    for (const row of recountRows) {
      // 与服务端 countChars 同一步骤：块边界换行 → 剥标签 → 解实体（&amp; 最后）→ 去空白 → 计码点。
      const expected = Array.from(
        String(row.content ?? "")
          .replace(/<br\s*\/?>/gi, "\n")
          .replace(/<\/(p|div|h[1-6]|blockquote|li|tr|hr)>/gi, "\n")
          .replace(/<[^>]*>/g, "")
          .replace(/&nbsp;|&#160;/g, " ")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'")
          .replace(/&amp;/g, "&")
          .replace(/\s+/g, ""),
      ).length
      assert.equal(Number(row.word_count), expected, "旧快照导入必须按含标点口径重算字数")
    }
    const broken = structuredClone(selectedManifest)
    broken.rows.chapters[0].volume_id = "missing-volume"
    assert.equal((await importFile(encode(broken))).status, 400)
    const interrupted = structuredClone(selectedManifest)
    const runRow = interrupted.rows.agent_runs.find(row => row.id === attemptedAgain.id)
    runRow.data = JSON.stringify({ ...JSON.parse(runRow.data), status: "running" })
    interrupted.rows.chat_messages.find(row => row.id === attemptedAgain.messageId).status = "streaming"
    const interruptedFile = encode(interrupted)
    const interruptedPreview = await importFile(interruptedFile)
    const interruptedCopy = await importFile(interruptedFile, {
      mode: "copy", ids: [novelId], fingerprint: interruptedPreview.data.fingerprint,
    })
    assert.equal(interruptedCopy.status, 200)
    const interruptedId = Object.keys(interruptedCopy.data.preferences.books)[0]
    const interruptedRun = db.prepare("SELECT data FROM agent_runs WHERE novel_id = ?").all(interruptedId)
      .map(row => JSON.parse(row.data)).find(run => run.request === attemptedAgain.request && run.status === "aborted")
    assert.equal(interruptedRun.changes[0].state, "pending")
    assert.equal(db.prepare("SELECT status FROM chat_messages WHERE id=?").get(interruptedRun.messageId).status, "aborted")
    const future = structuredClone(selectedManifest)
    future.schema = 999
    assert.equal((await importFile(encode(future))).status, 400)
    assert.equal((await importFile(selectedFile.subarray(0, selectedFile.length / 2))).status, 400)
    assert.equal((await importFile(Uint8Array.from([1, 2, 3]))).status, 400)

    const restoreOptions = { mode: "restore", password, fingerprint: full.data.fingerprint }
    let handledActiveStream = false
    scriptedReplies.push(async () => {
      const blocked = await importFile(encrypted, restoreOptions)
      assert.equal(blocked.status, 409)
      assert.match(blocked.data.error, /AI 正在运行/)
      handledActiveStream = true
      return "AI work complete"
    })
    await call("POST", "/xxzztai/api/ai/agent", JSON.stringify({ novelId, message: "Hold the restore" }))
    assert.equal(handledActiveStream, true)

    await api("PATCH", novelRoute, { title: "Title at restore time" })
    await api("PATCH", "/settings", { defaultContext: { contextBudget: 16000 } })
    await api("DELETE", `/providers/${provider.id}`)
    db.exec("CREATE TRIGGER backup_fixture_abort BEFORE INSERT ON chapters BEGIN SELECT RAISE(ABORT, 'fixture'); END")
    try {
      const failed = await importFile(encrypted, restoreOptions)
      assert.equal(failed.status, 500)
      assert.equal((await api("GET", novelRoute)).data.title, "Title at restore time")
      assert.equal((await api("GET", `/novels/${copyId}`)).status, 200)
      assert.equal((await api("GET", "/settings")).data.defaultContext.contextBudget, 16000)
      assert.equal(db.prepare("SELECT id FROM providers WHERE id=?").get(provider.id), undefined)
    } finally {
      db.exec("DROP TRIGGER backup_fixture_abort")
    }
    const restored = await importFile(encrypted, restoreOptions)
    assert.equal(restored.status, 200, JSON.stringify(restored.data))
    assert.equal(restored.data.preferences.global["xxzztai:theme"], "dark")
    for (const { name } of exportedTables) {
      const rows = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()
        .map(row => {
          // 展开成普通对象：node:sqlite 返回的是 null prototype 对象，深比较会不相等。
          if (name === "providers") return { ...row, api_key: "" }
          // 备份里的图像 Key 已被清空，恢复后按「同 baseUrl 就接回本机 Key」的规则填回。
          if (name === "app_settings") {
            const value = JSON.parse(row.value)
            return { ...row, value: JSON.stringify({ ...value, image: { ...value.image, apiKey: "" } }) }
          }
          return { ...row }
        })
      assert.deepEqual(rows, manifest.rows[name], `Full restore must round-trip ${name}`)
    }
    assert.equal(JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key='app'").get().value).image.apiKey, imageKey,
      "不设密码的整库恢复要接回本机图像 Key")
    assert.deepEqual(db.prepare('SELECT * FROM "archive_jobs"').all(), [], "恢复后队列应清空，避免重跑覆盖刚恢复的档案")
    assert.equal((await api("GET", novelRoute)).data.title, original.title)
    // 恢复整库要把图片写回 illustrations/，并清掉没人引用的旧图（副本那份）
    assert.deepEqual(await readFile(path.join(imageDir, imageName)), imageBytes, "整库恢复要把插图写回目录")
    assert.deepEqual((await readdir(imageDir)).filter(name => name.endsWith(".png")), [imageName], "恢复后已无人引用的图要被清掉")
    assert.equal((await api("GET", `/novels/${copyId}`)).status, 404)
    assert.equal((await api("GET", "/settings")).data.defaultContext.contextBudget, 12000)
    assert.equal(db.prepare("SELECT api_key FROM providers WHERE id=?").get(provider.id).api_key, providerKey)
    assert(!(await api("GET", "/providers")).data.items.find(item => item.id === provider.id).apiKey)
    const recoveryPath = path.join(path.dirname(dbPath), restored.data.recoveryFile)
    if (process.platform !== "win32") assert.equal((await stat(recoveryPath)).mode & 0o777, 0o600)
    const recovery = new DatabaseSync(recoveryPath, { readOnly: true })
    try {
      assert.equal(recovery.prepare("PRAGMA quick_check").get().quick_check, "ok")
      assert.equal(recovery.prepare("SELECT title FROM novels WHERE id=?").get(novelId).title, "Title at restore time")
      assert(recovery.prepare("SELECT id FROM novels WHERE id=?").get(copyId))
    } finally {
      recovery.close()
    }
    const plainPreview = await importFile(plain)
    const restoredPlain = await importFile(plain, { mode: "restore", fingerprint: plainPreview.data.fingerprint })
    assert.equal(restoredPlain.status, 200)
    assert.equal(db.prepare("SELECT api_key FROM providers WHERE id=?").get(provider.id).api_key, providerKey,
      "A redacted restore must keep a matching local credential")
    assert.equal(JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key='app'").get().value).image.apiKey, imageKey,
      "A redacted restore must keep a matching local image key")
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [])
    for (const { id } of (await api("GET", "/novels")).data.items) assert.equal((await api("DELETE", `/novels/${id}`)).status, 200)
    const empty = await exportFile({ scope: "all" })
    const emptyPreview = await importFile(empty)
    assert.equal(emptyPreview.status, 200)
    assert.deepEqual(emptyPreview.data.books, [])
    await api("POST", "/novels", { title: "Will be replaced by an empty library" })
    assert.equal((await importFile(empty, { mode: "restore", fingerprint: emptyPreview.data.fingerprint })).status, 200)
    await restart()
    assert.deepEqual((await api("GET", "/novels")).data.items, [], "Restoring an empty library should not seed sample books")
    assert.deepEqual(await readdir(imageDir).catch(() => []), [], "空库恢复后不该留下孤儿图文件")
    console.log("[dsh-xxzztai] backup smoke ok (full and selected export, duplicate import, copy import rollback, rewired relations and AI review, continued chat, all table data, older schema, damaged files, interrupted work, encrypted keys, recovery snapshot, atomic rollback, empty restore)")
  } finally {
    db.close()
  }
}
