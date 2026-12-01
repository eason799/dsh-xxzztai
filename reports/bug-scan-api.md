# API 路由层 bug 排查报告（参数校验 / 错误处理 / 边界条件）

- Task: #6 排查 API 路由层 bug
- 执行人: 青岚（执行）
- 时间: 2026-11-28
- 排查范围: `src/xxzztai/app/api/**/route.ts` 全部 88 个路由文件（build 生成 87 条路由，见 `npm run build` 输出 `routes 87`），并顺带核对了约定层与下游实现：`src/http.ts`、`src/xxzztai/lib/api-utils.ts`、`app/api/_lib/http.ts`、`app/api/_lib/settings.ts`、`app/api/_lib/providers.ts`、`app/api/_lib/text.ts`、`app/api/_lib/csv.ts`、`app/api/_lib/export.ts`、`app/api/ai/sse.ts`、`lib/ai/archive-queue.ts`、`lib/archive-jobs.ts`、`lib/db/chapter-versions.ts`、`lib/db/backup-file.ts`、`lib/db/backup.ts`、`lib/ai/provider.ts`、`lib/ai/balance.ts`、`lib/repo/atlas.ts`、`lib/repo/emergence.ts`、`lib/repo/chat.ts` 等。
- 源码改动: 无（只排查不修改）

## 总体结论

路由层整体质量较高：全部路由经 `handle()`（`lib/api-utils.ts:47`）统一包装 ensureReady / 参数解析 / 错误出口；鉴权由 `src/http.ts:54-63` 的 `rejection()` 全局处理，路由文件内不各自做 session，与约定一致；错误统一走 `ApiError` / `bad()` / `notFound()`，未发现吞错；入参校验大量复用 `_lib/http.ts` 的 `pickFields`/`pickEnum`/`requireString` 白名单机制，AI agent 路由还用 zod 严格校验（`ai/agent/route.ts:15-33`）；乐观并发（expectedUpdatedAt → 409）覆盖章节、角色、世界观、地点、伏笔、公理、事件、锚点、推演等实体；备份导入有大小上限（31MB < http.ts 32MB 上限）、指纹校验、restore 前置检查与 `BEGIN IMMEDIATE` 事务；txt 导入对自定义正则做了 ReDoS 静态拦截（`_lib/text.ts:77-117`）；CSV 导出有公式注入防护（`_lib/csv.ts:8-13`）。

以下为发现的问题，按严重程度排序。

---

## 中

### 1. 整库恢复（restore）与后台档案抽取队列无互斥，可能清库后又被抽取写回旧数据

- 文件: `src/xxzztai/app/api/backup/import/route.ts:32-34`；`src/xxzztai/app/api/ai/sse.ts:3-7`；`src/xxzztai/lib/ai/archive-queue.ts:45-62`
- 严重程度: 中
- 问题描述: restore 模式的前置检查只有 `hasActiveAiStreams()`，而该计数器只统计经 `sseResponse()` 跑的 SSE 流。档案抽取队列（`drainArchiveQueue` → `runJob` → `runArchiveExtract`）是后台直接调引擎，**不经 `sseResponse`，不计入 `activeStreams`**。restore 的 `importSnapshot` 会 `DELETE FROM` 全部表再重灌（`lib/db/backup.ts:453-459`）。如果用户在抽取队列还有 running/pending 任务时恢复整库，恢复清库后，还在跑的抽取会把旧作品的档案写进刚恢复的新库，产生跨书脏数据；队列收尾还可能继续认领已不存在的章节。
- 判断依据: 三处代码互相对照可确认计数缺口（`archive-queue.ts` 的执行路径完全不触碰 `activeStreams`），`runJob` 写档案发生在 restore 清库之后即落脏数据。
- 建议修法: restore 前置检查加一条「档案队列空闲」判断（例如给 `archive-jobs` 加 `hasRunningArchiveJobs()`，或复用 `draining` 标志暴露查询函数），不空闲时返回 409「后台正在抽取档案，请稍候再恢复整库」。

### 2. 时间线批量排布 PATCH 无事务包裹，中途校验失败会留下部分写入

