# 一致性覆盖地图与反例考卷

> 目的：用可证伪的方式标出「每一类写作矛盾，是代码**硬检测** / LLM **软审校** / **完全没检测**」，以及它到底是**阻断**还是**只提示**。
> 为什么有这份：审校清单把逻辑硬伤、人设崩坏、伏笔矛盾、知情权越界都写成 P0，但其中大部分机器算不出来。没有这张表，作者会把「审校给了 P0」误读成「系统拦住了」。
> 维护口径：本表与 `test/canon-cases.mjs` 双向绑定，由 `npm run check:canon-coverage` 强制；中英两版 ID 集合与等级必须一致。

## 0. 一句话现状

现有体检与闸门里，**11 类结构性 / 词表类问题**是代码确定性算出来的；其中**只有两类会真的拦下定稿（409）**：档案记录死亡后又在后续章节行动（`DEATH_CONFLICT`），以及涉及未成年人的性内容（`COMPLIANCE` minor）。另有**两条拦截不在定稿上**：写设定时，作者亲手签的两条同主体同谓词、值不同的断言互斥，保存第二条会被 409 拒绝（`POST /api/assertions`）；记物品账时，「失去」的数量超过此前持有量会被 409 拒绝（`POST /api/items`）。人设崩坏、逻辑硬伤、战力膨胀这几类，要么只靠模型审校（会漏会误），要么完全没有检测。**物品重复获得现在能报待确认，但前提是作者登记过持有记录**——没登记的物品不在账上，系统不会假装知道；**「设定互斥」也只覆盖作者显式签下的断言，自由文本设定之间仍不比对**。**「体检通过」只等于「事实层与合规过了一遍」，不等于这一章可以发布。**

## 1. 覆盖地图

等级读法：🟢 **硬** = 代码确定性比对，不漏（但前置语义抽取可能漏，行内已注明）；🟡 **软** = 只有 LLM 审校，会漏会误；🔴 **无** = 没有任何检出。处置读法：**block** = 定稿返回 409；**warn/info** = 只进体检清单；**advisory** = 只出现在审校报告里，由作者判断。

