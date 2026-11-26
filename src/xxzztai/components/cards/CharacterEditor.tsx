"use client";

/**
 * 角色编辑 Sheet
 * 编辑：GET/PATCH /api/characters/[id]；新建：POST /api/characters；删除：DELETE /api/characters/[id]
 * AI 助手：引用当前资料进入写作台 Agent，弹窗不直接生成或保存。
 */
import * as React from "react";
import { Plus, Sparkles, Trash2 } from "lucide-react";
import {
  Button,
  ConfirmDialog,
  IconButton,
  Input,
  Select,
  Sheet,
  Switch,
  useToast,
} from "@/components/ui/kit";
import { CardEditorDocument, CardEditorHero, CardEditorSection as EditorSection } from "./CardEditorDocument";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { referenceCardInAssistant } from "@/lib/editor/hand-off";
import { ModelKeyHint } from "@/components/ai/ModelKeyHint";
import { AiTextField, TagsInput, stripChapterNumber, unwrapEntity, useErrorToast } from "@/components/outline/form-kit";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import type { Character, CharacterRelation, CognitionCertainty, CognitionEntry, MemoryEntry, MemoryKind, MemoryStatus, RelationshipDebt, RelationshipDebtKind, RelationshipDebtStatus } from "@/lib/types";
import { CHARACTER_ROLE_LABEL, COGNITION_CERTAINTY_LABEL, MEMORY_KIND_LABEL, MEMORY_STATUS_LABEL, RELATIONSHIP_DEBT_KIND_LABEL, RELATIONSHIP_DEBT_STATUS_LABEL } from "@/lib/types";
import { RelationsEditor } from "./RelationsEditor";
import { useT } from "@/lib/i18n";

interface CharacterDraft {
  name: string;
  aliases: string[];
  role: Character["role"];
  gender: string;
  age: string;
  identity: string;
  appearance: string;
  personality: string;
  goals: string;
  secrets: string;
  arc: string;
  speechStyle: string;
  currentState: string;
  selfNarrative: string;
  fear: string;
  obsession: string;
  bias: string;
  hiddenDesire: string;
  emotion: string;
  emotionWeight: number;
  cognition: CognitionEntry[];
  memories: MemoryEntry[];
  debts: RelationshipDebt[];
  relations: CharacterRelation[];
  aiVisible: boolean;
  revealAtChapter: number | null;
  tags: string[];
  pinned: boolean;
}

function emptyDraft(): CharacterDraft {
  return {
    name: "",
    aliases: [],
    role: "supporting",
    gender: "",
    age: "",
    identity: "",
    appearance: "",
    personality: "",
    goals: "",
    secrets: "",
    arc: "",
    speechStyle: "",
    currentState: "",
    selfNarrative: "",
    fear: "",
    obsession: "",
    bias: "",
    hiddenDesire: "",
    emotion: "",
    emotionWeight: 0,
    cognition: [],
    memories: [],
    debts: [],
    relations: [],
    aiVisible: true,
    revealAtChapter: null,
    tags: [],
    pinned: false,
  };
}

function toDraft(character: Character): CharacterDraft {
  return {
    name: character.name,
    aliases: [...character.aliases],
    role: character.role,
    gender: character.gender,
    age: character.age,
    identity: character.identity,
    appearance: character.appearance,
    personality: character.personality,
    goals: character.goals,
    secrets: character.secrets,
    arc: character.arc,
    speechStyle: character.speechStyle,
    currentState: character.currentState,
    selfNarrative: character.selfNarrative,
    fear: character.fear,
    obsession: character.obsession,
    bias: character.bias,
    hiddenDesire: character.hiddenDesire,
    emotion: character.emotion ?? "",
    emotionWeight: character.emotionWeight ?? 0,
    cognition: character.cognition.map((entry) => ({ ...entry })),
    memories: character.memories.map((entry) => ({ ...entry })),
    debts: (character.debts ?? []).map((entry) => ({ ...entry })),
    relations: character.relations.map((relation) => ({ ...relation })),
    aiVisible: character.aiVisible,
    revealAtChapter: character.revealAtChapter,
    tags: [...character.tags],
    pinned: character.pinned,
  };
}

