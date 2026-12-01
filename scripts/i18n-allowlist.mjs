/**
 * 客户端中文文案白名单。
 *
 * 闸门（scripts/check-i18n.mjs）会反向扫描客户端代码里的每一条中文字面量：
 * 要么已在英文词典里（说明渲染时会被翻译），要么列在这里并写明原因，
 * 否则构建失败 —— 英文界面就不会漏出中文。
 *
 * 常见的三类合法例外：
 * 1. 发给模型的字段名 / 提示词（模型读，不给人看）；
 * 2. 匹配用的别名与判定用的关键字（只做相等或正则判断，不渲染）；
 * 3. 演示内容、作者内容、品牌字样（按 AGENTS.md §5.4 保持原文）。
 *
 * 新增条目前请确认：这串文字确实不会出现在英文界面上。
 */

/** @type {{ file: string, texts: string[], reason: string }[]} */
export const I18N_ALLOWLIST = [
  {
    file: "src/xxzztai/components/ai/AiTaskBar.tsx",
    texts: [
      "基于最近正文承接续写约 600 字",
      "把选中的段落扩写得更丰满（需选中正文）",
      "润色选中段落，保持原意与人物口吻（需选中正文）",
      "改写选中段落，去除 AI 腔调与套话（需选中正文）",
      "体检当前章节：节奏、冲突、人物一致性与伏笔",
      "推演接下来 3–5 章的剧情走向",
      "请基于本书总纲、当前卷纲、本章章纲、人物档案与最近正文，推演接下来 3–5 章的剧情走向。要求：每章给出核心冲突、关键转折、伏笔回收/埋设与情绪曲线；只输出规划，不要写正文散文。",
      "为当前章节生成或补全章纲",
      "承接当前章末尾续写约600字，追加到本章，不新建下一章。",
    ],
    reason: "快捷任务的提示词正文，发给模型；按钮标题另有 label（已入词典）。",
  },
  {
    file: "src/xxzztai/components/ai/ContextDrawer.tsx",
    texts: ["前情回顾", "章节摘要"],
    reason: "用来匹配服务端分节名的关键字，不直接展示。",
  },
  {
    file: "src/xxzztai/components/ai/errors.ts",
    texts: ["模型输出因长度限制被截断"],
    reason: "只用来判断 Provider 错误是否属于输出截断；展示文案另有词条。",
  },
  {
    file: "src/xxzztai/components/ai/skills.ts",
    texts: [
      "帮我开书：先提炼一个可复用的开篇结构，再按这个结构写一段 300 字左右的开篇。",
      "接着本章最后一段续写 300 字左右，保持视角与语气一致，结尾留一个钩子；写完后把新增剧情要点同步给我，方便我更新档案。",
      "帮我给当前章节去 AI 味：先指出最像 AI 的三处，再把它们改写成更具体的动作、感官与对话。",
      "给当前章节做一次体检：开头钩子、信息密度、冲突推进、章末悬念各打分，并列出三处最值得改的地方。",
    ],
    reason: "技能 prompt 模板，发给模型；技能名称与说明另有词条。",
  },
  {
    file: "src/xxzztai/components/ai/styles.ts",
    texts: ["【文风偏好】"],
    reason: "拼进自定义指令发给模型的分节标题。",
  },
  {
    file: "src/xxzztai/components/ai/utils.ts",
    texts: ["角色表", "选中文本", "选中内容"],
    reason: "上下文分节的匹配别名，只用于把服务端分节映射回开关。",
  },
  {
    file: "src/xxzztai/components/cards/CharacterEditor.tsx",
    texts: [
      "角色外貌",
      "角色说话风格",
      "角色性格与行事逻辑",
      "角色目标",
      "角色秘密",
      "角色成长弧",
      "角色自我叙事",
      "角色恐惧",
      "角色执念",
      "角色认知偏差",
      "角色当前状态",
      "角色句式节奏",
      "角色标志性小动作",
    ],
    reason: "AiTextField 的 field：发给模型的字段名，界面标题是 label（已入词典）。",
  },
  {
    file: "src/xxzztai/components/cards/LocationEditor.tsx",
    texts: ["地点印象", "地点感官", "地点空间", "地点常驻", "地点规矩", "地点叙事", "地点现状"],
    reason: "AiTextField 的 field：发给模型的字段名，界面标题是 label（已入词典）。",
  },
  {
    file: "src/xxzztai/components/cards/WorldEditor.tsx",
    texts: ["设定摘要", "设定正文"],
    reason: "AiTextField 的 field：发给模型的字段名，界面标题是 label（已入词典）。",
  },
  {
    file: "src/xxzztai/components/editor/EditorErrorBoundary.tsx",
    texts: ["[editor] 局部面板渲染失败："],
    reason: "console.error 前缀，只进浏览器控制台。",
  },
  {
    file: "src/xxzztai/components/editor/EditorWorkbench.tsx",
    texts: ["[xxzztai] 手动保存失败:"],
    reason: "console.error 前缀，只进浏览器控制台。",
  },
  {
    file: "src/xxzztai/components/outline/BlueprintEditor.tsx",
    texts: ["本章情节要点", "本章结尾钩子", "本章备注"],
    reason: "AI 补写时的字段名，发给模型。",
  },
  {
    file: "src/xxzztai/components/outline/BlueprintEditor.tsx",
    texts: ["请根据本书总纲、卷纲与本章已有正文，为下面选中的章纲字段写一段可直接使用的成稿；具体到事件、人物与场景，避免空话。"],
    reason: "AI 补写的提示词，发给模型。",
  },
  {
    file: "src/xxzztai/components/outline/NovelOutlinePanel.tsx",
    texts: ["卖点与核心冲突"],
    reason: "AI 补写时的字段名，发给模型。",
  },
  {
    file: "src/xxzztai/components/outline/NovelOutlinePanel.tsx",
    texts: ["请根据本书已有信息（标题、类型、简介、角色与设定），为下面选中的总纲字段写一段可直接使用的成稿，约 120–200 字；具体、克制、避免空话套话。"],
    reason: "AI 补写的提示词，发给模型。",
  },
  {
    file: "src/xxzztai/components/outline/VolumePanel.tsx",
    texts: ["本卷关键事件", "本卷伏笔计划"],
    reason: "AI 补写时的字段名，发给模型。",
  },
  {
    file: "src/xxzztai/components/outline/VolumePanel.tsx",
    texts: ["请根据本书总纲与已有章节，为下面选中的卷纲字段写一段可直接使用的成稿，约 120–200 字；具体到事件与人物选择，避免空话。"],
    reason: "AI 补写的提示词，发给模型。",
  },
  {
    file: "src/xxzztai/components/settings/EditorPreview.tsx",
    texts: [
      "夜雨落在长街尽头，灯影被风吹得忽明忽暗。她握紧伞柄，听见身后传来极轻的脚步声，却没有回头。",
      "“你迟到了。”少年站在檐下，雨水顺着他的剑鞘滑落，在青石板上碎成细小的光。",
      "沈砚把那块缺角的船牌按在账本上。铜面还是凉的，「九」字却已经磨得只剩轮廓。",
    ],
    reason: "排版预览用的演示正文，属于示例稿，按 AGENTS.md §5.4 不翻译。",
  },
  {
    file: "src/xxzztai/components/settings/settings-utils.ts",
    texts: [
      "DeepSeek 官方接口。Base URL 使用官方地址 https://api.deepseek.com 才能查询账户余额。",
      "使用 Harness 里已经配置好的模型，不需要再填一把 API Key。",
      "无需网络与密钥，用内置示例文本跑通全部流程。",
    ],
    reason: "接入方式的说明文案；当前界面只展示 label 与 defaultBaseUrl，hint 未渲染。",
  },
  {
    file: "src/xxzztai/components/ui/kit.tsx",
    texts: ["useToast 必须在 <ToastProvider> 内使用"],
    reason: "开发期不变量报错，属于开发者信息。",
  },
]

/**
 * 同一个中文键在不同界面承担不同意思，允许译法不同。
 * 合并会毁掉其中一个语义，所以这里列出来并写清原因；
 * 除这些之外，同一个键只允许一个英文说法（详见 check-i18n.mjs 的 DRIFT 检查）。
 */
export const I18N_SEMANTIC_KEY_COLLISIONS = {
  "角色": "单数（字段）/ 复数（页签）/ Cast（推演）三种语境",
  "章节": "单数（字段）/ 复数（统计）",
  "修改": "动作 Edit / 状态标记 Edited",
  "目标字数": "本章目标（章纲）与全书目标（作品信息）是两个数",
  "历史": "History（记录）/ Historical（类型名）",
  "关闭": "关闭对话框 Close / 开关处于关闭 Off",
  "全部类型": "资料类型 types / 作品类型 genres",
  "类型": "资料 Type / 作品 Genre",
  "卷": "静态列名 Volume / 计数复数 volumes",
  "新增": "动作 Add / 标记 Added",
  "最新": "排序 Newest / 状态 Up to date",
  "启用": "状态 Enabled / 动作 Enable",
};
