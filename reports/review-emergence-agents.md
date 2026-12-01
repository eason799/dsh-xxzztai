# 涌现推演（角色智能体）专项审核报告

- 审核对象：`涌现推演` 全链路——世界公理 / 叙事重力锚点 / 逐角色提议 / 反应回合 / 聚合裁决 / 候选裁决 / 正典事件流 / 回写角色卡
- 工作目录：`C:\Users\Admin\Desktop\dsh\dsh-xxzztai-main0.6`（`package.json` v0.13.4，branch `master`）
- 审核方式：逐文件通读（面板 1817 行、引擎涌现段 605 行、数据层 426 行、9 个路由文件、上下文装配与硬契约），并实跑构建与测试；**未修改任何源码**。
- 结论口径：数据半截/丢失 > 功能承诺失效 > 误导性文档 > 体验细节。

## 0. 实跑基线（先给结论的环境事实）

| 命令 | 结果 | 备注 |
| --- | --- | --- |
| `node scripts/build.mjs` | 0 | 本机 PATH 无 `node`，用 harness 自带 v24.21.0 |
| `node scripts/check.mjs` | 0 | `[dsh-xxzztai] check ok` |
| `node scripts/smoke.mjs` | 0 | 含涌现提案档位、事件锚点与回写、幂等回写 |
| `node scripts/check-i18n.mjs` | 0 | `dict keys: 3563, used CJK keys: 2313, missing: 0` |

**基线是绿的，但下面 1.4 / 2.12 两处正好落在现有测试与 i18n 闸门的盲区里**——它们是「绿测试保护不到的回归面」。

## 1. P1：功能承诺失效或留下半截数据（4 条）

### 1.1 采纳链路三步非原子 + 失败不刷新 → 候选「已采纳」，正典里没有这条事件

`src/xxzztai/components/emergence/EmergencePanel.tsx:916-976`

一次「采纳为正典」实际发三个请求：

1. `PATCH /api/emergence/:id` 把整份 `candidates` 里该条 `decision` 改成 `adopted`（`:924`）；
2. `POST /api/emergence/events` 建正典事件（`:926`）；
3. `POST /api/emergence/events/:id/apply` 回写角色卡（`:946`）。

第 2 或第 3 步失败时，`catch` 只弹 toast（`:971-975`），**不刷新 `emergenceApi`**。此时库里的 run 已是 `decision: "adopted"`，而面板拿的还是旧快照，卡片仍显示「采纳 / 弃用」。作者再点一次：

- `latest`（`:922`）仍来自旧快照 → 带着旧的 `expectedUpdatedAt` → 服务端 409「推演已有新修改，请刷新后重试」；
- 但**面板没有任何刷新入口**（全文无手动 refresh 按钮、无 `.error` 读取），只能整页重载；
- 重载后该候选渲染成「已采纳」（`CandidateCard:180`），采纳按钮随 `decided` 隐藏（`:243`）——**这条正典永久补不回来，作者也无从知道少了它**。

反向还有一类：两个标签页同时对同一轮不同候选走第 1 步，各自用「自己读到的」`updatedAt`，两次 `PATCH` 都通过，`candidates` 是整份回写 → 先者的 decision 被静默覆盖。

**建议**：服务端提供单事务端点 `POST /api/emergence/:id/adopt`（在同一个 `tx()` 内完成「写 decision + 建事件 + 回写」，失败整体回滚）；或至少三件事顺序改成「先建事件、再标 decision」，并在 `catch` 里 `refreshAll()`。仓库里 `chapters/[id]/route.ts:45-61` 已经是「读-校验-写」包在一个事务里的写法，涌现侧应照这个模式对齐。

### 1.2 `fromEventId` 在推演成功后被清空 → `parentEventId` 实际上永远写不进去，README 承诺的「重推接回因果链」已失效

`EmergencePanel.tsx:902`、`930-932`、`1080-1085`

