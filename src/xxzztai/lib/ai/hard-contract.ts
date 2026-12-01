/**
 * L0 硬契约（纯函数，禁止 node:sqlite / server 依赖，可进浏览器 bundle）
 *
 * 硬契约 = 「已经成立、写下去时不能无声违背」的事实。它们不衰减、不参与预算裁剪
 * （在 brief.ts 里进 HARD_SECTIONS），写前必须先核对在场人物的旧账。
 *
 * 两个口径：
 * - collectHardContracts：结构化数据派生（正典事件全量 / 未清关系债 / 主线级伏笔），
 *   注入 agent loop 与上下文；
 * - deriveArchiveContracts：档案文本命中硬事实正则的「未登记事实」，只交给体检
 *   （UNREGISTERED_HARD_FACT / L0_OVERLOAD），**不进 agent loop**——是否登记成卡
 *   由作者决定，程序不代为生成。
 */
import { RELATIONSHIP_DEBT_KIND_LABEL, type ArchiveClaim, type Character, type EmergenceEvent, type Foreshadow, type RelationshipDebt, type StoryArchive } from "@/lib/types";
import { isChapterWindowActive } from "./chapter-window";

/**
 * 档案条目的依据是否「已成立」。推测（可能是错的）与计划（还没发生）都不是硬事实，
 * 不能拿来当后续章节必须遵守的约束，否则一次瞎猜会变成全书设定。
 * 缺省（旧档案没这个字段）按正文事实处理，保持向后兼容。
 */
export function claimIsEstablished(claim?: ArchiveClaim): boolean {
  return claim !== "speculation" && claim !== "plan";
}

export type HardContractKind =
  | "death"
  | "identity"
  | "promise"
  | "obligation"
  | "causal"
  | "relationship"
  | "item";

export interface HardContract {
  kind: HardContractKind;
  topic: string;
  detail: string;
  sourceType: "canon" | "debt" | "foreshadow" | "archive";
  sourceId: string;
  chapterIndex: number | null;
  /** 该契约成立的章节 id（正典事件 / 埋设伏笔）；用于体检「被挤掉的去哪看」。 */
  chapterId?: string | null;
}

/** 上下文里 L0 硬契约分节的最大行数；超出的给提示行，不静默丢弃。 */
export const HARD_CONTRACT_LINE_LIMIT = 12;

/**
 * 每一类硬契约的保底配额（合计 12 = 注入上限）。
 *
 * 为什么不是「按收集顺序截前 12 条」：收集顺序是正典事件 → 关系债 → 主线伏笔，
 * 而正典事件是**历史事实**（缺了还能靠翻旧账补），关系债与主线伏笔是**未清的旧账**
 * （缺了就是写崩人设/忘收线）。按顺序截，被挤掉的恰好是最该看的那批。
 * 未用完的额度在第二轮按「债 → 伏笔 → 事件」补位，不让任何一类整段消失。
 */
export const HARD_CONTRACT_QUOTAS: Record<HardContract["sourceType"], number> = {
  canon: 6,
  debt: 4,
  foreshadow: 2,
  archive: 0,
};

const QUOTA_ORDER: HardContract["sourceType"][] = ["canon", "debt", "foreshadow", "archive"];
const BACKFILL_ORDER: HardContract["sourceType"][] = ["debt", "foreshadow", "canon", "archive"];

export interface HardContractSelection {
  kept: HardContract[];
  dropped: HardContract[];
}

