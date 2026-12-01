"use client";

/**
 * 写作台左栏「推演」面板：涌现机制的作者驾驶舱。
 * - 推演：写催化指令 → 逐角色独立提议 → 聚合裁决成 2-4 条候选 → 作者裁决
 * - 事件流：正典事件按章节排成时间线，带因果父事件、事件回写（状态/认知/记忆）
 * - 节点：规则版筛选器，标出值得展开的节点、欠账的伏笔、停滞的张力
 * - 角色：显性层 + 隐性层 + 认知三档 + 记忆权重，可手动注入一条认知
 * - 公理：硬公理 / 社会法则 / 世界引力；核心 / 边缘
 * 裁决是唯一入口：AI 只产出候选，不自行把候选写进正典。
 */
import * as React from "react";
import { Check, ChevronDown, ChevronUp, Pencil, Plus, Square, Trash2, X } from "lucide-react";
import {
  Badge,
  Button,
  ConfirmDialog,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  Segmented,
  Select,
  Skeleton,
  Switch,
  Textarea,
  useToast,
} from "@/components/ui/kit";
import { InlineError } from "@/components/outline/form-kit";
import { apiDelete, apiPatch, apiPost, apiPut, useApi } from "@/lib/client/api";
import { toItems } from "@/lib/editor/normalize";
import { siftEmergence } from "@/lib/emergence/sift";
import {
  AXIOM_KIND_LABEL,
  AXIOM_PRECISION_LABEL,
  COGNITION_CERTAINTY_LABEL,
  EMERGENCE_DRIVER_LABEL,
  EMERGENCE_MODE_LABEL,
  EMERGENCE_REACTION_LABEL,
  EMERGENCE_RUN_STATUS_LABEL,
  FORESHADOW_PRIORITY_LABEL,
  MEMORY_KIND_LABEL,
  MEMORY_STATUS_LABEL,
  RELATIONSHIP_DEBT_KIND_LABEL,
  RELATIONSHIP_DEBT_STATUS_LABEL,
  type AxiomKind,
  type AxiomPrecision,
  type Character,
  type CognitionCertainty,
  type EmergenceCandidate,
  type EmergenceAnchor,
  type EmergenceEffect,
  type EmergenceEvent,
  type EmergenceMode,
  type EmergenceRun,
  type Foreshadow,
  type WorldAxiom,
} from "@/lib/types";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { runEmergence } from "./run";

const VIEWS = [
  { value: "runs", label: "推演" },
  { value: "events", label: "事件流" },
  { value: "nodes", label: "节点" },
  { value: "cast", label: "角色" },
  { value: "axioms", label: "公理" },
] as const;
type EmergenceView = (typeof VIEWS)[number]["value"];

const MODES: { value: EmergenceMode; label: string; hint: string }[] = [
  { value: "cautious", label: EMERGENCE_MODE_LABEL.cautious, hint: "逐角色提议（最多 4 人）+ 反应回合 + 逐条裁决" },
  { value: "balanced", label: EMERGENCE_MODE_LABEL.balanced, hint: "逐角色提议（最多 3 人）+ 并排对比" },
  { value: "autonomous", label: EMERGENCE_MODE_LABEL.autonomous, hint: "单次推演 + 快捷采纳，省掉逐角色调用" },
];

const AXIOM_KIND_OPTIONS: { value: AxiomKind; label: string }[] = [
  { value: "axiom", label: AXIOM_KIND_LABEL.axiom },
  { value: "social", label: AXIOM_KIND_LABEL.social },
  { value: "gravity", label: AXIOM_KIND_LABEL.gravity },
];

const CERTAINTY_OPTIONS: { value: CognitionCertainty; label: string }[] = [
  { value: "known", label: COGNITION_CERTAINTY_LABEL.known },
  { value: "suspected", label: COGNITION_CERTAINTY_LABEL.suspected },
  { value: "assumed", label: COGNITION_CERTAINTY_LABEL.assumed },
];

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function splitLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

/** 章号窗输入：空串 / 非法值落成 null（= 不设边界），与角色卡编辑器口径一致。 */
function parseChapterWindow(raw: string): number | null {
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value >= 1 ? value : null;
}

type TreeChapter = { id: string; title: string; orderIndex: number };
type TreeResponse = {
  volumes: { id: string; title: string; chapters: TreeChapter[] }[];
  looseChapters: TreeChapter[];
};

function flattenChapters(tree: TreeResponse | undefined): TreeChapter[] {
  if (!tree) return [];
  return [...tree.volumes.flatMap((volume) => volume.chapters), ...tree.looseChapters];
}

/* ============================== 候选卡 ============================== */

function DecisionBadge({ decision }: { decision: EmergenceCandidate["decision"] }) {
  const tr = useT();
  if (decision === "adopted") return <Badge tone="jade">{tr("已采纳")}</Badge>;
  if (decision === "rejected") return <Badge tone="default">{tr("已弃用")}</Badge>;
  return null;
}

function EffectLine({ effect }: { effect: EmergenceEffect }) {
  const tr = useT();
  const lines: string[] = [];
  if (effect.state) lines.push(tr("{name}：状态 → {state}", { name: effect.character, state: effect.state }));
  if (effect.goal) lines.push(tr("{name}：当前目标 → {goal}", { name: effect.character, goal: effect.goal }));
  if (effect.cognition) {
    lines.push(tr("{name}：认知〔{certainty}〕{topic}——{content}", {
      name: effect.character,
      certainty: tr(COGNITION_CERTAINTY_LABEL[effect.cognition.certainty]),
      topic: effect.cognition.topic,
      content: effect.cognition.content,
    }));
  }
  if (effect.emotion) lines.push(tr("{name}：临时情绪 → {emotion}（{weight} 格）", {
    name: effect.character,
    emotion: effect.emotion.content,
    weight: effect.emotion.weight,
  }));
  if (effect.memory) {
    lines.push(tr("{name}：记忆〔{kind}{status} w{weight}〕{content}", {
      name: effect.character,
      kind: tr(MEMORY_KIND_LABEL[effect.memory.kind]),
      status: effect.memory.status && effect.memory.status !== "active" ? ` · ${tr(MEMORY_STATUS_LABEL[effect.memory.status])}` : "",
      weight: effect.memory.weight,
      content: effect.memory.content,
    }));
  }
  if (effect.debt) {
    lines.push(tr("{name}：关系债〔{kind} · {status} w{weight}〕对 {target}——{content}", {
      name: effect.character,
      kind: tr(RELATIONSHIP_DEBT_KIND_LABEL[effect.debt.kind]),
      status: tr(RELATIONSHIP_DEBT_STATUS_LABEL[effect.debt.status ?? "open"]),
      weight: effect.debt.weight,
      target: effect.debt.target,
      content: effect.debt.content,
    }));
  }
  if (!lines.length) lines.push(effect.character);
  return (
    <li className="text-[11.5px] leading-5 text-ink-3">
      {lines.map((line, index) => (
        <span key={index} className="block">{line}</span>
      ))}
    </li>
  );
}

function CandidateCard({
  candidate,
  busy,
  dense,
  onDecide,
}: {
  candidate: EmergenceCandidate;
  busy: boolean;
  dense?: boolean;
  onDecide: (decision: "adopted" | "rejected") => void;
}) {
  const tr = useT();
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const decided = candidate.decision !== null;
  return (
    <div className={cn(
      "rounded-lg border border-line bg-surface p-3",
      dense && "h-full",
      candidate.decision === "rejected" && "opacity-55",
    )}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-[13px] font-medium text-ink">{candidate.title}</p>
        <div className="flex items-center gap-1">
          {candidate.salience ? <Badge tone="gold">{tr("强度 {value}", { value: candidate.salience })}</Badge> : null}
          <DecisionBadge decision={candidate.decision} />
        </div>
      </div>
      {candidate.actors?.length ? (
        <p className="mt-1 text-[11.5px] text-ink-3">{tr("涉及")}：{candidate.actors.join("、")}</p>
      ) : null}
      {candidate.place || candidate.storyTime ? (
        <p className="mt-1 text-[11.5px] text-ink-3">
          {candidate.place ? <>{tr("地点")}：{candidate.place}</> : null}
          {candidate.place && candidate.storyTime ? " · " : null}
          {candidate.storyTime ? <>{tr("故事时间")}：{candidate.storyTime}</> : null}
        </p>
      ) : null}
      {candidate.trigger ? (
        <p className="mt-1.5 text-[12px] leading-5 text-ink-3">
          <span className="text-ink-2">{tr("触发")}：</span>{candidate.trigger}
        </p>
      ) : null}
      <p className="mt-1.5 text-[12.5px] leading-6 text-ink">{candidate.description}</p>
      {candidate.causality ? (
        <p className="mt-1.5 text-[12px] leading-5 text-ink-3">
          <span className="text-ink-2">{tr("因果")}：</span>{candidate.causality}
        </p>
      ) : null}
      {candidate.worldDelta ? (
        <p className="mt-1.5 text-[12px] leading-5 text-ink-3">
          <span className="text-ink-2">{tr("世界变化")}：</span>{candidate.worldDelta}
        </p>
      ) : null}
      {candidate.outlook && (candidate.outlook.short || candidate.outlook.mid || candidate.outlook.long) ? (
        <div className="mt-1.5 space-y-0.5 rounded-md bg-surface-2/50 px-2 py-1.5">
          {candidate.outlook.short ? (
            <p className="text-[11.5px] leading-5 text-ink-3"><span className="text-ink-2">{tr("短期")}：</span>{candidate.outlook.short}</p>
          ) : null}
          {candidate.outlook.mid ? (
            <p className="text-[11.5px] leading-5 text-ink-3"><span className="text-ink-2">{tr("中期")}：</span>{candidate.outlook.mid}</p>
          ) : null}
          {candidate.outlook.long ? (
            <p className="text-[11.5px] leading-5 text-ink-3"><span className="text-ink-2">{tr("长期")}：</span>{candidate.outlook.long}</p>
          ) : null}
        </div>
      ) : null}
      {candidate.effects?.length ? (
        <div className="mt-1.5">
          <p className="text-[11.5px] text-ink-2">{tr("采纳后回写")}</p>
          <ul className="mt-0.5 space-y-0.5">
            {candidate.effects.map((effect, index) => <EffectLine key={index} effect={effect} />)}
          </ul>
        </div>
      ) : null}
      {candidate.consequences?.length ? (
        <ul className="mt-1.5 space-y-0.5">
          {candidate.consequences.map((line, index) => (
            <li key={index} className="text-[12px] leading-5 text-ink-3">
              <span className="text-ink-2">{tr("后果")} · </span>{line}
            </li>
          ))}
        </ul>
      ) : null}
      {!decided ? (
        <div className="mt-2.5 flex items-center gap-2">
          <Button size="sm" disabled={busy} onClick={() => setConfirmOpen(true)}>
            <Check className="size-3.5" />{tr("采纳为正典")}
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => onDecide("rejected")}>
            <X className="size-3.5" />{tr("弃用")}
          </Button>
        </div>
      ) : null}
      {/* 采纳会写正典并回写角色卡，而回写不可回滚——这是本面板最重的破坏性操作，必须二次确认。 */}
      <ConfirmDialog
        open={confirmOpen}
        title={tr("采纳为正典事件？")}
        description={tr("这条候选会写进正典事件流，并按回写清单改角色卡（状态 / 目标 / 认知 / 记忆 / 关系债）。回写不会自动回滚。")}
        confirmText="采纳"
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false);
          onDecide("adopted");
        }}
      />
    </div>
  );
}

