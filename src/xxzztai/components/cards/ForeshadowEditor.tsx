"use client";

/**
 * 伏笔编辑 Sheet
 * 编辑：GET/PATCH /api/foreshadows/[id]；新建：POST /api/foreshadows；删除：DELETE /api/foreshadows/[id]
 */
import * as React from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, Input, Select, Sheet, Textarea, useToast } from "@/components/ui/kit";
import { CardEditorDocument, CardEditorHero, CardEditorSection as EditorSection } from "./CardEditorDocument";
import { FloatWindow } from "@/components/editor/FloatWindow";
import { referenceCardInAssistant } from "@/lib/editor/hand-off";
import { ModelKeyHint } from "@/components/ai/ModelKeyHint";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import type { ChapterBlueprint, Foreshadow, ForeshadowPriority, ForeshadowStatus } from "@/lib/types";
import { FORESHADOW_PRIORITY_LABEL, FORESHADOW_STATUS_LABEL } from "@/lib/types";
import { beatOptions, type RecallCandidate, type RecallReasonCode } from "@/lib/ai/foreshadow-plan";
import { stripChapterNumber, unwrapEntity, useErrorToast } from "@/components/outline/form-kit";
import { useT } from "@/lib/i18n";

interface ForeshadowDraft {
  title: string;
  description: string;
  plantedChapterId: string | null;
  payoffChapterId: string | null;
  status: ForeshadowStatus;
  priority: ForeshadowPriority;
  expectedPayoff: string;
  plantedBeat: string;
  payoffBeat: string;
  notes: string;
}

function emptyDraft(): ForeshadowDraft {
  return { title: "", description: "", plantedChapterId: null, payoffChapterId: null, status: "planted", priority: "normal", expectedPayoff: "", plantedBeat: "", payoffBeat: "", notes: "" };
}

function toDraft(foreshadow: Foreshadow): ForeshadowDraft {
  return {
    title: foreshadow.title,
    description: foreshadow.description,
    plantedChapterId: foreshadow.plantedChapterId,
    payoffChapterId: foreshadow.payoffChapterId,
    status: foreshadow.status,
    priority: foreshadow.priority,
    expectedPayoff: foreshadow.expectedPayoff,
    plantedBeat: foreshadow.plantedBeat,
    payoffBeat: foreshadow.payoffBeat,
    notes: foreshadow.notes,
  };
}

