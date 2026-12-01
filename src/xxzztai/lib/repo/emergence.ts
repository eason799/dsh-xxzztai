/**
 * 小说写作台数据层 —— 世界公理（涌现）、叙事重力锚点（涌现）、涌现推演（runs / events）。
 * 由 repo.ts 拆分而来：这些工具只在 lib/repo/ 内部使用，对外经 lib/repo 的 barrel 导出。
 */
import { chapterOrderIndexMap } from "./novels"
import { uid } from "@/lib/ui/cn"
import { KeptIdentity, listCharacters, updateCharacter } from "./codex"
import { s, n, patch } from "./shared"
import { Row, all, get, nowIso, run, tx, boolOf, parseJson, toJson } from "@/lib/db"
import type { ID, CognitionEntry, MemoryStatus, MemoryEntry, RelationshipDebt, Character, AxiomKind, WorldAxiom, EmergenceAnchor, EmergenceEffect, EmergenceCandidate, EmergenceProposal, EmergenceRunStatus, EmergenceMode, EmergenceRun, EmergenceEventSource, EmergenceEvent } from "@/lib/types"

/* ============================== 世界公理（涌现） ============================== */

const AXIOM_COLS: Record<string, string> = {
  kind: "kind", precision: "precision", title: "title", content: "content", orderIndex: "order_index",
};

const AXIOM_KIND_SET = new Set<string>(["axiom", "social", "gravity"]);

