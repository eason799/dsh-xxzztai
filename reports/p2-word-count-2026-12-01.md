# P2 实施记录：字数口径统一为「含标点」+ 存量数据迁移

- 日期：2026-12-01
- 版本：v0.16.0 → **v0.17.0**
- schema：v33 → **v34**
- 依据：创作向审核报告 P2 项（字数口径含标点）
- 范围：字数实现、18 个调用点、数据迁移、中英文案、回归断言、文档；未 git commit / push

---

## 1. 问题

审核报告里 P2 的原话是「字数口径含标点」。旧口径（`lib/ui/cn.ts` 的 `countWords`）只数汉字、西文单词、数字串，标点一个不算。中文正文里标点约占 7%–9%，于是：

| 场景 | 平台后台 | 本机（改前） | 偏差 |
| --- | --- | --- | --- |
| 3000 字成稿 | 3000 | ≈2750 | -8% |
| 「还差 2000 字」 | 2000 | 实际要写 2170 | +170 |

作者拿本机的数字去对平台后台永远差一截，只能自己心算补回去；候选差异里「319 → 338 字」也和平台口径不一致。

## 2. 新口径定义

权威实现在 `src/xxzztai/lib/text/count.ts`：

```ts
countChars(text) = Array.from(flatten(text).replace(/\s+/g, "")).length
```

| 项 | 规则 |
| --- | --- |
| 处理顺序 | 块级标签换行 → 剥标签 → 解实体（`&amp;` 放最后，避免 `&amp;lt;` 被吃成 `<`）→ 去空白 → 按码点计数 |
| 空白 | 不计（半角空格、全角空格、换行、缩进、`&nbsp;` 全部去掉） |
| 标点 | **算 1 个字**（中英文标点、引号、省略号、破折号都算） |
| emoji | 单码点算 1；组合 emoji（如 👨‍👩‍👧）按组成码点计 |
| HTML | 只算可见文字，标签与属性不算 |

以 smoke 用例的正文为例：`他停下。风很冷，他没有回头。`

- 旧口径：11（11 个汉字，3 个标点被丢掉）
- 新口径：**14**

`countWords`（旧实现）保留在同一个文件里，供「词数语义」场景使用；当前代码里没有调用点——留着是为了以后要按词数估算时不必再造一份。

## 3. 代码改动

### 3.1 新增与收口

| 文件 | 改动 |
| --- | --- |
| `lib/text/count.ts`（新增） | `flatten` / `countChars` / `countWords`；**刻意零依赖**——`lib/db/index.ts` 的 v34 迁移要 import 它重算存量，而 `ui/cn.ts` 依赖 i18n，数据库层不能顺着那条链把词典拉起来 |
| `lib/ui/cn.ts` | 删掉内联实现，改为 `export { countChars, countWords } from "@/lib/text/count"`，客户端组件的 import 路径不变 |

### 3.2 调用点切换（18 个文件，`countWords` → `countChars`）

| 层 | 文件 |
| --- | --- |
| 仓储 | `repo/novels.ts`（作品总字数）、`repo/shared.ts`（章节行映射） |
| API | `app/api/_lib/text.ts`、`app/api/chapters/route.ts`、`app/api/chapters/[id]/route.ts` |
| AI | `lib/ai/engine.ts`、`lib/ai/agent/{context,prose,store,chapter-batch,chapter-pair,chapter-split}.ts`、`lib/db/chapter-versions.ts`（版本快照） |
| 界面 | `components/editor/EditorCanvas.tsx`、`components/ai/{AgentRunCard,AgentProgress}.tsx`、`components/diff/DiffBlockView.tsx`、`components/settings/DataSection.tsx` |

覆盖面：编辑器实时字数、章节目录、作品总字数、写作流水增量、章纲「正文 / 目标」、候选差异字数、版本快照、AI 反馈里的 `actualWords`。

### 3.3 两处单独处理

| 文件 | 处理 | 原因 |
| --- | --- | --- |
| `lib/ai/text-metrics.ts` | `charCount` 改用 `Array.from(compact(text)).length`（含标点）；`dialogueRatio` / `sensoryDensity` 的分母仍用 `visible()`（纯文字） | `charCount` 会出现在「本章体量偏短」的提示里，必须与界面同口径；但对话占比、感知密度是**比率**，分母混进标点只会让同一段文字的密度无故下降 |
| `components/diff/DiffBlockView.tsx` | 候选差异字数从 `replace(/\s+/g,"").length` 改为走统一实现 | 原来自己手写了一份近似算法，实体和块边界处理与正式口径不一致 |

