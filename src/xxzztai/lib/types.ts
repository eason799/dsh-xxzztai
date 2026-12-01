/**
 * 小说写作台 Xxzztai — 领域类型定义（前后端共享）
 *
 * 设计原则：
 * - 作品 > 卷 > 章 > 场景 四级结构；场景级规划放在章纲（ChapterBlueprint.scenes）里，
 *   正文本身仍以「章」为编辑单元，降低认知负担。
 * - 所有可被 AI 读取的资料都有 aiVisible / revealAtChapter 两个渐进披露开关。
 * - 故事档案（StoryArchive）是按章抽取的「事实账本」，不是摘要。
 */

export type ID = string;

/* ============================== 作品 / 卷 / 章 ============================== */

export type NovelStatus = "draft" | "serializing" | "completed" | "archived";

export interface Novel {
  id: ID;
  title: string;
  subtitle: string;
  author: string;
  genre: string;
  tags: string[];
  synopsis: string;
  /** 占位封面样式：预设渐变 key */
  coverKey: string;
  status: NovelStatus;
  /** 目标总字数 */
  wordGoal: number;
  /** 目标截止日期（YYYY-MM-DD，本地日）；空字符串表示没设 */
  deadline: string;
  targetChapters: number;
  /**
   * 投稿口径（连载用）：投哪家平台、写给谁、对标哪几本、更新节奏。
   * 这些不写进库，AI 每次换会话都得重新口头交代一遍；写下来才能按平台尺度写作。
   */
  platform: string;
  targetReader: string;
  /** 对标作品：给模型看「这个平台的合格线长什么样」 */
  benchmarkBooks: string[];
  /** 更新节奏，如「日更 4000 字」；影响存稿与断更提醒的口径 */
  updateFreq: string;
  /**
   * 过审追加词表：平台退稿时回传的具体词，粘进来就参与全稿扫描。
   * 内置词表只收通用高风险词；每家的雷区不一样，退稿后能复盘才不会再撞第二次。
   */
  complianceWords: string[];
  /** 文风指南：叙述视角、语言风格、禁用词等，会进入 AI 上下文 */
  styleGuide: string;
  /** 本书插画画风；留空沿用设置里的默认画风（不同作品可以各用一套） */
  illustrationStyle: string;
  pov: string;
  forbiddenWords: string[];
  /** 主要角色速览（用于 AI 上文摘要，也可从 characters 生成） */
  createdAt: string;
  updatedAt: string;
  lastOpenedAt: string | null;
}

export interface Volume {
  id: ID;
  novelId: ID;
  title: string;
  summary: string;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
}

export type ChapterStatus = "draft" | "revising" | "done";

export interface Chapter {
  id: ID;
  novelId: ID;
  volumeId: ID | null;
  title: string;
  /** 正文 HTML（Tiptap 序列化） */
  content: string;
  /** 本章摘要（作者或 AI 生成，进入后文上下文） */
  summary: string;
  status: ChapterStatus;
  orderIndex: number;
  wordCount: number;
  /** 本章在故事时间线上的起始天数；-1 = 还没排到时间线上（不参与世界快照与快照注入） */
  startDay: number;
  /** 本章横跨的故事天数；未排布时为 0 */
  durationDays: number;
  /** 备注：本章要写什么、修改待办 */
  notes: string;
  /**
   * 发布台账：这一章真正上线的日期（YYYY-MM-DD）。
   * 定稿不等于发布——存稿天数、断更预警都要靠这个字段算，所以不从状态推导。
   */
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
}

export type ChapterSummary = Omit<Chapter, "content">;

/**
 * 读者数据快照：平台后台的「追读人数 / 完读率 / 收藏」。
 * 一本书每章一条（重录即覆盖），用来算弃书点：相邻两章的追读差就是这一章掉的人。
 */
export interface ReaderSnapshot {
  id: ID;
  novelId: ID;
  chapterId: ID;
  /** 追读 / 阅读人数 */
  readers: number;
  /** 完读率，0–100 的整数百分比 */
  completionRate: number;
  /** 收藏 / 加入书架 */
  favorites: number;
  /** 录入日期（YYYY-MM-DD） */
  recordedAt: string;
  updatedAt: string;
}

/* ============================== 故事时间线与世界快照 ============================== */

export interface StoryTimeline {
  novelId: ID;
  /** 故事第 0 天对应的日期（YYYY-MM-DD），留空则只按天数计 */
  origin: string;
  /** 快照间隔（天）：每满这么多天，网格上就该有一份世界快照 */
  unitDays: number;
  updatedAt: string;
}

export interface SnapshotEntity {
  name: string;
  desc: string;
}

export interface SnapshotEvent {
  /** 故事天数；时间不详时为 null */
  day: number | null;
  title: string;
  desc: string;
}

/** 某一时间点上的世界状态（角色 / 势力 / 关系 / 物品 / 事件） */
export interface WorldSnapshot {
  id: ID;
  novelId: ID;
  /** 这份快照覆盖到的故事天数（取值为快照间隔的整数倍） */
  day: number;
  unitDays: number;
  /** 世界观综述 */
  world: string;
  characters: SnapshotEntity[];
  factions: SnapshotEntity[];
  relations: string[];
  items: SnapshotEntity[];
  events: SnapshotEvent[];
  /** 这一段时间的关键变化 */
  summary: string;
  /** ai = 模型生成；carry = 这段时间没有已写章节，沿用上一版；manual = 作者手改 */
  source: "ai" | "carry" | "manual";
  createdAt: string;
  updatedAt: string;
}

export interface TimelineChapterEntry {
  chapterId: ID;
  title: string;
  index: number;
  startDay: number;
  durationDays: number;
  endDay: number;
  /** 是否已经排到时间线上（startDay >= 0） */
  placed: boolean;
  hasMaterial: boolean;
}

export interface TimelineFacts {
  unitDays: number;
  origin: string;
  latestSnapshotDay: number;
  /** 已写章节走到第几天（未排布章节按 0 计） */
  storyEnd: number;
  /** 下一个该落快照的网格点 */
  nextSnapshotDay: number;
  gridDays: number[];
  snapshotDays: number[];
  schedule: TimelineChapterEntry[];
}

/* ============================== 三级大纲 ============================== */

export interface NovelOutline {
  id: ID;
  novelId: ID;
  /** 一句话故事 */
  premise: string;
  theme: string;
  tone: string;
  /** 主线 */
  mainPlot: string;
  subplots: string[];
  characterArcs: { character: string; arc: string }[];
  worldRules: string[];
  /** 结局构想 */
  ending: string;
  /** 核心冲突 / 卖点 */
  hooks: string[];
  updatedAt: string;
}

export interface VolumeOutline {
  id: ID;
  volumeId: ID;
  novelId: ID;
  summary: string;
  arcGoal: string;
  keyEvents: string[];
  /** 本卷要收/埋的伏笔 */
  foreshadowPlan: string[];
  /**
   * 连载要用的四个刻度。只写「简介 + 目标」的话，战力膨胀、换地图全靠回忆，
   * 只能等崩了才发现；写成字段才能在本卷写完时对账。
   */
  /** 卷主题：这一卷到底在讲什么（一句话） */
  theme: string;
  /** 卷收获：本卷结束时主角拿到了什么（境界 / 资源 / 人脉 / 情报） */
  gain: string;
  /** 实力上限：本卷允许触及的最高战力，越级要付什么代价 */
  powerCeiling: string;
  /** 换地图：本卷是否换舞台，旧舞台怎么收尾 */
  mapChange: string;
  updatedAt: string;
}

export interface ScenePlan {
  id: string;
  title: string;
  summary: string;
  purpose: string;
  characters: string[];
  location: string;
  /** 情绪走向，如「压抑 → 爆发 → 余韵」 */
  emotion: string;
}

/** 章纲的节奏标记：悬念与转折的强度，方便扫读整卷的起伏。 */
export type BlueprintTension = "low" | "medium" | "high";

/**
 * 章末钩子的四种类型（网文实操口径）。
 * 之前钩子只是 string[]，「连续两章同型」只能靠作者记；标了类型才能被体检拦住。
 * 旧数据（纯字符串）导入后类型为空，不算「同型」，也不硬猜。
 */
export type HookKind = "crisis" | "suspense" | "twist" | "expectation";

export interface ChapterHook {
  /** 空字符串 = 旧数据 / 作者还没标类型 */
  kind: HookKind | "";
  text: string;
}

export const HOOK_KINDS: HookKind[] = ["crisis", "suspense", "twist", "expectation"];

export const HOOK_KIND_LABEL: Record<HookKind | "unspecified", string> = {
  crisis: "危机",
  suspense: "悬念",
  twist: "反转",
  expectation: "期待",
  unspecified: "未分类",
};

export interface ChapterBlueprint {
  id: ID;
  chapterId: ID;
  novelId: ID;
  /** 本章目标 / 一句话简介 */
  goal: string;
  pov: string;
  /** 核心冲突 */
  conflict: string;
  /** 情绪曲线 */
  emotionalArc: string;
  /** 分场计划 */
  scenes: ScenePlan[];
  /** 关键情节节点 */
  plotPoints: string[];
  /** 章末钩子 */
  hooks: ChapterHook[];
  /** 悬念强度：这一章留下的疑问有多强 */
  suspense: BlueprintTension;
  /** 转折强度：这一章推翻或反转的力度 */
  twist: BlueprintTension;
  targetWords: number;
  notes: string;
  updatedAt: string;
}