- `rerunFrom()`（`:1080-1085`）设置 `fromEventId`，`startRun()` 把它送给服务端做「只取该事件及之前的事实」（`engine.ts:1751-1755`）；
- 但推演成功后第 902 行执行 `setFromEventId(null)`；
- 而 `decide()` 写事件时把 `parentEventId` 取自**这个已被清空的组件状态**（`:932`）；
- `EmergenceRun` 类型里没有 `fromEventId` 字段（`lib/types.ts:725-741`），服务端也不落库，起点只活在 UI 里。

结果：**走正常路径（点「从此节点重推」→ 推演 → 采纳）产出的正典事件，`parentEventId` 一律为空**。事件流里「起因」永远不显示，`sift` 的「接在一条正典事件之后，因果链可追溯」信号（`lib/emergence/sift.ts:92-94`）也永远不亮，节点视图因此少一档信号。

而 `README.md:249`（v0.12.7 第 ③ 项）明写「采纳写 `parentEventId`，重推出来的事件接回原因果链」——现在是**文档与实现相反**。

同一处还有个反向污染：作者在事件流点「从此节点重推 X」后没跑，而是切回推演页去裁决**另一轮旧推演**的候选，该事件会被错挂成 X 的子事件，错误因果链随后进入 `formatCanonEvents` 的输入，污染下一轮推演。

**建议**：`emergence_runs` 增加 `from_event_id` 列（迁移一条 ALTER），`createEmergenceRun` 时存下，`decide()` 读 `run.fromEventId`；顺便让面板在推演成功后**不清**这个「本轮起点」而改由 run 承载。补一条回归断言：重推 → 采纳 → `GET /emergence/events` 的 `parentEventId` 等于起点。

### 1.3 改过回写清单后 `effectsAppliedAt` 不重置 → 「回写到角色」按钮永久消失

`src/xxzztai/app/api/emergence/events/[id]/route.ts:26`、`lib/repo/emergence.ts:313`、`EmergencePanel.tsx:1370`

- PATCH 白名单允许改 `effects`（`"json"`），**但不把 `effectsAppliedAt` 置回 `null`**；
- `applyEmergenceEventEffects()` 第一行就是 `if (event.effectsAppliedAt || event.effects.length === 0) return {applied:[]}`；
- 面板也在 `!event.effectsAppliedAt` 时才渲染「回写到角色」按钮。

于是：作者发现回写清单里角色名写错了 / 想加一条认知，改完保存——**按钮消失，接口空转，角色卡永远收不到这次修正，界面没有任何提示**。这是典型的「点了没反应」，而且不可逆（只能删事件重建）。

**建议**：PATCH 里当 `effects` 实际变化时把 `effectsAppliedAt` 一并置 `null` 并回显（作者要重新确认一次回写是合理的）；或让 apply 比对 effects 指纹而不是只看时间戳。

### 1.4 推演失败 / 中止路径不计费、不写 `ai_logs`

`src/xxzztai/lib/ai/engine.ts:2019-2045` vs `:2065`

四条提前 `return` 全部**早于** `addAiLog` / `recordAiTokens`：

| 位置 | 场景 | 已经真实发生的调用 |
| --- | --- | --- |
| `:2019-2026` | 第二次仍被截断 | 至少 2 次聚合（含一次精简重试） |
| `:2028-2036` | 连续两次不是合法 JSON | 同上 |
| `:2038-2045` | 候选全被消毒掉 | 逐角色 N 次 + 聚合 1 次 |
| `sse.ts:45-54` | 作者点「中止」 | 已发出的全部调用 |

叠加 `:1812-1817` 累积的 `spentPrompt/spentCompletion`：一次「谨慎档 4 人提议失败 → 聚合被截断」的推演可能烧掉 5 次调用，而账单、`ai_logs`、今日 token 统计**全是 0**。

这与 v0.12.6 修的「逐角色调用不计入费用」是同一个问题的另一半：那次只修了成功路径。`smoke.mjs:2088-2110` 已经为 task 路径立了「失败调用也要记账」的回归断言，涌现侧缺对称的一条。