### 3.4 界面提示（不让人以为算错）

字数一年内涨 8%，作者第一反应是「算错了」。编辑器**四处**字数展示统一挂 `title`：**「含标点，与平台后台同口径」**——`EditorCanvas.tsx` 三处（普通 / 窄栏 / 沉浸视图）+ `EditorStatusBar.tsx` 一处。

## 4. 数据迁移 v34

位置：`src/xxzztai/lib/db/index.ts`，MIGRATIONS 数组第 34 条。

```ts
v34: recount("chapters") + recount("chapter_versions")
     // 逐行读 content，用 countChars 重算；与现值不同才 UPDATE
```

设计要点：

| 要点 | 说明 |
| --- | --- |
| 幂等 | 覆盖写且只在有差异时 UPDATE，重复执行结果一致 |
| 范围 | `chapters.word_count`、`chapter_versions.word_count` 全量；版本快照必须一起算，否则历史版本与新正文的数字不可比 |
| 旧备份导入 | 备份恢复走同一条迁移链，schema=33 的快照导入后自动重算，恢复不会让字数凭空回退 |
| 执行时机 | 宿主启动时按版本号顺序补齐；升级前先做 VACUUM 备份 |
| 性能 | 全表读一遍 + 差异写回；写入有 `if (next !== current)` 短路。万章量级的启动耗时**未实测**，属已知未验证项 |

**刻意不动三处**（写进迁移注释，避免以后有人「顺手补全」）：

| 表 / 列 | 为什么不动 |
| --- | --- |
| `word_snapshots` | 逐日增量。补一笔修正等于宣称今天写了几十万字，日更曲线直接失真 |
| `novel_word_snapshots` | 同上，作品维度 |
| `story_archives.source_word_count` | 记录的是**抽取当时**的正文规模。档案对应的正文此后可能被改过，用今天的章节字数重算会把历史写错 |

代价是：写作流水的累计值与目录里的章节点数之和之间会有一次台阶差（历史账），已在 `docs/features.md` 与 `docs/en/features.md` 写明。

## 5. 文案与 i18n

| 项 | 改动 |
| --- | --- |
| 中文新词条 | `含标点，与平台后台同口径`（`lib/i18n/en/editor.ts` 同步英文） |
| 英文计量词 | 7 个词典共 **40 处** `words` → `characters`（`library` / `archives` / `outline` / `server` / `settings` / `common` / `editor`） |
| 门槛文案 | `Under 200 words` → `Under 200 characters`（章纲同步阈值）、`Word goal` → `Character goal`、`Daily word goal` → `Daily character goal`、`{words} words` → `{words} characters` |
| 官网 | `site/content.mjs` 三处英文文案（编辑器实时字数、书架字数）同步 |

`formatWords` 未改：中文仍是「1.2 万」、英文仍是 compact 写法，只是数字来源换了。

## 6. 测试结果

`npm test` 全量执行（v0.17.0，dist 已重建后复跑）：

| 步骤 | 命令 | 结果 |
| --- | --- | --- |
| lint | `biome lint` | Checked **439 files**，No fixes applied |
| typecheck | `tsc --noEmit` | 0 error |
| build | `scripts/build.mjs` | dist/host.js、dist/client.js 产出正常 |
| 结构检查 | `scripts/check.mjs` | check ok（含本轮新增 4 条口径断言） |
| i18n | `scripts/check-i18n.mjs` | dict keys **3694**，used CJK 2383，**missing 0** |
| smoke | `scripts/smoke.mjs` | smoke ok + backup smoke ok |
| QA 回归 | `test:qa` | 通过 **151** / 失败 0 |
| 统计边界 | `test:stats-edge` | 通过 **46** / 失败 0 |
| 示例书验证 | `test:demo` | **43** 项全通过 |
| 修改路径 | `test:mutate` | **36** 项全通过 |
| 提示词静态校验 | `test:prompt` | **13** 项全通过 |
| 插图比例 | `test:aspect` | **13** checks ok |
| 图片 URL 策略 | `test:image` | **28** checks ok |
| 质量评估 | `quality:eval` | 4 cases / 16 checks / **passed 16**，accuracy 1 |

## 7. 新增与调整的回归断言