/** 按类配额挑出要注入的硬契约；被挤掉的单独返回，供提示行与体检使用。 */
export function selectHardContracts(
  contracts: HardContract[],
  limit = HARD_CONTRACT_LINE_LIMIT,
): HardContractSelection {
  if (contracts.length <= limit) return { kept: contracts, dropped: [] };
  const byType = new Map<HardContract["sourceType"], number[]>();
  contracts.forEach((contract, index) => {
    const group = byType.get(contract.sourceType);
    if (group) group.push(index);
    else byType.set(contract.sourceType, [index]);
  });
  const chosen = new Set<number>();
  for (const type of QUOTA_ORDER) {
    for (const index of (byType.get(type) ?? []).slice(0, HARD_CONTRACT_QUOTAS[type])) {
      if (chosen.size >= limit) break;
      chosen.add(index);
    }
  }
  for (const type of BACKFILL_ORDER) {
    for (const index of byType.get(type) ?? []) {
      if (chosen.size >= limit) break;
      chosen.add(index);
    }
  }
  const kept: HardContract[] = [];
  const dropped: HardContract[] = [];
  contracts.forEach((contract, index) => (chosen.has(index) ? kept : dropped).push(contract));
  return { kept, dropped };
}

/** 按来源类型计数（提示行 / 体检文案用）。 */
export function countHardContractTypes(
  contracts: HardContract[],
): Record<HardContract["sourceType"], number> {
  const counts: Record<HardContract["sourceType"], number> = { canon: 0, debt: 0, foreshadow: 0, archive: 0 };
  for (const contract of contracts) counts[contract.sourceType] += 1;
  return counts;
}

export interface HardContractSourceData {
  events: EmergenceEvent[];
  characters: Character[];
  foreshadows: Foreshadow[];
  archives: StoryArchive[];
  /** chapterId → 全书 1-based 序号；解不出序号的章按「无章号」处理 */
  chapterIndexById: Map<string, number>;
  /**
   * 正在写第几章（1-based）。给了就按章过滤：未来才成立的债不注入，
   * untilChapter 已过的债也不再算「还挂着」。体检等全书视角的调用不传，行为不变。
   */
  atChapter?: number | null;
}

/** 关系债类别 → 硬契约类别：承诺是 promise，亏欠/恩情是 obligation，其余归关系。 */
const DEBT_KIND_TO_CONTRACT: Record<RelationshipDebt["kind"], HardContractKind> = {
  promise: "promise",
  debt: "obligation",
  secret: "obligation",
  humiliation: "relationship",
  gratitude: "obligation",
  trust: "relationship",
  hate: "relationship",
};

/**
 * 收集结构化硬契约（可注入上下文）：
 * 1. 正典事件全量——已成立的事实不衰减；
 * 2. status=open 的关系债——承诺 / 亏欠 / 秘密 / 恩情 / 信任 / 怨恨都还在滚利息；
 * 3. priority=high 且 planted/advanced 的伏笔——对读者立下的约定。
 */
export function collectHardContracts(data: HardContractSourceData): HardContract[] {
  const contracts: HardContract[] = [];
  const at = data.atChapter ?? null;

  for (const event of data.events) {
    const chapterIndex = event.chapterId ? data.chapterIndexById.get(event.chapterId) ?? null : null;
    // 第 N 章之前还没发生的事不是「已成立的事实」，写第 N 章时不能当既成事实塞进去。
    if (at !== null && chapterIndex !== null && chapterIndex > at) continue;
    contracts.push({
      kind: "causal",
      topic: event.title,
      detail: [event.description, event.worldDelta].filter(Boolean).join(" → "),
      sourceType: "canon",
      sourceId: event.id,
      chapterIndex,
      chapterId: event.chapterId,
    });
  }

  for (const character of data.characters) {
    for (const debt of character.debts) {
      if (debt.status !== "open") continue;
      // 债也有时间窗：写第 N 章时，还没欠下的、untilChapter 已过的都不算挂着。
      if (!isChapterWindowActive(debt, at)) continue;
      contracts.push({
        kind: DEBT_KIND_TO_CONTRACT[debt.kind],
        topic: `${character.name} → ${debt.target}`,
        detail: `${RELATIONSHIP_DEBT_KIND_LABEL[debt.kind]}：${debt.content}`,
        sourceType: "debt",
        sourceId: debt.id,
        chapterIndex: null,
        chapterId: null,
      });
    }
  }

  for (const foreshadow of data.foreshadows) {
    if (foreshadow.priority !== "high") continue;
    if (foreshadow.status !== "planted" && foreshadow.status !== "advanced") continue;
    contracts.push({
      kind: "promise",
      topic: foreshadow.title,
      detail: foreshadow.description,
      sourceType: "foreshadow",
      sourceId: foreshadow.id,
      chapterIndex: foreshadow.plantedChapterId
        ? data.chapterIndexById.get(foreshadow.plantedChapterId) ?? null
        : null,
      chapterId: foreshadow.plantedChapterId,
    });
  }

  return contracts;
}