function axiomFromRow(r: Row): WorldAxiom {
  const kind = s(r.kind, "axiom");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    kind: (AXIOM_KIND_SET.has(kind) ? kind : "axiom") as AxiomKind,
    precision: s(r.precision) === "edge" ? "edge" : "core",
    title: s(r.title),
    content: s(r.content),
    orderIndex: n(r.order_index, 0),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listAxioms(novelId: ID): WorldAxiom[] {
  return all<Row>("SELECT * FROM world_axioms WHERE novel_id = ? ORDER BY order_index, created_at", [novelId]).map(axiomFromRow);
}

export function getAxiom(id: ID): WorldAxiom | undefined {
  const row = get<Row>("SELECT * FROM world_axioms WHERE id = ?", [id]);
  return row ? axiomFromRow(row) : undefined;
}

export function createAxiom(
  novelId: ID,
  input: Partial<WorldAxiom> & { title: string },
  keep?: KeptIdentity,
): WorldAxiom {
  const now = nowIso();
  const id = keep?.id ?? uid("axiom");
  const base: WorldAxiom = {
    id, novelId, title: input.title, kind: "axiom", precision: "core", content: "",
    orderIndex: listAxioms(novelId).length,
    createdAt: keep?.createdAt ?? now, updatedAt: keep?.updatedAt ?? now,
  };
  const axiom: WorldAxiom = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO world_axioms (id,novel_id,kind,precision,title,content,order_index,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [axiom.id, axiom.novelId, axiom.kind, axiom.precision, axiom.title, axiom.content, axiom.orderIndex, axiom.createdAt, axiom.updatedAt],
  );
  return axiom;
}

export function updateAxiom(id: ID, data: Partial<WorldAxiom>): WorldAxiom {
  patch("world_axioms", id, AXIOM_COLS, data as Record<string, unknown>);
  const next = getAxiom(id);
  if (!next) throw new Error(`world axiom not found: ${id}`);
  return next;
}

export function deleteAxiom(id: ID): void {
  run("DELETE FROM world_axioms WHERE id = ?", [id]);
}

/**
 * 按传入的 id 顺序重排公理（拖拽排序用）。
 *
 * 传入的 id 排在最前，未传入的本作品公理保持原有相对顺序跟在后面——这样每个 id 都拿到
 * 唯一的 order_index，不会出现「未传入项仍是旧序号、与传入项相撞」导致列表顺序不稳定。
 * 只改 order_index、不刷新 updated_at：排序不是内容编辑，不该让别处正在编辑的公理撞 409。
 */
export function reorderAxioms(novelId: ID, ids: ID[]): void {
  const current = listAxioms(novelId);
  const byId = new Map(current.map((axiom) => [axiom.id, axiom]));
  const seen = new Set<ID>();
  const ordered: ID[] = [];
  for (const id of ids) {
    if (byId.has(id) && !seen.has(id)) {
      seen.add(id);
      ordered.push(id);
    }
  }
  // 未传入的按现有 order_index / created_at 顺序追加，保证全表序号唯一。
  for (const axiom of current) if (!seen.has(axiom.id)) ordered.push(axiom.id);
  tx(() => {
    ordered.forEach((id, index) => run("UPDATE world_axioms SET order_index = ? WHERE id = ?", [index, id]));
  });
}

/* ============================== 叙事重力锚点（涌现） ============================== */

const ANCHOR_COLS: Record<string, string> = {
  title: "title", constraint: "anchor_constraint", active: "active", orderIndex: "order_index",
};

function anchorFromRow(r: Row): EmergenceAnchor {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    title: s(r.title),
    constraint: s(r.anchor_constraint),
    active: boolOf(r.active),
    orderIndex: n(r.order_index, 0),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listAnchors(novelId: ID): EmergenceAnchor[] {
  return all<Row>("SELECT * FROM emergence_anchors WHERE novel_id = ? ORDER BY order_index, created_at", [novelId]).map(anchorFromRow);
}

export function getAnchor(id: ID): EmergenceAnchor | undefined {
  const row = get<Row>("SELECT * FROM emergence_anchors WHERE id = ?", [id]);
  return row ? anchorFromRow(row) : undefined;
}

export function createAnchor(
  novelId: ID,
  input: Partial<EmergenceAnchor> & { title: string },
  keep?: KeptIdentity,
): EmergenceAnchor {
  const now = nowIso();
  const id = keep?.id ?? uid("anchor");
  const base: EmergenceAnchor = {
    id, novelId, title: input.title, constraint: "", active: true,
    orderIndex: listAnchors(novelId).length,
    createdAt: keep?.createdAt ?? now, updatedAt: keep?.updatedAt ?? now,
  };
  const anchor: EmergenceAnchor = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO emergence_anchors (id,novel_id,title,anchor_constraint,active,order_index,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    [anchor.id, anchor.novelId, anchor.title, anchor.constraint, anchor.active ? 1 : 0, anchor.orderIndex, anchor.createdAt, anchor.updatedAt],
  );
  return anchor;
}

export function updateAnchor(id: ID, data: Partial<EmergenceAnchor>): EmergenceAnchor {
  patch("emergence_anchors", id, ANCHOR_COLS, data as Record<string, unknown>);
  const next = getAnchor(id);
  if (!next) throw new Error(`emergence anchor not found: ${id}`);
  return next;
}

export function deleteAnchor(id: ID): void {
  run("DELETE FROM emergence_anchors WHERE id = ?", [id]);
}

/* ============================== 涌现推演（runs / events） ============================== */

const RUN_COLS: Record<string, string> = {
  chapterId: "chapter_id", catalyst: "catalyst", candidates: "candidates", proposals: "proposals", mode: "mode",
  status: "status", provider: "provider", model: "model",
};

const RUN_STATUS_SET = new Set<string>(["open", "closed"]);
const RUN_MODE_SET = new Set<string>(["cautious", "balanced", "autonomous"]);

function runFromRow(r: Row): EmergenceRun {
  const status = s(r.status, "open");
  const mode = s(r.mode, "balanced");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    // 「从此节点重推」的起点；老库没有这一列，读出 undefined 时归一成 null。
    fromEventId: r.from_event_id ? s(r.from_event_id) : null,
    catalyst: s(r.catalyst),
    candidates: parseJson<EmergenceCandidate[]>(r.candidates, []),
    proposals: parseJson<EmergenceProposal[]>(r.proposals, []),
    mode: (RUN_MODE_SET.has(mode) ? mode : "balanced") as EmergenceMode,
    status: (RUN_STATUS_SET.has(status) ? status : "open") as EmergenceRunStatus,
    provider: s(r.provider),
    model: s(r.model),
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

export function listEmergenceRuns(novelId: ID): EmergenceRun[] {
  return all<Row>("SELECT * FROM emergence_runs WHERE novel_id = ? ORDER BY created_at DESC", [novelId]).map(runFromRow);
}

export function getEmergenceRun(id: ID): EmergenceRun | undefined {
  const row = get<Row>("SELECT * FROM emergence_runs WHERE id = ?", [id]);
  return row ? runFromRow(row) : undefined;
}

export function createEmergenceRun(
  novelId: ID,
  input: Partial<EmergenceRun> & { catalyst?: string },
): EmergenceRun {
  const now = nowIso();
  // 调用方可显式指定 id（推演引擎让 meta.runId 与落库 run.id 用同一个值）。
  const id = input.id?.trim() || uid("emrun");
  const base: EmergenceRun = {
    id, novelId, chapterId: null, fromEventId: null, catalyst: "", candidates: [], proposals: [], mode: "balanced", status: "open",
    provider: "", model: "", createdAt: now, updatedAt: now,
  };
  // 返回给调用方的对象必须带时间戳：推演列表和 `expectedUpdatedAt` 乐观锁都依赖它。
  const record: EmergenceRun = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO emergence_runs (id,novel_id,chapter_id,from_event_id,catalyst,candidates,proposals,mode,status,provider,model,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [record.id, record.novelId, record.chapterId, record.fromEventId, record.catalyst, toJson(record.candidates), toJson(record.proposals),
      record.mode, record.status, record.provider, record.model, record.createdAt, record.updatedAt],
  );
  return record;
}

export function updateEmergenceRun(id: ID, data: Partial<EmergenceRun>): EmergenceRun {
  patch("emergence_runs", id, RUN_COLS, data as Record<string, unknown>, ["candidates", "proposals"]);
  const next = getEmergenceRun(id);
  if (!next) throw new Error(`emergence run not found: ${id}`);
  return next;
}

export function deleteEmergenceRun(id: ID): void {
  run("DELETE FROM emergence_runs WHERE id = ?", [id]);
}

/**
 * 原子采纳一个候选：在同一个事务里完成
 *   标 decision → 建正典事件 → 回写角色卡。
 *
 * 此前是前端串三个独立请求，第 2/3 步失败就留下「候选已采纳、事件却不存在」
 * 的半截数据，而且无法重试（按钮因 decision 已设而隐藏）。三步并入一次事务后，
 * 任一步失败整体回滚，作者看到的「已采纳」和事件流必然一致。
 *
 * 事件字段全部取自 run 里已存的候选，不接受客户端重传——避免裁决时用到陈旧快照，
 * 也让 parentEventId 稳定来自 run.fromEventId（而不是会被清空的面板组件状态）。
 */
export type AdoptEmergenceOutcome =
  | { kind: "conflict" }
  | { kind: "missing-run" }
  | { kind: "missing-candidate" }
  | { kind: "already-decided" }
  | {
      kind: "ok";
      run: EmergenceRun;
      event: EmergenceEvent;
      applied: { characterId: ID; name: string }[];
      skipped: string[];
      digested: number;
    };

export function adoptEmergenceCandidate(input: {
  runId: ID;
  candidateId: ID;
  expectedUpdatedAt?: string;
}): AdoptEmergenceOutcome {
  return tx((): AdoptEmergenceOutcome => {
    const current = getEmergenceRun(input.runId);
    if (!current) return { kind: "missing-run" };
    // 在事务内（BEGIN IMMEDIATE 已拿写锁）读当前值再比，才是真的乐观锁：
    // 校验与写入之间没有让出事件循环的间隙。
    if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== current.updatedAt) {
      return { kind: "conflict" };
    }
    const index = current.candidates.findIndex((item) => item.id === input.candidateId);
    if (index < 0) return { kind: "missing-candidate" };
    if (current.candidates[index].decision !== null) return { kind: "already-decided" };

    const candidate = current.candidates[index];
    // 严格递增的时间戳：保证下一次并发裁决带上旧 expectedUpdatedAt 时必然撞 409。
    const now = new Date(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)).toISOString();
    const nextCandidates = current.candidates.map((item, i) =>
      i === index ? { ...item, decision: "adopted" as const } : item,
    );
    patch("emergence_runs", current.id, RUN_COLS, { candidates: nextCandidates }, ["candidates"], true, now);

    const event = createEmergenceEvent(current.novelId, {
      runId: current.id,
      chapterId: current.chapterId,
      // 起点取自 run，不再依赖面板组件状态——那是 1.2 里被清空的元凶。
      parentEventId: current.fromEventId,
      source: "adopted",
      title: candidate.title,
      actors: candidate.actors ?? [],
      description: candidate.description,
      causality: candidate.causality,
      worldDelta: candidate.worldDelta,
      place: candidate.place,
      storyTime: candidate.storyTime,
      consequences: candidate.consequences ?? [],
      effects: candidate.effects ?? [],
    });
    const result = applyEmergenceEventEffects(event.id);
    return {
      kind: "ok",
      run: getEmergenceRun(current.id) ?? current,
      event: result.event,
      applied: result.applied,
      skipped: result.skipped,
      digested: result.digested,
    };
  });
}

const EVENT_COLS: Record<string, string> = {
  runId: "run_id", chapterId: "chapter_id", parentEventId: "parent_event_id", title: "title",
  actors: "actors", description: "description", causality: "causality", worldDelta: "world_delta",
  place: "place", storyTime: "story_time",
  consequences: "consequences", effects: "effects", effectsAppliedAt: "effects_applied_at", source: "source",
};

const EVENT_SOURCE_SET = new Set<string>(["adopted", "manual"]);

function eventFromRow(r: Row): EmergenceEvent {
  const source = s(r.source, "adopted");
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    runId: r.run_id ? s(r.run_id) : null,
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    parentEventId: r.parent_event_id ? s(r.parent_event_id) : null,
    title: s(r.title),
    actors: parseJson<string[]>(r.actors, []),
    description: s(r.description),
    causality: s(r.causality),
    worldDelta: s(r.world_delta),
    place: s(r.place),
    storyTime: s(r.story_time),
    consequences: parseJson<string[]>(r.consequences, []),
    effects: parseJson<EmergenceEffect[]>(r.effects, []),
    effectsAppliedAt: r.effects_applied_at ? s(r.effects_applied_at) : null,
    source: (EVENT_SOURCE_SET.has(source) ? source : "adopted") as EmergenceEventSource,
    createdAt: s(r.created_at),
    updatedAt: s(r.updated_at),
  };
}

