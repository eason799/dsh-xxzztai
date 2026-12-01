# UI 排查存疑条目实证复核报告（Task #7）

复核人：知微（UX 设计）
日期：2026-11-28
对象：reports/bug-scan-ui.md 中标注「需实测」与静态存疑的 3 条（原第 5、6、10 条）。其余 7 条已定论，未复跑。
约束：只排查，未修改任何源码；唯一写入为本报告。

环境说明：本机无浏览器可用，条目 1 采用「依赖库源码级运行路径推演」定论（证据为已安装依赖的实际代码，非文档）；条目 2、3 为静态对照即可定论。三条均给出明确结论。

---

## 条目 1：EditorCanvas extensions 依赖 [tr] 的语言切换问题

### 结论：**排除**（不重建编辑器、不丢光标；占位符文案在语言切换后不会更新——这是一个独立的小缺陷，另记为低级新发现 ①）

### 复核方法
读已安装依赖的实际源码（@tiptap/react 3.33.1），推演「切换 DSH 语言 → useT 重渲染 → extensions 数组引用变化 → useEditor 收到新 deps」的完整运行路径。

### 证据链

1. **切换语言会改变 extensions 引用**。`src/xxzztai/lib/i18n/index.tsx:27-33`：`useT()` 用 `useCallback(..., [locale])`，locale 变化时 `tr` 是新引用 → `EditorCanvas.tsx:220-231` 的 `useMemo(..., [tr])` 重算 → `extensions` 数组是新引用（数组元素本身不变，7 个扩展实例相同）。

2. **useEditor 对 deps 变化的反应是「重建编辑器」而非 setOptions**。`node_modules/@tiptap/react/dist/index.js:436-445`：`onRender(deps)` 中，`deps.length === 0` 才走 `compareOptions → setOptions` 分支；deps 非空时走 `refreshEditorInstance(deps)`（445 行）。EditorCanvas 调用 `useEditor({...})` 未传第二参（EditorCanvas.tsx:233），**默认 deps = []** → 走 compareOptions 分支。

3. **compareOptions 对 extensions 的比较是「逐元素引用比较」**。`index.js:419-425`：数组长度相同且每个元素引用相同则视为相等。EditorCanvas 的 useMemo 只在 `tr` 变化时重算——但 `tr` 变化时 useMemo 重算出的数组**元素是同一批扩展实例**吗？是：`useMemo` 依赖 `[tr]`，`tr` 引用变化触发重算，但重算结果里 `StarterKit.configure(...)` 等**每次都调用 configure 创建新实例**。所以 extensions 变了，`compareOptions` 返回 false。

4. **setOptions 不重建扩展、不重建视图**。`node_modules/@tiptap/core/dist/index.js:6743-6754`：`setOptions` 只合并 options、更新 editorProps、`view.updateState(this.state)`——不重新注册扩展、不重建 ProseMirror state，**光标与撤销栈原样保留**。

5. **运行路径合成**：语言切换 → extensions 新数组（元素也是新实例）→ `compareOptions` false → `editor.setOptions(...)` → 编辑器实例、ProseMirror state、光标位置、undo history 全部保留。**第 10 条担心的「重建编辑器丢光标」不成立**。

### 但发现一个新问题（低级 ①）
`setOptions` 不触发 Placeholder 插件重新计算 decorations（decoration 只在 transaction 时重算，见 `node_modules/@tiptap/extensions/dist/index.js:457-468` 的 `apply(tr, ...)` 开头 `if (!tr.docChanged && !tr.selectionSet) return prev`）。而 placeholder 文案是 `Placeholder.configure({ placeholder: tr("在这里落笔……") })`（EditorCanvas.tsx:223）在扩展创建时固化的字符串。setOptions 走 `index.js:441-444`：`this.editor.setOptions({...this.options.current})`，其中 options.current.extensions 是新数组，但 core 的 setOptions（core/index.js:6743-6754）**根本不读 options.extensions**——扩展实例不更新。结果：**英文界面下切换语言，空文档的占位符仍显示中文「在这里落笔……写成段落，别写成 PPT。」**，直到下一次输入/选区变化或重新打开章节才刷新。仅空文档首段可见，影响极小。
- 建议修法：把 placeholder 写成函数形式 `Placeholder.configure({ placeholder: () => tr("...") })`（`createPlaceholderDecoration` 支持 `typeof placeholder === "function"`，extensions/dist/index.js:199-204），文案即可随每次 decoration 重算取当前语言。

### 需人工验证步骤（如需浏览器确认）
英文界面打开有空正文的章节 → DSH 设置切到中文 → 观察光标位置不变、占位符是否仍为英文（若仍为英文即证实上述新问题）。

---

## 条目 2：硬编码色值 #366b9a 在双主题下的实际表现

### 结论：**确认 bug**（维持原第 6 条判定，且补齐了「值恰好等于浅色主题 accent」这一细节）

### 复核方法
对照设计 token 定义逐值比对；核对 client/index.tsx 中该按钮所在渲染环境的主题作用域。

### 证据

1. **token 定义**（`src/xxzztai/app/globals.css`）：
   - 浅色（8-26 行）：`--accent: #366b9a`、`--accent-ink: #ffffff`；
   - 深色（48-65 行）：`--accent: #9dc4e7`、`--accent-ink: #102333`。