/**
 * 档案硬事实正则：命中即视为「值得登记的 L0 事实」。
 * 一条事实只归第一个命中的类别，避免同一条被多个正则重复计数。
 */
const DERIVED_PATTERNS: { kind: HardContractKind; pattern: RegExp }[] = [
  { kind: "death", pattern: /死亡|死了|被杀|杀害|丧命|身亡|毙命|处决|自尽|陨落/ },
  { kind: "identity", pattern: /身份暴露|暴露身份|亮明身份|真实身份|身份揭穿|身世曝光|揭穿/ },
  { kind: "relationship", pattern: /结盟|同盟|决裂|背叛|倒戈|反目/ },
  { kind: "promise", pattern: /承诺|发誓|立誓|允诺|许诺/ },
  { kind: "obligation", pattern: /亏欠|欠下|报恩|恩情|欠他|欠她|欠其/ },
  { kind: "item", pattern: /信物|遗物|密令|令牌|秘籍|钥匙|地图/ },
];

/**
 * 从档案文本派生「未登记硬事实」。只扫角色状态与设定状态两个最可靠的面，
 * 一条最多命中一个类别。结果仅供体检，不进 agent loop。
 */
export function deriveArchiveContracts(data: HardContractSourceData): HardContract[] {
  const derived: HardContract[] = [];
  for (const archive of data.archives) {
    const chapterIndex = archive.chapterId
      ? data.chapterIndexById.get(archive.chapterId) ?? null
      : null;
    const scan = (subject: string, text: string): void => {
      const value = text.trim();
      if (!subject || !value) return;
      for (const { kind, pattern } of DERIVED_PATTERNS) {
        if (!pattern.test(value)) continue;
        derived.push({
          kind,
          topic: `${subject}：${value.slice(0, 80)}`,
          detail: value,
          sourceType: "archive",
          sourceId: archive.id,
          chapterIndex,
          chapterId: archive.chapterId,
        });
        break;
      }
    };
    for (const state of archive.characterStates) {
      if (!claimIsEstablished(state.claim)) continue;
      scan(state.name.trim(), [state.state, state.changes].filter(Boolean).join("；"));
    }
    for (const state of archive.settingStates) {
      if (!claimIsEstablished(state.claim)) continue;
      scan(state.title.trim(), state.state);
    }
  }
  return derived;
}

/**
 * 派生事实是否已被结构化数据覆盖：同一主体（人名 / 设定名）在任一结构化硬契约里
 * 出现过，即视为已登记。否则体检报 UNREGISTERED_HARD_FACT，提醒作者补卡或建卡。
 */
export function isCoveredByStructured(derived: HardContract, structured: HardContract[]): boolean {
  const subject = derived.topic.split("：")[0]?.trim();
  if (!subject) return false;
  return structured.some((item) => `${item.topic} ${item.detail}`.includes(subject));
}

/** 体检专用：档案派生且未被结构化数据覆盖的硬事实。 */
export function unregisteredDerivedContracts(data: HardContractSourceData): HardContract[] {
  const structured = collectHardContracts(data);
  return deriveArchiveContracts(data).filter((item) => !isCoveredByStructured(item, structured));
}

/** 上下文里的一条硬契约：`topic：detail（第N章）`；无章号时省略括号。 */
export function formatHardContractLine(contract: HardContract): string {
  const detail = contract.detail.replace(/\s+/g, " ").trim();
  const chapter = contract.chapterIndex !== null ? `（第${contract.chapterIndex}章）` : "";
  return `- ${contract.topic}：${detail}${chapter}`;
}