| 位置 | 断言 | 抓的是什么 |
| --- | --- | --- |
| `scripts/check.mjs` | `lib/text/count.ts` 必须导出 `countChars`；db 层必须 `from "@/lib/text/count"`；迁移必须同时重算 `chapters` 与 `chapter_versions`；仓储写入必须用 `countChars(` | 有人回退口径、或把实现再写一份进 `cn.ts` |
| `scripts/smoke.mjs` | 新建作品写 `<p>他停下。风很冷，他没有回头。</p>`，落库字数必须**等于 14**，且必须大于「仅汉字」的 11 | 最直接的口径回归；第二个断言专门防「退回不含标点」 |
| `scripts/backup-smoke.mjs` | 取 schema=33 的快照，把**所有**章节 `word_count` 改成 1 再导入，导入后每章必须等于按正文重算的值（按迁移同一步骤：块边界换行 → 剥标签 → 解实体 → 去空白 → 计码点） | 迁移不执行 / 迁移顺序错；这条是唯一能证明「旧库导入也重算」的断言 |
| `test/demo-book-mutate.mjs` | 字数断言改为含标点重算，并**自检样例正文确实带标点** | 样例正文若没标点，旧口径也能过，测试形同虚设 |

顺带调整：smoke 里两处 `minimumWords` 门槛从 6 调到 20。原因不是放宽测试，而是字数口径变大后 `"Short draft."` 从 2 个「词」变成 11 个字符——门槛保持 6 就再也触发不了「没到字数回灌」那条分支。同理，AI 侧 `minimumWords` 与章纲同步的 200 字门槛现在都**更容易达标**（约 8%），这是口径变更的正常副作用，未做补偿性调高。

顺手修的既有问题：smoke 的「最后一个月份应当是本月」用 `toISOString()` 取月键（UTC），东八区每月 1 日 08:00 前必挂——今天正好踩中，改为本地月键。

## 8. 已知影响与遗留

| 项 | 状态 |
| --- | --- |
| 写作流水与目录字数出现台阶差 | 接受。逐日增量不改写，文档已注明 |
| 全量迁移启动耗时未实测（万章量级） | 未验证。写入有短路，但读全表不可避免 |
| `countWords` 暂无调用点 | 有意保留，旧实现即「词数语义」的参考 |
| P2 之外的报告项 | 已在前两批完成（v0.15.0 / v0.16.0）；本版不改审校、发布台账、读者数据逻辑 |

## 9. 变更文件清单

```
新增  src/xxzztai/lib/text/count.ts
      reports/p2-word-count-2026-12-01.md（本文件）

改    src/xxzztai/lib/ui/cn.ts                              改为再导出
      src/xxzztai/lib/db/index.ts                            v34 迁移 + 重算
      src/xxzztai/lib/db/chapter-versions.ts                 版本快照字数
      src/xxzztai/lib/repo/novels.ts                         作品总字数
      src/xxzztai/lib/repo/shared.ts
      src/xxzztai/lib/ai/engine.ts
      src/xxzztai/lib/ai/text-metrics.ts                     charCount 含标点
      src/xxzztai/lib/ai/agent/{context,prose,store,chapter-batch,chapter-pair,chapter-split}.ts
      src/xxzztai/app/api/_lib/text.ts
      src/xxzztai/app/api/chapters/route.ts
      src/xxzztai/app/api/chapters/[id]/route.ts
      src/xxzztai/components/editor/{EditorCanvas,EditorStatusBar}.tsx
      src/xxzztai/components/ai/{AgentRunCard,AgentProgress}.tsx
      src/xxzztai/components/diff/DiffBlockView.tsx
      src/xxzztai/components/settings/DataSection.tsx
      src/xxzztai/lib/i18n/en/{editor,library,archives,outline,server,settings,common}.ts
      scripts/{check,smoke,backup-smoke}.mjs
      test/demo-book-mutate.mjs
      site/content.mjs
      docs/features.md  docs/en/features.md
      README.md  README.en.md
      package.json  package-lock.json                        版本 0.17.0
```

## 10. 复核方式

```bash
npm test                    # 全量：上面的 14 项
node scripts/smoke.mjs      # 只跑口径断言（搜索「字数口径：含标点」）
node scripts/backup-smoke.mjs
```

宿主升级到 v0.17.0 后首次启动会自动执行 v34，升级前会先 VACUUM 备份旧库；旧库打开后全书字数会比升级前高约 8%，这是口径对齐，不是数据损坏。