const CERTAINTY_OPTIONS = Object.entries(COGNITION_CERTAINTY_LABEL).map(([value, label]) => ({ value, label }));
const MEMORY_KIND_OPTIONS = Object.entries(MEMORY_KIND_LABEL).map(([value, label]) => ({ value, label }));
const MEMORY_WEIGHT_OPTIONS = [5, 4, 3, 2, 1].map((value) => ({ value: String(value), label: String(value) }));
const MEMORY_STATUS_OPTIONS = Object.entries(MEMORY_STATUS_LABEL).map(([value, label]) => ({ value, label }));

/** 认知条目编辑：「谁知道什么」。assumed 的条目就是误会之源。 */
function CognitionEditor({ entries, onChange }: { entries: CognitionEntry[]; onChange: (entries: CognitionEntry[]) => void }) {
  const tr = useT();
  const certaintyTone: Record<CognitionCertainty, string> = {
    known: "border-jade/40 text-jade",
    suspected: "border-gold/40 text-gold",
    assumed: "border-danger/40 text-danger",
  };
  return (
    <div className="space-y-2">
      {entries.map((entry, index) => (
        <div key={entry.id || index} className="rounded-lg border border-line p-2.5">
          <div className="flex items-center gap-2">
            <span className={cnCertainty(certaintyTone[entry.certainty])}>{tr(COGNITION_CERTAINTY_LABEL[entry.certainty])}</span>
            <input
              className="min-w-0 flex-1 border-0 bg-transparent text-[13px] font-medium text-ink outline-none placeholder:text-ink-4"
              value={entry.topic}
              placeholder={tr("这条认知关于什么")}
              onChange={(event) => {
                const next = [...entries];
                next[index] = { ...entry, topic: event.target.value };
                onChange(next);
              }}
            />
            <IconButton
              label={tr("删除这条认知")}
              size="sm"
              onClick={() => onChange(entries.filter((_, i) => i !== index))}
            >
              <Trash2 className="size-3.5" />
            </IconButton>
          </div>
          <input
            className="mt-1.5 w-full border-0 bg-transparent text-[12.5px] leading-5 text-ink-2 outline-none placeholder:text-ink-4"
            value={entry.content}
            placeholder={tr("他以为的内容——误信的条目未必是事实")}
            onChange={(event) => {
              const next = [...entries];
              next[index] = { ...entry, content: event.target.value };
              onChange(next);
            }}
          />
          <div className="mt-1.5 flex items-end gap-2">
            <div className="w-40">
              <Select
                label={null}
                value={entry.certainty}
                onChange={(event) => {
                  const next = [...entries];
                  next[index] = { ...entry, certainty: event.target.value as CognitionCertainty };
                  onChange(next);
                }}
                options={CERTAINTY_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
              />
            </div>
            <div className="min-w-0 flex-1">
              <Input
                label={null}
                value={entry.note}
                placeholder={tr("备注：从哪来、什么时候会被戳破")}
                onChange={(event) => {
                  const next = [...entries];
                  next[index] = { ...entry, note: event.target.value };
                  onChange(next);
                }}
              />
            </div>
          </div>
        </div>
      ))}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onChange([...entries, { id: `cog-${Date.now()}`, topic: "", content: "", certainty: "known", note: "" }])}
      >
        <Plus className="size-3.5" />{tr("添加认知")}
      </Button>
    </div>
  );
}