- 文件: `src/xxzztai/app/api/novels/[id]/timeline/route.ts:39-54`
- 严重程度: 中
- 问题描述: `body.schedule` 数组在 for 循环里逐条「校验 + `repo.setChapterSchedule` 写库」。若第 5 条非法（章节不属于该作品 / 参数越界），前 4 条已经落库，整个请求却返回 400。客户端重试提交修正后的完整列表没问题，但「半成功」状态与同文件 `unitDays` 校验先行（第 25-31 行校验后才 `saveTimeline`）的风格不一致，也和项目里「整批导入必须是一个事务」（`import/apply/route.ts:40-51` 的注释）的既有约定相悖。
- 判断依据: 读该循环可确认校验与写库交错且无 `tx()` 包裹；对照 `import/apply`、`chapters/[id] PATCH`（`tx()` 内完成校验与写库，`chapters/[id]/route.ts:45-61`）可见这是偏离项目惯例的孤例。
- 建议修法: 把 schedule 循环包进 `tx(() => {...})`（`lib/db/index.ts:960` 的事务可重入），或先整体校验完所有条目再统一写入。

### 3. 两个路由把底层 error.message 原样回给客户端，违反内部错误不外泄的统一约定

- 文件: `src/xxzztai/app/api/providers/models/route.ts:58-61`；`src/xxzztai/app/api/ai/pricing/route.ts:10-11`
- 严重程度: 中
- 问题描述: `handle()` 的兜底（`lib/api-utils.ts:55-61`）和 `src/http.ts:190-195` 都刻意只回「服务器内部错误，请稍后重试」，注释明确写了「异常消息里可能带绝对路径、SQLite 原文或英文内部消息」。但这两个 catch 里对非 `ProviderError` 的异常执行 `bad(error.message, ...)` / `new ApiError(error.message, 502)`，把 fetch 的英文原文（如 `Failed to parse URL from <baseUrl>`、ENOTFOUND、ECONNREFUSED 等，可能带用户配置的 baseUrl）直接透传到界面。
- 判断依据: 与同层 `providers/[id]/balance/route.ts:10`（非 ProviderError 一律收敛成中文 502）对照，可见这两处是漏网之笔；`lib/ai/provider.ts:753-764` 已示范了正确写法（超时收敛中文、其余经 ProviderError 包装）。
- 建议修法: 对非 `ProviderError` 异常统一收敛为固定中文提示（「拉取模型列表失败，请检查 Base URL 与网络」/「官方单价获取失败，已有单价保持不变」），原始错误只进 `console.error`。

---

## 低

### 4. SSE 错误分支的 send 未包 try，流已取消/关闭时 enqueue 会抛出

- 文件: `src/xxzztai/app/api/ai/sse.ts:24-38`
- 严重程度: 低
- 问题描述: `start()` 里 catch 分支的 `send({type:"error"...})` 没有再包 try。当客户端已断开（`cancel()` 触发 → `controllerRef.abort()`）而生成器随后抛错时，对已关闭的 ReadableStream 调 `controller.enqueue` 会抛 TypeError，且这个抛出发生在 catch 块内、不会再被捕获。finally 里的 `controller.close()` 倒是有 try 保护，风格上不一致。
- 判断依据: 读代码可确认 catch 内 send 无保护；对照 finally 的防御性写法。
- 建议修法: catch 分支的 send 也包 try/catch（或抽一个 safeSend），错误时静默放弃即可——客户端已断开，错误事件本来也送不到。

### 5. `ai/task` 的 feature 未按白名单校验，任意字符串会以兜底预设跑一次真实模型调用

- 文件: `src/xxzztai/app/api/ai/task/route.ts:13-14`
- 严重程度: 低
- 问题描述: 路由只校验 `feature` 非空。`runTaskStream`（`lib/ai/engine.ts:650-702`）里 `resolvePreset` 对未知 feature 会兜底到 chat 内置预设（`lib/ai/prompts.ts:87-93`），`proseAction` 的 switch 走 default 返回 null——结果是一个 feature 拼错的请求照样发起一次模型调用并在 ai_logs 里记下未知 feature 值。同项目的 `ai/agent` POST 用 zod `writingPreset:z.enum([...])` 做了严格白名单，`_lib/http.ts` 也有现成的 `pickEnum`。
- 判断依据: 对照 `AI_FEATURES` 常量（`_lib/http.ts:211`）与 `resolvePreset` 的兜底逻辑可确认无校验路径。
- 建议修法: 在路由里用 `pickEnum(body, "feature", AI_FEATURES, "功能类型")`，非法值直接 400；顺带校验 `targetWords` 为非负数字。

### 6. world PATCH 可制造 parentId 环（locations 有环检测，world 没有）