/**
 * 正典事件流（最新在前）。
 * limit 只给「上下文装配 / 推演初始条件」这类只读场景用：事件表会随采纳不断变长，
 * 全量查出来再在内存里切片，白扫一遍。面板要显示完整历史时不传 limit。
 */
export function listEmergenceEvents(novelId: ID, limit?: number): EmergenceEvent[] {
  const capped = typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  const sql = capped
    ? "SELECT * FROM emergence_events WHERE novel_id = ? ORDER BY created_at DESC LIMIT ?"
    : "SELECT * FROM emergence_events WHERE novel_id = ? ORDER BY created_at DESC";
  return all<Row>(sql, capped ? [novelId, capped] : [novelId]).map(eventFromRow);
}

export function getEmergenceEvent(id: ID): EmergenceEvent | undefined {
  const row = get<Row>("SELECT * FROM emergence_events WHERE id = ?", [id]);
  return row ? eventFromRow(row) : undefined;
}

export function createEmergenceEvent(
  novelId: ID,
  input: Partial<EmergenceEvent> & { title: string },
): EmergenceEvent {
  const now = nowIso();
  const id = uid("emevt");
  const base: EmergenceEvent = {
    id, novelId, title: input.title, runId: null, chapterId: null, parentEventId: null, actors: [], description: "",
    causality: "", worldDelta: "", place: "", storyTime: "", consequences: [], effects: [], effectsAppliedAt: null, source: "adopted",
    createdAt: now, updatedAt: now,
  };
  const record: EmergenceEvent = { ...base, ...input, id, novelId };
  run(
    `INSERT INTO emergence_events (id,novel_id,run_id,chapter_id,parent_event_id,title,actors,description,causality,world_delta,place,story_time,consequences,effects,effects_applied_at,source,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [record.id, record.novelId, record.runId, record.chapterId, record.parentEventId, record.title, toJson(record.actors),
      record.description, record.causality, record.worldDelta, record.place, record.storyTime, toJson(record.consequences), toJson(record.effects),
      record.effectsAppliedAt, record.source, record.createdAt, record.updatedAt],
  );
  return record;
}

export function updateEmergenceEvent(id: ID, data: Partial<EmergenceEvent>): EmergenceEvent {
  patch("emergence_events", id, EVENT_COLS, data as Record<string, unknown>, ["actors", "consequences", "effects"]);
  const next = getEmergenceEvent(id);
  if (!next) throw new Error(`emergence event not found: ${id}`);
  return next;
}

export function deleteEmergenceEvent(id: ID): void {
  // parent_event_id 没有外键（DB schema 里是裸 TEXT），删父事件会让子事件留下悬空引用，
  // 而 sift 仍给「因果链可追溯」加分。同一事务里把子事件置 null，因果图不会指向幽灵。
  tx(() => {
    run("UPDATE emergence_events SET parent_event_id = NULL, updated_at = ? WHERE parent_event_id = ?", [nowIso(), id]);
    run("DELETE FROM emergence_events WHERE id = ?", [id]);
  });
}

export interface EmergenceEffectResult {
  event: EmergenceEvent;
  applied: { characterId: ID; name: string }[];
  skipped: string[];
  /** 被这次事件消化（降权）的旧记忆条数 */
  digested: number;
}

/**
 * 把正典事件的回写清单落到角色卡上：状态 / 当前目标覆盖、认知按主题覆盖、
 * 记忆追加并代谢同层旧记忆、关系债按「对象 + 类别」覆盖或新增。
 * 幂等：已回写过的事件不再重复写（effectsAppliedAt 有值即跳过）。
 */
export function applyEmergenceEventEffects(id: ID): EmergenceEffectResult {
  const event = getEmergenceEvent(id);
  if (!event) throw new Error(`emergence event not found: ${id}`);
  if (event.effectsAppliedAt || event.effects.length === 0) {
    return { event, applied: [], skipped: [], digested: 0 };
  }
  const characters = listCharacters(event.novelId);
  // 同一角色可能出现多条 effects（normalizeEffects 允许最多 6 条）。
  // 如果每条都拿最开始那份快照算 patch，后一条会基于旧数组覆盖前一条刚写入的
  // 认知/记忆/关系债。所以边写边更新本地快照，让后一条看到前一条的结果。
  const working = new Map<ID, Character>(characters.map((item) => [item.id, item]));
  // 回写要落章号：认知/记忆/关系债都记「从第几章开始成立」，写作上下文才能按章过滤。
  const chapterIndexOf = event.chapterId ? chapterOrderIndexMap(event.novelId).get(event.chapterId) ?? null : null;
  const applied: { characterId: ID; name: string }[] = [];
  const skipped: string[] = [];
  let digested = 0;
  const emotionSet = new Set<ID>();
  tx(() => {
    for (const effect of event.effects) {
      const name = effect.character.trim();
      const found = characters.find(
        (item) => item.name.trim() === name || item.aliases.some((alias) => alias.trim() === name),
      );
      if (!found) {
        skipped.push(name);
        continue;
      }
      // 用「当前最新」的那份，而不是循环开始时的快照。
      const target = working.get(found.id) ?? found;
      const patchData: Partial<Character> = {};
      if (effect.state?.trim()) patchData.currentState = effect.state.trim();
      if (effect.goal?.trim()) patchData.goals = effect.goal.trim();
      if (effect.cognition && effect.cognition.topic.trim() && effect.cognition.content.trim()) {
        const entry: CognitionEntry = {
          id: uid("cog"),
          topic: effect.cognition.topic.trim(),
          content: effect.cognition.content.trim(),
          certainty: effect.cognition.certainty,
          note: event.title,
          fromChapter: chapterIndexOf,
        };
        patchData.cognition = [...target.cognition.filter((item) => item.topic !== entry.topic), entry].slice(-40);
      }
      if (effect.emotion && effect.emotion.content.trim() && effect.emotion.weight > 0) {
        patchData.emotion = effect.emotion.content.trim();
        patchData.emotionWeight = Math.min(5, Math.max(1, Math.round(effect.emotion.weight)));
        emotionSet.add(target.id);
      }
      if (effect.memory && effect.memory.content.trim()) {
        const entry: MemoryEntry = {
          id: uid("mem"),
          content: effect.memory.content.trim(),
          kind: effect.memory.kind,
          weight: Math.min(5, Math.max(1, Math.round(effect.memory.weight))),
          status: effect.memory.status ?? "active",
          note: effect.memory.note?.trim() ?? "",
          fromChapter: chapterIndexOf,
        };
        if (!target.memories.some((item) => item.content === entry.content)) {
          // 记忆代谢：同层旧记忆降权并标为「已被重解释」；显式悬置的记忆保持悬置，
          // 让角色不能同时相信两套互相打架的旧事。
          const decayed = target.memories.map((item) => {
            if (item.kind !== entry.kind || item.content === entry.content) return item;
            const weight = Math.max(1, item.weight - 1);
            const status: MemoryStatus = item.status === "unresolved" ? "unresolved" : "reinterpreted";
            if (weight !== item.weight || status !== (item.status ?? "active")) digested += 1;
            return { ...item, weight, status };
          });
          patchData.memories = [...decayed, entry].slice(-60);
        }
      }
      if (effect.debt?.target.trim() && effect.debt.content.trim()) {
        const existing = target.debts.find(
          (debt) => debt.target === effect.debt?.target.trim() && debt.kind === effect.debt?.kind,
        );
        const entry: RelationshipDebt = {
          id: existing?.id ?? uid("debt"),
          target: effect.debt.target.trim(),
          kind: effect.debt.kind,
          content: effect.debt.content.trim(),
          weight: Math.min(5, Math.max(1, Math.round(effect.debt.weight))),
          status: effect.debt.status ?? "open",
          fromChapter: existing?.fromChapter ?? chapterIndexOf,
        };
        patchData.debts = existing
          ? target.debts.map((debt) => (debt.id === existing.id ? entry : debt))
          : [...target.debts, entry].slice(-60);
      }
      if (Object.keys(patchData).length === 0) {
        skipped.push(name);
        continue;
      }
      const saved = updateCharacter(target.id, patchData);
      // 把写入后的结果放回快照，同一角色的下一条 effect 才看得到。
      if (saved) working.set(target.id, saved);
      applied.push({ characterId: target.id, name: target.name });
    }
    // 临时情绪是短周期层：每发生一个关键事件就衰减一级，归零即清。
    // 这次事件新写入情绪的角色跳过本次衰减，否则刚被推上去的情绪会当场掉一格。
    for (const character of working.values()) {
      if (emotionSet.has(character.id) || !character.emotion || character.emotionWeight <= 0) continue;
      const weight = character.emotionWeight - 1;
      try {
        updateCharacter(character.id, weight > 0 ? { emotionWeight: weight } : { emotion: "", emotionWeight: 0 });
      } catch {
        // working 是本次事务开始时的快照；角色若已被别处删掉，衰减跳过即可，
        // 不能因为一个已不存在的角色让整次回写失败（那会让前面的效果一起回滚）。
      }
    }
    // 一条都没落上（角色全被改名/删除）就先不盖已回写戳：
    // 盖上之后面板的按钮会消失，作者补建角色也再没法回写，等于不可逆。
    if (applied.length > 0) updateEmergenceEvent(event.id, { effectsAppliedAt: nowIso() });
  });
  const next = getEmergenceEvent(id);
  return { event: next ?? event, applied, skipped, digested };
}

