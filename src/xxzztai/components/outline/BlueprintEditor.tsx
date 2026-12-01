"use client";

/**
 * 章纲编辑器
 * GET / PATCH /api/chapters/[id]/blueprint
 *
 * 场景列表（ScenePlan）在本地编辑，保存时整体 PATCH；有改动时显示「未保存」并拦截切换。
 */
import * as React from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowUp,
  Clapperboard,
  ExternalLink,
  Plus,
  Sparkles,
  Trash2,
  Wand2,
} from "lucide-react";
import {
  Badge,
  Button,
  IconButton,
  Input,
  Select,
  Textarea,
  useToast,
} from "@/components/ui/kit";
import { apiPatch, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import {
  BLUEPRINT_TENSIONS,
  BLUEPRINT_TENSION_LABEL,
  HOOK_KINDS,
  HOOK_KIND_LABEL,
  type BlueprintTension,
  type Chapter,
  type ChapterBlueprint,
  type ChapterHook,
  type Foreshadow,
  type HookKind,
  type ScenePlan,
} from "@/lib/types";
import { formatWords, uid } from "@/lib/ui/cn";
import { useLocale, useT } from "@/lib/i18n";
import { useEditorBridge } from "@/lib/editor/bridge";
import { AiAssistSheet } from "./ai-assist";
import { syncChapterOutline } from "./sync-outline";
import {
  AiTextField,
  InlineError,
  PanelSkeleton,
  SaveBar,
  StringListEditor,
  parseTags,
  splitAiLines,
  stripChapterNumber,
} from "./form-kit";

interface BlueprintDraft {
  goal: string;
  pov: string;
  conflict: string;
  emotionalArc: string;
  suspense: BlueprintTension;
  twist: BlueprintTension;
  targetWords: number;
  plotPoints: string[];
  hooks: ChapterHook[];
  notes: string;
  scenes: ScenePlan[];
}

const CHAPTER_STATUS: Record<Chapter["status"], { label: string; tone: "default" | "gold" | "jade" }> = {
  draft: { label: "草稿", tone: "default" },
  revising: { label: "修改中", tone: "gold" },
  done: { label: "已完成", tone: "jade" },
};

const TENSION_OPTIONS = BLUEPRINT_TENSIONS.map((value) => ({ value, label: BLUEPRINT_TENSION_LABEL[value] }));

const AI_TARGETS = [
  { value: "goal", label: "本章目标" },
  { value: "conflict", label: "核心冲突" },
  { value: "emotionalArc", label: "情绪曲线" },
  { value: "plotPoints", label: "情节要点" },
  { value: "hooks", label: "结尾钩子" },
];

function toDraft(blueprint: ChapterBlueprint): BlueprintDraft {
  const scenes = (blueprint.scenes ?? []).map((scene) => {
    const safe = scene && typeof scene === "object" && !Array.isArray(scene) ? scene : null;
    return {
      id: safe?.id ?? uid("scene_"),
      title: safe?.title ?? "",
      summary: safe?.summary ?? "",
      purpose: safe?.purpose ?? "",
      characters: Array.isArray(safe?.characters) ? [...safe.characters] : [],
      location: safe?.location ?? "",
      emotion: safe?.emotion ?? "",
    };
  });
  return {
    goal: blueprint.goal,
    pov: blueprint.pov,
    conflict: blueprint.conflict,
    emotionalArc: blueprint.emotionalArc,
    suspense: blueprint.suspense,
    twist: blueprint.twist,
    targetWords: blueprint.targetWords,
    plotPoints: [...blueprint.plotPoints],
    hooks: [...blueprint.hooks],
    notes: blueprint.notes,
    scenes,
  };
}

function emptyScene(): ScenePlan {
  return { id: uid("scene_"), title: "", summary: "", purpose: "", characters: [], location: "", emotion: "" };
}

/** 「危机：xxx」这类 AI 输出回到带类型的钩子；识别不出类型就留空，交给作者标。 */
function parseHookLines(text: string): ChapterHook[] {
  const byLabel = new Map<string, HookKind>(HOOK_KINDS.map((kind) => [HOOK_KIND_LABEL[kind], kind]));
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^(危机|悬念|反转|期待)\s*[：:·\-—]\s*(.+)$/.exec(line);
      if (match) return { kind: byLabel.get(match[1]) ?? "", text: match[2].trim() };
      return { kind: "" as const, text: line };
    });
}