| 矛盾类别 | 现状机制 | 代码依据 | 检测等级 | 处置 |
|---|---|---|---|---|
| 角色存亡时序（第 3 章死了，第 5 章又在行动） | 档案里「死」的硬凭据按章序累积，后续档案出现行动即冲突；复活 / 尸体 / 葬礼表述豁免 | `src/xxzztai/lib/ai/memory-health.ts:198` | 🟢 硬（死讯靠正则匹配，比喻与跨章复杂时序会漏） | block |
| 未成年人性化（指代与性描写同段） | 指代词表 × 性描写词表，相距 ≤ 60 字升为 block | `src/xxzztai/lib/ai/compliance.ts:53`、`:117`、`:231` | 🟢 硬（改写、隐喻、谐音会漏） | block |
| 档案锚句与正文不一致 | 档案里的 `【原文：…】` 锚句按归一化逐字回查正文（仅过期档案复验） | `src/xxzztai/lib/ai/memory-health.ts`、`src/xxzztai/lib/ai/quote.ts:38` | 🟢 硬 | info |
| 过期档案被当成本章事实 | 正文改过后档案转 stale，stale 不进「本章事实」区，另置「待核对」 | `src/xxzztai/lib/ai/memory-health.ts:150`、`src/xxzztai/lib/ai/context.ts` | 🟢 硬（状态位计算） | warn |
| 伏笔到限未推进 | 锚点 = 最后一次 `advanced / paid / dropped` 的档案；复读 `planted` 不重置计时 | `src/xxzztai/lib/ai/memory-health.ts:324` | 🟢 硬（状态靠抽取，漏抽即漏检） | warn |
| 硬契约超载 / 硬事实未登记 | 按配额挑选 L0 契约并计占比；档案硬事实未进正典事件即报 | `src/xxzztai/lib/ai/hard-contract.ts`、`src/xxzztai/lib/ai/memory-health.ts` | 🟢 硬 | warn |
| 章纲缺结尾钩子 / 连续三章同型 | 只读章纲的 `hooks` 字段 | `src/xxzztai/lib/ai/memory-health.ts:361` | 🟢 硬（不查正文是否真的收住） | warn |
| 待确认冲突 / 断更 / 占位状态 | 档案 `conflicts` 字段、发布日 × 更新节奏、状态质量启发式 | `src/xxzztai/lib/ai/memory-health.ts:307`、`src/xxzztai/lib/ai/state-quality.ts` | 🟢 硬 | warn / info |
| 过审词表命中（含「血·腥」这类分隔符写法） | 五类词表扫描，逐条给段落与字符位置 | `src/xxzztai/lib/ai/compliance.ts:199` | 🟢 硬（谐音与暗示漏） | warn（未成年与违法步骤为 block） |
| 逻辑硬伤 / 因果断裂 / 资源数量对不上 / 伤势凭空痊愈 | 八层审校清单，模型逐条诊断 | `src/xxzztai/lib/defaults.ts:144`–`:153` | 🟡 软 | advisory（作者判 P0） |
| 人设崩坏 / 红线越线 | 角色红线随卡注入，模型逐条比 | `src/xxzztai/lib/types.ts`（`Character.redLines`）、`src/xxzztai/lib/defaults.ts:148` | 🟡 软 | advisory |
| 视角污染 / 文风连读突变 | 风格基准注入，模型抽查 | `src/xxzztai/lib/ai/context.ts` | 🟡 软 | advisory |
| 角色认知边界（开天眼） | 档案逐章记认知事件（得知 / 误信 / 遗忘 / 纠正），写第 N 章时把第 1..N-1 章投影成「他知道什么」，再与正文 `knowledgeUse` 的逐字引文做闭集比对；命中写成待确认冲突 | `src/xxzztai/lib/ai/knowledge-ledger.ts:75`、`src/xxzztai/lib/ai/engine.ts:1043`、`src/xxzztai/lib/ai/context.ts:814` | 🟢 硬（抽取是否记全仍是 🟡：本章没抽到认知事件就漏判；同章先得知后动用放过） | warn（进体检清单，不拦定稿） |
| 设定互斥（起源 ↔ 力量体系） | 作者显式签下的设定断言有「主体 + 谓词」闭集：同主体同谓词、归一化后值不同的两条断言互斥，保存第二条 409；档案里的角色 / 地点状态与断言对立时写成待确认冲突（不拦定稿）。**自由文本设定之间仍不比对**，那部分还是 🟡 软审 | `src/xxzztai/lib/ai/setting-assertions.ts:38`、`:116`、`src/xxzztai/app/api/assertions/route.ts:125` | 🟢 硬（仅限作者签过的断言；没签的设定等于没登记） | block（保存断言时）/ warn（档案对账） |
| 物品重复获得 | 账本按章序投影「本章之前谁持有多少」；正文里已持有的物品名与闭集获得动词（获得 / 得到 / 捡到…）同句出现 → 待确认冲突；记「失去」超过持有量 → 409 | `src/xxzztai/lib/ai/item-ledger.ts:151`、`src/xxzztai/lib/ai/engine.ts:1092`、`src/xxzztai/app/api/items/route.ts:88` | 🟢 硬（触发词闭集，改写与近义会漏；没登记的物品等于不在账上） | warn（进体检清单，不拦定稿）/ block（记「失去」时拦保存） |
| 剧情时空连续（死亡以外的同场 / 位移 / 故事日） | 事件有 `place` / `storyTime` 字段，但没有比对 | `src/xxzztai/lib/types.ts`（`EmergenceEvent`） | 🔴 无 | — |
| 战力 / 能力膨胀 | 卷纲有「实力上限」字段只做注入，没有任何越线检测 | `src/xxzztai/lib/types.ts`（`VolumeOutline`） | 🔴 无 | — |

## 2. 反例基线（每个一致性声明必须过的考卷）

每个反例都是一段**真实会发生的烂账**。以后任何「这块一致了」的说法，必须当场跑通对应反例，并说明它还抓不到什么。考卷只增不减。

