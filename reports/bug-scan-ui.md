# UI 与交互 Bug 排查报告（Task #2）

排查人：知微（UX 设计）
日期：2026-11-28
范围：`client/`、`src/xxzztai/components/**`、`src/xxzztai/app/**` 页面交互、i18n 中英文缺失、Shadow DOM / 主题 / 窄宽布局。只排查，未修改任何源码。

## 验证手段（取证）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| i18n 缺失 | `node scripts/check-i18n.mjs`（用 DSH 运行时 node 执行） | `dict keys: 3535, used CJK keys: 2309, missing: 0`，exit 0 |
| 类型检查 | `node_modules\typescript\bin\tsc --noEmit -p tsconfig.json` | 无输出，exit 0 |
| 人工审读 | kit.tsx 组件库、client/index.tsx、编辑器三栏（EditorWorkbench / EditorCanvas / FindReplaceBar / EditorHeader）、AI 面板（AiPanel / ChatComposer / MentionPicker / UsageIndicator / ContextDrawer）、设置页各 Section、卡片编辑器（CardEditorDocument 系列）、浮窗 FloatWindow、EmergencePanel、AppShell、CommandPalette、SelectionToolbar、书架（library/page、Create/EditNovelDialog、NovelGrid） | 逐条核对下方发现 |

说明：check-i18n 只检查经过 `tr()` 调用点的键；所有 tr 调用键均有英文词条（missing 0）。因此下面第 4、5 条属"格式本地化"而非"词条缺失"。

结论：**未发现「高」级问题**（无崩溃路径、无数据破坏路径、无英文界面漏出中文原文的硬伤）。以下为中 / 低级问题，按严重程度排序。

---

## 中

### 1. IconButton 组件没有禁用态视觉样式，多处禁用按钮看起来仍可点

- 文件：`src/xxzztai/components/ui/kit.tsx:85-106`（IconButton 基础类没有任何 `disabled:` 工具类）；旁证：`src/xxzztai/components/editor/FormatToolbar.tsx:29` 注释「IconButton 本身没有 disabled 样式，这里补齐」，并在该处手工补样式。
- 问题描述：`Button` 有 `disabled:cursor-not-allowed disabled:opacity-60`（kit.tsx:65），而 `IconButton` 没有。凡是直接给 IconButton 传 `disabled` 又没自己补类的调用点，按钮禁用时外观完全不变（hover 反色样式仍会触发前的视觉预期）。
- 受影响调用点（实测枚举）：
  - `src/xxzztai/components/ai/AiPanel.tsx:888-895`（「新建会话」达到 3 个会话上限后禁用，外观不变）；
  - `src/xxzztai/components/ai/ChatComposer.tsx:490-497`（「引用资料」`disabled || streaming` 时外观不变，流式生成中尤其误导）；
  - `src/xxzztai/components/ai/ChatMessageView.tsx:97-102`（复制/删除提问在 `disableActions` 下同上）；
  - `src/xxzztai/components/editor/ChapterIllustrationPanel.tsx:162-168`、`ChapterCognitionPanel.tsx:138-144`、`ChapterLedgerPanel.tsx:112-118`、`ChapterMetricsPanel.tsx:90-96`、`archives/MemoryHealthBar.tsx:100-106`、`ArchiveJobBar.tsx:109-115`（刷新/停止类按钮）。
- 判断依据：对比 kit.tsx:62-65（Button 的禁用样式）与 kit.tsx:87-101（IconButton 无禁用样式）；FormatToolbar.tsx:29 的作者注释直接承认该缺口；上述调用点 JSX 中 `disabled` 与 `className` 均未补 `disabled:*` 类。
- 建议修法：在 IconButton 基础类加 `"disabled:cursor-not-allowed disabled:opacity-40 disabled:pointer-events-none"`（与 Button 对齐），一处修复全体生效；已自行补类的调用点不受影响（tailwind-merge 会合并）。

### 2. AI 会话 Tab 的关闭按钮只有悬停可见，键盘聚焦时仍是透明的