**建议**：把结算与 `addAiLog(status: "error" | "cancelled")` 收进 `try/finally`，或在每个 `return` 前调统一的 `finishUsage()`；中止路径记 `status: "error"` + `error: "已取消"`（口径与本仓库既有失败记录一致）。

## 2. P2：会被作者感知到的正确性 / 一致性问题（8 条）

### 2.1 角色提议会跨章携带：`priorProposals` 没有章号窗

`engine.ts:1795-1798`、`:1893`

```ts
for (const run of listEmergenceRuns(params.novelId).slice().sort(...))
  for (const proposal of run.proposals ?? []) priorProposals.set(proposal.character, proposal);
```

`listEmergenceRuns` 不按章节过滤，`priorProposals.get(agent.name)` 被直接拼进 `formatAgentCard` 的「上轮你提出的行动」。于是：写第 5 章的推演时，角色可能带着第 40 章那轮提议里「他打算做的事」上场；作者从更早的 `fromEventId` 分叉重推时同样如此。

这和 v0.12.7 修掉的「全书级推演时角色仍带着后文认知」是同一族问题（角色底牌的章号窗），只是那次的 `isChapterWindowActive` 只覆盖了 cognition / memories / debts，漏了这条跨轮记忆。

**建议**：按 `run.chapterId` 反解全书序号，只取 `index <= chapterIndex` 的 run（未绑章的 run 视为全书级、按最后一章处理），与 `formatAgentCard` 的口径对齐。

### 2.2 首屏接口失败 = 永久骨架屏或假空态，且从不读 `error`

`EmergencePanel.tsx:835`、`1257-1261`、`1306-1307`、`1396-1397`、`1643-1644`、`1479`

`loaded` 只看 `data !== undefined`；`useApi` 失败时只写 `error`（`lib/client/api.ts:104-107`），而**全文没有任何 `*Api.error` 的渲染**。后果分两类：

- `emergence / axioms / anchors` 任一失败 → 四个视图永远停在 `<Skeleton>`，无原因、无重试；
- `tree / characters / foreshadows` 失败更隐蔽：`toItems` 回落成 `[]`，于是角色视图显示「还没有角色卡」、节点视图显示「还没有够分量的节点」——**有资料却被断言没有**。

**建议**：`loaded` 改成三态（loading / error / ok），error 渲染已有的 `InlineError`（`components/outline/form-kit.tsx`）并 `onRetry={refreshAll}`。角色视图补 `loaded` 门（现在 `:1479` 无门，首帧必闪一次空态）。

### 2.3 「对 AI 隐藏」的角色仍提供「只让他上场」→ 必然 400

`EmergencePanel.tsx:1485`、`1576-1581`；服务端 `app/api/ai/emergence/route.ts:33-36`

上场芯片按 `aiVisible` 过滤（`:1165`），但角色视图遍历全部角色（`:1485`），每张卡都渲染「只让他上场」。点了之后推演页显示「已选 1 人」却看不到任何选中芯片，点「开始推演」被拒：`上场角色不存在、对 AI 不可见，或不属于该作品`。作者只会理解成「功能坏了」。

**建议**：`aiVisible === false` 时禁用该按钮并加 `title`/tooltip 说明；或把它改成「先设为对 AI 可见」。

### 2.4 手动注入认知：无章号窗、静默覆盖同主题旧条目、无乐观锁

`EmergencePanel.tsx:1087-1106`

- 构造的 `CognitionEntry` 只有 `id/topic/content/certainty/note`，**缺 `fromChapter`**。而事件回写会自动落 `fromChapter`（`repo/emergence.ts:349`）。于是作者为「第 20 章才知道」注入的认知，从第 1 章起就进入写作上下文——**作者自己的工具把信息不对称打破了**。
- `cognition: [...filter(topic !== topic), entry]` 会静默删掉同主题旧条目（连同它的章号窗），无确认。
- PATCH 未带 `expectedUpdatedAt`，会盖掉角色卡编辑器在别处的并发修改。

**建议**：表单加「从第几章起 / 到第几章止」（复用卡片编辑器里已有的章号窗控件）；同主题覆盖前二次确认；带上 `expectedUpdatedAt: character.updatedAt`。