export function ForeshadowEditor({
  open,
  novelId,
  foreshadow,
  chapters,
  onClose,
  onSaved,
  onDeleted,
  presentation = "sheet",
}: {
  open: boolean;
  novelId: string;
  foreshadow: Foreshadow | null;
  chapters: { id: string; orderIndex: number; title: string }[];
  onClose: () => void;
  onSaved: (saved: Foreshadow) => void;
  onDeleted: () => void;
  /** 写作台里用可拖动的窗口，不盖成整页。 */
  presentation?: "sheet" | "float";
}) {
  const tr = useT();
  const { toast } = useToast();
  const editing = Boolean(foreshadow);
  const detailApi = useApi<Foreshadow>(open && foreshadow ? `/api/foreshadows/${foreshadow.id}` : null);
  const [draft, setDraft] = React.useState<ForeshadowDraft>(() => (foreshadow ? toDraft(foreshadow) : emptyDraft()));
  const plantedBlueprintApi = useApi<ChapterBlueprint>(
    open && draft.plantedChapterId ? `/api/chapters/${encodeURIComponent(draft.plantedChapterId)}/blueprint` : null,
    [draft.plantedChapterId],
  );
  const payoffBlueprintApi = useApi<ChapterBlueprint>(
    open && draft.payoffChapterId ? `/api/chapters/${encodeURIComponent(draft.payoffChapterId)}/blueprint` : null,
    [draft.payoffChapterId],
  );
  const recallApi = useApi<{ candidates: RecallCandidate[] }>(
    open && foreshadow ? `/api/foreshadows/${foreshadow.id}/recall` : null,
  );
  const [saving, setSaving] = React.useState(false);
  const dirtyRef=React.useRef(false);
  const baseStampRef=React.useRef(foreshadow?.updatedAt);
  const [deleting, setDeleting] = React.useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);
  const [savedId, setSavedId] = React.useState<string | null>(foreshadow?.id ?? null);
  const [minimized, setMinimized] = React.useState(false);
  const nextFloatKey = open ? (foreshadow?.id ?? "new") : "closed";
  const [floatKey, setFloatKey] = React.useState(nextFloatKey);
  if (floatKey !== nextFloatKey) {
    setFloatKey(nextFloatKey);
    dirtyRef.current=false;
    if (open) setMinimized(false);
  }
  const initKey = `${open ? 1 : 0}:${foreshadow?.id ?? "new"}:${detailApi.data?.updatedAt ?? foreshadow?.updatedAt ?? ""}`;
  const lastInitKey = React.useRef("");

  useErrorToast(detailApi.error, "伏笔详情加载失败");

  const source = foreshadow ? detailApi.data && detailApi.data.id === foreshadow.id ? detailApi.data : foreshadow : null;

  React.useEffect(() => {
    if (lastInitKey.current === initKey) return;
    lastInitKey.current = initKey;
    if (!open || dirtyRef.current) return;
    baseStampRef.current=source?.updatedAt;
    setSavedId(source?.id ?? null);
    setDraft(source ? toDraft(source) : emptyDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initKey, open]);

  const update = <K extends keyof ForeshadowDraft>(key: K, value: ForeshadowDraft[K]) => {
    dirtyRef.current=true;
    setDraft((prev)=>({...prev,[key]:value}));
  };

  const chapterOptions = [
    { value: "", label: tr("未关联") },
    ...chapters.map((chapter) => ({
      value: chapter.id,
      label: tr("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: stripChapterNumber(chapter.title, tr) }),
    })),
  ];

  const chapterTitle = (id: string | null) => {
    const chapter = chapters.find((item) => item.id === id);
    return chapter
      ? tr("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: stripChapterNumber(chapter.title, tr) })
      : null;
  };

  const reasonText = (code: RecallReasonCode, params?: Record<string, string | number>) => {
    switch (code) {
      case "expected":
        return tr("命中预期回收章第 {n} 章", { n: params?.n ?? "" });
      case "bookEnd":
        return tr("全书末章，适合收主线");
      case "volumeEnd":
        return tr("本卷末章，适合收卷内线");
      case "semantic":
        return tr("章纲有 {hits} 处语义重合", { hits: params?.hits ?? 0 });
      case "tension":
        return tr("本章纲悬念/转折强度高");
      case "distance":
        return tr("距埋设 {distance} 章，回收节奏合适", { distance: params?.distance ?? 0 });
      default:
        return "";
    }
  };

  const beatOptionList = (kind: "planted" | "payoff") => {
    const blueprint = kind === "planted" ? plantedBlueprintApi.data : payoffBlueprintApi.data;
    const options = beatOptions(blueprint).map((option) => ({
      value: option.value,
      label: `${tr(option.kindLabel)}｜${option.value.length > 34 ? `${option.value.slice(0, 34)}…` : option.value}`,
    }));
    return [{ value: "", label: tr("不绑具体节拍") }, ...options];
  };

  const beatMissing = (kind: "planted" | "payoff") => {
    const blueprint = kind === "planted" ? plantedBlueprintApi.data : payoffBlueprintApi.data;
    const current = kind === "planted" ? draft.plantedBeat : draft.payoffBeat;
    if (!current || !blueprint) return false;
    return !beatOptions(blueprint).some((option) => option.value === current);
  };

  const applyRecall = (candidate: RecallCandidate) => {
    update("payoffChapterId", candidate.chapterId);
    update("expectedPayoff", tr("第 {n} 章", { n: candidate.chapterNo }));
    toast({
      title: tr("已设为回收章"),
      description: `${chapterTitle(candidate.chapterId) ?? candidate.chapterTitle} · ${tr("记得保存")}`,
      tone: "success",
    });
  };

  const save = async () => {
    const title = draft.title.trim();
    if (!title) {
      toast({ title: tr("请先填写伏笔标题"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      const payload = { ...draft, title };
      const saved = savedId
        ? await apiPatch<Foreshadow>(`/api/foreshadows/${savedId}`, {...payload,expectedUpdatedAt:baseStampRef.current})
        : await apiPost<Foreshadow>(`/api/foreshadows`, { novelId, ...payload });
      const entity = unwrapEntity(saved);
      setSavedId(entity.id);
      onSaved(entity);
      notifyDataChanged("foreshadows");
      toast({ title: editing ? tr("伏笔已保存") : tr("已新建伏笔"), description: title, tone: "success" });
      onClose();
    } catch (err) {
      toast({ title: tr("保存伏笔失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!foreshadow) return;
    setDeleting(true);
    try {
      await apiDelete(`/api/foreshadows/${foreshadow.id}`);
      setConfirmDeleteOpen(false);
      onDeleted();
      notifyDataChanged("foreshadows");
      toast({ title: tr("伏笔已删除"), description: foreshadow.title, tone: "success" });
      onClose();
    } catch (err) {
      toast({ title: tr("删除伏笔失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setDeleting(false);
    }
  };

  const openAssistant = () => {
    referenceCardInAssistant("foreshadow",savedId,draft.title.trim()||tr("新伏笔"),{...draft});
    if(presentation==="float")setMinimized(true);
  };

  const plantedTitle = chapterTitle(draft.plantedChapterId);
  const payoffTitle = chapterTitle(draft.payoffChapterId);
  const subtitle = [tr(FORESHADOW_STATUS_LABEL[draft.status]), plantedTitle ? tr("埋于{ref}", { ref: plantedTitle }) : tr("未关联埋设章")]
    .filter(Boolean)
    .join(" · ");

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
          {savedId ? tr("保存") : tr("创建伏笔")}
        </Button>
      </div>
    </div>
  );

  const body = (
    <>
      <CardEditorDocument key={`${open}:${savedId??"new"}`}>
        <CardEditorHero kind="伏笔" value={draft.title} onChange={value=>update("title",value)} subtitle={subtitle} actions={<Button variant="ghost" size="sm" className="font-semibold text-[#315b80] hover:bg-[#315b80]/[0.07] hover:text-[#20496e] dark:text-[#9dc4e7] dark:hover:bg-[#9dc4e7]/10 dark:hover:text-[#c1dbee]" icon={<Sparkles className="size-3.5"/>} onClick={openAssistant}>{tr("AI 助手")}</Button>}/>
        <ModelKeyHint />

        <EditorSection title="基本信息" hint={tr("一句话让读者记住它，状态决定统计里算不算「未收」；优先级决定推进间隔（主线级 10 章、支线级 15 章、氛围级 30 章）。")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label={tr("状态")}
              value={draft.status}
              onChange={(event) => update("status", event.target.value as ForeshadowStatus)}
              options={Object.entries(FORESHADOW_STATUS_LABEL).map(([value, label]) => ({ value, label: tr(label) }))}
            />
            <Select
              label={tr("优先级")}
              value={draft.priority}
              onChange={(event) => update("priority", event.target.value as ForeshadowPriority)}
              options={Object.entries(FORESHADOW_PRIORITY_LABEL).map(([value, label]) => ({ value, label: tr(label) }))}
            />
          </div>
        </EditorSection>

        <EditorSection title="说明" hint={tr("埋了什么、读者该记住什么、将来怎么回收。")}>
          <Textarea
            label=""
            rows={4}
            value={draft.description}
            placeholder={tr("埋了什么、读者该记住什么、将来怎么回收。")}
            onChange={(event) => update("description", event.target.value)}
            hint={tr("写清「埋什么、怎么收」，AI 续写时才不会提前泄底。")}
          />
        </EditorSection>

        <EditorSection title="章节" hint={tr("标出埋设与回收的章节，故事档案与大纲会按这里对齐。")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label={tr("埋设章节")}
              value={draft.plantedChapterId ?? ""}
              onChange={(event) => update("plantedChapterId", event.target.value || null)}
              options={chapterOptions}
            />
            <Select
              label={tr("回收章节")}
              value={draft.payoffChapterId ?? ""}
              onChange={(event) => update("payoffChapterId", event.target.value || null)}
              options={chapterOptions}
              hint={payoffTitle ? tr("计划回收：{ref}", { ref: payoffTitle }) : tr("还没想好可以留空。")}
            />
          </div>
          <div className="mt-3">
            <Input
              label={tr("预期回收章")}
              maxLength={60}
              value={draft.expectedPayoff}
              onChange={(event) => update("expectedPayoff", event.target.value)}
              placeholder={tr("例如：第一卷末 / 第 42 章")}
              hint={tr("回收排期，可以是还没创建的章节；没有预期回收章的伏笔不许埋。")}
            />
          </div>
        </EditorSection>

        <EditorSection
          title="章纲节拍"
          hint={tr("把伏笔挂到章纲里的具体节拍：埋在哪一句、收在哪一句。只存原文快照，章纲改字后失配，需要重绑。")}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label={tr("埋设节拍")}
              value={draft.plantedBeat}
              disabled={!draft.plantedChapterId || beatOptions(plantedBlueprintApi.data).length === 0}
              onChange={(event) => update("plantedBeat", event.target.value)}
              options={beatOptionList("planted")}
              hint={
                beatMissing("planted")
                  ? tr("原节拍已不在当前章纲里，请重新选择或留空。")
                  : draft.plantedChapterId
                    ? tr("先选埋设章节，再从本章章纲里挑一句。")
                    : tr("先选埋设章节。")
              }
              error={beatMissing("planted") ? tr("章纲已改动，绑定失配") : undefined}
            />
            <Select
              label={tr("回收节拍")}
              value={draft.payoffBeat}
              disabled={!draft.payoffChapterId || beatOptions(payoffBlueprintApi.data).length === 0}
              onChange={(event) => update("payoffBeat", event.target.value)}
              options={beatOptionList("payoff")}
              hint={
                beatMissing("payoff")
                  ? tr("原节拍已不在当前章纲里，请重新选择或留空。")
                  : draft.payoffChapterId
                    ? tr("先选回收章节，再从本章章纲里挑一句。")
                    : tr("先选回收章节。")
              }
              error={beatMissing("payoff") ? tr("章纲已改动，绑定失配") : undefined}
            />
          </div>
          {draft.plantedChapterId && beatOptions(plantedBlueprintApi.data).length === 0 ? (
            <p className="mt-2 text-[11px] leading-4 text-ink-4">
              {tr("本章还没有章纲。到「大纲 → 章纲」写完目标或情节节点后，这里才会出现可绑节拍。")}
            </p>
          ) : null}
        </EditorSection>

        {editing ? (
          <EditorSection
            title="回收候选"
            hint={tr("按预期回收章、卷末/书末、章纲语义、悬念强度与埋设章距打分，只给三个候选；点一下就设为回收章。")}
          >
            {recallApi.loading ? (
              <p className="text-[11.5px] text-ink-4">{tr("正在算候选…")}</p>
            ) : recallApi.error ? (
              <p className="text-[11.5px] text-danger">{tr("候选加载失败：{error}", { error: recallApi.error })}</p>
            ) : (recallApi.data?.candidates.length ?? 0) === 0 ? (
              <p className="text-[11.5px] leading-5 text-ink-4">
                {tr("暂时算不出候选：先补埋设章、预期回收章，或给后文写几条章纲。")}
              </p>
            ) : (
              <div className="space-y-1.5">
                {(recallApi.data?.candidates ?? []).map((candidate) => (
                  <div
                    key={candidate.chapterId}
                    className="flex items-start gap-2 rounded-md bg-surface-2/60 px-2.5 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] leading-5 text-ink-1">
                        {tr("第 {n} 章 · {title}", {
                          n: candidate.chapterNo,
                          title: stripChapterNumber(candidate.chapterTitle, tr),
                        })}
                      </p>
                      <p className="text-[10.5px] leading-4 text-ink-4">
                        {candidate.reasons.map((reason) => reasonText(reason.code, reason.params)).filter(Boolean).join(" · ")}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => applyRecall(candidate)}
                      disabled={candidate.chapterId === draft.payoffChapterId}
                    >
                      {candidate.chapterId === draft.payoffChapterId ? tr("已选") : tr("设为回收章")}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </EditorSection>
        ) : null}

        <EditorSection title="备注" hint={tr("补充线索、回收计划和写作提醒，可供助手参考。")}>
          <Textarea
            label=""
            rows={3}
            value={draft.notes}
            placeholder={tr("写作提醒、注意事项（可选）。")}
            onChange={(event) => update("notes", event.target.value)}
          />
        </EditorSection>

        {detailApi.loading ? <p className="text-[11px] text-ink-3">{tr("正在获取伏笔最新详情…")}</p> : null}
      </CardEditorDocument>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={tr("删除这条伏笔？")}
        description={tr("「{title}」的登记会被删除。此操作不可撤销。", { title: foreshadow?.title ?? "" })}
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
        title={editing ? tr("编辑伏笔") : tr("新伏笔")}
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
    <Sheet open={open} onClose={onClose} title={editing ? tr("编辑伏笔") : tr("新建伏笔")} width={640} footer={footer}>
      {body}
    </Sheet>
  );
}