- 文件: `src/xxzztai/app/api/world/[id]/route.ts:42-48`
- 严重程度: 低
- 问题描述: PATCH 只挡「父级是自身」和「父级不存在/不属于本作品」，没有沿父链检测环。A→B 之后再给 B 设 parent=A 即成环。地点侧的同类校验 `locationParentError`（`lib/repo/atlas.ts:58-71`）做了完整父链环检测并提示「地点父级形成循环」；世界观的读侧 `worldRows`（`lib/editor/world-tree.ts`）虽然对历史环做了兜底（注释自己写着 "including orphaned parents and legacy cycles"），但新写入不应继续制造环。
- 判断依据: 两处代码对照，地点有环检测而世界观没有。
- 建议修法: 给 world PATCH 复用环检测逻辑（沿 `parentId` 向上走，遇到自身即拒绝），与 location 保持一致。

### 7. `ai/agent/[id]` PATCH 缺乐观并发字段（同类实体都有 expectedUpdatedAt → 409）

- 文件: `src/xxzztai/app/api/ai/agent/[id]/route.ts:14-42`
- 严重程度: 低
- 问题描述: 全库其他可编辑实体（章节、角色、世界观、地点、伏笔、公理、事件、锚点、推演）的 PATCH 都支持 `expectedUpdatedAt` 冲突检测返回 409，agent run 的裁决/打回 PATCH 没有，两个并发裁决是 last-write-wins，先到的一方界面不会收到冲突提示。`supersedeRun`（`store.ts:58-75`）在同事务里做了候选级校验，但 run 级裁决没有对应保护。
- 判断依据: `grep expectedUpdatedAt`（12 处命中）里没有 agent run 路由。
- 建议修法: 与 `emergence/[id] PATCH` 一致，读 run 后比对 `expectedUpdatedAt`，不匹配返回 409。

### 8. providers POST 不挡掩码 apiKey（PATCH 有防护）

- 文件: `src/xxzztai/app/api/providers/route.ts:33-38`
- 严重程度: 低
- 问题描述: PATCH 路由（`providers/[id]/route.ts:45-48`）用 `isMaskedApiKey` 挡住前端回传的 `sk-****abcd` 掩码串，POST 创建路由没有这道检查，掩码串会被原样存进数据库当成真 Key。`lib/repo/chat.ts:218` 的 updateProvider 还有「空串表示不修改」的兜底，createProvider 没有。
- 判断依据: 对照两个路由的字段处理路径。
- 建议修法: POST 里对 `input.apiKey` 同样做 `isMaskedApiKey` 剔除。

### 9. providers 的 baseUrl 无 URL 格式校验（settings.image 同类字段有）

- 文件: `src/xxzztai/app/api/providers/route.ts:33-38`（POST）与 `providers/[id]/route.ts:33-36`（PATCH）
- 严重程度: 低
- 问题描述: `baseUrl` 任意字符串都接受；设置页的图像 baseUrl 有 `/^https?:\/\/\S+$/i` 校验（`_lib/settings.ts:102-107`）。填错格式的 baseUrl 只会在调用 `listProviderModels`/`streamCompletion` 时以 fetch 报错暴露（且经 #3 的透传把英文原文甩到界面上）。
- 判断依据: 两处代码对照。
- 建议修法: 非空 baseUrl 做 http(s) 格式校验，与 image 设置一致。

### 10. emergence run PATCH 的 candidates 数量无上限

- 文件: `src/xxzztai/app/api/emergence/[id]/route.ts:71-75`（配合 `sanitizeCandidates` 23-54 行）
- 严重程度: 低
- 问题描述: 候选数组逐条清洗但没有长度上限；对照 `ai/agent/[id]/apply` 的 selections 上限 100（`ai/agent/[id]/apply/route.ts:10`）。超长数组会被整份 JSON 序列化后写进 emergence_runs，单条记录可被撑得很大。
- 判断依据: `sanitizeCandidates` 与同类路由的上限机制对照。
- 建议修法: 仿照其他路由给 candidates 设上限（如 50），超限 400。

### 11. chapters PATCH 的 expectedUpdatedAt 未校验类型，非字符串一律 409 且提示误导

- 文件: `src/xxzztai/app/api/chapters/[id]/route.ts:48`
- 严重程度: 低
- 问题描述: 只判断 `!== undefined`，客户端传数字或 null（如 JSON 序列化失误）时 `number !== "iso字符串"` 恒成立，返回 409「章节已有新修改」，用户刷新重试也不会好，报错误导排障方向。其他实体（characters 等）同样只判 undefined，但章节是保存队列高频路径，最容易踩。
- 判断依据: 读比较逻辑；`lib/db/chapter-versions.ts:16-22` 的同类校验同样未查类型。
- 建议修法: 类型不符时返回 400「expectedUpdatedAt 必须是字符串」，或非字符串直接忽略该字段。

### 12. characters 的情绪权重校验 POST 与 PATCH 口径不一致