/** 记忆条目编辑：事实 / 情感 / 关系三层；代谢 = 降权而不是删除。 */
function MemoryEditor({ entries, onChange }: { entries: MemoryEntry[]; onChange: (entries: MemoryEntry[]) => void }) {
  const tr = useT();
  const ordered = [...entries].sort((left, right) => right.weight - left.weight);
  const update = (id: string, patch: Partial<MemoryEntry>) => {
    onChange(entries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
  };
  return (
    <div className="space-y-2">
      {ordered.map((entry) => (
        <div key={entry.id} className="flex items-start gap-2 rounded-lg border border-line p-2.5">
          <div className="w-28 shrink-0 space-y-1.5">
            <Select
              label={null}
              value={entry.kind}
              onChange={(event) => update(entry.id, { kind: event.target.value as MemoryKind })}
              options={MEMORY_KIND_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
            />
            <Select
              label={null}
              value={String(entry.weight)}
              onChange={(event) => update(entry.id, { weight: Number(event.target.value) })}
              options={MEMORY_WEIGHT_OPTIONS}
            />
            <Select
              label={null}
              value={entry.status ?? "active"}
              onChange={(event) => update(entry.id, { status: event.target.value as MemoryStatus })}
              options={MEMORY_STATUS_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
            />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <textarea
              className="w-full resize-y rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12.5px] leading-5 text-ink outline-none placeholder:text-ink-4 focus:border-accent/60"
              rows={2}
              value={entry.content}
              placeholder={tr("这段记忆的内容；降权（调低权重）= 让它淡出而不是删除")}
              onChange={(event) => update(entry.id, { content: event.target.value })}
            />
            <input
              className="w-full rounded-md border border-line bg-surface px-2.5 py-1 text-[11.5px] text-ink outline-none placeholder:text-ink-4 focus:border-accent/60"
              value={entry.note ?? ""}
              placeholder={tr("备注：被谁、因为什么重解释或悬置")}
              onChange={(event) => update(entry.id, { note: event.target.value })}
            />
          </div>
          <IconButton label={tr("删除这条记忆")} size="sm" onClick={() => onChange(entries.filter((item) => item.id !== entry.id))}>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
      ))}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onChange([...entries, { id: `mem-${Date.now()}`, content: "", kind: "fact", weight: 3, status: "active", note: "" }])}
      >
        <Plus className="size-3.5" />{tr("添加记忆")}
      </Button>
    </div>
  );
}

function cnCertainty(className: string): string {
  return `shrink-0 rounded border px-1.5 py-0.5 text-[11px] ${className}`;
}

const DEBT_KIND_OPTIONS = Object.entries(RELATIONSHIP_DEBT_KIND_LABEL).map(([value, label]) => ({ value, label }));
const DEBT_STATUS_OPTIONS = Object.entries(RELATIONSHIP_DEBT_STATUS_LABEL).map(([value, label]) => ({ value, label }));

/** 关系债编辑：承诺 / 亏欠 / 秘密 / 羞辱 / 恩情 / 信任 / 怨恨——推演时这些债会滚利息。 */
function DebtEditor({ entries, onChange }: { entries: RelationshipDebt[]; onChange: (entries: RelationshipDebt[]) => void }) {
  const tr = useT();
  const update = (id: string, patch: Partial<RelationshipDebt>) => {
    onChange(entries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
  };
  return (
    <div className="space-y-2">
      {entries.map((entry) => (
        <div key={entry.id} className="space-y-1.5 rounded-lg border border-line p-2.5">
          <div className="flex items-center gap-1.5">
            <input
              className="min-w-0 flex-1 rounded-md border border-line bg-surface px-2 py-1 text-[12px] text-ink outline-none placeholder:text-ink-4 focus:border-accent/60"
              value={entry.target}
              placeholder={tr("对方角色名")}
              onChange={(event) => update(entry.id, { target: event.target.value })}
            />
            <div className="w-24 shrink-0">
              <Select
                label={null}
                value={entry.kind}
                onChange={(event) => update(entry.id, { kind: event.target.value as RelationshipDebtKind })}
                options={DEBT_KIND_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
              />
            </div>
            <div className="w-14 shrink-0">
              <Select
                label={null}
                value={String(entry.weight)}
                onChange={(event) => update(entry.id, { weight: Number(event.target.value) })}
                options={MEMORY_WEIGHT_OPTIONS}
              />
            </div>
            <div className="w-20 shrink-0">
              <Select
                label={null}
                value={entry.status}
                onChange={(event) => update(entry.id, { status: event.target.value as RelationshipDebtStatus })}
                options={DEBT_STATUS_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
              />
            </div>
            <IconButton label={tr("删除这笔关系债")} size="sm" onClick={() => onChange(entries.filter((item) => item.id !== entry.id))}>
              <Trash2 className="size-3.5" />
            </IconButton>
          </div>
          <textarea
            className="w-full resize-y rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12.5px] leading-5 text-ink outline-none placeholder:text-ink-4 focus:border-accent/60"
            rows={2}
            value={entry.content}
            placeholder={tr("欠了什么 / 承诺了什么 / 瞒着什么；越重越会推着角色行动")}
            onChange={(event) => update(entry.id, { content: event.target.value })}
          />
        </div>
      ))}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => onChange([...entries, { id: `debt-${Date.now()}`, target: "", kind: "promise", content: "", weight: 3, status: "open" }])}
      >
        <Plus className="size-3.5" />{tr("添加关系债")}
      </Button>
    </div>
  );
}

export function CharacterEditor({
  open,
  novelId,
  character,
  characters,
  chapters,
  onClose,
  onSaved,
  onDeleted,
  presentation = "sheet",
}: {
  open: boolean;
  novelId: string;
  character: Character | null;
  characters: Character[];
  chapters: { id: string; orderIndex: number; title: string }[];
  onClose: () => void;
  onSaved: (saved: Character) => void;
  onDeleted: () => void;
  /** 写作台里用可拖动的窗口，不盖成整页。 */
  presentation?: "sheet" | "float";
}) {
  const tr = useT();
  const { toast } = useToast();
  const editing = Boolean(character);
  const detailApi = useApi<Character>(open && character ? `/api/characters/${character.id}` : null);
  const [draft, setDraft] = React.useState<CharacterDraft>(() => (character ? toDraft(character) : emptyDraft()));
  const [saving, setSaving] = React.useState(false);
  const dirtyRef=React.useRef(false);
  const baseStampRef=React.useRef(character?.updatedAt);
  const [deleting, setDeleting] = React.useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);
  const [savedId, setSavedId] = React.useState<string | null>(character?.id ?? null);
  const [minimized, setMinimized] = React.useState(false);
  const nextFloatKey = open ? (character?.id ?? "new") : "closed";
  const [floatKey, setFloatKey] = React.useState(nextFloatKey);
  if (floatKey !== nextFloatKey) {
    setFloatKey(nextFloatKey);
    dirtyRef.current=false;
    if (open) setMinimized(false);
  }
  const initKey = `${open ? 1 : 0}:${character?.id ?? "new"}:${detailApi.data?.updatedAt ?? ""}`;
  const lastInitKey = React.useRef("");

  useErrorToast(detailApi.error, "角色详情加载失败");

  const source = character ? detailApi.data && detailApi.data.id === character.id ? detailApi.data : character : null;

  React.useEffect(() => {
    if (lastInitKey.current === initKey) return;
    lastInitKey.current = initKey;
    if (!open || dirtyRef.current) return;
    baseStampRef.current=source?.updatedAt;
    setSavedId(source?.id ?? null);
    setDraft(source ? toDraft(source) : emptyDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initKey, open]);

  const update = <K extends keyof CharacterDraft>(key: K, value: CharacterDraft[K]) => {
    dirtyRef.current=true;
    setDraft((prev)=>({...prev,[key]:value}));
  };

  const save = async () => {
    const name = draft.name.trim();
    if (!name) {
      toast({ title: tr("请先填写角色名"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      const payload = { ...draft, name };
      const saved = savedId
        ? await apiPatch<Character>(`/api/characters/${savedId}`, {...payload,expectedUpdatedAt:baseStampRef.current})
        : await apiPost<Character>(`/api/characters`, { novelId, ...payload });
      const entity = unwrapEntity(saved);
      setSavedId(entity.id);
      onSaved(entity);
      notifyDataChanged("characters");
      toast({ title: editing ? tr("角色已保存") : tr("已新建角色"), description: name, tone: "success" });
      onClose();
    } catch (err) {
      toast({ title: tr("保存角色失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!character) return;
    setDeleting(true);
    try {
      await apiDelete(`/api/characters/${character.id}`);
      setConfirmDeleteOpen(false);
      onDeleted();
      notifyDataChanged("characters");
      toast({ title: tr("角色已删除"), description: character.name, tone: "success" });
      onClose();
    } catch (err) {
      toast({ title: tr("删除角色失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setDeleting(false);
    }
  };

  const openAssistant = () => {
    referenceCardInAssistant("character",savedId,draft.name.trim()||tr("新角色"),{...draft});
    if(presentation==="float")setMinimized(true);
  };

  const chapterOptions = [
    { value: "", label: tr("不标注（AI 始终可见）") },
    ...chapters.map((chapter) => ({
      value: String(chapter.orderIndex + 1),
      label: tr("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: stripChapterNumber(chapter.title, tr) }),
    })),
  ];

  const subtitle = [tr(CHARACTER_ROLE_LABEL[draft.role]), draft.identity].filter(Boolean).join(" · ");

  const footer = (
    <div className="card-editor-actions flex items-center gap-2 [&_a:focus-visible]:outline-none [&_a:focus-visible]:ring-2 [&_a:focus-visible]:ring-accent/60 [&_button:focus-visible]:outline-none [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-accent/60">
      {editing ? (
        <Button variant="ghost" className="text-ink-4 hover:text-danger" size="sm" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirmDeleteOpen(true)}>
          {tr("删除")}
        </Button>
      ) : null}
      <div className="ml-auto flex items-center gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {tr("取消")}
        </Button>
        <Button variant="primary" className="min-w-20 bg-accent text-accent-ink hover:bg-accent-hover" size="sm" loading={saving} onClick={save}>
          {savedId ? tr("保存") : tr("创建角色")}
        </Button>
      </div>
    </div>
  );

  const body = (
    <>
      <CardEditorDocument key={`${open}:${savedId??"new"}`}>
        <CardEditorHero kind="角色" value={draft.name} onChange={value=>update("name",value)} subtitle={subtitle || tr("人物的身份与故事，由你定义。")} actions={<Button variant="ghost" size="sm" className="font-semibold text-[#315b80] hover:bg-[#315b80]/[0.07] hover:text-[#20496e] dark:text-[#9dc4e7] dark:hover:bg-[#9dc4e7]/10 dark:hover:text-[#c1dbee]" icon={<Sparkles className="size-3.5"/>} onClick={openAssistant}>{tr("AI 助手")}</Button>}/>
        <ModelKeyHint />

        <EditorSection title="基本信息" hint={tr("先定称呼与身份，AI 写作时会按这个口径称呼角色。")}>
          <div className="grid grid-cols-3 gap-4">
            <Select label={tr("定位")} value={draft.role} onChange={event=>update("role",event.target.value as Character["role"])} options={Object.entries(CHARACTER_ROLE_LABEL).map(([value,label])=>({value,label:tr(label)}))}/>
            <Input label={tr("性别")} value={draft.gender} placeholder={tr("未填写")} onChange={event=>update("gender",event.target.value)}/>
            <Input label={tr("年龄")} value={draft.age} placeholder={tr("未填写")} onChange={event=>update("age",event.target.value)}/>
          </div>
          <Input label={tr("身份")} value={draft.identity} placeholder={tr("身份、职业、所属势力")} onChange={event=>update("identity",event.target.value)}/>
          <TagsInput label="别名" value={draft.aliases} onChange={aliases=>update("aliases",aliases)} placeholder="称号、化名或外号"/>
        </EditorSection>

        <EditorSection title="外在" hint={tr("外貌与说话风格，是 AI 写对白与动作的第一依据。")}>
          <AiTextField
            ai={false}
            label="外貌"
            field="角色外貌"
            feature="character-card"
            novelId={novelId}
            value={draft.appearance}
            onChange={(value) => update("appearance", value)}
            rows={2}
            placeholder="体貌、衣着、标志性细节"
          />
          <AiTextField
            ai={false}
            label="说话风格"
            field="角色说话风格"
            feature="character-card"
            novelId={novelId}
            value={draft.speechStyle}
            onChange={(value) => update("speechStyle", value)}
            rows={2}
            placeholder="句长、口癖、称呼习惯，最好举例"
          />
        </EditorSection>

        <EditorSection title="内在" hint={tr("动机、秘密与成长弧决定这个人在压力下会怎么选。")}>
          <AiTextField
            ai={false}
            label="性格与行事逻辑"
            field="角色性格与行事逻辑"
            feature="character-card"
            novelId={novelId}
            value={draft.personality}
            onChange={(value) => update("personality", value)}
            rows={3}
            placeholder="他遇到压力时的第一反应是什么"
          />
          <AiTextField
            ai={false}
            label="当前目标"
            field="角色目标"
            feature="character-card"
            novelId={novelId}
            value={draft.goals}
            onChange={(value) => update("goals", value)}
            rows={2}
            placeholder="现在想要什么，愿意付出什么代价；会随事件调整"
          />
          <AiTextField
            ai={false}
            label="秘密"
            field="角色秘密"
            feature="character-card"
            novelId={novelId}
            value={draft.secrets}
            onChange={(value) => update("secrets", value)}
            rows={2}
            placeholder="读者暂时不知道、但会影响行为的事"
          />
          <AiTextField
            ai={false}
            label="成长弧"
            field="角色成长弧"
            feature="character-card"
            novelId={novelId}
            value={draft.arc}
            onChange={(value) => update("arc", value)}
            rows={2}
            placeholder="从…变成…，转折点是什么"
          />
        </EditorSection>

        <EditorSection
          title="认知与记忆"
          hint={tr("认知是「他以什么为真」：确知、存疑、误信三档，误信是误会之源；记忆按层分档、按权重代谢。这里也是作者手动注入认知的入口。")}
        >
          <AiTextField
            ai={false}
            label="自我叙事"
            field="角色自我叙事"
            feature="character-card"
            novelId={novelId}
            value={draft.selfNarrative}
            onChange={(value) => update("selfNarrative", value)}
            rows={2}
            placeholder="「我认为自己是个什么样的人」——他会为此辩护"
          />
          <AiTextField
            ai={false}
            label="恐惧"
            field="角色恐惧"
            feature="character-card"
            novelId={novelId}
            value={draft.fear}
            onChange={(value) => update("fear", value)}
            rows={2}
            placeholder="最怕失去什么、最怕被人知道什么"
          />
          <AiTextField
            ai={false}
            label="核心执念"
            field="角色执念"
            feature="character-card"
            novelId={novelId}
            value={draft.obsession}
            onChange={(value) => update("obsession", value)}
            rows={2}
            placeholder="不能轻易变的东西；推演时会作为硬约束，违背必须付代价"
          />
          <AiTextField
            ai={false}
            label="隐性欲望"
            field="角色隐性欲望"
            feature="character-card"
            novelId={novelId}
            value={draft.hiddenDesire}
            onChange={(value) => update("hiddenDesire", value)}
            rows={2}
            placeholder="他自己未必承认、但会推着他走的东西（想被谁认可、想赢过谁）"
          />
          <AiTextField
            ai={false}
            label="临时情绪"
            field="角色临时情绪"
            feature="character-card"
            novelId={novelId}
            value={draft.emotion}
            onChange={(value) => update("emotion", value)}
            rows={2}
            placeholder="这一章被推到什么情绪；它是最短的一层，会随事件逐次衰减"
          />
          <div className="flex items-end gap-2">
            <div className="w-36">
              <Select
                label={tr("情绪强度")}
                value={String(draft.emotionWeight)}
                onChange={(event) => {
                  const weight = Number(event.target.value);
                  update("emotionWeight", weight);
                  if (weight === 0) update("emotion", "");
                }}
                options={[
                  { value: "0", label: tr("无") },
                  ...[1, 2, 3, 4, 5].map((value) => ({ value: String(value), label: tr("{count} 格", { count: value }) })),
                ]}
              />
            </div>
            <p className="pb-1.5 text-[11px] leading-4 text-ink-3">{tr("每发生一个正典事件降 1 格；归零自动清空。")}</p>
          </div>
          <AiTextField
            ai={false}
            label="认知偏差"
            field="角色认知偏差"
            feature="character-card"
            novelId={novelId}
            value={draft.bias}
            onChange={(value) => update("bias", value)}
            rows={2}
            placeholder="他习惯性看错什么、把什么往坏处想"
          />
          <CognitionEditor entries={draft.cognition} onChange={(entries) => update("cognition", entries)} />
          <MemoryEditor entries={draft.memories} onChange={(entries) => update("memories", entries)} />
        </EditorSection>

        <EditorSection title="当前状态" hint={tr("最近一章结束时的处境；故事档案会自动更新这里。")}>
          <AiTextField
            ai={false}
            label="当前状态"
            field="角色当前状态"
            feature="character-card"
            novelId={novelId}
            value={draft.currentState}
            onChange={(value) => update("currentState", value)}
            rows={2}
            placeholder="位置 / 伤势 / 心态 / 手上的东西"
          />
        </EditorSection>

        <EditorSection title="关系与关系债" hint={tr("关系影响称呼、态度与站队；关系债是承诺、亏欠、秘密、恩情与怨恨——推演时它们会滚利息，要么被兑现，要么被加码。")}>
          <RelationsEditor
            relations={draft.relations}
            characters={characters}
            selfId={character?.id}
            title={null}
            onChange={(relations) => update("relations", relations)}
          />
          <DebtEditor entries={draft.debts} onChange={(debts) => update("debts", debts)} />
        </EditorSection>

        <EditorSection title="标签" hint={tr("用于筛选与速查，不进入正文。")}>
          <TagsInput value={draft.tags} onChange={(tags) => update("tags", tags)} placeholder={tr("如：守夜人、剑客、关键人物")} />
        </EditorSection>

        <EditorSection title="AI 可见性与揭示章节" hint={tr("AI 默认只收到当前章节已揭示的可见资料；作者本轮明确 @ 引用时可例外提供。")}>
          <Switch
            checked={draft.aiVisible}
            onChange={(checked) => update("aiVisible", checked)}
            label={tr("对 AI 可见")}
            hint={tr("关闭后，任何 AI 上下文都不会包含这个角色。")}
          />
          <Select
            label={tr("揭示章节")}
            value={draft.revealAtChapter === null ? "" : String(draft.revealAtChapter)}
            onChange={(event) => update("revealAtChapter", event.target.value === "" ? null : Number(event.target.value))}
            options={chapterOptions}
            hint={tr("留空 = 不按章节隐藏；填章节号后，当前章节到达该章前 AI 不会收到这张卡。无当前章节时默认隐藏，除非作者明确 @ 引用。")}
          />
          <Switch checked={draft.pinned} onChange={(checked) => update("pinned", checked)} label={tr("置顶")} hint={tr("置顶角色排在设定列表最前。")} />
        </EditorSection>

        {detailApi.loading ? <p className="text-[11px] text-ink-3">{tr("正在获取角色最新详情…")}</p> : null}
      </CardEditorDocument>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={tr("删除这个角色？")}
        description={tr("「{name}」的角色卡会被删除，相关章节不会回滚，此操作不可撤销。", { name: character?.name ?? "" })}
        confirmText={tr("删除")}
        danger
        loading={deleting}
        onConfirm={() => void remove()}
        onClose={() => setConfirmDeleteOpen(false)}
      />
    </>
  );

  if (presentation === "float") {
    return (
      <FloatWindow
        open={open}
        title={editing ? tr("编辑角色") : tr("新角色")}
        minimized={minimized}
        onMinimizedChange={setMinimized}
        onClose={onClose}
        className="card-editor-window"
        footer={footer}
      >
        {body}
      </FloatWindow>
    );
  }

  return (
    <Sheet open={open} onClose={onClose} title={editing ? tr("编辑角色") : tr("新建角色")} width={700} footer={footer}>
      {body}
    </Sheet>
  );
}
