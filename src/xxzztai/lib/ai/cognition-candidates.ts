/**
 * 本章档案 → 认知 / 记忆更新候选（P1-4）
 *
 * 纯规则、不调模型。只回答两件事：
 * - 这一章的信息揭露，谁在场、谁该「从此知道 / 仍然误信 / 只是存疑」；
 * - 这段事件值得谁记成事实 / 情感 / 关系记忆，权重多少。
 *
 * 只根据档案里的「角色状态 + 时间线 + 章摘要」推导，不读正文、不改库；
 * 采纳与否由作者一键决定。档案没有抽取时，宁可空着也不猜。
 */
import type { Character, CognitionCertainty, MemoryKind, StoryArchive } from "@/lib/types";

export type CognitionCandidateKind = "cognition" | "memory";

export interface CognitionCandidate {
  /** 稳定键：同一角色 + 同一事件，前端用它去重 */
  key: string;
  kind: CognitionCandidateKind;
  characterId: string;
  characterName: string;
  /** 认知的主题；记忆候选为空 */
  topic: string;
  /** 写进角色卡的原文 */
  content: string;
  certainty: CognitionCertainty;
  memoryKind: MemoryKind;
  weight: number;
  /** 从第几章起生效 */
  fromChapter: number;
  /** 为什么推给他：在档案里出现 / 事件点名 / 变化重合 */
  reason: "present" | "named" | "change";
  /** 事件原文，界面折叠展示 */
  source: string;
}

export interface CognitionCandidateResult {
  hasArchive: boolean;
  candidates: CognitionCandidate[];
  /** 被已有认知/记忆挡掉的条数，用来解释「为什么只有这几条」 */
  skipped: number;
}

const REVEAL = /得知|知道|发现|听见|看见|目击|承认|坦白|透露|揭开|真相|原来|误以为|以为|意识到|想起|确信|怀疑/;
const ASSUMED = /误以为|原以为|以为|当成|错认/;
const SUSPECTED = /怀疑|似乎|可能|不确定|存疑|听说/;
const REVERSAL = /原来|并不是|根本不是|反而|却是|竟是|推翻/;

function clip(text: string, limit: number): string {
  const value = (text ?? "").replace(/\s+/g, " ").trim();
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function namesOf(character: Character): string[] {
  return [character.name, ...character.aliases].map((name) => name.trim()).filter(Boolean);
}

function mentions(text: string, names: string[]): boolean {
  return names.some((name) => text.includes(name));
}

/** 2 字词片重合，用来判断「角色的变化」和这条事件是不是同一件事。 */
function overlap(left: string, right: string): number {
  const grams = (text: string) => {
    const clean = text.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, " ");
    const result = new Set<string>();
    for (const word of clean.split(/\s+/)) {
      if (word.length < 2) continue;
      if (/^[A-Za-z0-9]+$/.test(word)) {
        result.add(word.toLowerCase());
        continue;
      }
      for (let index = 0; index + 2 <= word.length; index += 1) result.add(word.slice(index, index + 2));
    }
    return result;
  };
  const rightSet = grams(right);
  return [...grams(left)].filter((gram) => rightSet.has(gram)).length;
}

function certaintyOf(text: string): CognitionCertainty {
  if (ASSUMED.test(text)) return "assumed";
  if (SUSPECTED.test(text)) return "suspected";
  return "known";
}

function memoryKindOf(text: string): MemoryKind {
  if (/背叛|承诺|欠|恨|爱|救|杀|告别|信任|欺骗|出卖/.test(text)) return "relation";
  if (/痛|哭|怕|怒|颤|崩|喜|悲|绝望|心慌/.test(text)) return "emotion";
  return "fact";
}

function weightOf(text: string): number {
  if (/死|杀|背叛|真相|诀别|永别/.test(text)) return 5;
  if (/承诺|救|恨|爱|断|失去|烧|沉/.test(text)) return 4;
  return 3;
}