- 文件: `src/xxzztai/app/api/characters/route.ts:86-88`（POST）与 `characters/[id]/route.ts:76-82`（PATCH）
- 严重程度: 低
- 问题描述: POST 要求「写了 emotion 就必须显式传非零 emotionWeight」（缺省按 0 判失败）；PATCH 允许不传 weight 而沿用 `current.emotionWeight`。同一个「只改情绪文字」的操作，新建时必须多带一个字段，编辑时不用。
- 判断依据: 两段代码对照。
- 建议修法: 二选一统一：POST 也允许沿用（但新建无旧值，实际只能要求显式传），或把 POST 的报错信息说明「新建时必须同时给权重」——当前报错文案两条路由一致但语义不同，建议至少在 POST 文案里写明。

### 13. 非 SSE 的长耗时路由未链接 request.signal，客户端断开不取消上游调用

- 文件: `src/xxzztai/app/api/novel/[novelId]/illustrations/generate/route.ts:63-69`；`providers/[id]/test/route.ts:15`；`providers/[id]/balance/route.ts:9`
- 严重程度: 低
- 问题描述: 五条 SSE 路由都用 `linkedSignal(req, signal)` 把客户端断开联动到模型调用（`ai/sse.ts:55-59`），但插图生成（上游图像 API 可能几十秒）、连接测试（内部已有 20s 超时）、余额查询（15s 超时）没有接 `request.signal`。客户端取消等待后，上游调用仍会跑完、插图仍会落盘入库。
- 判断依据: 对照 SSE 路由的 signal 传递路径。
- 建议修法: 图像生成把 `AbortSignal.any([request.signal, …])` 传进 `generateImageBase64`；测试/余额有短超时，优先级更低。

---

## 已核查、确认无问题的重点项（抽样列举）

- **鉴权与 session 约定**: 全部 88 个路由均不含各自的鉴权逻辑，统一由 `src/http.ts:54-63 rejection()` + `handle()` 包装，与 host.ts 的 `/xxzztai` 前缀注册一致。
- **错误出口**: 未发现裸 `try{}catch{}` 吞错后返回 200 的路径；`lib/repo/chat.ts:399-403` 的 ai_logs 写失败是有意降级并留痕（失败计数），不算吞错。
- **乐观并发**: `expectedUpdatedAt` 在 characters/world/locations/foreshadows/axioms/emergence events/anchors/runs 的 PATCH 中均先查后写且中间无 await（Node 单线程下原子），章节 PATCH 更是在 `tx()` 内完成校验+写入（`chapters/[id]/route.ts:45-64`），正确。
- **SSE 取消链**: 5 条 SSE 路由（chat/agent/task/codex/emergence）+ 3 条辅助 SSE（archives extract、snapshots generate、sync-outline）全部经 `linkedSignal` 把 `request.signal` 与流取消联动；`src/http.ts:175-177` 在连接关闭时 abort Request。agent run 的 finally 会把 running 状态收敛为 aborted 并落账（`agent/run.ts:152-158`）。
- **分页边界**: `chat/sessions/[id]/messages GET` 对 limit 做 1–100 整数校验、beforeId 游标无效返回 400（`messages/route.ts:26-31`）；`listMessagesPage` 用 rowid 翻页正确（`repo/chat.ts:98-120`）。
- **备份导入**: 415 前置头检查、大小双上限（路由 31MB / decode 再查）、sha256 指纹防「预览后文件已变」、restore 检查 SSE 活流（缺口见中#1）、copy 分支有事务、restore 有恢复快照与 `PRAGMA defer_foreign_keys`（`lib/db/backup.ts:444-459`）。
- **ReDoS 防护**: txt 导入的嵌套量词/多选分支静态拦截 + 匹配次数 guard（`_lib/text.ts:77-117, 137-153`）。
- **请求体上限**: `src/http.ts:81-83` 32MB 全局上限，覆盖 backup 31MB 与 20MB txt 等场景。
- **脱敏**: provider 与图像 apiKey 出参一律掩码（`_lib/providers.ts`、`settings/route.ts:12-17`）；导出文件名、CSV 公式注入、错误消息中的绝对路径均有防护。
- **排序/重排**: axioms PUT 只处理本作品 id（`repo/emergence.ts:77-84`）；codex-order 校验同组同层（`codex-order/route.ts:21-29`）。

## 统计

- 已核查路由文件: 88 个（`src/xxzztai/app/api/**/route.ts` 全量），含 140 个 method handler
- 报告条目: 3 条中、10 条低（#4–#13）
- 修改源码: 0 处