- 文件：`src/xxzztai/components/ai/AiPanel.tsx:871-883`
- 问题描述：会话 Tab 上的关闭按钮 `className` 为 `opacity-0 ... group-hover/tab:opacity-100`（第 879 行）。它有 `aria-label`、可以 Tab 聚焦，但没有任何 `group-focus-within/tab:` 或 `focus-visible:opacity-100` 样式——键盘用户聚焦到它时按钮仍是完全透明，不知道焦点在哪、也不知道按 Enter 会关闭会话。
- 判断依据：第 879 行类串中只有 hover 条件，无 focus 条件；外层 Tab 容器（851-884 行）有 `role="button"` + `tabIndex={0}`，说明该区域在键盘可达范围内。
- 建议修法：在关闭按钮类里追加 `group-focus-within/tab:opacity-100 focus-visible:opacity-100 focus-visible:outline-accent`。

### 3. 设置页 Slider / Switch 对屏幕阅读器不可达（可见标签未与控件关联）

- 文件：
  - `src/xxzztai/components/ui/kit.tsx:445-465`（Slider）：可见标签与提示渲染为兄弟 `<span>`，没有 `htmlFor`/`id` 关联；`<input type="range">` 也没有 `aria-label`，且 `SliderProps` 根本不提供 `aria-label` 传参口。
  - `src/xxzztai/components/settings/EditorSection.tsx:158、165、172`（三个 `<Switch>`：显示状态栏 / 显示正文标注 / 界面动效）：标签文字写在外层 div 里，Switch 调用未传 `aria-label`（kit.tsx:401-423 中 `aria-label` 是可选 prop，不传即无标注，读屏只报 "switch"）。
- 判断依据：读 kit.tsx:404-423，`role="switch"` 的按钮 `aria-label={ariaLabel}` 未传即为 undefined；Slider 的 range input 无任何可访问名称属性。违反仓库 AGENTS §5.1「Keep components accessible」的约定。
- 建议修法：Slider 增加 `aria-label` prop（或把 label 渲染为 `<label htmlFor>`）；EditorSection 三处 Switch 传 `aria-label`；顺带排查其他直接用 `<Switch>` 不带标签文字的调用点。

---

## 低

### 4. 日期 / 数字格式本地化不一致（英文界面下混用 OS locale、zh-CN 与 en-US 三种格式）

同类问题共 6 处，均为"时间/数字格式没有跟随 DSH 语言设置"，不缺词条（hence 低）：

| 位置 | 现状 | 应为 |
| --- | --- | --- |
| `src/xxzztai/components/settings/AboutSection.tsx:17` | `toLocaleString("zh-CN", { hour12: false })` 写死中文格式 | 按 `getXxzztaiLocale()` 选 `en-US`/`zh-CN` |
| `src/xxzztai/components/settings/ContextSection.tsx:331` | `toLocaleString()`（OS locale） | 同上 |
| `src/xxzztai/components/ai/BalanceIndicator.tsx:48` | `toLocaleString()`（OS locale） | 同上 |
| `src/xxzztai/components/ai/UsageIndicator.tsx:25` | `amount.toLocaleString("en-US", …)` 写死 | 同上 |
| `src/xxzztai/components/settings/ProvidersSection.tsx:330` | `toLocaleString()`（OS locale） | 同上 |
| `src/xxzztai/components/emergence/EmergencePanel.tsx:93` | `toLocaleString(undefined, …)`（OS locale） | 同上 |
| `src/xxzztai/components/library/CreateNovelDialog.tsx:60` | `MAX_NOVEL_WORD_GOAL.toLocaleString()`（OS locale） | 同上 |

对照正例：`src/xxzztai/components/settings/BackupSection.tsx:323` 与 `library/EditNovelDialog.tsx:111` 都正确地按 `getXxzztaiLocale()`（或 `locale`）选择格式；仓库已有 `lib/ui/cn.ts` 的 `formatDateTime/formatNumber` 统一封装但上述调用点没有走。
判断依据：逐处读代码确认调用参数；BackupSection/EditNovelDialog/cn.ts 证明仓库既定做法与这些调用点不一致。
建议修法：统一改走 `lib/ui/cn.ts` 的 `formatDateTime` / `formatNumber`，或按 `getXxzztaiLocale()` 传 locale 参数。