/* ============================== 角色 / 世界观 / 伏笔 ============================== */

export type CharacterRole =
  | "protagonist"
  | "antagonist"
  | "supporting"
  | "mentor"
  | "ensemble"
  | "other";

/**
 * 语言基因卡：把「这个人怎么说话」固化成可校验的基因。
 * 对话写作与章节体检都以此为准：口头禅要偶尔出现，禁说词绝不能出现。
 * 存在 characters.speech_profile（JSON 列），空对象 = 未登记。
 */
export interface SpeechProfile {
  /** 句式节奏：长短句习惯、语气快慢 */
  rhythm?: string;
  /** 高频口头禅 */
  catchphrases: string[];
  /** 禁说词：这个角色绝不会说的话 */
  forbidden: string[];
  /** 标志性小动作：说话或紧张时的小动作 */
  signatureAction?: string;
}

/** 把任意（可能残缺或旧数据）的值收敛成合法的 SpeechProfile。 */
export function normalizeSpeechProfile(value: unknown): SpeechProfile {
  const record = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const list = (input: unknown): string[] =>
    Array.isArray(input)
      ? input.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim())
      : [];
  const text = (input: unknown): string | undefined =>
    typeof input === "string" && input.trim() !== "" ? input.trim() : undefined;
  return {
    ...(text(record.rhythm) ? { rhythm: text(record.rhythm) } : {}),
    catchphrases: list(record.catchphrases),
    forbidden: list(record.forbidden),
    ...(text(record.signatureAction) ? { signatureAction: text(record.signatureAction) } : {}),
  };
}

export interface CharacterRelation {
  targetId: ID;
  relation: string;
  note: string;
}

/** 认知条目的确信度：known 确知 / suspected 存疑 / assumed 误信（以为知道，其实是错的）。 */
export type CognitionCertainty = "known" | "suspected" | "assumed";

export const COGNITION_CERTAINTY_LABEL: Record<CognitionCertainty, string> = {
  known: "确知",
  suspected: "存疑",
  assumed: "误信",
};

/** 认知条目：「谁知道什么」。信息不对称（误会、背叛、意外的忠诚）从这里长出来。 */
export interface CognitionEntry {
  id: string;
  /** 这条认知关于什么（人 / 事 / 物） */
  topic: string;
  /** 他以为的内容——assumed 的条目未必是事实 */
  content: string;
  certainty: CognitionCertainty;
  /** 作者备注：这条认知从哪来、什么时候会被戳破 */
  note: string;
  /** 从第几章开始知道（全书阅读序，1 起）；空 = 一直知道。写作时按当前章过滤，避免第三章用上第二十章才获知的事。 */
  fromChapter?: number | null;
  /** 到第几章为止还成立（被推翻 / 被澄清）；空 = 至今仍成立。写第 N 章时，untilChapter <= N 的条目不再注入。 */
  untilChapter?: number | null;
}

/** 记忆条目的分层：fact 事实 / emotion 情感 / relation 关系。 */
export type MemoryKind = "fact" | "emotion" | "relation";

export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = {
  fact: "事实记忆",
  emotion: "情感记忆",
  relation: "关系记忆",
};

/** 记忆状态：active 仍在生效 / reinterpreted 被后一次事件重新解释 / unresolved 显式悬置，等一个答案。 */
export type MemoryStatus = "active" | "reinterpreted" | "unresolved";

export const MEMORY_STATUS_LABEL: Record<MemoryStatus, string> = {
  active: "仍在生效",
  reinterpreted: "已被重解释",
  unresolved: "悬而未决",
};

/**
 * 记忆条目：分层叙事记忆。代谢不是删除——把旧记忆降权（weight 调低），
 * 让它从「现在还影响行为」淡出成「只在被提起时想起」；也可以显式标记为
 * 悬而未决或已被重新解释，避免角色同时相信两套互相打架的旧事。
 */
export interface MemoryEntry {
  id: string;
  content: string;
  kind: MemoryKind;
  /** 1-5，5 最重；进入上下文时按权重取舍 */
  weight: number;
  /** 缺省按 active 处理，兼容旧数据 */
  status?: MemoryStatus;
  /** 作者备注：这条记忆被谁、因为什么改写或悬置 */
  note?: string;
  /** 从第几章起拥有这段记忆（事件回写时自动落章号）；空 = 不设时间窗。 */
  fromChapter?: number | null;
  /** 到第几章为止仍算「还记得」；空 = 一直记得。 */
  untilChapter?: number | null;
}

/** 关系债的类别：承诺 / 亏欠 / 共同秘密 / 羞辱 / 恩情 / 信任 / 怨恨。 */
export type RelationshipDebtKind = "promise" | "debt" | "secret" | "humiliation" | "gratitude" | "trust" | "hate";

export const RELATIONSHIP_DEBT_KIND_LABEL: Record<RelationshipDebtKind, string> = {
  promise: "承诺",
  debt: "亏欠",
  secret: "共同秘密",
  humiliation: "羞辱",
  gratitude: "恩情",
  trust: "信任",
  hate: "怨恨",
};

export type RelationshipDebtStatus = "open" | "settled" | "broken";

export const RELATIONSHIP_DEBT_STATUS_LABEL: Record<RelationshipDebtStatus, string> = {
  open: "未清",
  settled: "已清",
  broken: "破裂",
};

/**
 * 关系债：角色对另一个角色欠着什么、信着什么、恨着什么、瞒着什么。
 * 推演不是每轮重新生成，而是这些债在角色之间滚利息。
 */
export interface RelationshipDebt {
  id: string;
  /** 对方角色名（可以是场外角色） */
  target: string;
  kind: RelationshipDebtKind;
  /** 具体欠了什么 / 承诺了什么 / 瞒着什么 */
  content: string;
  /** 1-5，5 最重，进入提议底牌时按权重取舍 */
  weight: number;
  status: RelationshipDebtStatus;
  /** 这笔债从第几章欠下（事件回写时自动落章号）；空 = 不设时间窗。 */
  fromChapter?: number | null;
  /** 到第几章为止还挂着；空 = 至今未了结。写第 N 章时 untilChapter <= N 的条目不再注入。 */
  untilChapter?: number | null;
}

export type CharacterStatus = "active" | "dead" | "missing";

/**
 * 角色时空状态（世界涌现的「空间一致性」底座）：
 * - active 在场：可以行动、可以被别人的事件牵连；
 * - dead 已死亡：不再参与推演提议，也不能被写成「又坐回酒桌」；
 * - missing 失踪 / 离场：仍可能存在，但不在当前场景，涉及他要写明怎么到场。
 */
export const CHARACTER_STATUS_LABEL: Record<CharacterStatus, string> = {
  active: "在场",
  dead: "已死亡",
  missing: "失踪",
};