/* ============================== 角色提议 ============================== */

function ProposalsCard({ run }: { run: EmergenceRun }) {
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  if (!run.proposals?.length) return null;
  return (
    <div className="rounded-md border border-dashed border-line px-2.5 py-2">
      <button type="button" aria-expanded={open} className="flex w-full items-center justify-between gap-2 text-left" onClick={() => setOpen((prev) => !prev)}>
        <span className="text-[12px] text-ink-2">{tr("本轮 {count} 个角色独立提议", { count: run.proposals.length })}</span>
        {open ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
      </button>
      {open ? (
        <ul className="mt-1.5 space-y-1.5">
          {run.proposals.map((proposal, index) => (
            <li key={index} className="text-[11.5px] leading-5 text-ink-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[12px] font-medium text-ink-2">{proposal.character}</span>
                {proposal.reaction ? (
                  <Badge tone={proposal.reaction === "hold" ? "default" : "gold"}>
                    {tr("反应：{reaction}", { reaction: tr(EMERGENCE_REACTION_LABEL[proposal.reaction]) })}
                  </Badge>
                ) : null}
                {proposal.driver ? (
                  <Badge tone="jade">
                    {tr("驱动：{driver}", { driver: tr(EMERGENCE_DRIVER_LABEL[proposal.driver]) })}
                  </Badge>
                ) : null}
              </div>
              {proposal.stance ? (
                <p>{tr("局面判断：{stance}", { stance: proposal.stance })}</p>
              ) : null}
              <p>
                {tr("想 {intent}；打算 {action}；愿付出 {cost}；盲点 {blindSpot}", {
                  intent: proposal.intent || tr("未说明"),
                  action: proposal.action || tr("未说明"),
                  cost: proposal.cost || tr("未说明"),
                  blindSpot: proposal.blindSpot || tr("未说明"),
                })}
              </p>
              {proposal.debt ? (
                <p className="text-ink-2">{tr("被牵动的关系债：{debt}", { debt: proposal.debt })}</p>
              ) : null}
              {proposal.revision ? (
                <p className="text-ink-2">{tr("为什么改：{revision}", { revision: proposal.revision })}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/* ============================== 运行卡 ============================== */

function RunCard({
  run,
  chapterTitle,
  compare,
  decidingId,
  onDecide,
  onCloseToggle,
  onDelete,
}: {
  run: EmergenceRun;
  chapterTitle: string | null;
  compare: boolean;
  decidingId: string | null;
  onDecide: (run: EmergenceRun, candidate: EmergenceCandidate, decision: "adopted" | "rejected") => void;
  onCloseToggle: (run: EmergenceRun) => void;
  onDelete: (run: EmergenceRun) => void;
}) {
  const tr = useT();
  const [expanded, setExpanded] = React.useState(true);
  const undecided = run.candidates.filter((candidate) => candidate.decision === null).length;
  const modeLabel = EMERGENCE_MODE_LABEL[run.mode] ?? EMERGENCE_MODE_LABEL.balanced;
  return (
    <div className="rounded-xl border border-line bg-surface-2/40 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={() => setExpanded((prev) => !prev)}
        >
          <Badge tone={run.status === "open" ? "accent" : "default"}>{tr(EMERGENCE_RUN_STATUS_LABEL[run.status])}</Badge>
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-3">
            {formatTime(run.createdAt)} · {run.model || tr("离线演示")} · {tr(modeLabel)}
            {chapterTitle ? ` · ${chapterTitle}` : ""}
            {undecided > 0 ? ` · ${tr("剩 {count} 条未裁决", { count: undecided })}` : ""}
          </span>
        </button>
        <div className="flex items-center gap-1">
          <IconButton label={tr("删除本轮推演")} size="sm" onClick={() => onDelete(run)}>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
      </div>
      {run.catalyst ? <p className="mt-2 text-[12.5px] leading-5 text-ink-2">{tr("催化")}：{run.catalyst}</p> : null}
      {expanded ? (
        <div className="mt-2.5 space-y-2.5">
          <ProposalsCard run={run} />
          {compare && run.candidates.length > 1 ? (
            <div className="-mx-1 overflow-x-auto pb-1">
              <div className="flex min-w-full gap-2 px-1" style={{ minWidth: `${run.candidates.length * 232}px` }}>
                {run.candidates.map((candidate) => (
                  <div key={candidate.id} className="w-[224px] shrink-0">
                    <CandidateCard
                      candidate={candidate}
                      dense
                      busy={decidingId === candidate.id}
                      onDecide={(decision) => onDecide(run, candidate, decision)}
                    />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {run.candidates.map((candidate) => (
                <CandidateCard
                  key={candidate.id}
                  candidate={candidate}
                  busy={decidingId === candidate.id}
                  onDecide={(decision) => onDecide(run, candidate, decision)}
                />
              ))}
            </div>
          )}
          {run.candidates.length === 0 ? (
            <p className="text-[12px] text-ink-3">{tr("本轮没有产出有效候选。")}</p>
          ) : null}
          <div className="flex justify-end">
            <Button size="sm" variant="ghost" onClick={() => onCloseToggle(run)}>
              {run.status === "open" ? tr("标记已裁决") : tr("重新打开")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ============================== 事件编辑器 ============================== */

interface EventDraft {
  title: string;
  actors: string;
  chapterId: string;
  parentEventId: string;
  description: string;
  causality: string;
  worldDelta: string;
  place: string;
  storyTime: string;
  consequences: string;
}

function draftOfEvent(event: EmergenceEvent): EventDraft {
  return {
    title: event.title,
    actors: event.actors.join("、"),
    chapterId: event.chapterId ?? "",
    parentEventId: event.parentEventId ?? "",
    description: event.description,
    causality: event.causality,
    worldDelta: event.worldDelta,
    place: event.place,
    storyTime: event.storyTime,
    consequences: event.consequences.join("\n"),
  };
}

function EventDialog({
  novelId,
  target,
  chapters,
  events,
  onClose,
  onSaved,
}: {
  novelId: string;
  target: EmergenceEvent | "new";
  chapters: TreeChapter[];
  events: EmergenceEvent[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  const { toast } = useToast();
  const isNew = target === "new";
  const [draft, setDraft] = React.useState<EventDraft>(() => (isNew ? {
    title: "", actors: "", chapterId: "", parentEventId: "", description: "", causality: "", worldDelta: "", place: "", storyTime: "", consequences: "",
  } : draftOfEvent(target)));
  const [saving, setSaving] = React.useState(false);

  const save = async () => {
    if (!draft.title.trim()) return;
    setSaving(true);
    try {
      const body = {
        title: draft.title.trim(),
        actors: splitLines(draft.actors.replace(/、/g, "\n")),
        chapterId: draft.chapterId || null,
        parentEventId: draft.parentEventId || null,
        description: draft.description.trim(),
        causality: draft.causality.trim(),
        worldDelta: draft.worldDelta.trim(),
        place: draft.place.trim(),
        storyTime: draft.storyTime.trim(),
        consequences: splitLines(draft.consequences),
      };
      if (isNew) {
        await apiPost<EmergenceEvent>("/api/emergence/events", { novelId, ...body, source: "manual" });
      } else {
        await apiPatch<EmergenceEvent>(`/api/emergence/events/${target.id}`, { ...body, expectedUpdatedAt: target.updatedAt });
      }
      toast({ title: isNew ? tr("已登记正典事件") : tr("事件已更新"), tone: "success" });
      onSaved();
      onClose();
    } catch (err) {
      toast({ title: isNew ? tr("登记失败") : tr("保存失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={isNew ? tr("登记正典事件") : tr("编辑正典事件")}
      description={tr("正典事件会进入后续推演与写作上下文，是「已经发生过、不能再改」的事实。")}
      width={620}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{tr("取消")}</Button>
          <Button loading={saving} disabled={!draft.title.trim()} onClick={save}>{tr("保存")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Input
          label={tr("事件标题")}
          value={draft.title}
          onChange={(event) => setDraft((prev) => ({ ...prev, title: event.target.value }))}
          placeholder={tr("如：灯塔里出现第二只铃")}
        />
        <div className="grid grid-cols-2 gap-3">
          <Select
            label={tr("发生在哪一章")}
            options={[{ value: "", label: tr("不绑定章节") }, ...chapters.map((chapter) => ({ value: chapter.id, label: chapter.title }))]}
            value={draft.chapterId}
            onChange={(event) => setDraft((prev) => ({ ...prev, chapterId: event.target.value }))}
          />
          <Select
            label={tr("由哪条事件引出")}
            options={[
              { value: "", label: tr("没有父事件") },
              ...events
                .filter((event) => isNew || event.id !== target.id)
                .map((event) => ({ value: event.id, label: event.title })),
            ]}
            value={draft.parentEventId}
            onChange={(event) => setDraft((prev) => ({ ...prev, parentEventId: event.target.value }))}
          />
        </div>
        <Input
          label={tr("涉及角色")}
          hint={tr("用顿号或换行分隔，可留空")}
          value={draft.actors}
          onChange={(event) => setDraft((prev) => ({ ...prev, actors: event.target.value }))}
          placeholder={tr("沈砚、阿绫")}
        />
        <div className="grid grid-cols-2 gap-3">
          <Input
            label={tr("地点")}
            value={draft.place}
            onChange={(event) => setDraft((prev) => ({ ...prev, place: event.target.value }))}
            placeholder={tr("如：雾港码头、城西客栈")}
          />
          <Input
            label={tr("故事时间")}
            hint={tr("承接事件流的时序")}
            value={draft.storyTime}
            onChange={(event) => setDraft((prev) => ({ ...prev, storyTime: event.target.value }))}
            placeholder={tr("如：第三日 黄昏")}
          />
        </div>
        <Textarea
          label={tr("事件经过")}
          rows={3}
          value={draft.description}
          onChange={(event) => setDraft((prev) => ({ ...prev, description: event.target.value }))}
        />
        <Textarea
          label={tr("因果链")}
          rows={2}
          value={draft.causality}
          onChange={(event) => setDraft((prev) => ({ ...prev, causality: event.target.value }))}
          placeholder={tr("因为什么已成立的事实 → 导致什么")}
        />
        <Textarea
          label={tr("世界变化")}
          rows={2}
          value={draft.worldDelta}
          onChange={(event) => setDraft((prev) => ({ ...prev, worldDelta: event.target.value }))}
          placeholder={tr("改变了什么资源、关系、认知、势力格局")}
        />
        <Textarea
          label={tr("连锁后果")}
          rows={3}
          value={draft.consequences}
          onChange={(event) => setDraft((prev) => ({ ...prev, consequences: event.target.value }))}
          placeholder={tr("每行一条，可留空")}
        />
        {!isNew && target.effects.length ? (
          <div className="rounded-md border border-line bg-surface-2/40 px-2.5 py-2">
            <p className="text-[12px] text-ink-2">
              {tr("回写清单")} · {target.effectsAppliedAt ? tr("已回写到角色卡") : tr("尚未回写")}
            </p>
            <ul className="mt-1 space-y-0.5">
              {target.effects.map((effect, index) => <EffectLine key={index} effect={effect} />)}
            </ul>
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

/* ============================== 公理编辑器 ============================== */

interface AxiomDraft {
  kind: AxiomKind;
  precision: AxiomPrecision;
  title: string;
  content: string;
}

function AxiomDialog({
  novelId,
  target,
  onClose,
  onSaved,
}: {
  novelId: string;
  target: WorldAxiom | "new";
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  const { toast } = useToast();
  const isNew = target === "new";
  const [draft, setDraft] = React.useState<AxiomDraft>(() => (isNew ? {
    kind: "axiom", precision: "core", title: "", content: "",
  } : { kind: target.kind, precision: target.precision, title: target.title, content: target.content }));
  const [saving, setSaving] = React.useState(false);

  const save = async () => {
    if (!draft.title.trim()) return;
    setSaving(true);
    try {
      const body = {
        kind: draft.kind,
        precision: draft.precision,
        title: draft.title.trim(),
        content: draft.content.trim(),
      };
      if (isNew) {
        await apiPost<WorldAxiom>("/api/axioms", { novelId, ...body });
      } else {
        await apiPatch<WorldAxiom>(`/api/axioms/${target.id}`, { ...body, expectedUpdatedAt: target.updatedAt });
      }
      toast({ title: isNew ? tr("已登记公理") : tr("公理已更新"), tone: "success" });
      onSaved();
      onClose();
    } catch (err) {
      toast({ title: isNew ? tr("登记失败") : tr("保存失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={isNew ? tr("登记世界公理") : tr("编辑世界公理")}
      description={tr("公理是推演的约束基座：硬公理不可违背；社会法则约束人群行为；世界引力是驱动故事的张力源。边缘公理可被打破，打破本身即剧情事件。")}
      width={620}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{tr("取消")}</Button>
          <Button loading={saving} disabled={!draft.title.trim()} onClick={save}>{tr("保存")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Select
            label={tr("类别")}
            options={AXIOM_KIND_OPTIONS.map((item) => ({ value: item.value, label: tr(item.label) }))}
            value={draft.kind}
            onChange={(event) => setDraft((prev) => ({ ...prev, kind: event.target.value as AxiomKind }))}
          />
          <div>
            <p className="mb-1.5 text-[12px] font-medium text-ink">{tr("精度")}</p>
            <Segmented
              options={[
                { value: "core", label: tr(AXIOM_PRECISION_LABEL.core) },
                { value: "edge", label: tr(AXIOM_PRECISION_LABEL.edge) },
              ]}
              value={draft.precision}
              onChange={(value) => setDraft((prev) => ({ ...prev, precision: value === "edge" ? "edge" : "core" }))}
            />
          </div>
        </div>
        <Input
          label={tr("公理标题")}
          value={draft.title}
          onChange={(event) => setDraft((prev) => ({ ...prev, title: event.target.value }))}
          placeholder={tr("如：九号那夜的灯是被人熄的")}
        />
        <Textarea
          label={tr("公理内容")}
          rows={4}
          value={draft.content}
          onChange={(event) => setDraft((prev) => ({ ...prev, content: event.target.value }))}
          placeholder={tr("违反它会怎样？谁在维护它？边界在哪里？")}
        />
      </div>
    </Dialog>
  );
}

interface AnchorDraft {
  title: string;
  constraint: string;
  active: boolean;
}

/** 叙事重力锚点：作者对走向的软约束，不是硬结局；停用后保留但不进入推演与上下文。 */
function AnchorDialog({
  novelId,
  target,
  onClose,
  onSaved,
}: {
  novelId: string;
  target: EmergenceAnchor | "new";
  onClose: () => void;
  onSaved: () => void;
}) {
  const tr = useT();
  const { toast } = useToast();
  const isNew = target === "new";
  const [draft, setDraft] = React.useState<AnchorDraft>(() => (isNew ? {
    title: "", constraint: "", active: true,
  } : { title: target.title, constraint: target.constraint, active: target.active }));
  const [saving, setSaving] = React.useState(false);

  const save = async () => {
    if (!draft.title.trim()) return;
    setSaving(true);
    try {
      const body = {
        title: draft.title.trim(),
        constraint: draft.constraint.trim(),
        active: draft.active,
      };
      if (isNew) {
        await apiPost<EmergenceAnchor>("/api/emergence/anchors", { novelId, ...body });
      } else {
        await apiPatch<EmergenceAnchor>(`/api/emergence/anchors/${target.id}`, { ...body, expectedUpdatedAt: target.updatedAt });
      }
      toast({ title: isNew ? tr("已登记叙事锚点") : tr("叙事锚点已更新"), tone: "success" });
      onSaved();
      onClose();
    } catch (err) {
      toast({ title: isNew ? tr("登记失败") : tr("保存失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={isNew ? tr("登记叙事重力锚点") : tr("编辑叙事重力锚点")}
      description={tr("锚点是作者对走向的软约束，不是硬结局。例：原谅必须发生在知道真相之后。角色可以绕路、付代价，但不能当它不存在。")}
      width={620}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{tr("取消")}</Button>
          <Button loading={saving} disabled={!draft.title.trim()} onClick={save}>{tr("保存")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Input
          label={tr("锚点标题")}
          value={draft.title}
          onChange={(event) => setDraft((prev) => ({ ...prev, title: event.target.value }))}
          placeholder={tr("如：真相先于原谅")}
        />
        <Textarea
          label={tr("软约束")}
          rows={4}
          value={draft.constraint}
          onChange={(event) => setDraft((prev) => ({ ...prev, constraint: event.target.value }))}
          placeholder={tr("什么必须先发生 / 什么不能无声跳过？写成可检验的条件，而不是结局。")}
        />
        <Switch
          checked={draft.active}
          onChange={(checked) => setDraft((prev) => ({ ...prev, active: checked }))}
          label={tr("生效")}
          hint={tr("停用后仍保留在列表里，但不再进入推演与写作上下文。")}
        />
      </div>
    </Dialog>
  );
}

/* ============================== 面板 ============================== */
export function EmergencePanel({ novelId }: { novelId: string }) {
  const tr = useT();
  const { toast } = useToast();
  const query = React.useMemo(() => `?novelId=${encodeURIComponent(novelId)}`, [novelId]);

  const emergenceApi = useApi<{ runs: EmergenceRun[]; events: EmergenceEvent[] }>(`/api/emergence${query}`);
  const axiomsApi = useApi<{ items: WorldAxiom[] }>(`/api/axioms${query}`);
  const anchorsApi = useApi<{ items: EmergenceAnchor[] }>(`/api/emergence/anchors${query}`);
  const treeApi = useApi<TreeResponse>(`/api/novels/${novelId}/tree?view=summary`);
  const charactersApi = useApi<{ items: Character[] }>(`/api/characters${query}`);
  const foreshadowsApi = useApi<{ items: Foreshadow[] }>(`/api/foreshadows${query}`);
  const settingsApi = useApi<{ emergenceMode?: EmergenceMode }>("/api/settings");

  const [view, setView] = React.useState<EmergenceView>("runs");
  const [tensionOnly, setTensionOnly] = React.useState(false);
  const [catalyst, setCatalyst] = React.useState("");
  const [chapterId, setChapterId] = React.useState("");
  const [agentPick, setAgentPick] = React.useState<string[]>([]);
  const [fromEventId, setFromEventId] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<EmergenceMode>("balanced");
  const [running, setRunning] = React.useState(false);
  const [stage, setStage] = React.useState<{ label: string; detail?: string; detailValues?: Record<string, string | number> } | null>(null);
  const [runError, setRunError] = React.useState<string | null>(null);
  const [compare, setCompare] = React.useState(false);
  const runAbortRef = React.useRef<AbortController | null>(null);
  const aliveRef = React.useRef(true);
  React.useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      runAbortRef.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    const saved = settingsApi.data?.emergenceMode;
    if (saved) setMode(saved);
  }, [settingsApi.data]);

  const [decidingId, setDecidingId] = React.useState<string | null>(null);
  const [editingEvent, setEditingEvent] = React.useState<EmergenceEvent | "new" | null>(null);
  const [editingAxiom, setEditingAxiom] = React.useState<WorldAxiom | "new" | null>(null);
  const [editingAnchor, setEditingAnchor] = React.useState<EmergenceAnchor | "new" | null>(null);
  const [deletingRun, setDeletingRun] = React.useState<EmergenceRun | null>(null);
  const [deletingEvent, setDeletingEvent] = React.useState<EmergenceEvent | null>(null);
  const [deletingAxiom, setDeletingAxiom] = React.useState<WorldAxiom | null>(null);
  const [deletingAnchor, setDeletingAnchor] = React.useState<EmergenceAnchor | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [reordering, setReordering] = React.useState(false);
  const [injecting, setInjecting] = React.useState<string | null>(null);
  const [injectDraft, setInjectDraft] = React.useState<{
    topic: string; content: string; certainty: CognitionCertainty;
    fromChapter: string; untilChapter: string;
  }>({ topic: "", content: "", certainty: "suspected", fromChapter: "", untilChapter: "" });
  const [injectingBusy, setInjectingBusy] = React.useState(false);
  const [pendingInject, setPendingInject] = React.useState<Character | null>(null);
  const lastInjectTargetRef = React.useRef<string | null>(null);

  const runs = emergenceApi.data?.runs ?? [];
  const events = emergenceApi.data?.events ?? [];
  const axioms = toItems<WorldAxiom>(axiomsApi.data);
  const anchors = toItems<EmergenceAnchor>(anchorsApi.data);
  const characters = toItems<Character>(charactersApi.data);
  const foreshadows = toItems<Foreshadow>(foreshadowsApi.data);
  const chapters = React.useMemo(() => flattenChapters(treeApi.data), [treeApi.data]);
  const loaded = emergenceApi.data !== undefined && axiomsApi.data !== undefined && anchorsApi.data !== undefined;
  // 首屏接口失败时必须显示错误与重试，不能让作者对着永久骨架屏或假空态发呆。
  // 主数据（runs/events/axioms/anchors）任一失败就是加载失败；辅助数据失败则只是部分缺失。
  const loadError = emergenceApi.error ?? axiomsApi.error ?? anchorsApi.error;
  const auxiliaryError = treeApi.error ?? charactersApi.error ?? foreshadowsApi.error;
  const sifted = React.useMemo(
    () => siftEmergence(events, foreshadows, chapters),
    [events, foreshadows, chapters],
  );

  const chapterTitleOf = React.useCallback(
    (id: string | null): string | null => (id ? chapters.find((chapter) => chapter.id === id)?.title ?? null : null),
    [chapters],
  );
  const eventTitleOf = React.useCallback(
    (id: string | null): string | null => (id ? events.find((event) => event.id === id)?.title ?? null : null),
    [events],
  );

  const refreshAll = React.useCallback(() => {
    void emergenceApi.refresh();
    void axiomsApi.refresh();
    void anchorsApi.refresh();
    void charactersApi.refresh();
    void foreshadowsApi.refresh();
    void treeApi.refresh();
  }, [emergenceApi, axiomsApi, anchorsApi, charactersApi, foreshadowsApi, treeApi]);

  const changeMode = async (next: EmergenceMode) => {
    const previous = mode;
    setMode(next);
    try {
      await apiPatch("/api/settings", { emergenceMode: next });
    } catch (err) {
      // 保存失败就回滚本地值，否则界面显示的和设置里实际生效的会一直不一致。
      setMode(previous);
      toast({ title: tr("档位保存失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  const startRun = async (override?: { catalyst?: string; fromEventId?: string | null; agentIds?: string[] }) => {
    setRunning(true);
    setRunError(null);
    setStage({ label: tr("正在组织推演…") });
    const controller = new AbortController();
    runAbortRef.current = controller;
    const result = await runEmergence({
      novelId,
      catalyst: override?.catalyst ?? catalyst,
      chapterId: chapterId || null,
      mode,
      agentIds: override?.agentIds ?? (agentPick.length ? agentPick : undefined),
      fromEventId: override?.fromEventId ?? fromEventId,
      signal: controller.signal,
      onStage: (label, detail, detailValues) => {
        if (aliveRef.current) setStage({ label, detail, detailValues });
      },
    });
    if (!aliveRef.current) return;
    runAbortRef.current = null;
    setRunning(false);
    setStage(null);
    if (result.ok && result.run) {
      toast({
        title: tr("已产出 {count} 条候选推演", { count: result.run.candidates.length }),
        description: result.run.proposals?.length
          ? tr("{count} 个角色各自提议后聚合；采纳的会写入正典并回写角色。", { count: result.run.proposals.length })
          : tr("逐条裁决：采纳的会写入正典事件流并回写角色。"),
        tone: "success",
      });
      setCatalyst("");
      setFromEventId(null);
      // 本轮的章节绑定与上场角色是一次性的：不清掉的话下一轮会静默沿用，
      // 作者以为在推演全书，实际只针对上一章、上一批角色。
      setChapterId("");
      setAgentPick([]);
      void emergenceApi.refresh();
    } else if (result.aborted) {
      // 作者主动中止不是失败：清掉进度，不弹红色错误条。
      setRunError(null);
    } else {
      setRunError(result.error ?? tr("推演失败"));
    }
  };

  const decide = async (run: EmergenceRun, candidate: EmergenceCandidate, decision: "adopted" | "rejected") => {
    setDecidingId(candidate.id);
    try {
      if (decision === "adopted") {
        // 「采纳」是本面板最重的写操作：标 decision + 建正典事件 + 回写角色卡
        // 现在由服务端在一个事务里完成。此前前端串三个请求，第 2/3 步失败就留下
        // 「候选已采纳、事件却不存在」的半截数据，且无法重试。
        const latest = emergenceApi.data?.runs?.find((item) => item.id === run.id) ?? run;
        const result = await apiPost<{
          applied: { name: string }[];
          skipped: string[];
          digested?: number;
        }>(`/api/emergence/${run.id}/adopt`, {
          candidateId: candidate.id,
          expectedUpdatedAt: latest.updatedAt,
        });
        const applied = result.applied.length;
        const skipped = result.skipped.length;
        const digested = result.digested ?? 0;
        toast({
          title: tr("已纳入正典事件流"),
          description: applied
            ? tr("已回写 {count} 个角色的状态 / 目标 / 认知 / 记忆 / 关系债；代谢掉 {digested} 条旧记忆。", {
                count: applied,
                digested,
              })
            : skipped
              ? tr("回写清单里的角色在本作品里找不到，事件已登记但未改角色卡。")
              : undefined,
          tone: "success",
        });
        refreshAll();
      } else {
        // 弃用仍走整份 candidates 回写；用最新快照 + 乐观锁避免连点丢更新。
        const latest = emergenceApi.data?.runs?.find((item) => item.id === run.id) ?? run;
        const nextCandidates = latest.candidates.map((item) => (item.id === candidate.id ? { ...item, decision } : item));
        await apiPatch<EmergenceRun>(`/api/emergence/${run.id}`, { candidates: nextCandidates, expectedUpdatedAt: latest.updatedAt });
        toast({ title: tr("已弃用这条候选"), tone: "default" });
        void emergenceApi.refresh();
      }
    } catch (err) {
      // 失败后必须刷新：库里可能已被另一标签页改动（例如并发裁决），
      // 不刷新会让界面停在旧快照，下一次操作再撞 409。
      void refreshAll();
      toast({ title: tr(decision === "adopted" ? "采纳失败" : "裁决失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      if (aliveRef.current) setDecidingId(null);
    }
  };

  const toggleRun = async (run: EmergenceRun) => {
    try {
      await apiPatch<EmergenceRun>(`/api/emergence/${run.id}`, { status: run.status === "open" ? "closed" : "open" });
      void emergenceApi.refresh();
    } catch (err) {
      toast({ title: tr("操作失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  const removeRun = async (run: EmergenceRun) => {
    try {
      await apiDelete(`/api/emergence/${run.id}`);
      toast({ title: tr("本轮推演已删除"), tone: "default" });
      void emergenceApi.refresh();
    } catch (err) {
      toast({ title: tr("删除失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  const removeEvent = async (event: EmergenceEvent) => {
    try {
      await apiDelete(`/api/emergence/events/${event.id}`);
      toast({ title: tr("正典事件已删除"), tone: "default" });
      void emergenceApi.refresh();
    } catch (err) {
      toast({ title: tr("删除失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  const removeAxiom = async (axiom: WorldAxiom) => {
    try {
      await apiDelete(`/api/axioms/${axiom.id}`);
      toast({ title: tr("公理已删除"), tone: "default" });
      void axiomsApi.refresh();
    } catch (err) {
      toast({ title: tr("删除失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  const toggleAnchor = async (anchor: EmergenceAnchor, active: boolean) => {
    try {
      await apiPatch<EmergenceAnchor>(`/api/emergence/anchors/${anchor.id}`, { active });
      void anchorsApi.refresh();
    } catch (err) {
      toast({ title: tr("操作失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  const removeAnchor = async (anchor: EmergenceAnchor) => {
    try {
      await apiDelete(`/api/emergence/anchors/${anchor.id}`);
      toast({ title: tr("叙事锚点已删除"), tone: "default" });
      void anchorsApi.refresh();
    } catch (err) {
      toast({ title: tr("删除失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  const moveAxiom = async (axiom: WorldAxiom, direction: -1 | 1) => {
    // 排序是基于渲染期的 axioms 算的：连点两次上移会用同一份陈旧顺序覆盖。
    if (reordering) return;
    const index = axioms.findIndex((item) => item.id === axiom.id);
    const target = axioms[index + direction];
    if (index < 0 || !target) return;
    const next = [...axioms];
    next[index] = target;
    next[index + direction] = axiom;
    setReordering(true);
    try {
      await apiPut(`/api/axioms`, { novelId, ids: next.map((item) => item.id) });
      void axiomsApi.refresh();
    } catch (err) {
      toast({ title: tr("排序失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setReordering(false);
    }
  };

  const applyEffects = async (event: EmergenceEvent) => {
    try {
      const result = await apiPost<{ applied: { name: string }[]; skipped: string[]; digested?: number }>(
        `/api/emergence/events/${event.id}/apply`,
        {},
      );
      toast({
        title: result.applied.length ? tr("已回写角色") : tr("没有需要回写的角色"),
        description: result.applied.length
          ? tr("已更新：{names}；代谢掉 {digested} 条旧记忆。", {
              names: result.applied.map((item) => item.name).join("、"),
              digested: result.digested ?? 0,
            })
          : result.skipped.length
            ? tr("找不到这些角色：{names}", { names: result.skipped.join("、") })
            : undefined,
        tone: result.applied.length ? "success" : "default",
      });
      refreshAll();
    } catch (err) {
      toast({ title: tr("回写失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  const rerunFrom = (event: EmergenceEvent) => {
    setFromEventId(event.id);
    setChapterId(event.chapterId ?? "");
    setCatalyst(tr("从「{title}」之后继续推：世界会怎么走？", { title: event.title }));
    setView("runs");
  };

  const injectCognition = async (character: Character) => {
    const topic = injectDraft.topic.trim();
    const content = injectDraft.content.trim();
    if (!topic || !content || injectingBusy) return;
    // 同主题旧条目会被替换（含它已有的章号窗），这是破坏性操作，必须确认。
    // 用面板内 ConfirmDialog（Portal + Shadow DOM 友好），不用 window.confirm。
    const existing = character.cognition.find((item) => item.topic === topic);
    if (existing) {
      setPendingInject(character);
      return;
    }
    await performInject(character);
  };

  const performInject = async (character: Character) => {
    const topic = injectDraft.topic.trim();
    const content = injectDraft.content.trim();
    if (!topic || !content || injectingBusy) return;
    const fromChapter = parseChapterWindow(injectDraft.fromChapter);
    const untilChapter = parseChapterWindow(injectDraft.untilChapter);
    setInjectingBusy(true);
    try {
      const entry = {
        id: `cog-${Date.now().toString(36)}`,
        topic,
        content,
        certainty: injectDraft.certainty,
        note: tr("作者在推演面板手动注入"),
        // 章号窗：不写就等于「从第 1 章起一直知道」，会打破作者自己的信息不对称。
        fromChapter,
        untilChapter,
      };
      await apiPatch<Character>(`/api/characters/${character.id}`, {
        // 带乐观锁：角色卡编辑器可能在别处改了这条角色，不能静默盖掉。
        expectedUpdatedAt: character.updatedAt,
        cognition: [...character.cognition.filter((item) => item.topic !== topic), entry],
      });
      toast({ title: tr("已注入一条认知"), tone: "success" });
      setInjecting(null);
      setInjectDraft({ topic: "", content: "", certainty: "suspected", fromChapter: "", untilChapter: "" });
      lastInjectTargetRef.current = null;
      void charactersApi.refresh();
    } catch (err) {
      toast({ title: tr("注入失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setInjectingBusy(false);
    }
  };

  // 事件按章节排成时间线：同章内按登记时间升序；未绑定章节的排在最后。
  // 「只看张力节点」用筛选器的分数做过滤，仍按章节分组，避免作者在流水账里翻找。
  // 用未截断的够分集合：sifted.nodes 只留前 8 条用于展示，筛选视图不该把第 9 名之后的事件吞掉。
  const tensionIds = sifted.nodeIds;
  const timeline = React.useMemo(() => {
    const groups: { chapterId: string | null; title: string; items: EmergenceEvent[] }[] = [];
    const source = tensionOnly ? events.filter((event) => tensionIds.has(event.id)) : events;
    const sorted = source.slice().sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    for (const chapter of chapters) {
      const items = sorted.filter((event) => event.chapterId === chapter.id);
      if (items.length) groups.push({ chapterId: chapter.id, title: chapter.title, items });
    }
    const unbound = sorted.filter((event) => !event.chapterId || !chapters.some((chapter) => chapter.id === event.chapterId));
    if (unbound.length) groups.push({ chapterId: null, title: tr("未绑定章节"), items: unbound });
    return groups;
  }, [events, chapters, tr, tensionOnly, tensionIds]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-3 pt-2.5">
        <Segmented
          options={VIEWS.map((item) => ({ value: item.value, label: tr(item.label) }))}
          value={view}
          onChange={(value) => setView(value as EmergenceView)}
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {loadError || auxiliaryError ? (
          <div className="mb-3 space-y-2">
            {loadError ? (
              <InlineError message={tr("推演数据加载失败，请重试。")} onRetry={() => void refreshAll()} />
            ) : null}
            {auxiliaryError && !loadError ? (
              <InlineError message={tr("角色 / 章节资料加载失败，部分视图可能不完整。")} onRetry={() => void refreshAll()} />
            ) : null}
          </div>
        ) : null}
        {/* ---------------- 推演 ---------------- */}
        {view === "runs" ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-line bg-surface-2/40 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[12px] font-medium text-ink">{tr("干预档位")}</p>
                <Badge tone="default">{tr(EMERGENCE_MODE_LABEL[mode])}</Badge>
              </div>
              <div className="mt-1.5">
                <Segmented
                  options={MODES.map((item) => ({ value: item.value, label: tr(item.label) }))}
                  value={mode}
                  onChange={(value) => void changeMode(value as EmergenceMode)}
                />
                <p className="mt-1 text-[11px] leading-4 text-ink-3">
                  {tr(MODES.find((item) => item.value === mode)?.hint ?? "")}
                </p>
              </div>
              <div className="mt-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11.5px] text-ink-2">{tr("上场角色（可选）")}</p>
                  <span className="text-[11px] text-ink-3">
                    {agentPick.length ? tr("已选 {count} 人", { count: agentPick.length }) : tr("自动挑选")}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {characters.filter((character) => character.aiVisible).map((character) => {
                    const active = agentPick.includes(character.id);
                    return (
                      <button
                        key={character.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setAgentPick((prev) => (
                          prev.includes(character.id)
                            ? prev.filter((id) => id !== character.id)
                            : prev.length >= 4
                              ? prev
                              : [...prev, character.id]
                        ))}
                        className={cn(
                          "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                          active ? "border-gold-soft bg-gold-soft text-ink" : "border-line text-ink-3 hover:text-ink",
                        )}
                      >
                        {character.name}
                      </button>
                    );
                  })}
                  {agentPick.length ? (
                    <button
                      type="button"
                      onClick={() => setAgentPick([])}
                      className="rounded-full border border-dashed border-line px-2 py-0.5 text-[11px] text-ink-3 hover:text-ink"
                    >
                      {tr("自动")}
                    </button>
                  ) : null}
                </div>
                <p className="mt-1 text-[10.5px] leading-4 text-ink-3">
                  {tr("不选则按主角 / 反派 / 配角顺序自动上场；最多 4 人。")}
                </p>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Select
                  label={tr("绑定章节（可选）")}
                  options={[{ value: "", label: tr("全书级") }, ...chapters.map((chapter) => ({ value: chapter.id, label: chapter.title }))]}
                  value={chapterId}
                  onChange={(event) => setChapterId(event.target.value)}
                />
                <div className="flex items-end justify-end gap-2">
                  <Button
                    size="sm"
                    variant={compare ? "primary" : "secondary"}
                    onClick={() => setCompare((prev) => !prev)}
                  >
                    {compare ? tr("并排中") : tr("并排对比")}
                  </Button>
                </div>
              </div>
              {fromEventId ? (
                <p className="mt-1.5 flex items-center justify-between gap-2 rounded-md bg-gold/10 px-2 py-1 text-[11.5px] text-ink-2">
                  <span className="min-w-0 flex-1 truncate">{tr("从这个节点重推")}：{eventTitleOf(fromEventId) ?? fromEventId}</span>
                  <button type="button" className="text-ink-3 hover:text-ink" onClick={() => setFromEventId(null)}>
                    {tr("取消")}
                  </button>
                </p>
              ) : null}
              <Textarea
                label={tr("催化指令（可选）")}
                rows={2}
                value={catalyst}
                onChange={(event) => setCatalyst(event.target.value)}
                placeholder={tr("想往哪个方向引？如：让何九爷的账和父亲的日志撞上。留空则完全放开。")}
              />
              <div className="mt-2 flex items-center justify-between gap-2">
                <p className="text-[11px] leading-4 text-ink-3">{tr("AI 只产出候选；是否纳入正典由你逐条裁决。")}</p>
                {running ? (
                  <Button variant="secondary" size="sm" onClick={() => runAbortRef.current?.abort()}>
                    <Square className="size-3.5" />{tr("中止")}
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => void startRun()}>{tr("开始推演")}</Button>
                )}
              </div>
              {running && stage ? (
                <p
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  className="mt-2 rounded-md border border-dashed border-line px-2 py-1 text-[11.5px] leading-5 text-ink-2"
                >
                  {tr(stage.label, stage.detailValues)}
                  {stage.detail ? <span className="text-ink-3"> · {tr(stage.detail, stage.detailValues)}</span> : null}
                </p>
              ) : null}
              {runError ? <div className="mt-2"><InlineError message={tr(runError)} onRetry={() => void startRun()} /></div> : null}
            </div>
            {axiomsApi.data !== undefined && axioms.length === 0 && !running ? (
              <div className="rounded-lg border border-dashed border-line px-3 py-2 text-[12px] leading-5 text-ink-3">
                {tr("还没有世界公理。先在「公理」页签登记几条，推演才有约束基座；没有公理时推演请求会被拒绝。")}
              </div>
            ) : null}
            {!loaded ? (
              <div className="space-y-2">
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : runs.length === 0 ? (
              <EmptyState
                title={tr("还没有推演记录")}
                description={tr("写一句催化指令（或留空），让世界自己长出下一步。")}
              />
            ) : (
              runs.map((run) => (
                <RunCard
                  key={run.id}
                  run={run}
                  chapterTitle={chapterTitleOf(run.chapterId)}
                  compare={compare}
                  decidingId={decidingId}
                  onDecide={decide}
                  onCloseToggle={toggleRun}
                  onDelete={setDeletingRun}
                />
              ))
            )}
          </div>
        ) : null}

        {/* ---------------- 事件流 ---------------- */}
        {view === "events" ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11.5px] text-ink-3">
                {tensionOnly
                  ? tr("张力节点 {shown} / {count}", { shown: tensionIds.size, count: events.length })
                  : tr("{count} 条正典事件", { count: events.length })}
              </p>
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant={tensionOnly ? "primary" : "secondary"}
                  onClick={() => setTensionOnly((prev) => !prev)}
                >
                  {tensionOnly ? tr("看全部事件") : tr("只看张力节点")}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setEditingEvent("new")}>
                  <Plus className="size-3.5" />{tr("登记事件")}
                </Button>
              </div>
            </div>
            {!loaded ? (
              <Skeleton className="h-24 w-full" />
            ) : events.length === 0 ? (
              <EmptyState
                title={tr("正典事件流还是空的")}
                description={tr("采纳候选推演，或手动登记已发生的关键事件；它们会约束后续的推演与上下文。")}
              />
            ) : tensionOnly && timeline.length === 0 ? (
              <EmptyState
                title={tr("还没有够分量的张力节点")}
                description={tr("给事件补上世界变化、连锁后果或角色回写，分数够了才会出现在这里。")}
              />
            ) : (
              timeline.map((group) => (
                <div key={group.chapterId ?? "unbound"} className="space-y-2">
                  <p className="sticky top-0 z-10 -mx-3 bg-surface/95 px-3 py-1 text-[11px] font-medium text-ink-3 backdrop-blur">
                    {group.title}
                  </p>
                  {group.items.map((event) => (
                    <div key={event.id} className="rounded-lg border border-line bg-surface p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="min-w-0 flex-1 text-[13px] font-medium text-ink">{event.title}</p>
                        <div className="flex items-center gap-1">
                          <Badge tone={event.source === "adopted" ? "jade" : "default"}>
                            {tr(event.source === "adopted" ? "推演采纳" : "作者登记")}
                          </Badge>
                          <IconButton label={tr("编辑")} size="sm" onClick={() => setEditingEvent(event)}>
                            <Pencil className="size-3.5" />
                          </IconButton>
                          <IconButton label={tr("删除")} size="sm" onClick={() => setDeletingEvent(event)}>
                            <Trash2 className="size-3.5" />
                          </IconButton>
                        </div>
                      </div>
                      {event.parentEventId ? (
                        <p className="mt-1 text-[11.5px] text-ink-3">
                          {tr("起因")}：{eventTitleOf(event.parentEventId) ?? tr("（父事件已删除）")}
                        </p>
                      ) : null}
                      {event.actors.length ? (
                        <p className="mt-1 text-[11.5px] text-ink-3">{tr("涉及")}：{event.actors.join("、")}</p>
                      ) : null}
                      {event.place || event.storyTime ? (
                        <p className="mt-1 text-[11.5px] text-ink-3">
                          {event.place ? <>{tr("地点")}：{event.place}</> : null}
                          {event.place && event.storyTime ? " · " : null}
                          {event.storyTime ? <>{tr("故事时间")}：{event.storyTime}</> : null}
                        </p>
                      ) : null}
                      {event.description ? <p className="mt-1.5 text-[12.5px] leading-6 text-ink">{event.description}</p> : null}
                      {event.causality ? (
                        <p className="mt-1 text-[12px] leading-5 text-ink-3"><span className="text-ink-2">{tr("因果")}：</span>{event.causality}</p>
                      ) : null}
                      {event.worldDelta ? (
                        <p className="mt-1 text-[12px] leading-5 text-ink-3"><span className="text-ink-2">{tr("世界变化")}：</span>{event.worldDelta}</p>
                      ) : null}
                      {event.consequences.length ? (
                        <ul className="mt-1 space-y-0.5">
                          {event.consequences.map((line, index) => (
                            <li key={index} className="text-[12px] leading-5 text-ink-3"><span className="text-ink-2">{tr("后果")} · </span>{line}</li>
                          ))}
                        </ul>
                      ) : null}
                      {event.effects.length ? (
                        <div className="mt-1.5 rounded-md bg-surface-2/50 px-2 py-1.5">
                          <p className="text-[11.5px] text-ink-2">
                            {tr("回写")} · {event.effectsAppliedAt ? tr("已写入角色卡") : tr("待回写")}
                          </p>
                          <ul className="mt-0.5 space-y-0.5">
                            {event.effects.map((effect, index) => <EffectLine key={index} effect={effect} />)}
                          </ul>
                          {!event.effectsAppliedAt ? (
                            <div className="mt-1.5 flex justify-end">
                              <Button size="sm" variant="secondary" onClick={() => void applyEffects(event)}>
                                {tr("回写到角色")}
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] text-ink-3">{formatTime(event.createdAt)}</p>
                        <Button size="sm" variant="ghost" onClick={() => rerunFrom(event)}>
                          {tr("从此节点重推")}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              ))
            )}
          </div>
        ) : null}

        {/* ---------------- 节点（筛选器） ---------------- */}
        {view === "nodes" ? (
          <div className="space-y-2.5">
            {!loaded ? (
              <Skeleton className="h-24 w-full" />
            ) : (
              <>
                <div className="rounded-lg border border-line bg-surface-2/40 p-2.5 text-[11.5px] leading-5 text-ink-3">
                  {tr("规则版筛选：看因果显著性、认知是否被戳破、伏笔是否欠账、张力是否停滞。分数只用来排序，采不采纳仍由你判断。")}
                </div>
                {sifted.stalled ? (
                  <div className="rounded-lg border border-gold-soft bg-gold-soft px-2.5 py-2 text-[12px] leading-5 text-ink-2">
                    {tr("最近 3 条事件都没有改变任何角色，也没有留下后果——可能是在原地打转。试着加一条催化指令，或换一批角色上场。")}
                  </div>
                ) : null}
                {sifted.gaps.length ? (
                  <div className="rounded-lg border border-line bg-surface p-3">
                    <p className="text-[12.5px] font-medium text-ink">{tr("欠账的伏笔")}</p>
                    <ul className="mt-1 space-y-1">
                      {sifted.gaps.slice(0, 5).map((gap) => (
                        <li key={gap.foreshadow.id} className="text-[11.5px] leading-5 text-ink-3">
                          <span className="text-ink-2">{gap.foreshadow.title}</span>
                          <span>
                            {tr("：{priority}，已过 {gap} 章（阈值 {limit}）", {
                              priority: tr(FORESHADOW_PRIORITY_LABEL[gap.foreshadow.priority]),
                              gap: gap.gap,
                              limit: gap.limit,
                            })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {sifted.nodes.length === 0 ? (
                  <EmptyState
                    title={tr("还没有够分量的节点")}
                    description={tr("采纳几条事件、或给事件补上世界变化与角色回写后，这里会标出值得展开的节点。")}
                  />
                ) : (
                  sifted.nodes.map((node) => (
                    <div key={node.event.id} className="rounded-lg border border-line bg-surface p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="min-w-0 flex-1 text-[13px] font-medium text-ink">{node.event.title}</p>
                        <Badge tone="gold">{tr("分数 {score}", { score: node.score })}</Badge>
                      </div>
                      <ul className="mt-1 flex flex-wrap gap-1">
                        {node.signals.map((signal, index) => (
                          <li key={index} className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px] text-ink-2">
                            {tr(signal.evidence)}
                          </li>
                        ))}
                      </ul>
                      {node.directions.length ? (
                        <div className="mt-2">
                          <p className="text-[11.5px] text-ink-2">{tr("可展开方向")}</p>
                          <div className="mt-1 flex flex-wrap gap-1.5">
                            {node.directions.map((direction, index) => (
                              <Button
                                key={index}
                                size="sm"
                                variant="secondary"
                                title={direction}
                                onClick={() => {
                                  setCatalyst(direction);
                                  setFromEventId(node.event.id);
                                  setChapterId(node.event.chapterId ?? "");
                                  setView("runs");
                                }}
                              >
                                {direction.length > 18 ? `${direction.slice(0, 18)}…` : direction}
                              </Button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
              </>
            )}
          </div>
        ) : null}

        {/* ---------------- 角色 ---------------- */}
        {view === "cast" ? (
          <div className="space-y-2.5">
            {!charactersApi.data ? (
              <Skeleton className="h-24 w-full" />
            ) : characters.length === 0 ? (
              <EmptyState
                title={tr("还没有角色卡")}
                description={tr("先建角色，登记显性目标与隐性层（自我叙事 / 恐惧 / 执念 / 偏差），逐角色提议才有依据。")}
              />
            ) : (
              characters.map((character) => {
                const cognitionGroups = CERTAINTY_OPTIONS.map((option) => ({
                  certainty: option.value,
                  items: character.cognition.filter((item) => item.certainty === option.value),
                })).filter((group) => group.items.length);
                const lastProposal = runs
                  .slice()
                  .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
                  .flatMap((run) => run.proposals ?? [])
                  .find((proposal) => proposal.character === character.name);
                return (
                  <div key={character.id} className="rounded-lg border border-line bg-surface p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 flex-1 text-[13px] font-medium text-ink">{character.name}</p>
                      <div className="flex items-center gap-1">
                        <Badge tone={character.aiVisible ? "jade" : "default"}>
                          {character.aiVisible ? tr("智能体") : tr("对 AI 隐藏")}
                        </Badge>
                        {character.pinned ? <Badge tone="jade">{tr("关注")}</Badge> : null}
                      </div>
                    </div>
                    {character.currentState ? (
                      <p className="mt-1 text-[12px] leading-5 text-ink-2">{tr("处境")}：{character.currentState}</p>
                    ) : null}
                    {character.goals ? (
                      <p className="mt-1 text-[11.5px] leading-5 text-ink-3">{tr("当前目标")}：{character.goals}</p>
                    ) : null}
                    {(character.debts ?? []).length ? (
                      <p className="mt-1 text-[11.5px] leading-5 text-ink-3">
                        <span className="text-ink-2">{tr("关系债")}</span>
                        ：{(character.debts ?? [])
                          .slice()
                          .sort((a, b) => b.weight - a.weight)
                          .slice(0, 5)
                          .map((debt) => tr("对 {target} {kind} w{weight}（{status}）{content}", {
                            target: debt.target,
                            kind: tr(RELATIONSHIP_DEBT_KIND_LABEL[debt.kind]),
                            weight: debt.weight,
                            status: tr(RELATIONSHIP_DEBT_STATUS_LABEL[debt.status]),
                            content: debt.content,
                          }))
                          .join("；")}
                      </p>
                    ) : null}
                    {character.relations.length ? (
                      <p className="mt-1 text-[11.5px] leading-5 text-ink-3">
                        <span className="text-ink-2">{tr("关系")}</span>
                        ：{character.relations.map((relation) => {
                          const target = characters.find((item) => item.id === relation.targetId)?.name ?? relation.targetId;
                          return `${target}（${relation.relation}${relation.note ? `：${relation.note}` : ""}）`;
                        }).join("；")}
                      </p>
                    ) : null}
                    {character.selfNarrative || character.obsession || character.hiddenDesire || character.fear || character.bias ? (
                      <div className="mt-1.5 space-y-0.5">
                        {character.selfNarrative ? <p className="text-[11.5px] leading-5 text-ink-3">{tr("自我叙事")}：{character.selfNarrative}</p> : null}
                        {character.obsession ? <p className="text-[11.5px] leading-5 text-ink-3">{tr("核心执念")}：{character.obsession}</p> : null}
                        {character.hiddenDesire ? <p className="text-[11.5px] leading-5 text-ink-3">{tr("隐性欲望")}：{character.hiddenDesire}</p> : null}
                        {character.emotion && character.emotionWeight > 0 ? (
                          <p className="text-[11.5px] leading-5 text-ink-3">
                            {tr("临时情绪")}：{character.emotion} {tr("（还剩 {count} 格）", { count: character.emotionWeight })}
                          </p>
                        ) : null}
                        {character.fear ? <p className="text-[11.5px] leading-5 text-ink-3">{tr("恐惧")}：{character.fear}</p> : null}
                        {character.bias ? <p className="text-[11.5px] leading-5 text-ink-3">{tr("偏差")}：{character.bias}</p> : null}
                      </div>
                    ) : null}
                    <div className="mt-1.5 space-y-1">
                      {cognitionGroups.length ? cognitionGroups.map((group) => (
                        <p key={group.certainty} className="text-[11.5px] leading-5 text-ink-3">
                          <span className="text-ink-2">{tr(COGNITION_CERTAINTY_LABEL[group.certainty])}</span>
                          ：{group.items.map((item) => `${item.topic}——${item.content}`).join("；")}
                        </p>
                      )) : <p className="text-[11.5px] text-ink-3">{tr("还没有登记任何认知")}</p>}
                    </div>
                    {character.memories.length ? (
                      <p className="mt-1 text-[11.5px] leading-5 text-ink-3">
                        <span className="text-ink-2">{tr("记忆")}</span>
                        ：{character.memories.slice().sort((a, b) => b.weight - a.weight).slice(0, 5).map((memory) => `[${tr(MEMORY_KIND_LABEL[memory.kind])}${memory.status && memory.status !== "active" ? `·${tr(MEMORY_STATUS_LABEL[memory.status])}` : ""} w${memory.weight}] ${memory.content}`).join("；")}
                      </p>
                    ) : null}
                    {lastProposal ? (
                      <p className="mt-1.5 rounded-md bg-surface-2/50 px-2 py-1.5 text-[11.5px] leading-5 text-ink-3">
                        <span className="text-ink-2">{tr("上次提议")}</span>
                        ：{tr("想 {intent}；打算 {action}", {
                          intent: lastProposal.intent || tr("未说明"),
                          action: lastProposal.action || tr("未说明"),
                        })}
                      </p>
                    ) : null}
                    <div className="mt-2 flex flex-wrap justify-end gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={!character.aiVisible}
                        title={character.aiVisible ? undefined : tr("该角色对 AI 隐藏，不能上场")}
                        onClick={() => {
                          setAgentPick([character.id]);
                          setView("runs");
                        }}
                      >
                        {tr("只让他上场")}
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => {
                        const next = injecting === character.id ? null : character.id;
                        setInjecting(next);
                        // 只在切换到「另一个角色」时清空草稿；收起再展开同一角色时保留已输入内容。
                        if (next && next !== injecting && lastInjectTargetRef.current !== character.id) {
                          setInjectDraft({ topic: "", content: "", certainty: "suspected", fromChapter: "", untilChapter: "" });
                          lastInjectTargetRef.current = character.id;
                        }
                      }}>
                        {tr("注入一条认知")}
                      </Button>
                    </div>
                    {injecting === character.id ? (
                      <div className="mt-2 space-y-2 rounded-md border border-dashed border-line p-2.5">
                        <Input
                          label={tr("主题")}
                          value={injectDraft.topic}
                          onChange={(event) => setInjectDraft((prev) => ({ ...prev, topic: event.target.value }))}
                          placeholder={tr("如：税关的来意")}
                        />
                        <Input
                          label={tr("他以为的内容")}
                          value={injectDraft.content}
                          onChange={(event) => setInjectDraft((prev) => ({ ...prev, content: event.target.value }))}
                        />
                        <Select
                          label={tr("确信度")}
                          options={CERTAINTY_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
                          value={injectDraft.certainty}
                          onChange={(event) => setInjectDraft((prev) => ({ ...prev, certainty: event.target.value as CognitionCertainty }))}
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <Input
                            label={tr("自第几章")}
                            type="number"
                            min={1}
                            inputMode="numeric"
                            placeholder={tr("留空 = 一直有效")}
                            aria-label={tr("从第几章获知（留空 = 一直知道）")}
                            value={injectDraft.fromChapter}
                            onChange={(event) => setInjectDraft((prev) => ({ ...prev, fromChapter: event.target.value }))}
                          />
                          <Input
                            label={tr("至第几章")}
                            type="number"
                            min={1}
                            inputMode="numeric"
                            placeholder={tr("留空 = 一直有效")}
                            aria-label={tr("到第几章被推翻（留空 = 至今成立）")}
                            value={injectDraft.untilChapter}
                            onChange={(event) => setInjectDraft((prev) => ({ ...prev, untilChapter: event.target.value }))}
                          />
                        </div>
                        <p className="text-[10.5px] leading-4 text-ink-3">
                          {tr("不填章号 = 角色从第 1 章起就知道；填了才按章号窗生效，不会打破信息不对称。")}
                        </p>
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            loading={injectingBusy}
                            disabled={!injectDraft.topic.trim() || !injectDraft.content.trim() || injectingBusy}
                            onClick={() => void injectCognition(character)}
                          >
                            {tr("写入认知")}
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        ) : null}

        {/* ---------------- 公理 ---------------- */}
        {view === "axioms" ? (
          <div className="space-y-2.5">
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => setEditingAnchor("new")}>
                <Plus className="size-3.5" />{tr("登记锚点")}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setEditingAxiom("new")}>
                <Plus className="size-3.5" />{tr("登记公理")}
              </Button>
            </div>
            {!loaded ? (
              <Skeleton className="h-24 w-full" />
            ) : axioms.length === 0 ? (
              <EmptyState
                title={tr("还没有世界公理")}
                description={tr("硬公理是世界的物理定律，社会法则约束人群，世界引力是驱动故事的张力。先写 1-3 条核心公理，再开始推演。")}
              />
            ) : (
              axioms.map((axiom, index) => (
                <div key={axiom.id} className="rounded-lg border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                      <Badge tone={axiom.kind === "gravity" ? "gold" : axiom.kind === "social" ? "accent" : "default"}>
                        {tr(AXIOM_KIND_LABEL[axiom.kind])}
                      </Badge>
                      <Badge tone={axiom.precision === "edge" ? "gold" : "jade"}>
                        {tr(AXIOM_PRECISION_LABEL[axiom.precision])}
                      </Badge>
                      <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink" title={axiom.title}>{axiom.title}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <IconButton
                        label={tr("上移")}
                        size="sm"
                        disabled={index === 0}
                        onClick={() => moveAxiom(axiom, -1)}
                      >
                        <ChevronUp className="size-3.5" />
                      </IconButton>
                      <IconButton
                        label={tr("下移")}
                        size="sm"
                        disabled={index === axioms.length - 1}
                        onClick={() => moveAxiom(axiom, 1)}
                      >
                        <ChevronDown className="size-3.5" />
                      </IconButton>
                      <IconButton label={tr("编辑")} size="sm" onClick={() => setEditingAxiom(axiom)}>
                        <Pencil className="size-3.5" />
                      </IconButton>
                      <IconButton label={tr("删除")} size="sm" onClick={() => setDeletingAxiom(axiom)}>
                        <Trash2 className="size-3.5" />
                      </IconButton>
                    </div>
                  </div>
                  {axiom.content ? <p className="mt-1.5 text-[12.5px] leading-6 text-ink-2">{axiom.content}</p> : null}
                </div>
              ))
            )}

            {loaded ? (
              <>
                <div className="mt-3 flex items-start justify-between gap-2 border-t border-line pt-3">
              <div className="min-w-0">
                <p className="text-[12.5px] font-medium text-ink">{tr("叙事重力锚点")}</p>
                <p className="mt-0.5 text-[11px] leading-4 text-ink-3">
                  {tr("作者对走向的软约束，不是硬结局：角色可以绕路、付代价，但不能无声跳过。只进入聚合裁决与写作上下文，不进入单个角色的底牌。")}
                </p>
              </div>
              <Badge tone="gold">{tr("{count} 条生效", { count: anchors.filter((anchor) => anchor.active).length })}</Badge>
            </div>
            {anchors.length === 0 ? (
              <div className="rounded-lg border border-dashed border-line px-3 py-2 text-[11.5px] leading-5 text-ink-3">
                {tr("还没有叙事锚点。想让某个转折「必须发生在某件事之后」，就登记一条，例如「原谅必须发生在知道真相之后」。")}
              </div>
            ) : (
              anchors.map((anchor) => (
                <div key={anchor.id} className="rounded-lg border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <Badge tone={anchor.active ? "jade" : "default"}>{anchor.active ? tr("生效") : tr("停用")}</Badge>
                      <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink" title={anchor.title}>{anchor.title}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button size="sm" variant="ghost" onClick={() => void toggleAnchor(anchor, !anchor.active)}>
                        {anchor.active ? tr("停用") : tr("启用")}
                      </Button>
                      <IconButton label={tr("编辑")} size="sm" onClick={() => setEditingAnchor(anchor)}>
                        <Pencil className="size-3.5" />
                      </IconButton>
                      <IconButton label={tr("删除")} size="sm" onClick={() => setDeletingAnchor(anchor)}>
                        <Trash2 className="size-3.5" />
                      </IconButton>
                    </div>
                  </div>
                  {anchor.constraint ? <p className="mt-1.5 text-[12.5px] leading-6 text-ink-2">{anchor.constraint}</p> : null}
                </div>
              ))
            )}
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 编辑器与确认框 */}
      <ConfirmDialog
        open={pendingInject !== null}
        title={tr("覆盖同主题认知？")}
        description={tr("同主题已有一条认知，覆盖会丢掉它原有的章号窗与内容。确定继续？")}
        confirmText="确认"
        onClose={() => setPendingInject(null)}
        onConfirm={() => {
          const target = pendingInject;
          setPendingInject(null);
          if (target) void performInject(target);
        }}
      />
      {editingEvent ? (
        <EventDialog
          novelId={novelId}
          target={editingEvent}
          chapters={chapters}
          events={events}
          onClose={() => setEditingEvent(null)}
          onSaved={refreshAll}
        />
      ) : null}
      {editingAxiom ? (
        <AxiomDialog novelId={novelId} target={editingAxiom} onClose={() => setEditingAxiom(null)} onSaved={refreshAll} />
      ) : null}
      {editingAnchor ? (
        <AnchorDialog novelId={novelId} target={editingAnchor} onClose={() => setEditingAnchor(null)} onSaved={refreshAll} />
      ) : null}
      <ConfirmDialog
        open={deletingRun !== null}
        title={tr("删除本轮推演？")}
        description={deletingRun
          ? tr("本轮的候选列表会被删除；已采纳进正典的事件不受影响。此操作不可撤销。")
          : ""}
        danger
        loading={deleting}
        onClose={() => { if (!deleting) setDeletingRun(null); }}
        onConfirm={async () => {
          if (deleting || !deletingRun) return;
          setDeleting(true);
          try { await removeRun(deletingRun); setDeletingRun(null); } finally { setDeleting(false); }
        }}
      />
      <ConfirmDialog
        open={deletingEvent !== null}
        title={tr("删除正典事件？")}
        description={deletingEvent
          ? tr("「{title}」会从事件流中移除，后续推演与上下文不再把它当作已成立事实。已回写的角色卡不会自动回滚。此操作不可撤销。", { title: deletingEvent.title })
          : ""}
        danger
        loading={deleting}
        onClose={() => { if (!deleting) setDeletingEvent(null); }}
        onConfirm={async () => {
          if (deleting || !deletingEvent) return;
          setDeleting(true);
          try { await removeEvent(deletingEvent); setDeletingEvent(null); } finally { setDeleting(false); }
        }}
      />
      <ConfirmDialog
        open={deletingAxiom !== null}
        title={tr("删除世界公理？")}
        description={deletingAxiom
          ? tr("「{title}」会从约束基座中移除，之后的推演不再受它约束。此操作不可撤销。", { title: deletingAxiom.title })
          : ""}
        danger
        loading={deleting}
        onClose={() => { if (!deleting) setDeletingAxiom(null); }}
        onConfirm={async () => {
          if (deleting || !deletingAxiom) return;
          setDeleting(true);
          try { await removeAxiom(deletingAxiom); setDeletingAxiom(null); } finally { setDeleting(false); }
        }}
      />
      <ConfirmDialog
        open={deletingAnchor !== null}
        title={tr("删除叙事锚点？")}
        description={deletingAnchor
          ? tr("「{title}」会从推演与写作上下文中移除。此操作不可撤销。", { title: deletingAnchor.title })
          : ""}
        danger
        loading={deleting}
        onClose={() => { if (!deleting) setDeletingAnchor(null); }}
        onConfirm={async () => {
          if (deleting || !deletingAnchor) return;
          setDeleting(true);
          try { await removeAnchor(deletingAnchor); setDeletingAnchor(null); } finally { setDeleting(false); }
        }}
      />
    </div>
  );
}