### 2.5 乐观锁是 check-then-write，未放进事务

`emergence/[id]/route.ts:70-75`、`emergence/events/[id]/route.ts:60-65`、`axioms/[id]/route.ts:24-29`、`emergence/anchors/[id]/route.ts:23-28`

四处都是「先 `get`，再 `await readBody`，再比较，再 `UPDATE`」，没有 `UPDATE ... WHERE updated_at = ?` 也没有事务。`await` 是真会让出事件循环的，两个并发请求可以都通过校验。

对比 `chapters/[id]/route.ts:45-61`：同一个仓库里，章节的乐观锁是**包在 `tx()` 里**的。涌现侧是「有锁的形状，没有锁的效果」。

**建议**：照 chapters 的写法，把「取当前值 + 比 `expectedUpdatedAt` + 写入」包进 `tx()`；或改条件更新并检查 `changes === 0` 回 409。

### 2.6 `sanitizeCandidates` 没有条数上限，与注释和生成侧都不一致

`emergence/[id]/route.ts:23-61`

注释写着「长度上限与生成侧 `normalizeEmergence` 对齐」，字段截断与 `cleanList` 确实对齐了，**但漏了候选总条数**：生成侧有 `if (candidates.length >= 4) break`（`emergence-extract.ts:179`），PATCH 侧循环没有。一次 `PATCH` 可以在 32MB body 内写进任意多条候选，`emergence_runs.candidates` 膨胀，`GET /api/emergence` 全量返回 → 面板直接卡死。

**建议**：循环末尾补 `if (candidates.length >= 4) break;`（或改「超过 4 条直接 400」，裁决回写时不该凭空多出候选）。

### 2.7 公理 / 事件的标题与正文无长度上限，且推演 prompt 全文注入

`axioms/route.ts:33-43`、`emergence/events/route.ts:58-72`；注入端 `engine.ts:1514`、`:1528`

同为「涌现约束基座」的三类资源，只有锚点有 80 / 400 字上限（`anchors/route.ts:32-37`）。公理 `content` 与事件 `description` 可无限长，而 `formatAxioms` / `formatCanonEvents` 是逐条**全文**拼进 prompt（`context.ts:882`、`909` 才用 `preview`）——单条就能吃光 prompt 预算，与 1.4 叠加时成本完全不可见。

**建议**：给 axioms 的 `title/content`、events 的 `title/description/causality/worldDelta` 加与锚点同量级上限；`formatAxioms` 改用 `preview(..., 140)`（与 `context.ts` 口径一致）。

### 2.8 英文界面会露出中文：`EMERGENCE_PROPOSAL_TRUNCATED_MESSAGE` 无英文条目

`lib/ai/emergence-extract.ts:289-290` → `engine.ts:1905`、`:1952` → 渲染于 `EmergencePanel.tsx:1247`

`scripts/check-i18n.mjs` 报 `missing: 0`，因为它只扫 `tr("字面量")` 与 `new ApiError/bad/notFound` 的形态；这条是通过 `yield { detail: 常量 }` 下发的，**闸门结构性扫不到**。同族的 `EMERGENCE_TRUNCATED_MESSAGE` 已收录于 `en/emergence.ts:134`，只漏了提案那条。

**建议**：补 `en/emergence.ts` 条目；更根本的是让脚本也扫 `lib/ai/*.ts` 里出现的 CJK 常量（或建「进度文案白名单」并强制校验）。

## 3. 低（6 条，按需处理）

