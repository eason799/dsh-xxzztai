# Bug 清单：业务与文档一致性（文档 / 预设 / 脚本）

- 排查人：观澜（业务）
- 日期：2026-11-28
- 范围：README.md / README.en.md / docs/（中英文）与实际代码一致性；lib/defaults.ts 与 lib/ai/preset-en.ts 占位符一致性；scripts/*.mjs 构建与检查脚本。
- 方法：占位符程序化比对（PowerShell 正则扫描两文件全部 `{{...}}`）；关键检查脚本实跑取证（Harness 自带 node）；docs 相对链接全量扫描；截图尺寸/体积实测；文档数字声明逐条对照代码常量与组件。只排查，未修改任何源码。

## 实跑取证记录（判断依据的基础）

| 命令 | 结果 |
| --- | --- |
| `node scripts/check-i18n.mjs` | 通过。输出 `dict keys: 3535, used CJK keys: 2309, missing: 0`，exit=0 |
| `node scripts/check.mjs` | 通过。输出 `[dsh-xxzztai] check ok`，exit=0 |
| `node scripts/quality-eval.mjs` | 通过。`cases: 4, checks: 16, passed: 16, accuracy: 1`，exit=0 |
| `node scripts/build-site.mjs` | 通过。`site built → site-dist (https://xxzztai.com/, 6 screenshots)` |
| `node scripts/check-site.mjs` | 通过。`check-site: ok` |
| README/docs 相对链接扫描 | 全部可解析，无死链 |
| 截图实测 | 全部 ≤300KB；en-* 均为 1440×900；`review-light.png` 1120×950、`task-card.png` 380×860（截图 README 已声明「裁到面板区域」，不算 bug） |
| 预设占位符比对 | `lib/defaults.ts` 32 个预设与 `lib/ai/preset-en.ts` 32 个键一一对应，占位符集合完全一致，无缺失差异 |

---

## 高

### 1. 英文功能文档「已知限制」说插图不进 JSON 备份，与正文、中文版、代码全部矛盾
- 严重程度：高
- 位置：`docs/en/features.md:172`（已知限制最后一条）；矛盾面：`docs/en/features.md:62`、`docs/en/features.md:94`、`docs/features.md:175`、`docs/faq.md:77`、`docs/en/faq.md:76-77`
- 问题：已知限制写 "**Illustrations are not in JSON backups**: the files live in `illustrations/` next to the database — copy that folder or use **Export with illustrations (ZIP)**"，但同文档第 62 行与第 94 行都写 "**Backups include illustration images**…one export is capped at about 24MB"，中文版已知限制也写「插图随 JSON 备份走」。代码与行为一致是「备份含图」：`src/xxzztai/lib/db/backup.ts:21-24`（`maxEmbeddedImagesBytes = 24 * 1024 * 1024`，注释明说备份带图片二进制）。
- 判断依据：同一份英文文档前后自相矛盾；中文版与 FAQ 两种语言都写备份含图；backup.ts 常量证实含图是当前实现。这是数据安全相关声明，用户若信了「不进备份」，可能误以为换机/重装必须手动复制 illustrations/ 目录，误导备份操作。
- 建议修法：把 `docs/en/features.md:172` 改为与中文版一致的表述（"Illustrations travel with JSON backups"），或整条删除（英文正文 62/94 行已写清）。

### 2. 功能文档说一次 AI 任务最多 12 轮决策，代码实为 20 轮
- 严重程度：高（数字性声明错误，直接误导任务失败排查）
- 位置：`docs/features.md:171`（"一次 AI 任务最多 12 轮决策"）；`docs/en/features.md:168`（"One AI task is capped at 12 decision rounds"）
- 问题：代码是 20 轮。`src/xxzztai/lib/ai/agent/loop.ts:28` `const MAX_ROUNDS = 20`，`loop.ts:371` 循环上限用它；`docs/architecture.md:81` 与 `docs/en/architecture.md:79` 也写 "max 20 rounds"。AGENTS.md 同样写 max 20 rounds。
- 判断依据：以代码为准（文档是修的对象）；同一事实在 architecture.md 是 20、features.md 是 12，两份文档自相矛盾。
- 建议修法：两处 12 改 20。

### 3. preset-en.ts 英文预设正文残留中文「集中」
- 严重程度：高（会原样进入发给英文用户的模型提示词，破坏英文输出质量）
- 位置：`src/xxzztai/lib/ai/preset-en.ts:389`，预设「伏笔纪律管家」，原文摘录：`"a summary chapter is a集中 payoff, not an exemption"`（中文原文 defaults.ts:77 为「串联式回收（卷末总结章集中兑付多个独立事件）仍要逐卡登记」）
- 问题：`preset-en.ts` 文件头注释承诺 "The bodies keep every {{placeholder}} token…（英文正文）"，该行英文句子中间嵌了中文词「集中」，应为 "a concentrated payoff" 或改写为 "a summary chapter still registers each card — it is not an exemption"。
- 判断依据：全文正则扫描 `[\u4e00-\u9fff]`，去除键名（键按约定必须保留中文原名）后仅此一处正文残留（其余全部是合法的键名）；`check-i18n.mjs` 只扫 i18n 词典，不扫 preset-en.ts，所以闸门抓不到它。
- 建议修法：把「集中」改为 "concentrated"（或改写整句），并在 check 脚本里给 preset-en.ts 加一条「正文不得含 CJK（键名除外）」的断言防回归。

### 4. README 说内置「六个方法论教练预设」，代码实为七个
- 严重程度：中→高（README 是产品第一入口，数量错了会让用户数着预设对不上）
- 位置：`README.md:40`（"六个方法论教练预设——爽点节奏、伏笔纪律、黄金三章、审校清单（P0/P1/P2 分级）、悬念对比、分卷架构"）；`README.en.md:38`（"six coach presets — payoff pacing, foreshadowing stewardship, golden opening, review checklist (P0/P1/P2 grading), suspense & contrast, volume architecture"）
- 问题：`src/xxzztai/lib/defaults.ts` 里教练类预设共 7 个：爽点节奏教练（:55）、伏笔纪律管家（:75）、黄金三章教练（:94）、审校清单主编（:117）、导演视角审稿（:142）、悬念对比教练（:166）、分卷架构教练（:185）。README 列举里漏掉「导演视角审稿」，六个对不上代码的七个；`docs/features.md:115` 写「内置七个方法论教练」并列全 7 个，与代码一致。
- 判断依据：逐个数 defaults.ts 中带「教练/主编/审稿」名字的 base() 条目 = 7；features.md 与代码互证。
- 建议修法：README.md:40 与 README.en.md:38 改为「七个 / seven」，补「导演视角审稿（Director's-eye review）」。

---

## 中

### 5. 中英文功能文档说「可查看或复制内置模板」，实际内置预设只读、无复制入口
- 严重程度：中
- 位置：`docs/features.md:147`（"可查看或复制内置模板"）；`docs/en/features.md:144`（"View or duplicate built-in templates"）
- 问题：设置 → 提示词预设页里内置预设只有「查看内置预设」铅笔入口（`PresetsSection.tsx:168`），打开后 `PresetDialog.tsx:110,148,153,162,178,187,196,203` 对 `isBuiltin` 全部字段 disabled，没有「另存为/复制」按钮；POST `/api/presets`（`app/api/presets/route.ts`）也不接受 `isBuiltin`，`repo.upsertPreset`（`lib/repo/chat.ts:275`）对新记录强制 `isBuiltin: false`。用户想复制内置模板只能「新建预设」后手动整段抄写。
- 判断依据：组件与 API 代码均无 duplicate/copy 路径；`grep 复制|duplicate|Save as` 在 PresetDialog 无命中。
- 建议修法：二选一——给内置预设详情加「复制为自定义预设」按钮；或把文档改为「可查看内置模板，新建预设后自行粘贴」。

### 6. 英文功能文档伏笔卡字段清单错误且缺清理提醒
- 严重程度：中
- 位置：`docs/en/features.md:71`（"**Foreshadowing**: content, planted chapter, payoff chapter, status, importance."）
- 问题：实际伏笔卡字段是 title、description、埋设章节 plantedChapter、回收章节 payoffChapter、状态 status、优先级 **priority**（high/normal/low，UI 文案「主线级/支线级/氛围级」）、预期回收章 expectedPayoff、章纲节拍 plantedBeat/payoffBeat、备注 notes（`ForeshadowEditor.tsx:35`、`ForeshadowEditor.tsx:308-313`）。英文版写成 "importance"（实际是 priority），漏了 expectedPayoff 与 notes，也漏了中文版写明的「活跃伏笔超过 15 条时 AI 上下文附带清理提醒」与「优先级决定推进间隔上限 10/15/30 章」（中文版 `docs/features.md:71` 均有）。代码阈值：`lib/types.ts:524-527`（`FORESHADOW_CLEANUP_THRESHOLD = 15`、`FORESHADOW_ADVANCE_LIMITS = { high: 10, normal: 15, low: 30 }`）。
- 判断依据：中英文同位置内容不对称；en 版字段名与 UI 实际标签不符（importance ≠ priority），违反 AGENTS.md §5.6「文档须引用真实 UI 标签」。
- 建议修法：en 版改为 "content, planted chapter, payoff chapter, status, priority (main-line / subplot / atmosphere), expected payoff chapter, notes; priority sets the advance-interval cap (10 / 15 / 30 chapters) and past 15 active threads the AI context adds a cleanup reminder."

### 7. 英文功能文档残留中文示例指令
- 严重程度：中
- 位置：`docs/en/features.md:114`（"For example, `这里顺一点` polishes the selected passage, `接着写` continues…"）
- 问题：这是英文文档，示例指令是发给中文模型/UI 的中文短语。代码里这些触发短语实际就是中文串匹配（`lib/ai/engine.ts` 的 chat 快捷意图按中文关键字匹配），英文界面下输入英文不会触发同样行为；文档没有说明这一点，英文读者会误以为输入英文也能触发。且与 AGENTS.md「英文文档用美式英语、引用真实 UI」的口径冲突。
- 判断依据：zh 版 `docs/features.md:119` 对应行写「选中正文后说『这里顺一点』即可润色选区」，本来就是中文界面的行为；en 版直译中文短语且未加「（中文界面行为）」说明。
- 建议修法：en 版补一句说明 "these trigger phrases are matched in Chinese today" 或改述为 "asking in natural language to polish the selection"。

### 8. 英文开发文档命令表缺 3 行、编号重复
- 严重程度：中
- 位置：`docs/en/development.md:16-27`（命令表）；`docs/en/development.md:48` 与 `:61`（两个 `## 5.`）
- 问题：① 中文表有 `npm run lint`（:24）与 `npm run test:e2e`（:25）两行，英文表没有；② 中文 `npm run test` 行写全链条「lint + typecheck + build + check + i18n + smoke + QA 回归 + 统计边界 + 质量评估」，英文行只写 "build + check + the i18n check + smoke + QA regression + statistics edge cases"，漏了 lint、typecheck、quality:eval（package.json:79 的 test 链确实包含这三者）；③ 章节编号出现两个 "## 5."（The localization gate 与 Local development instance），后续 6/7/8 全部错位。
- 判断依据：与 package.json scripts（build/typecheck/lint/check/check:i18n/smoke/test:qa/test:e2e/quality:eval/test/…）逐项对比；中文版同一表格齐全。
- 建议修法：英文表补 lint 与 test:e2e 两行、test 行补全链条；把第二个 `## 5.` 及后续编号顺延重排（6→7、7→8、8→9 或删除原 5 编号）。

### 9. 英文功能文档缺「七个方法论教练」整段与文风设定/时间线摘要等条目，中英内容不对称
- 严重程度：中
- 位置：`docs/en/features.md` 第六节（约 97-139 行）；对应中文 `docs/features.md:114-115`
- 问题：中文版第 114 行写正文工具栏快捷任务用启用预设，第 115 行整段介绍「内置七个方法论教练」（7 个教练各自卖点）；英文版第 109 行有快捷任务句，但完全没有教练清单段。另外中文版第 72 行「写作风格基准」在英文版无对应条目（en 只有 Foreshadowing 等行，风格基准条目缺失）。
- 判断依据：中英文件同节逐行比对；en 中 grep "coach|golden opening|payoff pacing" 零命中。
- 建议修法：en 版补教练清单段与 Style baseline 条目，保持 `docs/features.md` 与 `docs/en/features.md` 结构对齐（check:site 只管官网文案，docs 无对齐闸门，属人工维护缺口）。

### 10. README 宣称「记忆体检告警」口径与上下文注入上限 12 条，未说明它同时是行上限
- 严重程度：低→中（README 与代码一致但用户难自证；列为核对记录）
- 位置：`README.md:254`、`README.en.md:251`（v0.5.1 路线图条目）
- 问题：核对结果：`lib/ai/hard-contract.ts:47` `HARD_CONTRACT_LINE_LIMIT = 12`，`memory-health.ts:290-302` 用同一常量算「会被挤掉」的条数，i18n 词典含「写单章时最多进 {limit} 条」文案。README 与代码一致，**不算 bug**，作为已验证一致项记录，避免后续重复排查。
- 建议修法：无需修改；建议把「HARD_CONTRACT_LINE_LIMIT=12 与告警共用」写进 docs/architecture.md 数据小节，作为口径锚点。

---

## 低

### 11. features.md「本章」面板名「认知 · 记忆候选」与 UI 实际标签「认知 / 记忆候选」不一致
- 严重程度：低
- 位置：`docs/features.md:38`（「认知 · 记忆候选」）；UI 实际：`EditorRightRail.tsx:58` `tr("认知 / 记忆候选")`，词典 `en/editor.ts:457` "Cognition / memory candidates"；`docs/en/features.md:38` 写 "cognition/memory candidates"（无分隔符）
- 问题：AGENTS.md §5.6 要求文档引用真实 UI 标签；分隔符写法三处各不相同（中文文档「·」、中文 UI「/」、英文文档无）。
- 判断依据：组件源码与词典为 UI 权威。
- 建议修法：中文文档改为「认知 / 记忆候选」，英文文档改为 "cognition / memory candidates"。

### 12. docs/features.md:110 提到「文风设定提炼最多 600 字」为提示词软约束，文档未标注
- 严重程度：低
- 位置：`docs/features.md:110`（"提炼一组能直接执行的文风条目（最多 600 字）"）——注：该行在 README.md，features.md 对应描述在 README；核对记录
- 问题：核对结果：「最多 600 字」来自预设提示词（`lib/defaults.ts:542` 提炼文风、"No more than 600 characters" preset-en.ts:321），UI 无硬截断（`StyleProfileCard.tsx` 全文无 600）。文档表述「提炼…（最多 600 字）」可被读成硬保证，实际是模型软约束。
- 建议修法：补一个字：「最多约 600 字」；或注明「由提示词约束」。

### 13. build.mjs 追加 CSS 的实现把 module CSS 追加进 minified 主 CSS 后，依赖文件恰以换行结尾
- 严重程度：低（潜在坑，非现行错误）
- 位置：`scripts/build.mjs:147-148`
- 问题：`await writeFile(..., `\n${statusBarCss}`, { flag: "a" })` 把 `EditorStatusBar.module.css` 追加到 Tailwind minify 输出后。Tailwind `--minify` 输出结尾无换行时，追加的 `\n` 保证了分隔；若未来 Tailwind 版本改变输出结尾内容（例如尾部注释被剥离方式变化），这个「手工 +\n」的脆弱拼接没有断言保护。此外该追加发生在两次 esbuild 之间，CSS 内联靠 `loader: { ".css": "text" }`，`styles.generated.css` 的追加内容并不进 client bundle 校验。
- 判断依据：阅读 build.mjs 源码；实跑 build 正常（间接验证）。属工程健壮性观察，不是现行 bug。
- 建议修法：把拼接改为读入两文件、`[tailwindOut, statusBarCss].join("\n\n")` 一次性写入，并加一条「追加内容非空」断言。

### 14. check.mjs 对 README 安装命令的校验按「整行精确匹配」实现，README 用不同缩进/换行格式会误报
- 严重程度：低
- 位置：`scripts/check.mjs:27-31`
- 问题：`readme.split(/\r?\n/).includes(\`dsh plugin --profile ${profile} add ${manifest.name}\`)` 要求命令独占一行且无任何前后缀。当前 README（README.md:49-52、README.en.md:47-51）满足所以通过；但任何格式调整（例如加行尾注释、代码块语言标记变化）都会让校验意外失败，报错信息「缺少安装命令」不足以定位。
- 判断依据：实跑通过 + 源码阅读。
- 建议修法：校验放宽为行内 `includes` 或正则，失败信息带上期望的完整命令字符串。

### 15. reinstall.mjs 在 Windows 用 robocopy 成功码 0/1 判定，但 status 为 16（严重错误）以外的 2-7 也被当成功
- 严重程度：低
- 位置：`scripts/reinstall.mjs:49-52`
- 问题：`if (result.status === null || result.status >= 8) throw`。robocopy 退出码 0=无变化、1=已拷贝、2=有额外文件、3=1+2、4-7=含「不匹配/失败的部分」（例如 /E 下某些文件被跳过）。2-7 都被当成功放行，其中 4-7 可能代表拷贝不完整，而暂存校验只核对 4 个关键文件的大小，覆盖不到其余文件。
- 判断依据：robocopy 官方退出码语义；脚本只拦截 ≥8。
- 建议修法：把 `result.status >= 8` 收紧为 `result.status > 3`（或在 4-7 时打警告并核对更多文件）。

### 16. docs/website.md 中文版链接目标为 `../site`、英文版为 `../../site`，二者指向不同层级但均为仓库惯例所致，英文版相对链接校验依赖读取位置
- 严重程度：低（核对记录，非现行错误）
- 位置：`docs/website.md:3`（`[`site/`](../site)`）；`docs/en/website.md:3`（`[`site/`](../../site)`）
- 问题：两个相对路径各自相对所在文件解析，均能解析到仓库根的 `site/`（链接扫描已验证无死链）。记录此项是为说明「docs 与 docs/en 的同一引用写法不同」是常态而非错误，避免后续误判。
- 建议修法：无需修改。

---

## 已核对一致、无需修改的声明（抽样记录）

- 快捷键 `Alt+1` / `Alt+J` / `Alt+3`(沉浸) / `mod+k` / `mod+shift+1..4`：`EditorWorkbench.tsx:802-856` 与 README/docs/features.md 快捷键表一致。
- 高峰时段「工作日 9:00-12:00、14:00-18:00（北京时间，节假日空闲价）」：`deepseek-pricing.ts:28-44` 与 README/docs 一致；价目表数字（flash 2/0.04/8、pro 9/0.3/27 等）与 `deepseek-pricing.ts:47-55` 及 docs/ai-and-cost.md 表完全一致。
- 上下文预算 96k/128k/256k/512k/自定义 ≤2,000,000：`components/ai/model-info.ts:21-27`、`ContextSection.tsx:114` 与文档一致。
- 伏笔阈值 15 条清理 / 10/15/30 章推进上限：`lib/types.ts:524-527` 与 features/docs/i18n 提示文案一致。
- 备份插图 24MB 上限：`lib/db/backup.ts:23-24` 与 faq/features/BackupSection 文案一致。
- 迁移备份保留 3 份：`lib/db/index.ts:820` `KEEP_MIGRATION_BACKUPS = 3` 与 README「保留最近三份」一致。
- 文档相对链接全部可解析；截图尺寸/体积符合 screenshots/README 的声明。
- TXT 拆章：docs/en/features.md:91 列举的 "Chapter Twelve" / "Volume Two: The Sea" / "Prologue" / "1、" 均实测命中 `DEFAULT_SPLIT_REGEX`（`app/api/_lib/text.ts:17-18`，PowerShell 正则逐条验证 True）。
- 预设占位符：32 个预设两两对应、占位符集合一致（见实跑记录）。
- check-i18n / check / quality-eval / build-site / check-site 全部实跑通过。

## 未覆盖

- 未实跑 `npm run smoke` / `npm test` 全链（依赖本机未安装的 npm 环境，node 为 Harness 自带运行时；check.mjs 中 dist 断言已实跑通过，风险低）。
- 未逐字校对 docs/design/ 下四份设计规范文档（7 万-12 万字，属历史设计记录而非产品文档）。
- 未核验官网 site/content.mjs 文案与产品行为的一致性（check:site 已跑通，结构层面有闸门；文案语义层未逐条对照代码）。
- preset-en.ts 的英文语义质量（除「集中」外）未做母语级校对。