/**
 * 章末钩子编辑器：一条钩子 = 类型 + 内容。
 * 只存文本时，「连续三章都是悬念」谁也记不住；标了类型，体检才能在前两章都是悬念时提醒换型。
 */
function HooksEditor({
  hooks,
  onChange,
  novelId,
  chapterId,
}: {
  hooks: ChapterHook[];
  onChange: (hooks: ChapterHook[]) => void;
  novelId: string;
  chapterId: string;
}) {
  const tr = useT();
  const [aiOpen, setAiOpen] = React.useState(false);
  const updateItem = (index: number, patch: Partial<ChapterHook>) =>
    onChange(hooks.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  const removeItem = (index: number) => onChange(hooks.filter((_, i) => i !== index));
  const moveItem = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= hooks.length) return;
    const next = [...hooks];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  return (
    <div className="space-y-2">
      {hooks.length === 0 ? (
        <p className="rounded-md border border-dashed border-line px-3 py-2.5 text-[12px] leading-relaxed text-ink-3">
          {tr("至少准备一个结尾钩子：读者凭什么翻下一章。")}
        </p>
      ) : (
        <div className="space-y-1.5">
          {hooks.map((hook, index) => (
            <div key={index} className="flex items-start gap-1">
              <span className="w-4 shrink-0 pt-2 text-center text-[11px] tabular-nums text-ink-3">{index + 1}</span>
              <Select
                aria-label={tr("钩子类型")}
                className="w-[92px] shrink-0"
                value={hook.kind}
                onChange={(event) => updateItem(index, { kind: event.target.value as HookKind | "" })}
                options={[
                  { value: "", label: tr(HOOK_KIND_LABEL.unspecified) },
                  ...HOOK_KINDS.map((kind) => ({ value: kind, label: tr(HOOK_KIND_LABEL[kind]) })),
                ]}
              />
              <Textarea
                value={hook.text}
                onChange={(event) => updateItem(index, { text: event.target.value })}
                placeholder={tr("读者为什么会翻下一章")}
                rows={1}
                className="min-h-8 text-[13px]"
              />
              <IconButton label={tr("上移")} size="sm" disabled={index === 0} onClick={() => moveItem(index, -1)}>
                <ArrowUp className="size-3.5" />
              </IconButton>
              <IconButton label={tr("下移")} size="sm" disabled={index === hooks.length - 1} onClick={() => moveItem(index, 1)}>
                <ArrowDown className="size-3.5" />
              </IconButton>
              <IconButton label={tr("删除")} size="sm" onClick={() => removeItem(index)}>
                <Trash2 className="size-3.5" />
              </IconButton>
            </div>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          variant="subtle"
          size="sm"
          icon={<Plus className="size-3.5" />}
          onClick={() => onChange([...hooks, { kind: "", text: "" }])}
        >
          {tr("添加一条")}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-accent hover:bg-accent-soft"
          icon={<Sparkles className="size-3.5" />}
          onClick={() => setAiOpen(true)}
        >
          {tr("AI 补充")}
        </Button>
        <AiAssistSheet
          open={aiOpen}
          onClose={() => setAiOpen(false)}
          title={tr("AI 补充 · {field}", { field: "本章结尾钩子" })}
          feature="outline-chapter"
          novelId={novelId}
          chapterId={chapterId}
          instruction="请为本章结尾钩子补充 2–3 条，每行一条，格式：类型 - 内容；类型只能是 危机 / 悬念 / 反转 / 期待。内容用短句，不要编号，也不要解释。"
          targets={[{ value: "append", label: "本章结尾钩子" }]}
          onAdopt={(text) => onChange([...hooks, ...parseHookLines(text)])}
          adoptHint={tr("已追加到列表，记得点击保存。")}
        />
      </div>
    </div>
  );
}

export function BlueprintEditor({
  novelId,
  chapter,
  chapters,
  foreshadows,
  onWrite,
  onSaved,
  onDirtyChange,
}: {
  novelId: string;
  chapter: Chapter;
  chapters: Chapter[];
  foreshadows: Foreshadow[];
  onWrite: () => void;
  onSaved?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const tr = useT();
  const locale = useLocale();
  const { toast } = useToast();
  const bridge = useEditorBridge();
  const { data, loading, error, refresh, setData } = useApi<ChapterBlueprint>(`/api/chapters/${chapter.id}/blueprint`);
  useDataChanged(refresh, ["agent"]);
  const [draft, setDraft] = React.useState<BlueprintDraft | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [aiOpen, setAiOpen] = React.useState(false);
  const dirtyRef = React.useRef(false);

  const baseline = React.useMemo(() => (data ? toDraft(data) : null), [data]);

  React.useEffect(() => {
    if (!baseline) return;
    setDraft((prev) => (dirtyRef.current && prev ? prev : baseline));
  }, [baseline]);

  const dirty = React.useMemo(() => {
    if (!draft || !baseline) return false;
    return JSON.stringify(draft) !== JSON.stringify(baseline);
  }, [draft, baseline]);

  React.useEffect(() => {
    dirtyRef.current = dirty;
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const update = <K extends keyof BlueprintDraft>(key: K, value: BlueprintDraft[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await apiPatch<ChapterBlueprint>(`/api/chapters/${chapter.id}/blueprint`, draft);
      setData(saved);
      setDraft(toDraft(saved));
      onSaved?.();
      notifyDataChanged("blueprint");
      toast({ title: tr("章纲已保存"), description: stripChapterNumber(chapter.title, tr), tone: "success" });
    } catch (err) {
      toast({ title: tr("保存章纲失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  /** 按已写好的正文校准：只改本章摘要、章纲目标与目标字数，正文与标题不动 */
  const syncFromContent = async () => {
    if (dirty) {
      toast({
        title: tr("先保存章纲修改"),
        description: tr("校准会覆盖目标与摘要，先把当前改动存下来再校准。"),
        tone: "error",
      });
      return;
    }
    setSyncing(true);
    try {
      // 校准读的是库里已保存的正文；当前正编辑这一章时先把缓冲区落盘，避免用旧的正文校准、
      // 也避免随后 syncSaved 把没保存的输入冲掉。
      if (bridge?.getChapterId?.() === chapter.id) await bridge.flush?.();
      const result = await syncChapterOutline({ novelId, chapterId: chapter.id });
      if (!result.ok || !result.chapter) {
        toast({
          title: tr("章纲校准失败"),
          description: result.error ?? tr("请稍后重试。"),
          tone: "error",
        });
        return;
      }
      // 摘要是 chapter 上的字段，编辑器里的草稿基线要跟着换，否则下一次自动保存会撞 409。
      if (bridge?.getChapterId?.() === result.chapter.id) bridge.syncSaved?.(result.chapter);
      void refresh();
      onSaved?.();
      notifyDataChanged("chapters");
      notifyDataChanged("blueprint");
      toast({
        title: tr("章纲已按正文校准"),
        description: result.chapter.summary || tr("目标字数已按实际字数重算"),
        tone: "success",
      });
    } catch (err) {
      toast({
        title: tr("章纲校准失败"),
        description: err instanceof Error ? err.message : String(err),
        tone: "error",
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleAiAdopt = (text: string, target: string) => {
    if (target === "goal") update("goal", text);
    else if (target === "conflict") update("conflict", text);
    else if (target === "emotionalArc") update("emotionalArc", text);
    else if (target === "plotPoints") update("plotPoints", [...(draft?.plotPoints ?? []), ...splitAiLines(text)]);
    else if (target === "hooks") update("hooks", [...(draft?.hooks ?? []), ...splitAiLines(text).map((item) => ({ kind: "" as const, text: item }))]);
  };

  const relatedForeshadows = foreshadows.filter(
    (item) => item.plantedChapterId === chapter.id || item.payoffChapterId === chapter.id,
  );
  const chapterTitle = (id: string | null) => chapters.find((item) => item.id === id)?.title ?? tr("未知章节");
  const status = CHAPTER_STATUS[chapter.status] ?? CHAPTER_STATUS.draft;

  return (
    <div className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] tabular-nums text-ink-3">{tr("第 {order} 章", { order: chapter.orderIndex + 1 })}</span>
            <h3 className="truncate text-[14px] font-semibold text-ink">{stripChapterNumber(chapter.title, tr)}</h3>
            <Badge tone={status.tone}>{tr(status.label)}</Badge>
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-ink-3">
            <span>{tr("正文 {words}", { words: formatWords(chapter.wordCount) })}</span>
            <span aria-hidden>·</span>
            <span>{tr("目标 {words}", { words: formatWords(draft?.targetWords ?? 0) })}</span>
            <button
              type="button"
              className="inline-flex items-center gap-0.5 text-accent hover:underline"
              onClick={onWrite}
              disabled={saving}
            >
              {tr("去写作")}
              <ExternalLink className="size-3" />
            </button>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-[12px] text-ink-2 hover:bg-surface-2"
            icon={<Wand2 className="size-3.5" />}
            loading={syncing}
            disabled={!draft || chapter.wordCount < 200}
            title={
              dirty
                ? tr("先保存章纲修改再校准")
                : chapter.wordCount < 200
                  ? tr("正文不足 200 字时无法校准")
                  : tr("按本章正文重算摘要、目标与目标字数")
            }
            onClick={() => void syncFromContent()}
          >
            {tr("按正文校准")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-[12px] text-accent hover:bg-accent-soft"
            icon={<Sparkles className="size-3.5" />}
            disabled={!draft}
            onClick={() => setAiOpen(true)}
          >
            {tr("AI 生成章纲")}
          </Button>
        </div>
      </div>

      {error && !data ? <InlineError message={error} onRetry={() => void refresh()} /> : null}

      {!draft ? (
        loading ? (
          <PanelSkeleton rows={4} />
        ) : (
          <p className="text-[12.5px] text-ink-3">{tr("章纲加载中…")}</p>
        )
      ) : (
        <div className="space-y-4">
          <AiTextField
            label="本章目标"
            field="本章目标"
            feature="outline-chapter"
            novelId={novelId}
            chapterId={chapter.id}
            value={draft.goal}
            onChange={(value) => update("goal", value)}
            rows={2}
            placeholder={tr("这一章结束时，读者必须知道 / 感觉到什么。")}
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1.5 text-[13px] font-medium text-ink-2">{tr("视角 POV")}</div>
              <Input value={draft.pov} onChange={(event) => update("pov", event.target.value)} placeholder={tr("例如：沈砚 / 第三人称限知")} />
            </div>
            <div>
              <div className="mb-1.5 text-[13px] font-medium text-ink-2">{tr("预估字数")}</div>
              <Input
                type="number"
                min={0}
                step={100}
                value={String(draft.targetWords)}
                onChange={(event) => update("targetWords", Math.max(0, Number(event.target.value) || 0))}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="mb-1.5 text-[13px] font-medium text-ink-2">{tr("悬念强度")}</div>
              <Select
                aria-label={tr("悬念强度")}
                value={draft.suspense}
                onChange={(event) => update("suspense", event.target.value as BlueprintTension)}
                options={TENSION_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
              />
            </div>
            <div>
              <div className="mb-1.5 text-[13px] font-medium text-ink-2">{tr("转折强度")}</div>
              <Select
                aria-label={tr("转折强度")}
                value={draft.twist}
                onChange={(event) => update("twist", event.target.value as BlueprintTension)}
                options={TENSION_OPTIONS.map((option) => ({ value: option.value, label: tr(option.label) }))}
              />
            </div>
          </div>

          <AiTextField
            label="核心冲突"
            field="核心冲突"
            feature="outline-chapter"
            novelId={novelId}
            chapterId={chapter.id}
            value={draft.conflict}
            onChange={(value) => update("conflict", value)}
            rows={2}
            placeholder={tr("谁和谁 / 什么和什么冲突，代价是什么。")}
          />

          <AiTextField
            label="情绪曲线"
            field="情绪曲线"
            feature="outline-chapter"
            novelId={novelId}
            chapterId={chapter.id}
            value={draft.emotionalArc}
            onChange={(value) => update("emotionalArc", value)}
            rows={2}
            placeholder={tr("从…到…：紧张 → 松弛 → 更紧。")}
          />

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[13px] font-medium text-ink-2">
                <Clapperboard className="size-3.5 text-ink-3" />
                {tr("场景列表")}
              </span>
              <Button variant="subtle" size="sm" icon={<Plus className="size-3.5" />} onClick={() => update("scenes", [...draft.scenes, emptyScene()])}>
                {tr("添加场景")}
              </Button>
            </div>
            {draft.scenes.length === 0 ? (
              <p className="rounded-md border border-dashed border-line px-3 py-2.5 text-[12px] leading-relaxed text-ink-3">
                {tr("还没有场景。建议把本章拆成 2–5 个场景：地点、人物、发生了什么、为什么留这一场。")}
              </p>
            ) : (
              <div className="space-y-2">
                {draft.scenes.map((scene, index) => (
                  <div key={scene.id} className="xz-document-section rounded-md border border-line bg-surface-2 py-3">
                    <div className="flex items-center gap-1">
                      <span className="shrink-0 text-[11px] tabular-nums text-ink-3">{tr("场景 {index}", { index: index + 1 })}</span>
                      <Input
                        value={scene.title}
                        placeholder={tr("场景标题：地点 + 事件")}
                        className="h-8 flex-1 text-[13px]"
                        onChange={(event) => updateScene(draft, update, scene.id, { title: event.target.value })}
                      />
                      <IconButton
                        label={tr("上移")}
                        size="sm"
                        disabled={index === 0}
                        onClick={() => {
                          const next = [...draft.scenes];
                          [next[index - 1], next[index]] = [next[index], next[index - 1]];
                          update("scenes", next);
                        }}
                      >
                        <ArrowUp className="size-3.5" />
                      </IconButton>
                      <IconButton
                        label={tr("下移")}
                        size="sm"
                        disabled={index === draft.scenes.length - 1}
                        onClick={() => {
                          const next = [...draft.scenes];
                          [next[index + 1], next[index]] = [next[index], next[index + 1]];
                          update("scenes", next);
                        }}
                      >
                        <ArrowDown className="size-3.5" />
                      </IconButton>
                      <IconButton label={tr("删除场景")} size="sm" onClick={() => update("scenes", draft.scenes.filter((item) => item.id !== scene.id))}>
                        <Trash2 className="size-3.5" />
                      </IconButton>
                    </div>
                    <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                      <Input
                        value={scene.location}
                        placeholder={tr("地点")}
                        className="h-8 text-[13px]"
                        onChange={(event) => updateScene(draft, update, scene.id, { location: event.target.value })}
                      />
                      <Input
                        value={scene.emotion}
                        placeholder={tr("情绪")}
                        className="h-8 text-[13px]"
                        onChange={(event) => updateScene(draft, update, scene.id, { emotion: event.target.value })}
                      />
                    </div>
                    <Textarea
                      value={scene.purpose}
                      placeholder={tr("场景目的：为什么保留这一场")}
                      rows={1}
                      className="mt-1.5 min-h-0 text-[13px]"
                      onChange={(event) => updateScene(draft, update, scene.id, { purpose: event.target.value })}
                    />
                    <Textarea
                      value={scene.summary}
                      placeholder={tr("场景里发生了什么")}
                      rows={2}
                      className="mt-1.5 min-h-0 text-[13px]"
                      onChange={(event) => updateScene(draft, update, scene.id, { summary: event.target.value })}
                    />
                    <Input
                      value={scene.characters.join(locale === "en" ? ", " : "、")}
                      placeholder={tr("出场角色（逗号分隔）")}
                      className="mt-1.5 h-8 text-[13px]"
                      onChange={(event) => updateScene(draft, update, scene.id, { characters: parseTags(event.target.value) })}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="mb-1.5 text-[13px] font-medium text-ink-2">{tr("情节要点")}</div>
            <StringListEditor
              items={draft.plotPoints}
              onChange={(items) => update("plotPoints", items)}
              placeholder={tr("这一章推进了哪几件事")}
              emptyHint={tr("按顺序列出本章推进的情节。")}
              ai={{ feature: "outline-chapter", novelId, chapterId: chapter.id, field: "本章情节要点" }}
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-ink-2">{tr("结尾钩子")}</span>
              <span className="text-[11px] text-ink-3">{tr("标了类型，体检才能发现「连续同型」")}</span>
            </div>
            <HooksEditor
              hooks={draft.hooks}
              onChange={(hooks) => update("hooks", hooks)}
              novelId={novelId}
              chapterId={chapter.id}
            />
          </div>

          <AiTextField
            label="备注"
            field="本章备注"
            feature="outline-chapter"
            novelId={novelId}
            chapterId={chapter.id}
            value={draft.notes}
            onChange={(value) => update("notes", value)}
            rows={2}
            placeholder={tr("给写作时的自己留提示（可不填）")}
          />

          <div className="xz-document-section rounded-md border border-line bg-surface-2 px-3 py-2.5">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-ink-2">{tr("本章伏笔")}</span>
              <Link
                className="inline-flex items-center gap-0.5 text-[11.5px] text-accent hover:underline"
                href={`/editor/${novelId}?tab=codex`}
              >
                {tr("在写作台「设定」里管理")}
                <ExternalLink className="size-3" />
              </Link>
            </div>
            {relatedForeshadows.length === 0 ? (
              <p className="text-[12px] text-ink-3">{tr("本章没有关联伏笔。")}</p>
            ) : (
              <ul className="space-y-1">
                {relatedForeshadows.map((item) => (
                  <li key={item.id} className="flex items-center gap-1.5 text-[12.5px]">
                    {item.plantedChapterId === chapter.id ? <Badge tone="gold">{tr("埋")}</Badge> : <Badge tone="jade">{tr("收")}</Badge>}
                    <span className="min-w-0 flex-1 truncate text-ink-2">{item.title}</span>
                    <span className="shrink-0 text-[11px] text-ink-3">
                      {item.plantedChapterId === chapter.id
                        ? tr("回收于 {ref}", { ref: chapterTitle(item.payoffChapterId) })
                        : tr("埋设于 {ref}", { ref: chapterTitle(item.plantedChapterId) })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <div className="border-t border-line pt-2.5">
        <SaveBar dirty={dirty} saving={saving} onSave={save} hint={tr("章纲保存后会进入写作上下文")} />
      </div>

      <AiAssistSheet
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title={tr("AI 生成 · 章纲")}
        feature="outline-chapter"
        novelId={novelId}
        chapterId={chapter.id}
        instruction="请根据本书总纲、卷纲与本章已有正文，为下面选中的章纲字段写一段可直接使用的成稿；具体到事件、人物与场景，避免空话。"
        targets={AI_TARGETS.map((item) => ({ ...item, label: tr(item.label) }))}
        onAdopt={handleAiAdopt}
      />
    </div>
  );
}

function updateScene(
  draft: BlueprintDraft,
  update: <K extends keyof BlueprintDraft>(key: K, value: BlueprintDraft[K]) => void,
  sceneId: string,
  patch: Partial<ScenePlan>,
): void {
  update(
    "scenes",
    draft.scenes.map((scene) => (scene.id === sceneId ? { ...scene, ...patch } : scene)),
  );
}