### 5. kit 的 Select / Dropdown 菜单按「视口」夹取位置，未按「插件面板边界」夹取（窄面板可疑点）

- 文件：`src/xxzztai/components/ui/kit.tsx:226-241`（Select 的 `place()`，用 `window.innerWidth/innerHeight`）；`kit.tsx:914-931`（Dropdown 同样只用 `window.innerWidth`）。
- 问题描述：同文件内 `Overlay`（kit.tsx:740-744）与 `ToastProvider`（kit.tsx:1031、1049-1053）都用 `useXxzztaiPanelBounds()` 把浮层限制在插件面板矩形内；Select 下拉与 Dropdown 菜单却是 `position: fixed` + 按视口夹取。当 DSH 把插件面板收窄（侧栏模式，面板远小于窗口）时，下拉菜单可以越出面板右/下边缘，盖到 Harness 宿主界面上。
- 判断依据：同组件库内两套定位基准并存（bounds vs viewport），代码注释（`lib/ui/portal.ts:20-24`）明确说明浮层需要面板边界的原因。
- 建议修法（先实测再改）：在窄面板（面板宽 < 视口宽）下打开 Select/Dropdown，观察菜单是否越出面板；若确认，则 `place()` 改用 `xxzztaiPanelBounds() ?? 视口` 作为夹取矩形，与 Overlay 对齐。

### 6. 右侧栏入口卡片硬编码色值，不随双主题变化

- 文件：`client/index.tsx:40-53`（`RightTabBody` 的「打开写作台」按钮）：`background: "#366b9a"` 内联硬编码；同文件其余 UI 均走 token / currentColor（见 17-24 行 PanelIcon 的注释约定）。
- 问题描述：夜航主题下按钮仍是同一蓝色，且违背仓库规则 AGENTS §5.2「Do not introduce raw hex colors」。此处不在 `src/xxzztai/components` 里，是唯一漏网的原始色值。
- 判断依据：`grep "#[0-9a-fA-F]{3,8}"` 全量扫描后逐条甄别：`InkstoneMark.tsx` 的 hex 是品牌 logo 自身（合理）；`cards/*Editor.tsx` 的 `text-[#315b80]` 等带 `dark:` 变体（有暗色适配）；只有这一处既无 token 又无暗色变体。
- 建议修法：改用 `bg-accent text-accent-ink` 等既有 token 类（该组件在 shadow root 内，generated.css 的 token 变量可用）。

### 7. ChatComposer 里 Enter 键行为在两类菜单间不一致

- 文件：`src/xxzztai/components/ai/ChatComposer.tsx:251-286`
- 问题描述：`@` 引用菜单打开但无匹配项时，Enter 被 `preventDefault()` 吞掉（266-269 行），既不选引用也不发送/换行——用户按下 Enter「毫无反应」；而 `/` 技能菜单打开但无匹配项时，Enter 走 255-263 行的 `if (first)` 分支失败后直接 `return`（未 preventDefault），会插入一个换行且 slash 菜单状态保持打开。同样的"菜单开着但没候选"场景，一个吞键、一个换行，行为不一致。
- 判断依据：逐分支读 handleKeyDown 的控制流（252-273 行）。
- 建议修法：两类菜单统一策略——无候选时取消菜单打开状态并按普通发送/换行处理（或统一吞键 + 关闭菜单），并给无候选状态一个可见提示。

### 8. MentionPicker 不支持方向键导航，键盘用户只能选第一项

- 文件：`src/xxzztai/components/ai/MentionPicker.tsx:120-259`
- 问题描述：`@` 引用选择器列表没有任何键盘导航（无 active index、不监听 ArrowUp/ArrowDown），唯一键盘路径是 ChatComposer 的 Enter 选第一项（`mentionPickFirstRef`）。对键盘/读屏用户，第 2 条以后的候选不可达。同类的 Select（kit.tsx:268-294）和 CommandPalette（CommandPalette.tsx:177-190）都实现了方向键导航，此组件落后。
- 判断依据：通读该组件事件绑定，仅 `onClick`（237 行）；对照 kit.tsx:276-293 与 CommandPalette.tsx:178-184 的既有实现。
- 建议修法：补 active index + `ArrowUp/ArrowDown` 循环、Enter 确认、高亮 `aria-selected`，与 kit Select 的 listbox 交互对齐。

