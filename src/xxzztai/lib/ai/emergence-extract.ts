/**
 * 涌现推演的输出契约与消毒。
 *
 * 模型返回三种结构，这里各自收紧：
 * - 角色提议 `{ character, intent, action, cost, blindSpot }`（逐角色独立提议档位）；
 * - 候选事件 `{ candidates: [...] }`（聚合裁决 / 单次推演）；
 * - 全部都只做「字段消毒」，不做语义裁决：采纳与否永远属于作者。
 */
import type {
  CognitionCertainty,
  EmergenceCandidate,
  EmergenceDriver,
  EmergenceEffect,
  EmergenceMode,
  EmergenceOutlook,
  EmergenceProposal,
  MemoryKind,
  MemoryStatus,
  RelationshipDebtKind,
  RelationshipDebtStatus,
} from "@/lib/types";

export interface EmergencePayload {
  candidates: EmergenceCandidate[];
}

export { archiveOutputBudget as emergenceOutputBudget } from "./archive-extract";

/** 控制候选篇幅；重试时用更严格的精简版。 */
export function emergenceLengthRules(compact: boolean): string {
  return compact
    ? "篇幅（上一次输出过长被截断，这次务必精简）：只给 2 个候选；每个字段不超过 30 字；consequences 最多 2 条。"
    : "篇幅：候选 2-4 个；trigger/description/causality/worldDelta 每个字段不超过 60 字；consequences 2-4 条、每条不超过 40 字；outlook 每条不超过 30 字。";
}

/** 干预档位决定候选条数与方向纪律；只影响生成，不影响作者裁决权。 */
export function emergenceModeRules(mode: EmergenceMode): string {
  if (mode === "cautious") {
    return "本档为「谨慎」：给 4 条候选，其中至少 1 条是核心公理被逼到极限、至少 1 条是边缘公理被打破；每条候选写清它会让哪些已有事实变得紧张。";
  }
  if (mode === "autonomous") {
    return "本档为「放开」：给 3 条候选，第 1 条是你最推荐的走向，后 2 条是它的主要分岔；第 1 条要能独立成立，不依赖作者再补设定。";
  }
  return "本档为「均衡」：给 2-4 条候选，至少 2 条方向相反；一条顺公理推、一条撞边缘公理、一条由人物关系引爆。";
}

export const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
export const cleanList = (value: unknown, max: number): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim()).slice(0, max)
    : [];

const CERTAINTIES = new Set<string>(["known", "suspected", "assumed"]);
const MEMORY_KINDS = new Set<string>(["fact", "emotion", "relation"]);
const MEMORY_STATUSES = new Set<string>(["active", "reinterpreted", "unresolved"]);
const DRIVERS = new Set<string>(["obsession", "goal", "desire", "fear", "debt"]);
const DEBT_KINDS = new Set<string>(["promise", "debt", "secret", "humiliation", "gratitude", "trust", "hate"]);
const DEBT_STATUSES = new Set<string>(["open", "settled", "broken"]);

function clampWeight(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return 3;
  return Math.min(5, Math.max(1, Math.round(num)));
}