1. **`parentEventId` 只防自指，可成环；删父事件不清理子引用**：`events/[id]/route.ts:42-51` 只判 `=== selfId`；`repo/emergence.ts:293-295` 的 DELETE 不处理子事件，`parent_event_id` 又无外键（`db/index.ts:90`）。B→A 之后再把 A 指向 B 即可成环；删 A 之后 `sift.ts:92` 仍给「因果链可追溯」加分。建议 PATCH 前沿父链走一遍（命中自身即 400），DELETE 在同一事务里把子事件置 `null`。
2. **`str|null` 空串绕过归属校验 → 500**：`_lib/http.ts:128-130` 原样保留 `""`，`belongsToNovel("")` 因 falsy 直接放行（`events/route.ts:32-36`），随后 `chapter_id=''` 撞外键，返回「服务器内部错误」。前端 `draft.chapterId || null` 规避了，脚本 / agent 工具路径中招。建议在 `pickFields` 的 `str|null` 分支把 `""` 归一成 `null`。
3. **中止与已落库 run 的竞态**：`run.ts:106-110` 的 `catch` 一律返回 `aborted`，即使此前已收到 `save-emergence` 的 `run`。此时服务端已落库并计费，面板按「已中止」处理且不刷新，重载后凭空多出一轮。建议 `catch` 里 `if (run) return { ok: true, run }`。
4. **「只看张力节点」会隐性吞事件**：`sift.ts:120-122` 先 `score>=3` 再 `sort` 再 `slice(0,8)`，`tensionIds` 取自这 8 条（`EmergencePanel.tsx:1114`）——分数够但排第 9 名之后的事件在张力视图里永久不可见，而空态文案只说「分数够了才会出现」。建议 `tensionIds` 用未截断的集合，`nodes` 只用于展示排序。
5. **可访问性**：推演进度（`1244-1249`）不是 live region，读屏用户听不到「角色提议：X / 反应回合：X」；`kit.tsx:613-648` 的 `Segmented`（五个视图 + 三档干预）只有背景色表示选中，无 `aria-pressed`/`role="tab"`。超长公理标题与「可展开方向」（`:1462` 硬截 18 字）无 `title`/tooltip。
6. **`meta.runId` ≠ `run.id`；`PUT /api/axioms` 重排无锁**：前者 `uid("run")` vs `createEmergenceRun` 的 `uid("emrun")`（`engine.ts:1728` vs `repo/emergence.ts:189`），按 runId 关联日志会断；后者只写传入 id，未传入的保留旧 `order_index` 可能与新序号相撞，且刷新全表 `updated_at`，会让别处正在编辑的公理 PATCH 撞 409。

## 4. 机制与「剧情」层面的复核（设计判断，不是缺陷）

这一层我按「作者能不能信任它推出来的剧情」来评。

**站得住的部分（这轮的机制是自洽的，且比同类实现克制）**

- **信息不对称是真的**：`publicContext` 用 `publicFactsOnly` 把 L0 硬契约里的债、以及「翻旧账」里的角色重记忆都收窄到公开条目（`context.ts:956-958`、`:332`），单个角色拿不到别人的私事；聚合器才看全量。这条隔离有 smoke 断言兜着。
- **反应回合是同一份公开快照**：`publicSnapshots` 在循环外取（`engine.ts:1922`），并明确排掉自己那条；`applyEmergenceReaction` 里 `hold` 必须沿用原动作，不许借反应偷偷换目标（`emergence-extract.ts:229-235`）。这是「角色自主性」最容易写成假的环节，这里是真做了。
- **锚点不进入单个角色底牌**：`formatAgentCard` 不含 anchors，`publicContext` 又 `includeAxioms: false`；只在聚合裁决与写作上下文里出现（smoke 断言 `叙事重力锚点` 出现在 prompt）。符合「软约束、角色不该知道作者要什么」的设计意图。
- **回写是代谢而不是只追加**：同层旧记忆降 1 权重并标「已被重解释」，显式悬置的保持「悬而未决」；关系债按「对象 + 类别」覆盖；临时情绪每个正典事件 -1 格，且本次刚写入的不掉格（`repo/emergence.ts:369-376`、`:409-418`）。
- **失败降级得体**：单个角色提议失败跳过而不是报废整轮，全失败才退回单次推演，并在阶段提示里说明。

**值得再想一层的设计风险**