2. **硬编码处**：`client/index.tsx:40-53`（RightTabBody「打开写作台」按钮）`background: "#366b9a", color: "#fff"`。
3. **主题作用域**：该按钮渲染在 `sidebar.right.pane.tab` 槽位（index.tsx:206-210），由 Harness 挂载在宿主右侧栏，**不在插件自己的 shadow root 内**——`setThemeRoots([host, mount, portal])`（index.tsx:109）只标记插件面板内三个节点，`globals.css` 的主题变量作用域是 `:host, .xz-app, .xz-portal`（globals.css:8-10）。因此该按钮所在宿主环境中**既有 token 也拿不到**，写 token 类也未必生效。
4. **双主题表现推演**：
   - 浅色宿主：`#366b9a` = 浅色主题 accent，视觉与主界面一致——巧合地正确；
   - 深色宿主：按钮仍是深蓝 `#366b9a` + 白字，而插件内部同类按钮是浅蓝 `#9dc4e7` + 深字——**与夜航主题明显脱节**，且白字对 `#366b9a` 的对比度 4.9:1 尚可，但与界面其余部分割裂。

### 建议修法
该组件拿不到插件 token，建议用 CSS 变量 + 宿主主题回退：读取宿主 data-ds-dark-theme（index.tsx:111-113 已有该监听逻辑可复用），或简单方案——按 `prefers-color-scheme` 内联两套色值；根治方案是与宿主协调把该槽位也纳入插件样式作用域（改动大，需另立任务）。

---

## 条目 3：Select/Dropdown 视口夹取 vs .xz-portal 面板边界定位

### 结论：**确认 bug**（维持原第 5 条判定，并补齐了决定性证据：菜单挂在 .xz-portal 内但定位完全按视口计算）

### 复核方法
对照浮层定位的三套实现（Overlay / Toast / Select+Dropdown）与 .xz-portal 的 CSS 定位规则，推演窄面板场景。

### 证据

1. **.xz-portal 自身是 `position: fixed; inset: 0`**（client/app.css:97-102）——portal 容器铺满整个 Harness 视口，不是面板矩形。
2. **Overlay 模式做了面板夹取**：`kit.tsx:740-744` 用 `useXxzztaiPanelBounds(open)` 把弹窗的 left/top/width/height 限制在面板矩形内；`lib/ui/portal.ts:25-31` 的 `xxzztaiPanelBounds()` 返回插件面板 host 的 getBoundingClientRect，且注释（portal.ts:20-24）明确说明目的：「浮层是 position: fixed 的，直接 inset-0 会铺满整个 Harness 窗口；用面板矩形当浮层的边界，弹窗才会在面板内居中、遮罩也不会盖住宿主侧栏」。
3. **Select 菜单没有这层夹取**：`kit.tsx:226-241` `place()` 直接用 `window.innerHeight/innerWidth` 算 top/left/maxHeight；`kit.tsx:914-931` Dropdown 的 place 同样只用视口。菜单 DOM 挂在 `xxzztaiPortal()`（kit.tsx:332-386、962-999），即 .xz-portal 内，`position: fixed` 相对视口定位。
4. **窄面板推演**：DSH 侧栏模式下面板宽约 400-500px，视口 1400px。Select 锚点靠近面板右缘时，`left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8))`（kit.tsx:240）允许菜单左边缘落在面板右侧之外——菜单最宽 168px+ 会伸进宿主区域，视觉上「插件的下拉菜单盖到了 DSH 界面上」。Dropdown（width 默认 208，kit.tsx:900）同理。
5. **反向佐证**：ToastProvider 明确做了 bounds 处理（kit.tsx:1031、1049-1053），同一文件内两套标准并存，说明 Select/Dropdown 是遗漏而非有意设计。

### 建议修法
`place()` 内把视口矩形替换为 `xxzztaiPanelBounds() ?? { left:0, top:0, width: window.innerWidth, height: window.innerHeight }`（与 hooks.ts:68-70 的 fallback 写法一致），夹取逻辑不变；注意 Select 菜单在面板极窄时的最小宽度 168px 仍可能溢出，可加 `Math.min(width, bounds.width - 16)` 兜底。

---

## 复核过程发现的其他新问题

（低级 ②）**EditorHeader 沉浸按钮 Tooltip 包裹了 hidden 元素**：`src/xxzztai/components/editor/EditorHeader.tsx:211-217`——Tooltip 的 label 是「沉浸模式」，但内部 span 在窄容器下 `hidden`（`@min-[640px]/editor-header:inline-flex`），此时用户悬停一个不可见元素，Tooltip 的 `group-hover` 永远不触发，无实际危害；但 IconButton（可聚焦）在 span 内被 `hidden` 一并隐藏，Tab 序列中会跳过，键盘用户在窄面板下无法用键盘进入沉浸模式（Esc 仍可退出，Alt+3 仍可进入）。建议：hidden 条件移到 Tooltip 外层，或窄容器下保留 IconButton 仅隐藏 Tooltip。

## 汇总

| 原条目 | 结论 | 关键证据 |
| --- | --- | --- |
| #10 语言切换（extensions 依赖 tr） | 排除（不重建编辑器） | @tiptap/react 3.33.1 index.js:436-445、419-425；@tiptap/core 3.33.1 index.js:6743-6754 |
| 新发现 ① 占位符语言不随切换刷新 | 确认（低） | @tiptap/extensions 3.33.1 index.js:457-468、199-204；EditorCanvas.tsx:223 |
| #6 硬编码色值 #366b9a | 确认（低→双主题脱节坐实） | globals.css:23/62；client/index.tsx:40-53、109、206-210 |
| #5 Select/Dropdown 视口夹取 | 确认（中→低，窄面板实际存在） | app.css:97-102；kit.tsx:226-241、914-931、740-744；portal.ts:25-31 |
| 新发现 ② 沉浸按钮窄容器隐藏 | 确认（低） | EditorHeader.tsx:211-217 |

严重程度校准说明：#5 维持「低」——实际触发需「面板显著窄于视口 + 锚点靠右缘 + 用户打开下拉」三条件叠加，且 DSH 桌面主场景面板即视口，不触发；侧栏模式可复现。