export function normalizeOutlook(value: unknown): EmergenceOutlook {
  const record = (typeof value === "object" && value !== null && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  return {
    short: str(record.short).slice(0, 160),
    mid: str(record.mid).slice(0, 160),
    long: str(record.long).slice(0, 160),
  };
}

export function normalizeEffects(value: unknown, known: Set<string> | undefined): EmergenceEffect[] {
  if (!Array.isArray(value)) return [];
  const effects: EmergenceEffect[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const source = item as Record<string, unknown>;
    const character = str(source.character);
    if (!character || (known && known.size > 0 && !known.has(character))) continue;
    const effect: EmergenceEffect = { character: character.slice(0, 60) };
    const state = str(source.state);
    if (state) effect.state = state.slice(0, 200);
    const goal = str(source.goal);
    if (goal) effect.goal = goal.slice(0, 200);
    const cognition = source.cognition;
    if (typeof cognition === "object" && cognition !== null && !Array.isArray(cognition)) {
      const c = cognition as Record<string, unknown>;
      const topic = str(c.topic);
      const content = str(c.content);
      const certainty = str(c.certainty);
      if (topic && content && CERTAINTIES.has(certainty)) {
        effect.cognition = {
          topic: topic.slice(0, 80),
          content: content.slice(0, 240),
          certainty: certainty as CognitionCertainty,
        };
      }
    }
    const memory = source.memory;
    if (typeof memory === "object" && memory !== null && !Array.isArray(memory)) {
      const m = memory as Record<string, unknown>;
      const content = str(m.content);
      const kind = str(m.kind);
      if (content && MEMORY_KINDS.has(kind)) {
        const statusRaw = str(m.status);
        const note = str(m.note);
        effect.memory = {
          content: content.slice(0, 240),
          kind: kind as MemoryKind,
          weight: clampWeight(m.weight),
          status: (MEMORY_STATUSES.has(statusRaw) ? statusRaw : "active") as MemoryStatus,
          note: note.slice(0, 160),
        };
      }
    }
    const emotion = source.emotion;
    if (typeof emotion === "object" && emotion !== null && !Array.isArray(emotion)) {
      const e = emotion as Record<string, unknown>;
      const content = str(e.content);
      if (content) effect.emotion = { content: content.slice(0, 80), weight: clampWeight(e.weight) };
    }
    const debt = source.debt;
    if (typeof debt === "object" && debt !== null && !Array.isArray(debt)) {
      const d = debt as Record<string, unknown>;
      const target = str(d.target);
      const kind = str(d.kind);
      const content = str(d.content);
      const statusRaw = str(d.status);
      if (target && content && DEBT_KINDS.has(kind)) {
        effect.debt = {
          target: target.slice(0, 60),
          kind: kind as RelationshipDebtKind,
          content: content.slice(0, 240),
          weight: clampWeight(d.weight),
          status: (DEBT_STATUSES.has(statusRaw) ? statusRaw : "open") as RelationshipDebtStatus,
        };
      }
    }
    if (!effect.state && !effect.goal && !effect.cognition && !effect.memory && !effect.debt && !effect.emotion) continue;
    effects.push(effect);
    if (effects.length >= 6) break;
  }
  return effects;
}

/**
 * 把模型输出消毒成候选列表：2-4 条、缺 title/description 的丢弃、id 补齐、decision 归零。
 * 返回空数组表示模型一条有效候选都没给出来。
 */
export function normalizeEmergence(raw: unknown, knownNames?: Set<string>): EmergencePayload {
  const record = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});
  const list = Array.isArray(record.candidates) ? record.candidates : [];
  const candidates: EmergenceCandidate[] = [];
  for (const item of list) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const source = item as Record<string, unknown>;
    const title = str(source.title);
    const description = str(source.description);
    if (!title || !description) continue;
    const salienceRaw = typeof source.salience === "number" ? source.salience : Number(source.salience);
    const salience = Number.isFinite(salienceRaw) ? Math.min(5, Math.max(1, Math.round(salienceRaw))) : 3;
    candidates.push({
      id: str(source.id) || `cand-${candidates.length + 1}`,
      title: title.slice(0, 40),
      trigger: str(source.trigger).slice(0, 300),
      description: description.slice(0, 600),
      causality: str(source.causality).slice(0, 400),
      worldDelta: str(source.worldDelta).slice(0, 400),
      place: str(source.place).slice(0, 80),
      storyTime: str(source.storyTime).slice(0, 60),
      consequences: cleanList(source.consequences, 4),
      actors: cleanList(source.actors, 6),
      outlook: normalizeOutlook(source.outlook),
      salience,
      effects: normalizeEffects(source.effects, knownNames),
      decision: null,
    });
    if (candidates.length >= 4) break;
  }
  return { candidates };
}