1. **「采纳」是唯一回滚不了的按钮，但它现在是三步非原子操作**（见 1.1）。在题材上这等于「确认用某个版本的剧情替换世界」——这是本产品最重的写操作，值得一个单事务端点，而不是靠前端串三个请求。
2. **重复采纳没有去重**：同一候选在两个标签页各采纳一次会生成两条正典事件（`emergence_events` 无 `(run_id, candidate_id)` 唯一约束）。正典重复会直接污染后续推演的初始条件。
3. **`actors` 是自由文本，改名即断链**：`actors: "str[]"` 只校验是字符串数组，`applyEmergenceEventEffects` 按 `name/aliases` 精确匹配（`repo/emergence.ts:330-336`）。角色改名后旧事件全部 `skipped`，配合 1.3 就是「改不了也补不上」。
4. **筛选器的「值得展开」是规则版且只看结构字段**：`worldDelta` 长度 ≥16 就 +2、`effects` 非空就 +2（`sift.ts:62-85`）。它评的是「这条事件写得够不够具体」，不是「这条剧情够不够好看」。当前文档口径（`README` 只说「规则版筛选」）是对的，但节点视图的措辞容易让作者误读成质量评估。

## 5. 建议的最小修复批次

**第一批（数据正确，优先做）**

- 1.1 采纳链路单事务化（或至少加法：先建事件→再标 decision；`catch` 里 `refreshAll()`）。
- 1.2 `fromEventId` 落到 run 上，`decide()` 读 `run.fromEventId`；同步修 README 或修实现，二者不能再相反。
- 1.3 PATCH `effects` 时重置 `effectsAppliedAt`。
- 1.4 失败 / 中止路径结算用量并写 `ai_logs`。

**第二批（体验与一致性）**

- 2.1 `priorProposals` 加章号窗；2.2 三态 `loaded` + `InlineError`；2.3 隐藏角色禁用「只让他上场」；2.4 注入认知补章号窗与乐观锁；2.6 候选条数上限；2.8 补英文条目。

**第三批（卫生）**

- 2.5 乐观锁入事务；2.7 长度上限 + `preview`；第 3 节 6 条按容量排。

## 6. 建议补的回归断言（都能在 `scripts/smoke.mjs` 里落地）

1. 「重推 → 采纳」后 `GET /emergence/events` 的 `parentEventId` 等于起点 id（护 1.2）。注意：`smoke.mjs:1157-1162` 目前只直接 `POST /emergence/events { parentEventId }`，验的是「字段能存」，**没走「推演产出 → 面板采纳」这条真实路径**，所以它抓不到本缺陷；修好后应断言 `GET /emergence/:id` 返回的 run 上带有起点字段，再断言事件承接了它。
2. 采纳链路第 2 步失败（例如让 title 超长触发 400）后，run 的该候选 `decision` 不得是 `adopted`（护 1.1）。
3. `PATCH events { effects }` 之后 `effectsAppliedAt` 为 `null`，且 `POST /apply` 能真正落库（护 1.3）。
4. 谨慎档 4 人提议全部截断时，`GET /stats` 的 `aiCalls` 增加（护 1.4，与 `smoke.mjs:2088-2110` 对称）。
5. 写第 3 章推演时，上一轮「绑定第 20 章」的 run 的提议不得出现在角色底牌里（护 2.1）。
6. `PATCH /emergence/:id { candidates: [5 条] }` 被拒或截到 4 条（护 2.6）。
7. `check-i18n.mjs` 增加一条：`lib/ai/*.ts` 里以常量形态下发的 CJK 字符串必须在词典里（护 2.8）。

---

**总体判断**：机制层的设计是这轮最扎实的部分——信息不对称、反应回合、锚点隔离、回写代谢都真实落地且有断言护着。真正拖后腿的是**「采纳」这条最重的写路径只有前端串三个请求**，以及**失败路径不计费**这两处工程收尾；再叠加 `fromEventId` 被清空导致 README 承诺失效，这三条是本轮必须修的。其余为一致性与体验问题，可分批清。

> 本报告只做审核，未改动任何源码；如需我按第 5 节批次落地，请指定批次（改完会跑 `npm test`、bump 版本并给出 diff）。