### 9. ToastProvider 的自动消失定时器未在卸载时清理

- 文件：`src/xxzztai/components/ui/kit.tsx:1034-1039`
- 问题描述：`toast()` 里 `window.setTimeout(...)` 的 id 未记录、卸载时不清理。若插件面板在 toast 存活期内被卸载（切换页面、`Desk` 卸载路径 client/index.tsx:134-141），定时器仍会触发并对已卸载组件 `setItems`。React 18 下是无害 no-op，但计时器泄漏且属于不规整模式。
- 判断依据：`useCallback` 内创建 timeout、组件无对应 cleanup effect；对照同文件其他 effect 均有 cleanup。
- 建议修法：把定时器 id 存入 ref，`ToastProvider` 卸载 effect 中逐个 `clearTimeout`；或改用 React 18 的 `useSyncExternalStore` 模式。

### 10.（可疑点，需复测）编辑器 extensions 以 `[tr]` 为依赖，语言切换可能重建编辑器

- 文件：`src/xxzztai/components/editor/EditorCanvas.tsx:220-231`（`extensions` useMemo 依赖 `[tr]`，`Placeholder.configure({ placeholder: tr(...) })`）；`useEditor` 调用在 233-258 行。
- 问题描述：DSH 切换语言会使 `tr` 重新渲染 → `extensions` 数组引用变化。Tiptap v3 的 `useEditor` 在 extensions 变化时的具体行为（重建 vs 仅 setOptions）需要实测确认：若重建，光标位置与撤销栈会丢（内容本身保存在上层 draft state，不会丢字）。
- 判断依据：静态代码只能确认依赖关系，不能确认 Tiptap 运行时行为，故列为可疑点而非确认 bug。
- 建议验证步骤：英文/中文切换 DSH 语言（正文有未保存修改、光标在文中间），观察光标是否回到文首、撤销是否失效；若复现，改法是把 placeholder 经 `Placeholder.configure` 的动态 `placeholder` 函数（读取当前语言）或在重建时恢复 selection。

---

## 已核实、排除的伪阳性（供验收复跑参考）

1. 卡片编辑器 `<EditorSection title="基本信息">`、`<AiTextField label="印象">`、`<TagsInput label="别名">` 等大量裸中文字符串——包装组件在渲染层统一 `tr()`（`cards/CardEditorDocument.tsx:45`、`outline/form-kit.tsx:237/254/308-311`），英文词典有对应键（`en/cards.ts:63/85/345/359` 等），界面英文下不漏中文。
2. `EmergencePanel.tsx:63-76` 的 `VIEWS`/`MODES` 裸中文 label/hint——渲染处全部 `tr()`（1086、1103、1108 行），hint 的三个键都在 `en/emergence.ts:152-154、276`，无缺失。
3. `AiPanel.tsx:1064` 的 `<UsageIndicator label="今日">`——UsageIndicator 内部对 label 做 `tr()`（UsageIndicator.tsx:28-32），非漏翻译。
4. `app/novel/[novelId]/page.tsx:229` 的封面兜底字 `"砚"`——品牌标识（与 InkstoneMark 同源），非用户可见文案，按 AGENTS §5.4 属品牌名例外。
5. `EditorHeader.tsx`、`EditorWorkbench.tsx` 的窄宽断点：header 用 `@container/editor-header` 容器查询、workbench 用面板实测宽度（`panelWidth >= 768`，EditorWorkbench.tsx:108-109）而非视口断点，窄面板下导航正确切换为抽屉，未发现断点错位。

## 覆盖说明（未覆盖部分）

- 未做浏览器实测（双主题截图、860px/1440px 实机走查）：本环境为 Windows 无头排查，第 5、10 条已注明需实测复现。
- `src/xxzztai/components/landing/**`（落地页）只做了词典与硬编码扫描，未逐屏走查。
- 后端返回的中文错误串翻译链路属 Task #1（后端）范围，本报告未重复排查。