/** 角色提议的消毒：必须落在本作品真实存在的角色上，否则丢弃。 */
export function normalizeEmergenceProposal(
  raw: unknown,
  characterName: string,
  knownNames: Set<string>,
): EmergenceProposal | null {
  const record = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});
  const intent = str(record.intent);
  const action = str(record.action);
  if (!intent || !action) return null;
  const claimed = str(record.character);
  // 提议的身份只认「这次调用的角色」，不接受模型自报的别的名字。
  // 以前拿全书角色名做白名单：A 的提议只要写了 B 的名字就会被存成 B，
  // 反应回合于是拿 B 的卡去反应 A 的提议；两条都自称 B 时 B 被反应两次、A 一次没有。
  // 模型偶尔会把名字写错/写成别名，那不该改变身份，只该忽略。
  void claimed;
  void knownNames;
  const character = characterName;
  const driverRaw = str(record.driver);
  const driver = (DRIVERS.has(driverRaw) ? driverRaw : "goal") as EmergenceDriver;
  return {
    character,
    driver,
    debt: str(record.debt).slice(0, 120),
    intent: intent.slice(0, 240),
    action: action.slice(0, 300),
    cost: str(record.cost).slice(0, 200),
    blindSpot: str(record.blindSpot).slice(0, 240),
    stance: str(record.stance).slice(0, 240),
  };
}

const REACTIONS = new Set(["hold", "adjust", "escalate", "withdraw"]);

/**
 * 反应回合的消毒：只允许在他人公开动作的刺激下「保持 / 调整 / 加码 / 收手」。
 * hold 必须沿用原动作，不允许借反应回合偷偷换目标。
 */
export function applyEmergenceReaction(
  proposal: EmergenceProposal,
  raw: unknown,
): EmergenceProposal {
  const record = (typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});
  const reactionRaw = str(record.reaction);
  const reaction = (REACTIONS.has(reactionRaw) ? reactionRaw : "hold") as EmergenceProposal["reaction"];
  if (reaction === "hold") {
    return { ...proposal, reaction, revision: "", stance: str(record.stance).slice(0, 240) || proposal.stance };
  }
  const action = str(record.action);
  if (!action) {
    return { ...proposal, reaction: "hold", revision: "", stance: str(record.stance).slice(0, 240) || proposal.stance };
  }
  return {
    ...proposal,
    reaction,
    action: action.slice(0, 300),
    cost: str(record.cost).slice(0, 200) || proposal.cost,
    revision: (str(record.revision) || str(record.reason)).slice(0, 240),
    stance: str(record.stance).slice(0, 240) || proposal.stance,
  };
}

/** 逐角色提议的系统提示：每个角色只知道自己的那一份底牌。 */
export const EMERGENCE_AGENT_PROMPT = `你只扮演下面这一位角色，不扮演作者、不扮演旁白。
规则：
- 你只知道【你的角色】里写的东西（当前目标、核心执念、隐性欲望、临时情绪、自我叙事、恐惧、认知、记忆、关系债）和【公开事实】；【你的角色】里没写的信息，你确实不知道，不能假装知道。
- 动机分三层：核心执念（几乎不变，是硬约束）、当前目标（可随事件调整）、临时情绪（短周期，会随事件衰减）。临时情绪影响你的语气与冒险程度，但不能替代核心执念，也不能凭空变成长期目标。
- 认知分三档：确知才能引用；存疑只能试探、求证；误信会当真并照此行动——写提议时按误信行动，不要替角色修正。
- 先选一层动机作为这次行动的 driver：obsession（核心执念）/ goal（当前目标）/ desire（隐性欲望）/ fear（恐惧）/ debt（关系债）。行动必须能从这一层解释，不能为了推动剧情而行动。
- 核心执念是硬约束：可以违背它，但必须在 cost 里写清代价（失去什么、怎么解释自己）；不许无声地换一个人。
- 关系债要么被兑现、要么被加码；由关系债驱动时，在 debt 里写清欠谁 / 恨谁 / 瞒谁。
- 你按自己的目标、恐惧、执念、自我叙事做决定，不为推动剧情而降智、不配合作者的心意。
- 你的行动从「当前位置」出发；要换地方，就在 action 里写清怎么去、花了多久。状态是失踪/已死亡时，不要凭空出现在任何场景里。
- 你愿意为目标付出代价；写清代价是什么（cost）。
- 先写你对当前局面的判断（stance）：你看到什么、最怕什么、觉得谁会先动。
- 最后写出你的盲点（blindSpot）：你以为是真、但可能错的地方。
只输出 JSON，不要 Markdown 代码块：
{"character":"角色名","driver":"obsession|goal|desire|fear|debt","debt":"关系债对象，非 debt 驱动可留空","stance":"我怎么看现在的局面","intent":"想达成什么","action":"打算怎么做","cost":"愿意付出什么","blindSpot":"你可能错在哪"}`;

