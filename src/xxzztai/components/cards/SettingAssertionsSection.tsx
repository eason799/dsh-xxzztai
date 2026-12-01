"use client";

/**
 * 设定断言（作者钦定）——小说级，不属于某一张设定卡。
 * 放在世界观设定编辑里，是因为断言属于设定层：作者在改设定的时候顺手签下「这条不能变」。
 *
 * 只做三件事：列出现有断言、加一条（可锚定某章并逐字引证）、停用/启用/删除。
 * 互斥判定与主体闭集校验都在服务端（/api/assertions），这里不重复实现一份口径。
 */
import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, Select, useToast } from "@/components/ui/kit";
import { CardEditorSection as EditorSection } from "./CardEditorDocument";
import { apiDelete, apiPatch, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import {
  ASSERTION_PREDICATES,
  ASSERTION_PREDICATE_LABEL,
  ASSERTION_SUBJECT_KIND_LABEL,
  type AssertionSubjectKind,
  type Character,
  type Location,
  type SettingAssertion,
  type WorldSetting,
} from "@/lib/types";
import { useT } from "@/lib/i18n";
import { stripChapterNumber } from "@/components/outline/form-kit";

interface AssertionList {
  items: SettingAssertion[];
}

export function SettingAssertionsSection({
  novelId,
  worldSettings,
  chapters,
}: {
  novelId: string;
  worldSettings: WorldSetting[];
  chapters: { id: string; orderIndex: number; title: string }[];
}) {
  const tr = useT();
  const { toast } = useToast();
  const listApi = useApi<AssertionList>(`/api/assertions?novelId=${novelId}`);
  const characterApi = useApi<{ items: Character[] }>(`/api/characters?novelId=${novelId}`);
  const locationApi = useApi<{ items: Location[] }>(`/api/locations?novelId=${novelId}`);

  const assertions = listApi.data?.items ?? [];
  const characters = characterApi.data?.items ?? [];
  const locations = locationApi.data?.items ?? [];

  const [subjectKind, setSubjectKind] = React.useState<AssertionSubjectKind>("place");
  const [subjectName, setSubjectName] = React.useState("");
  const [predicate, setPredicate] = React.useState("place.status");
  const [value, setValue] = React.useState("");
  const [chapterId, setChapterId] = React.useState("");
  const [quote, setQuote] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const predicateOptions = ASSERTION_PREDICATES.filter((item) => item.subjectKinds.includes(subjectKind));

  // 切主体类型时谓词要跟着切：角色状态挂不到地点头上，服务端也会拒
  React.useEffect(() => {
    const allowed = ASSERTION_PREDICATES.filter((item) => item.subjectKinds.includes(subjectKind));
    setPredicate((current) => (allowed.some((item) => item.id === current) ? current : allowed[0]?.id ?? ""));
  }, [subjectKind]);

  const subjectOptions = subjectKind === "character"
    ? characters.map((item) => item.name)
    : subjectKind === "place"
      ? locations.map((item) => item.name)
      : subjectKind === "world"
        ? worldSettings.map((item) => item.title)
        : [];

  const chapterOptions = [
    { value: "", label: tr("不锚定章节（作者直接签）") },
    ...chapters.map((chapter) => ({
      value: chapter.id,
      label: tr("第 {order} 章 · {title}", { order: chapter.orderIndex + 1, title: stripChapterNumber(chapter.title, tr) }),
    })),
  ];

  const add = async () => {
    if (!subjectName.trim() || !value.trim() || !predicate) {
      toast({ title: tr("主体和断言值都要填"), tone: "error" });
      return;
    }
    if (chapterId && !quote.trim()) {
      toast({ title: tr("锚定章节的断言要抄一句正文原文"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      await apiPost<SettingAssertion>("/api/assertions", {
        novelId,
        subjectKind,
        subjectName: subjectName.trim(),
        predicate,
        value: value.trim(),
        chapterId: chapterId || undefined,
        quote: chapterId ? quote.trim() : undefined,
      });
      toast({ title: tr("断言已签下"), description: `${subjectName.trim()} · ${ASSERTION_PREDICATE_LABEL[predicate] ?? predicate}：${value.trim()}`, tone: "success" });
      setSubjectName("");
      setValue("");
      setChapterId("");
      setQuote("");
      await listApi.refresh();
      notifyDataChanged("assertions");
    } catch (err) {
      // 409（互斥 / 重复）走这里：服务端已经把冲突的那条写在 message 里，不吞掉
      toast({ title: tr("断言没有通过校验"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (assertion: SettingAssertion) => {
    try {
      await apiPatch<SettingAssertion>(`/api/assertions/${assertion.id}`, {
        status: assertion.status === "confirmed" ? "retired" : "confirmed",
      });
      await listApi.refresh();
      notifyDataChanged("assertions");
      toast({
        title: assertion.status === "confirmed" ? tr("已停用这条断言") : tr("已重新启用这条断言"),
        description: `${assertion.subjectName} · ${ASSERTION_PREDICATE_LABEL[assertion.predicate] ?? assertion.predicate}`,
        tone: "success",
      });
    } catch (err) {
      toast({ title: tr("操作失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  const remove = async (assertion: SettingAssertion) => {
    try {
      await apiDelete(`/api/assertions/${assertion.id}`);
      await listApi.refresh();
      notifyDataChanged("assertions");
      toast({ title: tr("断言已删除"), description: assertion.subjectName, tone: "success" });
    } catch (err) {
      toast({ title: tr("操作失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  return (
    <EditorSection
      title="全书设定断言（作者钦定）"
      hint={tr("作者亲手签的「某主体在某属性上是什么」，随上下文注入「不得与之矛盾」。同主体同谓词两条值不同的断言互斥，保存会被拒绝——这是机器能确定的部分；自由文本设定之间仍不比对。")}
    >
      <div className="space-y-2">
        {assertions.length === 0 ? (
          <p className="text-[11px] text-ink-3">{tr("还没有断言。写下「雾港 = 已封港」这类不能改的事实，比写十段设定描述更管用。")}</p>
        ) : null}
        {assertions.map((assertion) => (
          <div
            key={assertion.id}
            className={`flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-[12px] ${assertion.status === "retired" ? "opacity-60" : ""}`}
          >
            <span className="font-medium text-ink-1">{assertion.subjectName}</span>
            <span className="text-ink-3">{ASSERTION_PREDICATE_LABEL[assertion.predicate] ?? assertion.predicate}</span>
            <span className="text-ink-2">{assertion.value}</span>
            {assertion.quote ? (
              <span className="text-ink-4" title={assertion.quote}>「{assertion.quote.length > 24 ? `${assertion.quote.slice(0, 24)}…` : assertion.quote}」</span>
            ) : null}
            {assertion.status === "retired" ? <span className="text-ink-4">（{tr("已停用")}）</span> : null}
            <span className="ml-auto flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={() => void toggle(assertion)}>
                {assertion.status === "confirmed" ? tr("停用") : tr("启用")}
              </Button>
              <Button variant="ghost" size="sm" className="text-ink-4 hover:text-danger" icon={<Trash2 className="size-3.5" />} onClick={() => void remove(assertion)}>
                {tr("删除")}
              </Button>
            </span>
          </div>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3 @min-[440px]:grid-cols-4">
        <Select
          label={tr("主体类型")}
          value={subjectKind}
          onChange={(event) => setSubjectKind(event.target.value as AssertionSubjectKind)}
          options={Object.entries(ASSERTION_SUBJECT_KIND_LABEL).map(([id, label]) => ({ value: id, label: tr(label) }))}
        />
        <div>
          <label className="mb-1 block text-[11px] font-medium text-ink-3">{tr("主体")}</label>
          <input
            list={`assertion-subjects-${subjectKind}`}
            value={subjectName}
            onChange={(event) => setSubjectName(event.target.value)}
            placeholder={subjectKind === "custom" ? "如：魔法本源" : tr("点开下拉选一张卡")}
            className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-1 outline-none focus:border-accent"
          />
          <datalist id={`assertion-subjects-${subjectKind}`}>
            {subjectOptions.map((name) => <option key={name} value={name} />)}
          </datalist>
        </div>
        <Select
          label={tr("谓词")}
          value={predicate}
          onChange={(event) => setPredicate(event.target.value)}
          options={predicateOptions.map((item) => ({ value: item.id, label: tr(item.label) }))}
        />
        <div>
          <label className="mb-1 block text-[11px] font-medium text-ink-3">{tr("值")}</label>
          <input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={tr("如：已封港")}
            className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-1 outline-none focus:border-accent"
          />
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3">
        <Select
          label={tr("锚定章节（可选）")}
          value={chapterId}
          onChange={(event) => setChapterId(event.target.value)}
          options={chapterOptions}
          hint={tr("锚定后必须抄一句该章正文原文：断言要有出处，才不是作者自说自话。")}
        />
        <div>
          <label className="mb-1 block text-[11px] font-medium text-ink-3">{tr("引文（逐字）")}</label>
          <input
            value={quote}
            onChange={(event) => setQuote(event.target.value)}
            disabled={!chapterId}
            placeholder={chapterId ? tr("从这一章正文里原样抄一句") : tr("先选章节")}
            className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-1 outline-none focus:border-accent disabled:opacity-50"
          />
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <Button variant="secondary" size="sm" icon={<Plus className="size-3.5" />} loading={saving} onClick={() => void add()}>
          {tr("签下这条断言")}
        </Button>
        <p className="text-[11px] text-ink-3">{tr("改值等于改设定：先停用旧断言，再签新的，系统不会替你二选一。")}</p>
      </div>
    </EditorSection>
  );
}