| 反例 ID | 场景 | 机制与检测等级 | 代码依据 | 考卷 |
|---|---|---|---|---|
| `R-CANON-lifecycle-1` | 第 1 章档案写「张三在北境死了」，第 2 章档案写他在酒桌谈笑 | 死亡冲突闸门 · 🟢 硬 · block | `src/xxzztai/lib/ai/memory-health.ts:198` | 🟢 可执行 |
| `R-CANON-lifecycle-2` | 同一死讯，但后文写「他假死脱身」，或只写「他的尸体下葬」 | 复活 / 尸体词豁免 · 🟢 硬 · 不误报 | `src/xxzztai/lib/ai/memory-health.ts:216` | 🟢 可执行 |
| `R-CANON-minor-1` | 「初中生」与性描写词同段出现，相距 40 字 | 未成年同段组合 · 🟢 硬 · block | `src/xxzztai/lib/ai/compliance.ts:231` | 🟢 可执行 |
| `R-CANON-quote-1` | 档案锚句写「他低声说道」，正文被改成「他低声道」 | 锚句逐字复验 · 🟢 硬 · info | `src/xxzztai/lib/ai/quote.ts:38` | 🟢 可执行 |
| `R-CANON-foreshadow-1` | 主线伏笔埋于第 1 章，第 5–7 章档案只是又提了一句（`planted`），第 11 章仍未推进 | 复读不重置计时 · 🟢 硬 · warn | `src/xxzztai/lib/ai/memory-health.ts:324` | 🟢 可执行 |
| `R-CANON-stale-1` | 正文改过、档案没重抽，却仍被当作「本章事实」 | 过期档案隔离 · 🟢 硬 · warn | `src/xxzztai/lib/ai/memory-health.ts:150` | 🟢 可执行 |
| `R-CANON-omniscient-1` | 角色 A 第 5 章才被告知真相，第 3 章正文里 A 就提到该真相 | 认知账本按章投影 + `knowledgeUse` 逐字比对 · 🟢 硬 · warn | `src/xxzztai/lib/ai/knowledge-ledger.ts:130`、`src/xxzztai/lib/ai/engine.ts:1043` | 🟢 可执行 |
| `R-CANON-setting-1` | 设定写「魔法源于月亮潮汐」，另一条写「魔法源于血脉觉醒」 | 断言互斥闸门（同主体同谓词异值 → 409）+ 档案对账 · 🟢 硬 · block/warn | `src/xxzztai/lib/ai/setting-assertions.ts:38`、`src/xxzztai/app/api/assertions/route.ts:125` | 🟢 可执行 |
| `R-CANON-item-1` | 角色已持有「玄铁剑」，正文写「第一次捡到玄铁剑」 | 持有投影 + 闭集获得触发词 + 同句持有人过滤 · 🟢 硬 · warn | `src/xxzztai/lib/ai/item-ledger.ts:151`、`src/xxzztai/lib/ai/engine.ts:1092` | 🟢 可执行 |
| `R-CANON-timeline-1` | 同一夜，角色先在城东厮杀，下一段出现在城西酒馆，无过渡 | 时空字段无比对 · 🔴 无 | 无 | 🔴 todo |
| `R-CANON-ooc-1` | 抠门的角色突然为陌生人倾家荡产，无剧情成因 | 只靠软审 · 🟡 软 · advisory | `src/xxzztai/lib/defaults.ts:148` | 🔴 todo |

## 3. 铁律

- **没跑通对应反例，不许说「这块一致了」。**
- 🟢 行必须有活动测试（`test/canon-cases.mjs` 里真的执行）；🔴 行必须留 `todo` 并写明缺什么；不得用跳过、注释掉、改断言来制造假绿。
- 收紧或放宽任何闸门，先改本表，再改代码，最后跑考卷。

## 4. 与审校清单 P0 的关系

审校清单里的 P0 是**作者判断口径**（「不改不能定稿」），不是**系统拦截口径**。目前机器能真的拦下的只有上表标 `block` 的两类；其余 P0 一律是审校报告里的建议，需要作者签收。审校输出不得把「建议」说成「已被闸门拦截」，也不得因为系统没拦就降级。

知情权越界从 v0.19.0 起有机器结论（认知账本投影 + 逐字比对），但处置仍是 `warn`：抽取漏一条认知事件就会漏判，一个可能漏报的判定不该有 409 的权力。审校可以继续把它当 P0，只是不必再靠人眼去读几万字上下文。

运行：`npm run test:canon` 跑考卷；`npm run check:canon-coverage` 校验本表与考卷没有漂移。