/** 反应回合：只看到别人的「公开动作」，看不到他们的意图、代价与盲点。 */
export const EMERGENCE_REACTION_PROMPT = `你是同一位角色。刚才你已经定下自己的行动，现在你看到了别人已经动手的公开动作。
规则：
- 你只看到别人「做了什么」，看不到他们为什么做、愿意付什么代价、哪里想错了；不要假装知道他们的内心。
- 按你自己的目标、恐惧、执念和认知判断：这些动作会挡你的路、帮你、还是逼你提前动手。
- 你可以坚持原计划（hold），也可以调整做法（adjust）、加码（escalate）或收手（withdraw）。
- 如果改主意，必须写清改了什么（revision）以及新的做法（action）；hold 时 action 留空。
- 不为配合剧情而改，也不为显得聪明而改；只有别人的动作真的改变了你的判断才改。
只输出 JSON，不要 Markdown 代码块：
{"stance":"看到这些动作后我怎么想","reaction":"hold|adjust|escalate|withdraw","action":"改后的做法，hold 留空","cost":"改后的代价，可留空","revision":"为什么改，hold 留空"}`;

/** 聚合裁决：把各角色提议当作独立意志，产出碰撞后的候选事件。 */
export const EMERGENCE_AGGREGATE_RULES = `下面是各角色按自己的认知独立提出的行动，不是作者安排好的台词。
裁决纪律：
- 碰撞优先：先找两份提议之间的冲突、误判与意外让步，事件要从碰撞里长出来，不要挑一份照抄。
- 看每份提议的 driver：核心执念被逼到必须违背时，事件必须写出他付出的代价；关系债被触发时，要么兑现、要么加码，不能当作没发生过。
- 叙事重力锚点在【已有事实】里，是作者的软约束、不是硬结局：候选可以绕路、延迟、让它付代价，但不能把它当不存在；若候选让某个锚点永远不可能成立，必须写明代价，或改成另一条路。
- 反应回合是真实的转向：reaction 为 adjust / escalate / withdraw 的提议，按改后的动作裁决，并让转向本身成为事件的一部分（谁因为看到谁的动作而改主意）。
- 公开与私有要分清：只有 action 是互相可见的；intent、cost、blindSpot 是私有底牌，事件里不能让人物凭空知道别人的私心。
- 谁的误判推动了事件，就在 causality 里点名（「A 误以为 B 知道」这类）。
- 不许让角色突然知情：某角色要获得新信息，必须由事件本身给出信息来源。
- 时空要落地：每条候选必须写清 place（在哪发生，用世界里的具体地点）与 storyTime（故事内时间，承接正典事件流的时序，不要用「某天」）。
- 同一事件的 actors 必须能同时在场：某人当前位置与 place 不同时，要在 causality 里写清他为什么会到场；已死亡的角色不能作为行动者，只能被谈论、被回忆或作为尸体出现。
- 每条候选至少回写一个角色的状态、当前目标、认知、记忆或关系债（effects），除非这件事确实没有改变任何角色。
- actors 只写真正动手或被迫卷入的角色名，必须是上面出现过的名字。`;

export const EMERGENCE_TRUNCATED_MESSAGE =
  "候选推演内容太多，模型输出被截断（已自动精简重试一次）。可以提高设置里的「单次输出上限」、换用输出额度更大的模型，或把催化指令收窄一点再推演。";

export const EMERGENCE_PROPOSAL_TRUNCATED_MESSAGE =
  "角色提议被截断，本轮已跳过这个角色，用其余角色的提议继续聚合。可以提高「单次输出上限」后重试。";