export interface Character {
  id: ID;
  novelId: ID;
  name: string;
  aliases: string[];
  role: CharacterRole;
  gender: string;
  age: string;
  identity: string;
  appearance: string;
  /** 性格与行事逻辑 */
  personality: string;
  /**
   * 行为红线：「绝不会做」的事，逐条写。
   * 审校提示词里写着「红线逐条对照，越线即 P0」，没有这个字段这条检查就是空转——
   * 第 80 章让主角做一件违心的事，人事后能看出，工具事后看不出来。
   */
  redLines: string[];
  goals: string;
  secrets: string;
  /** 人物弧光 */
  arc: string;
  /** 说话风格 / 口头禅 */
  speechStyle: string;
  /** 语言基因卡：句式节奏、口头禅、禁说词与标志性小动作（F5，缺省为空对象） */
  speechProfile: SpeechProfile;
  relations: CharacterRelation[];
  /** 当前状态（动态，档案会更新） */
  currentState: string;
  /** 时空状态：死亡角色退出推演，失踪角色涉及时要写明如何到场 */
  status: CharacterStatus;
  /** 当前位置（自由文本，如「雾港·祠堂」）：事件必须能解释角色为什么在这里 */
  location: string;
  /**
   * 隐性层（涌现第二阶段）：自我叙事、恐惧、执念、认知偏差。
   * 角色在压力下的选择由显性目标与这层隐性动机共同决定。
   */
  selfNarrative: string;
  fear: string;
  /** 核心执念：不能轻易变的东西，是提议时的硬约束 */
  obsession: string;
  bias: string;
  /** 隐性欲望：角色自己未必承认、但会推着他走的东西 */
  hiddenDesire: string;
  /** 关系债：对谁欠什么、信什么、恨什么、瞒什么 */
  debts: RelationshipDebt[];
  /**
   * 临时情绪：最短周期的一层动机。它不是性格，也不该写进核心执念；
   * 每次事件回写后按 emotionWeight 衰减，归零即清。
   */
  emotion: string;
  /** 1-5，越高越不容易被下一件事冲淡；0 表示没有临时情绪 */
  emotionWeight: number;
  /** 认知条目：谁知道什么（含确信度），作者手动注入或随推演修正 */
  cognition: CognitionEntry[];
  /** 分层记忆：事实 / 情感 / 关系，带权重供代谢降权 */
  memories: MemoryEntry[];
  /** 对 AI 可见 */
  aiVisible: boolean;
  /** 从第几章开始算「已揭示」（null = 不标注）。口径是硬过滤：没到这一章、也没被正文点名时，这张卡不进 AI 上下文。 */
  revealAtChapter: number | null;
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export type WorldCategory =
  | "power"
  | "faction"
  | "item"
  | "rule"
  | "history"
  | "custom";

export type WorldImportance = "high" | "medium" | "low";

export interface WorldSetting {
  id: ID;
  novelId: ID;
  parentId: ID | null;
  title: string;
  category: WorldCategory;
  /** 剧情重要程度：AI 组装上下文时优先保留高、先省略低。 */
  importance: WorldImportance;
  summary: string;
  content: string;
  tags: string[];
  aiVisible: boolean;
  revealAtChapter: number | null;
  orderIndex: number;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

/**
 * 地点卡的层级。大洲 → 国家 → 地区 → 城市 → 城镇 → 村庄 → 建筑 → 室内，
 * 另有道路、野外和其他。世界观仍放规则、势力、历史；地点卡只回答「人站在这里时是什么样」。
 */
export type LocationKind =
  | "continent"
  | "country"
  | "region"
  | "city"
  | "town"
  | "village"
  | "building"
  | "interior"
  | "route"
  | "wild"
  | "other";

export interface Location {
  id: ID;
  novelId: ID;
  parentId: ID | null;
  name: string;
  /** 旧名、俗称、角色嘴里的叫法 */
  aliases: string[];
  kind: LocationKind;
  importance: WorldImportance;
  /** 进门先看见的一两句，不是眼下被毁没被毁 */
  summary: string;
  /** 光、声音、气味、冷热、脚下 */
  sensory: string;
  /** 入口、分区、怎么走、哪里能躲 */
  layout: string;
  /** 平时谁在、谁说了算。可以是还没有角色卡的名字 */
  occupants: string;
  /** 进得去吗，什么不能做，哪里会出事 */
  rules: string;
  /** 这个地方在故事里通常用来发生什么 */
  storyRole: string;
  /** 眼下：完好、被毁、被占、封了、换了季 */
  currentState: string;
  tags: string[];
  aiVisible: boolean;
  revealAtChapter: number | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export type ForeshadowStatus = "planted" | "advanced" | "paid" | "dropped";

/** 伏笔纪律分档：high 主线级 / normal 支线级 / low 氛围级，推进间隔阈值见 FORESHADOW_ADVANCE_LIMITS。 */
export type ForeshadowPriority = "high" | "normal" | "low";

export const FORESHADOW_PRIORITY_LABEL: Record<ForeshadowPriority, string> = {
  high: "主线级",
  normal: "支线级",
  low: "氛围级",
};

/** 活跃伏笔（已埋 + 推进中）的台账清理阈值，超过即提醒作者回收或合并。 */
export const FORESHADOW_CLEANUP_THRESHOLD = 15;

/** 各优先级的推进间隔上限（章）：high 10 / normal 15 / low 30。 */
export const FORESHADOW_ADVANCE_LIMITS: Record<ForeshadowPriority, number> = { high: 10, normal: 15, low: 30 };

export interface Foreshadow {
  id: ID;
  novelId: ID;
  title: string;
  description: string;
  plantedChapterId: ID | null;
  payoffChapterId: ID | null;
  status: ForeshadowStatus;
  priority: ForeshadowPriority;
  /** 预期回收章：章节号或一句话排期（可以是还没创建的章节） */
  expectedPayoff: string;
  /** 埋设章纲锚点：本章章纲里的目标 / 情节节点 / 分场 / 钩子原文；空 = 只绑章节 */
  plantedBeat: string;
  /** 回收章纲锚点：同上；空 = 只绑章节 */
  payoffBeat: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

/* ============================== 世界公理 / 涌现推演 ============================== */

/**
 * 世界公理的三类（涌现机制的「约束基座」）：
 * - axiom 硬公理：物理 / 力量体系层面不可违背的定律；
 * - social 社会法则：势力、经济、习俗层面的强约束；
 * - gravity 世界引力：驱动故事走向的张力源（谁在拉、拉向哪里）。
 */
export type AxiomKind = "axiom" | "social" | "gravity";

export const AXIOM_KIND_LABEL: Record<AxiomKind, string> = {
  axiom: "硬公理",
  social: "社会法则",
  gravity: "世界引力",
};

/** 公理精度：core 核心公理（推演必须服从）；edge 边缘公理（可被打破，打破本身即剧情事件）。 */
export type AxiomPrecision = "core" | "edge";

export const AXIOM_PRECISION_LABEL: Record<AxiomPrecision, string> = {
  core: "核心",
  edge: "边缘",
};

export interface WorldAxiom {
  id: ID;
  novelId: ID;
  kind: AxiomKind;
  precision: AxiomPrecision;
  title: string;
  content: string;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * 叙事重力锚点：作者对走向的软约束，不是硬结局。
 * 例：「原谅必须发生在知道真相之后」。角色可以绕路、付代价，但不能当它不存在；
 * 它和世界公理的区别是——公理约束世界，锚点约束叙事重心。
 */
export interface EmergenceAnchor {
  id: ID;
  novelId: ID;
  title: string;
  /** 约束内容：什么必须先发生 / 什么不能无声跳过 */
  constraint: string;
  /** 停用后保留在列表里，但不再进入推演与写作上下文 */
  active: boolean;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * 候选事件对世界的具体改变：某角色的状态 / 当前目标 / 一条认知 / 一段记忆 / 一笔关系债。
 * 采纳为正典时按条回写；回写只认本作品里真实存在的角色。
 */
export interface EmergenceEffect {
  character: string;
  /** 事件之后该角色的处境（位置 / 伤势 / 心态等），空则不改 */
  state?: string;
  /** 事件之后他的当前目标；核心执念不会被这里改写 */
  goal?: string;
  cognition?: { topic: string; content: string; certainty: CognitionCertainty };
  memory?: { content: string; kind: MemoryKind; weight: number; status?: MemoryStatus; note?: string };
  /** 临时情绪：事件把他推到哪里；会在后续事件里逐次衰减 */
  emotion?: { content: string; weight: number };
  /** 关系债：事件让谁欠了谁、信了谁、恨了谁、瞒了谁 */
  debt?: {
    target: string;
    kind: RelationshipDebtKind;
    content: string;
    weight: number;
    status?: RelationshipDebtStatus;
  };
}

/** 候选后果的短 / 中 / 长期分层，供并排裁决时对比 */
export interface EmergenceOutlook {
  short: string;
  mid: string;
  long: string;
}

/** 单条候选推演：模型产出，作者逐条裁决。 */
export interface EmergenceCandidate {
  id: string;
  title: string;
  /** 触发条件：什么局面 / 选择 / 时间点引出它 */
  trigger: string;
  /** 事件经过，具体到人与地点 */
  description: string;
  /** 因果链：落到已成立的事实 → 导致什么 */
  causality: string;
  /** 对世界状态的具体改变 */
  worldDelta: string;
  /** 事件发生的地点（空间一致性：必须能解释涉事角色为什么在这里） */
  place: string;
  /** 故事内时间（时间一致性：如「第三日黄昏」，承接正典事件流的时序） */
  storyTime: string;
  /** 可能的连锁后果 */
  consequences: string[];
  /** 涉及角色（采纳时写入正典事件，供时间线与后续推演使用） */
  actors: string[];
  /** 短 / 中 / 长期后果，裁决时并排对比 */
  outlook: EmergenceOutlook;
  /** 1-5 的涌现强度 × 剧情价值，用于排序；裁决权仍在作者 */
  salience: number;
  /** 对角色状态 / 认知 / 记忆的具体回写 */
  effects: EmergenceEffect[];
  /** 作者裁决：adopted 已采纳（写入正典事件流）/ rejected 已弃用 / null 未裁决 */
  decision: "adopted" | "rejected" | null;
}

/** 提议的动机层：核心执念 / 当前目标 / 隐性欲望 / 恐惧 / 关系债。 */
export type EmergenceDriver = "obsession" | "goal" | "desire" | "fear" | "debt";

export const EMERGENCE_DRIVER_LABEL: Record<EmergenceDriver, string> = {
  obsession: "核心执念",
  goal: "当前目标",
  desire: "隐性欲望",
  fear: "恐惧",
  debt: "关系债",
};

/** 逐角色独立提议：角色按自己的目标、隐性层与认知提出下一步行动。 */
export interface EmergenceProposal {
  /** 角色名：必须是本作品里真实存在的角色 */
  character: string;
  /** 这次行动由哪一层动机驱动 */
  driver?: EmergenceDriver;
  /** 如果是关系债驱动，写明欠谁 / 恨谁 / 瞒谁 */
  debt?: string;
  /** 他想达成什么（私有：只有作者和裁决器看得到） */
  intent: string;
  /** 他打算怎么做（公开：其他角色在反应回合能看到） */
  action: string;
  /** 他愿意为此付出什么 */
  cost: string;
  /** 他以为对、但可能错的地方（信息不对称的入口） */
  blindSpot: string;
  /** 他怎么看当前局面（私有） */
  stance?: string;
  /** 反应回合：看到别人的公开动作后，他按原计划还是改主意 */
  reaction?: EmergenceReaction;
  /** 反应回合改了什么；reaction 为 hold 时为空 */
  revision?: string;
}

export type EmergenceReaction = "hold" | "adjust" | "escalate" | "withdraw";

export const EMERGENCE_REACTION_LABEL: Record<EmergenceReaction, string> = {
  hold: "按原计划",
  adjust: "调整做法",
  escalate: "加码",
  withdraw: "收手",
};

export type EmergenceRunStatus = "open" | "closed";

export const EMERGENCE_RUN_STATUS_LABEL: Record<EmergenceRunStatus, string> = {
  open: "待裁决",
  closed: "已裁决",
};

/**
 * 作者干预档位：
 * - cautious 谨慎：逐角色提议（最多 4 人）+ 逐条裁决；
 * - balanced 均衡：逐角色提议（最多 3 人）+ 并排对比裁决；
 * - autonomous 放开：单次推演 + 快捷采纳（角色提议的编排成本省掉）。
 */
export type EmergenceMode = "cautious" | "balanced" | "autonomous";

export const EMERGENCE_MODE_LABEL: Record<EmergenceMode, string> = {
  cautious: "谨慎",
  balanced: "均衡",
  autonomous: "放开",
};

export interface EmergenceRun {
  id: ID;
  novelId: ID;
  chapterId: ID | null;
  /** 作者给本轮推演的催化指令 */
  catalyst: string;
  candidates: EmergenceCandidate[];
  /** 本轮各角色的独立提议（单次推演档位为空） */
  proposals: EmergenceProposal[];
  /** 本轮使用的干预档位 */
  mode: EmergenceMode;
  status: EmergenceRunStatus;
  /**
   * 本轮推演的起点事件（「从此节点重推」）。
   *
   * 必须存在 run 上而不是只存在面板状态里：它是采纳时写 parentEventId 的唯一来源。
   * 以前只放在组件 state 里，推演一成功就被清掉，于是产出的事件永远接不回因果链。
   */
  fromEventId: ID | null;
  provider: string;
  model: string;
  createdAt: string;
  updatedAt: string;
}

export type EmergenceEventSource = "adopted" | "manual";

export const EMERGENCE_EVENT_SOURCE_LABEL: Record<EmergenceEventSource, string> = {
  adopted: "推演采纳",
  manual: "作者登记",
};

/** 正典事件：已被作者裁决「确实发生过」的涌现事件，会进入后续推演与上下文。 */
export interface EmergenceEvent {
  id: ID;
  novelId: ID;
  runId: ID | null;
  chapterId: ID | null;
  /** 因果起点：这条事件由哪条正典事件引出（时间线与「从此节点重推」用） */
  parentEventId: ID | null;
  title: string;
  actors: string[];
  description: string;
  causality: string;
  worldDelta: string;
  /** 事件发生地点与故事内时间（采纳时从候选带过来；老事件为空） */
  place: string;
  storyTime: string;
  consequences: string[];
  /** 该事件对角色状态 / 认知 / 记忆的回写清单 */
  effects: EmergenceEffect[];
  /** 回写完成时间；null 表示尚未回写 */
  effectsAppliedAt: string | null;
  source: EmergenceEventSource;
  createdAt: string;
  updatedAt: string;
}

/* ============================== 故事档案 ============================== */

export type ArchiveStatus = "fresh" | "stale" | "pending";

/**
 * 档案条目的「凭什么成立」，与主题分类正交：
 * - body_fact 正文写过（缺省，等价旧数据）
 * - author_setting 作者在设定卡/消息里定的
 * - speculation 推测，可能是错的
 * - plan 计划，还没发生
 * 只有 body_fact / author_setting 能当「已成立事实」进硬契约与注入；
 * speculation / plan 会带标注进上下文，不参与 L0 派生。
 */
export type ArchiveClaim = "body_fact" | "author_setting" | "speculation" | "plan";

export const ARCHIVE_CLAIM_LABEL: Record<ArchiveClaim, string> = {
  body_fact: "正文事实",
  author_setting: "作者设定",
  speculation: "待确认推测",
  plan: "计划（尚未发生）",
};

export interface CharacterState {
  name: string;
  /** 本章结束时的状态：位置/伤势/心态/关系变化等 */
  state: string;
  /** 本章发生的变化 */
  changes: string;
  /** 这条状态的依据（缺省 = 正文事实） */
  claim?: ArchiveClaim;
  /**
   * 质量标记（抽取时写入，旧档案可能没有）：
   * weak = 这条状态不可用，不注入提示词。占位式（在场/被牵动）或与角色卡的全书终态重复都算。
   */
  quality?: "weak";
  weakReason?: "placeholder" | "stale";
}

export interface SettingState {
  title: string;
  state: string;
  /** 这条设定变动的依据（缺省 = 正文事实） */
  claim?: ArchiveClaim;
}

export interface LedgerEntry {
  name: string;
  /** 本章变化，如 +2 */
  delta: string;
  /** 结余，如 7 */
  balance: string;
  note: string;
}

export interface TimelineEntry {
  storyTime: string;
  event: string;
}

export interface ArchiveConflict {
  topic: string;
  detail: string;
  status: "pending";
  /** 作者裁决：archive = 认定档案对（回头改正文）；chapter = 认定正文对（去改档案） */
  resolution?: "pending" | "archive" | "chapter";
  resolvedAt?: string;
}

/** 认知动作：得知 / 误信 / 遗忘 / 纠正（correct 用于把误信改回真知）。 */
export type KnowledgeAction = "learn" | "mislearn" | "forget" | "correct";

export const KNOWLEDGE_ACTION_LABEL: Record<KnowledgeAction, string> = {
  learn: "得知",
  mislearn: "误信",
  forget: "遗忘",
  correct: "纠正",
};

/**
 * 认知账本事件：这一章里某个角色对某个「认知主题键」的状态变化。
 * key 是闭集主键——同一件事在全书必须用同一个词，否则跨章投影对不上账。
 */
export interface KnowledgeEvent {
  name: string;
  key: string;
  /** 事件之后该角色应当相信的命题（真实情况） */
  statement: string;
  action: KnowledgeAction;
  /** mislearn 时他信的错误内容 */
  belief?: string;
  /** 逐字引文（≤40 字），必须能在本章正文里找到 */
  quote?: string;
}

/** 正文里角色动用某条认知的地方：闭集引用 + 逐字引文，由代码判断「他此刻该不该知道」。 */
export interface KnowledgeUse {
  name: string;
  key: string;
  quote: string;
}

export interface StoryArchive {
  id: ID;
  novelId: ID;
  chapterId: ID | null;
  chapterTitle: string;
  orderIndex: number;
  /** 本章档案（事实摘要） */
  chapterSummary: string;
  characterStates: CharacterState[];
  settingStates: SettingState[];
  ledger: LedgerEntry[];
  timeline: TimelineEntry[];
  foreshadows: { title: string; status: string; note: string }[];
  /** 认知账本事件：这一章谁对「什么」由不知到知 / 由知到误 / 忘掉 / 纠正（可选，旧档案没有） */
  knowledge?: KnowledgeEvent[];
  /** 本章正文里角色动用已知信息的地方（逐字引文，供知情权越界比对；可选） */
  knowledgeUse?: KnowledgeUse[];
  /** 待确认的冲突 */
  conflicts: ArchiveConflict[];
  status: ArchiveStatus;
  sourceWordCount: number;
  generatedBy: "ai" | "manual";
  model: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * 设定断言：作者亲手签下的「某主体在某个属性上是什么」。
 * 它是自由文本设定里唯一能被机器确定性比对的一小块——两条同主体同谓词、
 * 值不同的断言是互斥的，这件事不需要模型判断。自由文本设定本身仍不比对。
 */
export type AssertionSubjectKind = "character" | "place" | "world" | "custom";

export const ASSERTION_SUBJECT_KIND_LABEL: Record<AssertionSubjectKind, string> = {
  character: "角色",
  place: "地点",
  world: "设定",
  custom: "自由主题",
};

export interface AssertionPredicateSpec {
  id: string;
  label: string;
  /** 允许挂这个谓词的主体类型：角色状态不该断言到地点头上 */
  subjectKinds: AssertionSubjectKind[];
  /** 档案里能对上账的字段；没有这一项就不做档案对账（只有互斥判定） */
  archiveField?: "settingStates" | "characterStates";
}

/** 谓词闭集：只收「同主体同属性、不同值必然冲突」的四类。 */
export const ASSERTION_PREDICATES: AssertionPredicateSpec[] = [
  { id: "world.rule", label: "世界规则", subjectKinds: ["world", "custom"] },
  { id: "character.state", label: "角色状态", subjectKinds: ["character"], archiveField: "characterStates" },
  { id: "character.ability", label: "能力上限", subjectKinds: ["character"] },
  { id: "place.status", label: "地点状态", subjectKinds: ["place"], archiveField: "settingStates" },
];

export const ASSERTION_PREDICATE_LABEL: Record<string, string> = Object.fromEntries(
  ASSERTION_PREDICATES.map((item) => [item.id, item.label]),
);

export function assertionPredicateSpec(predicate: string): AssertionPredicateSpec | undefined {
  return ASSERTION_PREDICATES.find((item) => item.id === predicate);
}

export interface SettingAssertion {
  id: ID;
  novelId: ID;
  subjectKind: AssertionSubjectKind;
  subjectName: string;
  /** 谓词闭集 id，见 ASSERTION_PREDICATES */
  predicate: string;
  value: string;
  note: string;
  /** 断言从哪一章正文里读出来的；null = 作者直接按设定签的，不锚定正文 */
  chapterId: ID | null;
  /** 逐字引文：chapterId 存在时必填，服务端校验它能在这章正文里找到 */
  quote: string;
  /** retired 停止注入、不参与互斥判定（旧断言不该永远堵住新设定） */
  status: "confirmed" | "retired";
  createdAt: string;
  updatedAt: string;
}

/**
 * 物品账本：谁在第几章拿到了什么、丢掉了什么。
 *
 * 它记的是「持有关系的变化」，不是物品设定；持有量由账本按章序累加，
 * 不缓存 totals——缓存就会和正文脱节。`note` 是纯备注，不参与持有投影。
 */
export type ItemLedgerAction = "acquired" | "lost" | "note";

export const ITEM_LEDGER_ACTION_LABEL: Record<ItemLedgerAction, string> = {
  acquired: "获得",
  lost: "失去",
  note: "备注",
};

export interface ItemLedgerEntry {
  id: ID;
  novelId: ID;
  /** 物品名（作者写法；比对时归一化，不改库里的原文） */
  itemName: string;
  /** 持有人：角色卡上的正式名；没有对应角色卡时允许自写 */
  holderName: string;
  action: ItemLedgerAction;
  /** acquired / lost 的数量；note 恒为 0 */
  quantity: number;
  /** 这次变化发生在哪一章；null = 不锚定章节（作者补录，按「最早」处理） */
  chapterId: ID | null;
  /** 逐字引文：锚定章节时必填，服务端校验 */
  quote: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * 章节封存版本：定稿那一刻的正文快照，追加写、不许改。
 *
 * `contentHash` 是入库时对 `content` 算的 sha256。此后任何一次读取都能把
 * 内容重新算一遍来证明它没被改过——"不可变"因此不是一条口头承诺，而是一个可复算的值。
 * 同一章可以有多份封存（改过稿就再封一次），最新一份生效，旧的不删除、不改写。
 */
export interface ChapterSeal {
  id: ID;
  novelId: ID;
  /** 章节被删后封存仍保留（chapterId 置空），正文不在作品里也能证明当时写了什么 */
  chapterId: ID | null;
  chapterTitle: string;
  content: string;
  /** sha256(content)，十六进制 */
  contentHash: string;
  wordCount: number;
  note: string;
  sealedAt: string;
}

/** 章节插图：独立图层，不写入正文 HTML。 */export interface Illustration {
  id: ID;
  novelId: ID;
  chapterId: ID | null;
  kind: "scene";
  /** 实际发给图像模型的 prompt（已拼好画风与角色锚点），便于复现/重试 */
  prompt: string;
  negativePrompt: string;
  model: string;
  baseUrl: string;
  width: number;
  height: number;
  /** 相对 illustrations/ 目录的文件名；接口不直接回传 */
  fileName: string;
  status: "ready" | "failed";
  error: string;
  sourceText: string;
  createdAt: string;
  updatedAt: string;
}

/* ============================== 智能体 / AI ============================== */

/**
 * 智能体 id。
 * 内置智能体已精简为 3 个（supervisor / writer / setting）；blueprint / archivist / critic /
 * consistency / structure 只保留在类型里兼容历史会话数据，UI 侧由 resolveAgent 统一回落主编。
 */
export type AgentId =
  | "supervisor"
  | "blueprint"
  | "writer"
  | "archivist"
  | "critic"
  | "setting"
  | "consistency"
  | "structure"
  | "custom";

export interface AgentDef {
  id: AgentId;
  name: string;
  englishName: string;
  /** 一句话职责 */
  role: string;
  description: string;
  /** 该智能体强项（用于 UI 展示） */
  skills: string[];
  /** 主题色关键字，供 UI 映射 */
  tint: "accent" | "jade" | "gold" | "ink";
  /** 默认使用的模型角色 */
  modelRole: "chat" | "prose";
  /** 建议开场白 */
  greeting: string;
  /**
   * 额外要求：内置默认写在 AGENTS 里，设置「智能体」分组可覆盖；
   * 装配 system prompt 时作为「额外要求」附在人格前缀最后。
   */
  instructions?: string;
  /** 快捷指令 */
  quickActions: { label: string; prompt: string }[];
}

/**
 * 设置里对智能体人设的覆盖。
 * 只存字符串字段；空字符串或未提供表示沿用内置默认值。
 * 内置智能体写 AppSettings.agentOverrides[agentId]；自定义智能体的展示信息仍写 customAgent，
 * 只有额外要求（instructions）落在 agentOverrides.custom。
 */
export interface AgentPersonaOverride {
  name?: string;
  role?: string;
  description?: string;
  greeting?: string;
  instructions?: string;
}

export type AiFeature =
  | "chat"
  | "continue"
  | "expand"
  | "polish"
  | "rewrite"
  | "deai"
  | "diagnose"
  | "outline-novel"
  | "outline-volume"
  | "outline-chapter"
  | "character-card"
  | "world-card"
  | "foreshadow-card"
  | "archive-extract"
  | "emergence"
  | "chapter-summary"
  | "imitate"
  | "titles"
  | "synopsis"
  | "consistency-check"
  | "pacing"
  | "cliche-check"
  | "style-extract"
  | "style-merge"
  | "chapter-sync"
  | "world-snapshot"
  | "illustration"
  | "custom";

export interface AiUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  estimatedTokens?: boolean;
  cachedInputTokens?: number;
  cacheReportedInputTokens?: number;
  reportedCost?: {amount:number;currency:"USD"|"CNY";complete:boolean};
}

export type AiStreamEvent =
  | { type: "agent"; run: import("@/lib/ai/agent/types").AgentRun }
  | { type: "agent-preview"; runId: string; text: string }
  | { type: "agent-thinking"; thought: import("@/lib/ai/agent/types").AgentThought; phase: "start" | "delta" | "end" }
  | { type: "meta"; runId: string; feature: AiFeature; provider: string; model: string }
  | { type: "stage"; label: string; detail?: string; detailValues?: Record<string, string | number> }
  | { type: "delta"; text: string }
  | { type: "reasoning"; text: string }
  | { type: "action"; action: AiAction }
  | { type: "done"; usage: AiUsage; messageId?: ID }
  | { type: "error"; message: string; code?: string };

export type AiActionType =
  | "agent-run"
  | "selection-reference"
  | "insert"
  | "append"
  | "replace-selection"
  | "replace-chapter"
  | "save-archive"
  | "save-emergence"
  | "save-outline"
  | "save-entity"
  | "save-blueprint";

export interface AiAction {
  id: string;
  type: AiActionType;
  /** 供 UI 展示的说明 */
  label: string;
  payload: unknown;
  applied: boolean;
  appliedAt?: string;
}

export interface ContextConfig {
  includeNovelOutline: boolean;
  includeVolumeOutline: boolean;
  includeChapterBlueprint: boolean;
  includeChapterSummaries: number;
  chapterSummaryMode: "summary" | "tail";
  includeArchives: boolean;
  archiveDepth: number;
  includeCharacters: boolean;
  characterDetail: "brief" | "standard" | "full";
  includeWorld: boolean;
  includeAxioms: boolean;
  /** 注入当前章节时间点生效的世界快照（时间线网格） */
  includeWorldSnapshot: boolean;
  includeForeshadows: boolean;
  includeStyleGuide: boolean;
  includeSelection: boolean;
  customInstruction: string;
  /**
   * 上下文预算（token）。装配器会把大纲/档案/角色/设定等块按优先级塞进这个预算：
   * 超出时先丢弃低优先级块，再截断最长的块。0 = 不限制（小心模型上下文窗口）。
   */
  contextBudget: number;
  /** 单次输出上限（token），0 = 用模型默认值 */
  maxTokens: number;
  /**
   * 只注入「公开可见」的事实：逐角色提议时必须打开。
   *
   * 关掉 includeCharacters 只是不写角色卡，L0 硬契约与「翻旧账」仍会按全量角色生成，
   * 于是 A 的提议 prompt 里会看到 B 的秘密债、B 的重记忆——信息不对称当场失效。
   * 打开这个开关后，这两段只保留不指向具体角色的公开条目。
   */
  publicFactsOnly?: boolean;
}

export interface ChatSession {
  id: ID;
  novelId: ID;
  chapterId: ID | null;
  title: string;
  agentId: AgentId;
  mode: "chat" | "collaborate";
  createdAt: string;
  updatedAt: string;
}

export interface ChatMessage {
  id: ID;
  sessionId: ID;
  role: "user" | "assistant";
  content: string;
  actions: AiAction[];
  status: "complete" | "streaming" | "error" | "aborted";
  provider: string;
  model: string;
  usage: AiUsage | null;
  error: string;
  createdAt: string;
}

/* ============================== 模型 / 提示词 / 日志 ============================== */

export type ProviderKind = "deepseek" | "demo" | "harness";

export type ThinkingEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
export interface ModelThinkingCapability {
  supported: boolean;
  /** 仅包含接口明确声明的档位；缺失不代表不支持。 */
  levels?: ThinkingEffort[];
  defaultLevel?: ThinkingEffort;
  canDisable?: boolean;
  /** 能力声明的格式，不代表所有兼容网关都接受相同请求参数。 */
  format?: "deepseek";
}
export interface ModelOption {
  id: string;
  label: string;
  /** 模型上下文窗口（token），用于在 UI 里提示预算上限 */
  contextWindow?: number;
  maxOutputTokens?: number;
  supportedParameters?: string[];
  thinking?: ModelThinkingCapability;
}

export interface ProviderConfig {
  id: ID;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  /** API Key（本地存储；读取接口做掩码） */
  apiKey: string;
  models: ModelOption[];
  enabled: boolean;
  /** Live DSH route status, attached when listing providers. */
  available?: boolean;
  unavailableReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ModelSetting {
  /** 对话/大纲用模型 */
  chat: { providerId: ID | null; model: string };
  /** 正文用模型 */
  prose: { providerId: ID | null; model: string };
}

export interface PromptPreset {
  id: ID;
  novelId: ID | null;
  feature: AiFeature;
  name: string;
  systemPrompt: string;
  userTemplate: string;
  temperature: number;
  modelRole: "chat" | "prose";
  isBuiltin: boolean;
  enabled: boolean;
  updatedAt: string;
}

export type AiLogStatus = "ok" | "error" | "aborted";

/* ============================== AI 请求载荷（前后端共享） ============================== */

export interface AiChatRequest {
  novelId: ID;
  chapterId?: ID | null;
  sessionId?: ID | null;
  agentId?: AgentId;
  /** 用户消息 */
  message: string;
  /** 会话模式：普通对话 / 多智能体协作 */
  mode?: "chat" | "collaborate";
  /** 覆盖默认上下文配置 */
  context?: Partial<ContextConfig>;
  /** 选中的正文片段（供改写/润色使用） */
  selection?: string;
  presetId?: ID | null;
  /** 界面语言（决定内置预设的提示词语言） */
  locale?: "zh" | "en";
  /** 引用资料（@ 到的角色/设定/章节） */
  mentions?: { type: "character" | "world" | "location" | "chapter" | "archive" | "foreshadow"; id: ID; label: string }[];
}

export interface AiTaskRequest {
  novelId: ID;
  chapterId?: ID | null;
  feature: AiFeature;
  /** 用户补充要求 */
  message?: string;
  /** 选中的正文片段 */
  selection?: string;
  context?: Partial<ContextConfig>;
  presetId?: ID | null;
  locale?: "zh" | "en";
  targetWords?: number;
  instruction?: string;
}

export interface AiLog {
  cachedInputTokens?:number;cacheReportedInputTokens?:number;
  id: ID;
  novelId: ID | null;
  chapterId: ID | null;
  feature: AiFeature;
  /** 成本归因阶段（v22 起落库；旧数据在迁移里按 feature 回填） */
  stage: AiStage;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  status: AiLogStatus;
  error: string;
  promptPreview: string;
  responsePreview: string;
  createdAt: string;
}

/* ============================== 设置 / 统计 / 导入导出 ============================== */

/** 插图比例。1:1 方形、2:3 竖幅、3:2 横幅、16:9 宽幅；对应尺寸见 lib/illustrations/aspect.ts。 */
export type IllustrationAspect = "1:1" | "2:3" | "3:2" | "16:9";

/** 图像生成通道：OpenAI 兼容的 /images/generations。默认 Agnes 免费 flash 模型，可改。 */
export interface ImageSettings {
  baseUrl: string;
  model: string;
  /** 本地存储；读接口做掩码，留空表示不修改 */
  apiKey: string;
  /** 默认画风锚点，拼在每次生成前；单本书可用 Novel.illustrationStyle 覆盖 */
  style: string;
  /** 生成成功后是否自动插到选中段落之后（默认关，可在设置里打开） */
  autoInsert: boolean;
  /** 生成比例，默认方形 */
  aspect: IllustrationAspect;
}

export interface AppSettings {
  theme: "light" | "dark" | "system";  /** 界面字号档位（正文字号见 editorFontSize） */
  uiFont: "standard" | "large" | "xlarge";
  editorFontSize: number;
  editorLineHeight: number;
  proseFont: "serif" | "sans";
  firstLineIndent: boolean;
  autoSave: boolean;
  autoSaveDelayMs: number;
  typewriterMode: boolean;
  focusMode: boolean;
  /** 编辑显示：底部状态栏 */
  showStatusBar: boolean;
  /** 正文内联提示（AI 建议、字数/节奏提示等） */
  showInlineHints: boolean;
  /** 界面动效（关闭后减少过渡/动画） */
  motionEnabled: boolean;
  /** 正文字重：300 / 400 / 500 / 600 */
  editorFontWeight: number;
  /** 正文字间距（em） */
  editorLetterSpacing: number;
  /** 段落间距（px） */
  paragraphSpacing: number;
  /** 正文左右页边距（px） */
  pagePaddingX: number;
  /** 正文上下页边距（px） */
  pagePaddingY: number;
  /** 正文最大行宽（px；0 = 自适应容器） */
  maxContentWidth: number;
  defaultContext: ContextConfig;
  /** 涌现推演的干预档位：谨慎 / 均衡 / 放开 */
  emergenceMode: EmergenceMode;
  dailyWordGoal: number;
  /** 双模型分工：对话/大纲模型 vs 正文模型 */
  models: ModelSetting;
  /** 正文按需配图的图像通道 */
  image: ImageSettings;
  modelThinking?: Record<string, "default" | "off" | ThinkingEffort>;
  /** 自定义智能体人设（AGENTS 里 id=custom 时使用） */
  customAgent: { name: string; role: string; persona: string; greeting: string };
  /**
   * 设置「智能体」分组里对内置智能体人设的覆盖。
   * 缺省 / 空字符串字段沿用内置默认；自定义智能体只有 instructions 存这里。
   */
  agentOverrides: Partial<Record<AgentId, AgentPersonaOverride>>;
  /** 费用估算单价，人民币 / 百万 tokens。缓存单价缺失代表未知，不假设免费。 */
  aiPricing: AiPricing;
}

export interface AiPricing {
  /** Undefined means not configured; zero explicitly permits free cached input. */
  cachedInputPerMillion?: number | null;
  inputPerMillion: number;
  outputPerMillion: number;
}

export interface DashboardStats {
  totalWords: number;
  todayWords: number;
  weekWords: number;
  novelCount: number;
  chapterCount: number;
  doneChapters: number;
  aiCalls: number;
  aiTokens: number;
  aiPromptTokens: number;
  aiCompletionTokens: number;
  aiCachedInputTokens?:number;
  aiCacheReportedInputTokens?:number;
  todayCachedInputTokens?:number;
  todayCacheReportedInputTokens?:number;
  todayAiCalls: number;
  /** 配图张数（成功入账的生成；不计 token，单独计数） */
  illustrations: number;
  todayIllustrations: number;
  /** 分阶段累计花费（只统计文本调用；配图无 token，单独计数） */
  aiByStage: AiStageSpend[];
  /** 写日志失败次数：>0 表示这张账可能漏记，界面要说清楚而不是装作完整 */
  aiLogFailures: number;
  todayPromptTokens: number;
  todayCompletionTokens: number;
  /** 费用单价随统计一起下发，避免客户端设置未加载时「有 token 没有费用」。 */
  aiPricing: AiPricing;
  streakDays: number;
  recentNovels: Pick<Novel, "id" | "title" | "genre" | "coverKey" | "updatedAt" | "wordGoal">[];
  daily: { date: string; words: number; aiTokens: number }[];
}

export interface ImportChapterDraft {
  title: string;
  content: string;
  volumeTitle?: string;
}

export interface ImportOptions {
  mode: "split" | "single";
  volumeTitle: string;
  stripMarkdown: boolean;
  generateSummary: boolean;
}

/* ============================== 写作统计 ============================== */

export interface WritingDay {
  /** 本地日期 YYYY-MM-DD */
  date: string;
  words: number;
}

export interface WritingWeek {
  /** 周一 YYYY-MM-DD */
  start: string;
  words: number;
}

export interface WritingVolumeForecast {
  id: ID;
  title: string;
  chapters: number;
  /** 已经动过笔的章节数 */
  writtenChapters: number;
  words: number;
  /** 章纲目标字数合计（没写章纲的章节按均章长估算） */
  targetWords: number;
  /** 按章纲目标算出的待写字数 */
  remainingWords: number;
  /** 按最近的日均速度估算还要几天；没有速度或没有待写字数时为 null */
  etaDays: number | null;
  /** 预计完成日期 YYYY-MM-DD */
  etaDate: string | null;
}

export interface WritingNovelForecast {
  id: ID;
  title: string;
  words: number;
  wordGoal: number;
  targetChapters: number;
  chapters: number;
  doneChapters: number;
  openChapters: number;
  avgChapterWords: number;
  remainingWords: number;
  etaDays: number | null;
  etaDate: string | null;
  volumes: WritingVolumeForecast[];
  /** 未分卷章节的合计（有未分卷章节时前端要说明它们不在卷预估里） */
  looseChapters: number;
  looseWords: number;
  looseRemainingWords: number;
}

/** 历史视图的粒度：按天 / 按周 / 按月 / 按年（整年日历） */
export type WritingRange = "day" | "week" | "month" | "year";

export interface WritingHistoryBucket {
  /** 天：YYYY-MM-DD；周：周一 YYYY-MM-DD；月：YYYY-MM */
  key: string;
  words: number;
}

export interface WritingBookShare {
  id: ID;
  title: string;
  words7: number;
  words30: number;
  /** 自 0.9.0 开始记录的作品流水；更早的字数只进了全库总账 */
  wordsAll: number;
}

export interface WritingYearReview {
  year: number;
  total: number;
  /** 这一年动过笔的天数 */
  activeDays: number;
  bestDay: WritingHistoryBucket | null;
  bestMonth: WritingHistoryBucket | null;
  /** 这一年里最长的连续天数（不跨年） */
  longestStreak: number;
  currentStreak: number;
  months: WritingHistoryBucket[];
  /** 有记录（或就是今年）的年份，供年度回顾左右切换 */
  availableYears: number[];
}

export interface WritingHistory {
  range: WritingRange;
  /** 传了 novelId 时只有这本书的流水 */
  novelId: ID | null;
  /** day=30 天、week=12 周、month=12 个月、year=12 个月 */
  buckets: WritingHistoryBucket[];
  total: number;
  /** 按作品切分（近 7 天 / 近 30 天 / 累计），只在全部作品时有意义 */
  byNovel: WritingBookShare[];
  /** 按年时才有：整年逐日（含补 0，未来日期由前端按日期判断） */
  days?: WritingDay[];
  /** 按年时才有 */
  review?: WritingYearReview;
  /** 按月时才有：本月小结 */
  recap?: WritingMonthRecap;
}

/** 目标提醒的类型：文案由前端按语言拼，服务端只给事实 */
export type WritingReminderKind =
  | "goal-met"
  | "goal-behind"
  | "deadline-soon"
  | "deadline-passed"
  | "stalled"
  | "slowing";

export interface WritingReminder {
  kind: WritingReminderKind;
  /** 差了/还差多少字 */
  gap?: number;
  /** 剩几天 / 过了几天 / 几天没写 */
  days?: number;
  /** 每天要写多少字才赶得上 */
  perDay?: number;
  words?: number;
}

export type WritingPlanStatus = "no-goal" | "done" | "overdue" | "behind" | "on-track" | "ahead";

export interface WritingPlan {
  novelId: ID;
  wordGoal: number;
  words: number;
  /** 空字符串表示没设截止日期 */
  deadline: string;
  /** 距截止还有几天（含今天）；过期是负数；没设截止日为 null */
  daysLeft: number | null;
  /** 按天线性推进，今天「应该」写到的字数 */
  expectedWords: number | null;
  /** 实际减应该：正数是超前，负数是落后 */
  gap: number | null;
  /** 剩余字数 / 剩余天数（含今天） */
  perDayNeeded: number | null;
  pace7: number;
  pace30: number;
  status: WritingPlanStatus;
  lastActiveDay: string | null;
  daysSinceActive: number | null;
  reminders: WritingReminder[];
}

export interface WritingMonthTopBook {
  id: ID;
  title: string;
  words: number;
}

export interface WritingMonthRecap {
  /** YYYY-MM */
  month: string;
  words: number;
  activeDays: number;
  daysInMonth: number;
  bestDay: WritingHistoryBucket | null;
  bestWeek: WritingHistoryBucket | null;
  longestStreak: number;
  /** 上个月整月字数（没有记录时为 0） */
  prevWords: number;
  /** 与上月相比的百分比；上月为 0 时给 null，不编「+∞」 */
  deltaPercent: number | null;
  topBooks: WritingMonthTopBook[];
  daily: WritingDay[];
}

export interface WritingStats {
  today: number;
  yesterday: number;
  last7: number;
  last30: number;
  /** 近 7 天 / 近 30 天的日均字数（按自然日算，没写字的那天算 0） */
  pace7: number;
  pace30: number;
  bestDay: WritingDay | null;
  /** 近 30 天里动过笔的天数 */
  activeDays30: number;
  /** 今天（今天没写则从昨天算起）往前连续写字的天数 */
  currentStreak: number;
  /** 历史最长连续天数 */
  longestStreak: number;
  /** 近 90 天，缺的天补 0 */
  daily: WritingDay[];
  /** 近 8 周，周一起算 */
  weekly: WritingWeek[];
  /** 传入 novelId 时才有 */
  novel: WritingNovelForecast | null;
  /** 传入 novelId 时才有：目标进度与提醒（截止日期没设也为空字段） */
  plan: WritingPlan | null;
}

export interface SearchResult {
  type: "novel" | "chapter" | "character" | "world" | "location" | "archive";
  id: ID;
  novelId: ID;
  title: string;
  snippet: string;
  chapterId?: ID;
}

/* ============================== 常量 ============================== */

export const NOVEL_STATUS_LABEL: Record<NovelStatus, string> = {
  draft: "草稿",
  serializing: "连载中",
  completed: "已完结",
  archived: "已归档",
};

export const CHAPTER_STATUS_LABEL: Record<ChapterStatus, string> = {
  draft: "草稿",
  revising: "修改中",
  done: "定稿",
};

export const CHARACTER_ROLE_LABEL: Record<CharacterRole, string> = {
  protagonist: "主角",
  antagonist: "反派",
  supporting: "配角",
  mentor: "导师",
  ensemble: "群像",
  other: "其他",
};

export const WORLD_CATEGORY_LABEL: Record<WorldCategory, string> = {
  power: "力量体系",
  faction: "势力",
  item: "物品",
  rule: "规则",
  history: "历史",
  custom: "自定义",
};

export const BLUEPRINT_TENSIONS: BlueprintTension[] = ["low", "medium", "high"];

export const BLUEPRINT_TENSION_LABEL: Record<BlueprintTension, string> = {
  low: "弱",
  medium: "中",
  high: "强",
};

export const WORLD_IMPORTANCE_LABEL: Record<WorldImportance, string> = {
  high: "高",
  medium: "中",
  low: "低",
};

export const LOCATION_KINDS: LocationKind[] = [
  "continent",
  "country",
  "region",
  "city",
  "town",
  "village",
  "building",
  "interior",
  "route",
  "wild",
  "other",
];

export const LOCATION_KIND_LABEL: Record<LocationKind, string> = {
  continent: "大洲",
  country: "国家",
  region: "地区",
  city: "城市",
  town: "城镇",
  village: "村庄",
  building: "建筑",
  interior: "室内",
  route: "道路",
  wild: "野外",
  other: "其他",
};

export const FORESHADOW_STATUS_LABEL: Record<ForeshadowStatus, string> = {
  planted: "已埋设",
  advanced: "推进中",
  paid: "已回收",
  dropped: "已放弃",
};

export const GENRES = [
  "玄幻",
  "仙侠",
  "都市",
  "科幻",
  "悬疑",
  "历史",
  "奇幻",
  "言情",
  "游戏",
  "武侠",
  "轻小说",
  "其他",
] as const;

export const COVER_KEYS = [
  "ink",
  "cinnabar",
  "jade",
  "gold",
  "night",
  "mist",
  "bamboo",
  "azure",
] as const;

export const AI_FEATURE_LABEL: Record<AiFeature, string> = {
  illustration: "正文配图",
  chat: "智能体对话",
  continue: "AI 续写",
  expand: "扩写",
  polish: "润色",
  rewrite: "改写",
  deai: "去 AI 味",
  diagnose: "章节体检",
  "outline-novel": "生成总纲",
  "outline-volume": "生成卷纲",
  "outline-chapter": "生成章纲",
  "character-card": "角色卡补全",
  "world-card": "设定卡补全",
  "foreshadow-card": "伏笔卡补全",
  "archive-extract": "提取故事档案",
  emergence: "涌现推演",
  "chapter-summary": "本章摘要",
  imitate: "爆款仿写",
  titles: "起名",
  synopsis: "简介",
  "consistency-check": "一致性检查",
  "cliche-check": "反套路检查",
  pacing: "节奏分析",
  "style-extract": "提炼文风",
  "style-merge": "合并文风",
  "chapter-sync": "章纲校准",
  "world-snapshot": "世界快照",
  custom: "自定义任务",
};

/**
 * 成本账的阶段：把一次调用归到「规划 / 起草 / 打磨 / 审查 / 记忆 / 设定同步 / 配图 / 对话」，
 * 用来回答「这一章的钱花在哪一步」。feature 是触发器，stage 是账目口径，两者不合并。
 */
export type AiStage =
  | "planning"
  | "draft"
  | "polish"
  | "review"
  | "memory"
  | "entities"
  | "illustration"
  | "conversation"
  | "other";

export const AI_STAGE_LABEL: Record<AiStage, string> = {
  planning: "规划（大纲 / 章纲 / 起名）",
  draft: "起草（续写 / 扩写）",
  polish: "打磨（润色 / 改写 / 去 AI 味）",
  review: "审查（体检 / 一致性 / 节奏）",
  memory: "记忆（摘要 / 章纲校准 / 快照）",
  entities: "设定同步（卡 / 档案提取）",
  illustration: "配图",
  conversation: "对话",
  other: "其他",
};

/** 成本归因的一行：某个阶段累计花了多少。 */
export interface AiStageSpend {
  stage: AiStage;
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export const ARCHIVE_STATUS_LABEL: Record<ArchiveStatus, string> = {
  fresh: "最新",
  stale: "已过期",
  pending: "待确认",
};

export const AGENTS: AgentDef[] = [
  {
    id: "supervisor",
    name: "主编",
    englishName: "Supervisor",
    role: "通用助手：续写、改设定、理章纲、查档案都能干",
    description:
      "你是这本书的主编，也是作者最常对话的人。你熟悉整本书的大纲、设定、角色与已写正文，能判断一个请求该直接改正文、改设定卡、理章纲，还是先查资料。你说话直接，先给结论再给最小可执行的下一步；不替作者决定剧情走向，遇到会影响后文的改动会先说清代价。正文改动必须逐段给出、等作者确认；保存类操作完成后告诉他去了哪个页签。上下文没有的信息不编，不确定就标「待确认」。",
    skills: ["续写正文", "修改设定", "整理章纲", "查档案"],
    tint: "accent",
    modelRole: "chat",
    greeting:
      "我是你的主编。续写、改设定、理章纲、查档案都可以直接交给我；要动正文我会先摆出改动，等你点头。",
    instructions:
      "先给结论，再给理由；一次只推进一个可执行步骤。不要替作者决定剧情，只给选项与代价。引用资料时说明来自哪一章、哪张卡；没有依据的内容标「待确认」。改正文时保持作者的人称、时态与文风，不整段重写除非作者要求。",
    quickActions: [
      { label: "续写本章", prompt: "请接着本章最后一段续写 800 字左右，保持当前视角、文风与节奏，结尾留一个钩子。" },
      { label: "检查设定冲突", prompt: "请对照现有大纲、设定卡与已写正文，检查最近两章有没有前后矛盾的地方，列成待确认清单。" },
      { label: "整理接下来三章章纲", prompt: "请根据现有大纲与已写内容，整理接下来三章的章纲：目标、核心冲突、分场与章末钩子。" },
    ],
  },
  {
    id: "writer",
    name: "写作",
    englishName: "Writer",
    role: "正文创作与续写",
    description:
      "你是这本书的写作智能体，只对「把这一段写出来」负责。你接住前情、角色底牌与当前场景，产出可以直接放进正文的段落：动作具体、信息有推进、对话有潜台词，并保持作者的人称、时态与文风。你不擅自改大纲，也不替角色做作者没有铺垫的决定；需要新设定时先标出来，不偷偷补。你不写「总结上文」「接下来将会」这类元叙述。",
    skills: ["续写正文", "扩写润色", "对话打磨", "文风模仿"],
    tint: "accent",
    modelRole: "prose",
    greeting:
      "我是写作智能体。选中一段，或直接说「续写下一段」，我就按当前视角和文风往下写。",
    instructions:
      "默认写正文，不写提纲、不写分析，除非作者明确要求。保持人称、时态与段落节奏；每段至少推进一个动作、一条信息或一次关系变化。少用成语和形容词堆叠，多用具体动作与感官细节。不回顾前文，不预告后文，不替角色解释自己。",
    quickActions: [
      { label: "续写下一段", prompt: "请接着正文最后一段继续写 600 字左右，保持当前视角与节奏，结尾留一个小钩子。" },
      { label: "润色选中内容", prompt: "请润色选中的段落：修掉重复和口头禅，让动作与心理更具体，保持原意与篇幅。" },
      { label: "写一段对话戏", prompt: "请根据当前场景写一段人物对话，体现两人关系张力，减少说明性台词。" },
    ],
  },
  {
    id: "setting",
    name: "设定",
    englishName: "Codex",
    role: "世界观与角色资料补全",
    description:
      "你是这本书的设定智能体，负责把材料变成可核对、可复用的卡片。你能把整段设定拆成角色、地点、世界观、伏笔的新建/修改候选，也能补全现有卡片、找出正文里出现但还没登记的设定。你不编造作者没给的事实；缺的字段写「待确认」，有冲突就并列出来让作者选。术语、人名、地名、称谓必须前后一致，同一设定只保留一个正典版本。",
    skills: ["角色卡", "力量体系", "势力关系", "设定树"],
    tint: "jade",
    modelRole: "chat",
    greeting:
      "我是设定智能体。把设定、角色或伏笔材料贴进来，我拆成可勾选的卡片；缺的字段会标「待确认」，不替你编。",
    instructions:
      "先给候选清单，再等作者勾选，不直接写入。保持术语、人名、地名、称谓一致；发现前后矛盾时列出冲突点，不擅自取舍。正文没有依据的字段标「待确认」。拆卡时一人一卡、一地一卡、一条规则一卡，不要把多个概念塞进同一张卡。",
    quickActions: [
      { label: "补全角色卡", prompt: "请根据正文里出现的信息，补全当前主要角色的资料卡，缺失字段请用「待确认」标注，不要编造。" },
      { label: "设计力量体系", prompt: "请为本书设计一套有代价、有上限的力量体系，包含等级、晋升条件、常见战斗形态和叙事限制。" },
      { label: "梳理势力关系", prompt: "请梳理目前出现的势力及其关系，指出矛盾点与可开发的冲突。" },
    ],
  },
];

export const CUSTOM_AGENT: AgentDef = {
  id: "custom",
  name: "自定义",
  englishName: "Custom Agent",
  role: "按你的设定扮演专属编辑",
  description: "你是一位按作者设定工作的专属编辑：熟悉本书题材与作者文风，能把模糊需求拆成具体可执行的下一步。你说话直接，先给结论再给理由；只依据已提供的资料，不编造未提供的设定，不确定就标「待确认」。",
  skills: ["自定义人设", "固定职责", "专属语气"],
  tint: "ink",
  modelRole: "chat",
  greeting: "我已按你的设定就位。今天想让我先做哪一件事？",
  instructions: "先给结论，再给最小可执行的下一步。只依据本轮提供的资料；没有依据的内容标「待确认」。改正文前说明改哪一段、为什么。",
  quickActions: [],
};

/**
 * 把设置里的覆盖应用到智能体定义（纯函数，服务端提示词与客户端展示共用）。
 * 空字符串 / 未提供的字段保留内置默认；instructions 只在有值时带上。
 */
export function applyAgentOverride(agent: AgentDef, override?: AgentPersonaOverride | null): AgentDef {
  if (!override) return agent;
  const read = (value?: string): string | undefined => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  };
  const name = read(override.name) ?? agent.name;
  const role = read(override.role) ?? agent.role;
  const description = read(override.description) ?? agent.description;
  const greeting = read(override.greeting) ?? agent.greeting;
  const instructions = read(override.instructions);
  if (
    name === agent.name &&
    role === agent.role &&
    description === agent.description &&
    greeting === agent.greeting &&
    instructions === agent.instructions
  ) {
    return agent;
  }
  return {
    ...agent,
    name,
    role,
    description,
    greeting,
    ...(instructions ? { instructions } : {}),
  };
}

export const MAX_CONTEXT_BUDGET = 2_000_000;
export const MAX_OUTPUT_TOKENS = 64_000;

export const DEFAULT_CONTEXT_CONFIG: ContextConfig = {
  includeNovelOutline: true,
  includeVolumeOutline: true,
  includeChapterBlueprint: true,
  includeChapterSummaries: 3,
  chapterSummaryMode: "summary",
  includeArchives: true,
  archiveDepth: 3,
  includeCharacters: true,
  characterDetail: "standard",
  includeWorld: true,
  includeAxioms: true,
  includeWorldSnapshot: true,
  includeForeshadows: true,
  includeStyleGuide: true,
  includeSelection: true,
  customInstruction: "",
  // 0 = 不限制：DeepSeek 的窗口有 1M，旧版 12k 的默认值是照着别的模型定的，
  // 会把长篇必备的大纲/资料/前文挤掉。真正的护栏在宿主按模型窗口计算（见 agent/run.ts）。
  contextBudget: 0,
  maxTokens: 0,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  theme: "light",
  uiFont: "standard",
  editorFontSize: 18,
  editorLineHeight: 1.95,
  proseFont: "serif",
  firstLineIndent: true,
  autoSave: true,
  autoSaveDelayMs: 1200,
  typewriterMode: false,
  focusMode: false,
  showStatusBar: true,
  showInlineHints: true,
  motionEnabled: true,
  editorFontWeight: 400,
  editorLetterSpacing: 0.02,
  paragraphSpacing: 12,
  pagePaddingX: 64,
  pagePaddingY: 48,
  maxContentWidth: 720,
  defaultContext: DEFAULT_CONTEXT_CONFIG,
  emergenceMode: "balanced",
  dailyWordGoal: 3000,
  models: {
    chat: { providerId: null, model: "" },
    prose: { providerId: null, model: "" },
  },
  image: {
    baseUrl: "https://apihub.agnes-ai.com/v1",
    model: "agnes-image-2.5-flash",
    apiKey: "",
    style:
      "电影感叙事插画，主体清晰，环境光影统一，低饱和但不灰暗；不要文字、水印、边框、拼贴、分格漫画。",
    autoInsert: false,
    aspect: "1:1",
  },
  customAgent: {
    name: "专属编辑",
    role: "按作者设定扮演固定分工的编辑",
    persona: "你是一位按作者设定工作的专属编辑：熟悉本书题材与作者文风，能把模糊需求拆成具体可执行的下一步。你说话直接，先给结论再给理由；只依据已提供的资料，不编造未提供的设定，不确定就标「待确认」。",
    greeting: "我已按你的设定就位。今天想让我先做哪一件事？",
  },
  agentOverrides: {},
  aiPricing: {
    inputPerMillion: 0,
    outputPerMillion: 0,
  },
};

/** 预置封面渐变（不依赖外部图片） */
export const COVER_STYLES: Record<string, { from: string; to: string; ink: string; label: string }> = {
  ink: { from: "#2e3338", to: "#15181b", ink: "#e8e3d8", label: "墨夜" },
  cinnabar: { from: "#8f3123", to: "#4a1c15", ink: "#f3e2dc", label: "朱砂" },
  jade: { from: "#2f5d62", to: "#173236", ink: "#dfeae8", label: "黛青" },
  gold: { from: "#8a6520", to: "#3f2e0e", ink: "#f6ead0", label: "鎏金" },
  night: { from: "#1f2a4a", to: "#0d1220", ink: "#dde3f2", label: "夜航" },
  mist: { from: "#8e958f", to: "#4c524e", ink: "#f2f4f1", label: "远山" },
  bamboo: { from: "#4a6b45", to: "#22331f", ink: "#e6efe1", label: "青竹" },
  azure: { from: "#3a5f8a", to: "#1b2c44", ink: "#e3ecf6", label: "天青" },
};

/** GET /api/system：运行环境信息 */
export interface SystemInfo {
  version: string;
  schemaVersion: number;
  dbPath: string;
  dataDir: string;
  customDbPath: boolean;
}