/** 把事件压成一个可读的认知主题：优先取逗号/句号前的短句。 */
function topicOf(text: string): string {
  const head = text.split(/[，。；！？]/)[0] ?? text;
  return clip(head, 20);
}

function alreadyKnown(character: Character, candidate: CognitionCandidate): boolean {
  const pool =
    candidate.kind === "cognition"
      ? character.cognition.map((entry) => `${entry.topic} ${entry.content}`)
      : character.memories.map((entry) => entry.content);
  return pool.some((text) => {
    const left = text.replace(/\s+/g, "");
    const right = candidate.content.replace(/\s+/g, "");
    return left.includes(right) || right.includes(left) || overlap(left, right) >= 3;
  });
}

export interface CognitionCandidateInput {
  chapterId: string;
  chapterNo: number;
  archive: StoryArchive | undefined;
  characters: Character[];
}

export function buildCognitionCandidates(input: CognitionCandidateInput): CognitionCandidateResult {
  const { chapterNo, archive, characters } = input;
  if (!archive) return { hasArchive: false, candidates: [], skipped: 0 };

  const events = [
    ...archive.timeline.map((entry) => entry.event),
    ...(archive.timeline.length === 0 ? [archive.chapterSummary] : []),
  ]
    .map((event) => (event ?? "").replace(/\s+/g, " ").trim())
    .filter((event) => event.length >= 4 && REVEAL.test(event));

  const present = archive.characterStates
    .map((state) => {
      const probe = state.name.trim();
      const character = characters.find(
        (item) => item.name.trim() === probe || item.aliases.some((alias) => alias.trim() === probe),
      );
      return character ? { state, character } : null;
    })
    .filter((item): item is { state: (typeof archive.characterStates)[number]; character: Character } => item !== null);

  const candidates: CognitionCandidate[] = [];
  let skipped = 0;

  for (const event of events) {
    const certainty = certaintyOf(event);
    // 只有被点名的人，或事件明确写成「众人 / 所有人 / 两人」这类群体，才该获知；
    // 只是「在场」不等于听见，避免把目击者的发现平摊给所有角色。
    const groupEvent = /众人|所有人|全场|大家|两人|三人|一群人/.test(event);
    for (const { character } of present) {
      const names = namesOf(character);
      const named = mentions(event, names);
      if (!named && !groupEvent) continue;
      const reason: CognitionCandidate["reason"] = named ? "named" : "present";
      const cognition: CognitionCandidate = {
        key: `cog:${character.id}:${clip(event, 40)}`,
        kind: "cognition",
        characterId: character.id,
        characterName: character.name,
        topic: topicOf(event),
        content: clip(event, 120),
        certainty,
        memoryKind: "fact",
        weight: 0,
        fromChapter: chapterNo,
        reason,
        source: event,
      };
      if (alreadyKnown(character, cognition)) skipped += 1;
      else candidates.push(cognition);

      // 情绪强 / 关系强的事件才值得单独记成记忆；纯信息揭露只更新认知。
      const memoryKind = memoryKindOf(event);
      if (memoryKind !== "fact" || REVERSAL.test(event)) {
        const weight = weightOf(event);
        const memory: CognitionCandidate = {
          ...cognition,
          key: `mem:${character.id}:${clip(event, 40)}`,
          kind: "memory",
          topic: "",
          memoryKind,
          weight,
        };
        if (alreadyKnown(character, memory)) skipped += 1;
        else candidates.push(memory);
      }
    }
  }

  // 同一角色 + 同一内容只留一条；认知优先，记忆随后
  const unique: CognitionCandidate[] = [];
  for (const candidate of candidates) {
    if (unique.some((item) => item.key === candidate.key)) continue;
    unique.push(candidate);
  }

  return {
    hasArchive: true,
    candidates: unique.slice(0, 12),
    skipped,
  };
}
