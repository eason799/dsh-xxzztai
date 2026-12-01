"use client";

import * as React from "react";
import { RotateCcw, Save } from "lucide-react";
import { Button, Dialog, Input, Select, Textarea } from "@/components/ui/kit";
import { apiPatch, notifyDataChanged } from "@/lib/client/api";
import { DEFAULT_STYLE_BASELINE } from "@/lib/defaults";
import { isValidNovelWordGoal, MAX_NOVEL_WORD_GOAL } from "@/lib/novel-goal";
import { GENRES, NOVEL_STATUS_LABEL, type Novel, type NovelStatus } from "@/lib/types";
import { getXxzztaiLocale, useT } from "@/lib/i18n";
import { CoverPicker } from "./CoverPicker";

export interface EditNovelDialogProps {
  open: boolean;
  novel: Novel | undefined;
  focusField?: "title" | "wordGoal";
  onClose: () => void;
  onSaved: (novel: Novel) => void;
}

interface EditForm {
  title: string;
  subtitle: string;
  genre: string;
  synopsis: string;
  coverKey: string;
  wordGoal: string;
  deadline: string;
  platform: string;
  targetReader: string;
  benchmarkBooks: string;
  updateFreq: string;
  complianceWords: string;
  styleGuide: string;
  illustrationStyle: string;
  status: NovelStatus;
}

const EMPTY_FORM: EditForm = {
  title: "",
  subtitle: "",
  genre: GENRES[0] as string,
  synopsis: "",
  coverKey: "ink",
  wordGoal: "1000000",
  deadline: "",
  platform: "",
  targetReader: "",
  benchmarkBooks: "",
  updateFreq: "",
  complianceWords: "",
  styleGuide: "",
  illustrationStyle: "",
  status: "draft",
};

/** 对标作品在界面里是一行文本（「、」或逗号分隔），落库是 string[]。 */
function splitList(value: string): string[] {
  return value.split(/[、,，;；\n]/).map((item) => item.trim()).filter(Boolean);
}

function formFromNovel(novel: Novel | undefined): EditForm {
  if (!novel) return EMPTY_FORM;
  return {
    title: novel.title,
    subtitle: novel.subtitle,
    genre: novel.genre,
    synopsis: novel.synopsis,
    coverKey: novel.coverKey || "ink",
    wordGoal: String(novel.wordGoal),
    deadline: novel.deadline ?? "",
    platform: novel.platform ?? "",
    targetReader: novel.targetReader ?? "",
    benchmarkBooks: (novel.benchmarkBooks ?? []).join("、"),
    updateFreq: novel.updateFreq ?? "",
    complianceWords: (novel.complianceWords ?? []).join("\n"),
    styleGuide: novel.styleGuide ?? "",
    illustrationStyle: novel.illustrationStyle ?? "",
    status: novel.status,
  };
}

/** 作品信息编辑 Dialog：PATCH /api/novels/[novelId]。 */
export function EditNovelDialog({ open, novel, focusField = "title", onClose, onSaved }: EditNovelDialogProps) {
  const tr = useT();
  const [form, setForm] = React.useState<EditForm>(EMPTY_FORM);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Partial<Record<"title" | "wordGoal" | "deadline", string>>>({});
  const initializedNovelIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      initializedNovelIdRef.current = null;
      return;
    }
    const novelId = novel?.id ?? null;
    if (initializedNovelIdRef.current === novelId) return;
    initializedNovelIdRef.current = novelId;
    setForm(formFromNovel(novel));
    setError(null);
    setFieldErrors({});
    setSaving(false);
  }, [open, novel]);

  const update = <K extends keyof EditForm>(key: K, value: EditForm[K]) => {
    setForm((previous) => ({ ...previous, [key]: value }));
    setError(null);
    if (key === "title" || key === "wordGoal" || key === "deadline") {
      setFieldErrors((previous) => {
        const next = { ...previous };
        if (key === "title") delete next.title;
        else if (key === "wordGoal") delete next.wordGoal;
        else delete next.deadline;
        return next;
      });
    }
  };

  const submit = async () => {
    if (!novel) return;
    setFieldErrors({});
    setError(null);
    const title = form.title.trim();
    if (!title) {
      setFieldErrors({ title: tr("书名不能为空。") });
      return;
    }
    const wordGoalText = form.wordGoal.trim();
    const wordGoal = Number(wordGoalText);
    if (!/^\d+$/.test(wordGoalText) || !isValidNovelWordGoal(wordGoal)) {
      setFieldErrors({
        wordGoal: tr("目标字数需为 0 至 {max} 的整数；填 0 可不设置。", {
          max: MAX_NOVEL_WORD_GOAL.toLocaleString(getXxzztaiLocale() === "en" ? "en-US" : "zh-CN"),
        }),
      });
      return;
    }
    const deadline = form.deadline.trim();
    if (deadline && !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) {
      setFieldErrors({ deadline: tr("日期格式应为 YYYY-MM-DD。") });
      return;
    }
    setSaving(true);
    try {
      const updated = await apiPatch<Novel>(`/api/novels/${novel.id}`, {
        title,
        subtitle: form.subtitle.trim(),
        genre: form.genre,
        synopsis: form.synopsis.trim(),
        coverKey: form.coverKey,
        wordGoal,
        deadline,
        platform: form.platform.trim(),
        targetReader: form.targetReader.trim(),
        benchmarkBooks: splitList(form.benchmarkBooks),
        updateFreq: form.updateFreq.trim(),
        complianceWords: form.complianceWords.split(/\n/).map((item) => item.trim()).filter(Boolean),
        styleGuide: form.styleGuide,
        illustrationStyle: form.illustrationStyle.trim(),
        status: form.status,
      });
      notifyDataChanged("novels");
      onSaved(updated);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("保存失败，请稍后再试。"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr("编辑作品信息")}
      description={tr("书名、类型、简介、封面底色与全书目标字数会展示在作品信息中。")}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {tr("取消")}
          </Button>
          <Button variant="primary" icon={<Save className="size-4" />} onClick={submit} loading={saving}>
            {tr("保存修改")}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3.5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Input
          id="novel-title"
          label={tr("书名")}
          autoFocus={focusField === "title"}
          maxLength={80}
          value={form.title}
          onChange={(event) => update("title", event.target.value)}
          placeholder={tr("例如：雾港无灯")}
          error={fieldErrors.title}
        />
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Select
            label={tr("类型")}
            value={form.genre}
            onChange={(event) => update("genre", event.target.value)}
            options={GENRES.map((item) => ({ value: item, label: tr(item) }))}
          />
          <Input
            label={tr("一句话简介")}
            maxLength={120}
            value={form.subtitle}
            onChange={(event) => update("subtitle", event.target.value)}
            placeholder={tr("出现在封面与书架上")}
          />
        </div>
        <Select
          label={tr("作品状态")}
          value={form.status}
          onChange={(event) => update("status", event.target.value as NovelStatus)}
          options={(Object.keys(NOVEL_STATUS_LABEL) as NovelStatus[]).map((value) => ({
            value,
            label: tr(NOVEL_STATUS_LABEL[value]),
          }))}
          hint={tr("全书每章定稿后自动显示「已完结」，无需手动设置；这里设置的是草稿、连载与归档。")}
        />
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Input
            id="novel-word-goal"
            label={tr("全书目标字数")}
            hint={tr("0 表示不设置")}
            type="number"
            min={0}
            max={MAX_NOVEL_WORD_GOAL}
            step={1000}
            inputMode="numeric"
            autoFocus={focusField === "wordGoal"}
            value={form.wordGoal}
            onChange={(event) => update("wordGoal", event.target.value)}
            error={fieldErrors.wordGoal}
          />
          <Input
            label={tr("目标截止日期")}
            type="date"
            value={form.deadline}
            onChange={(event) => update("deadline", event.target.value)}
            hint={tr("留空表示不设截止，只按目标字数看进度")}
            error={fieldErrors.deadline}
          />
        </div>
        <CoverPicker value={form.coverKey} onChange={(coverKey) => update("coverKey", coverKey)} />
        <div className="space-y-3.5 rounded-lg border border-line/70 bg-surface-2/40 p-3">
          <div>
            <p className="text-[13px] font-medium text-ink-2">{tr("投稿与连载")}</p>
            <p className="mt-0.5 text-[11px] leading-relaxed text-ink-3">
              {tr("投稿口径会随上下文注入写作助手：平台尺度、给谁写、对标什么、多久更一次。")}
            </p>
          </div>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Input
              label={tr("投稿平台")}
              maxLength={40}
              value={form.platform}
              onChange={(event) => update("platform", event.target.value)}
              placeholder={tr("例如：起点中文网 / 番茄小说 / 自有渠道")}
            />
            <Input
              label={tr("更新节奏")}
              maxLength={40}
              value={form.updateFreq}
              onChange={(event) => update("updateFreq", event.target.value)}
              placeholder={tr("例如：日更 4000 字，周更 5 天")}
            />
          </div>
          <Textarea
            label={tr("目标读者")}
            rows={2}
            maxLength={400}
            value={form.targetReader}
            onChange={(event) => update("targetReader", event.target.value)}
            placeholder={tr("写给谁看：年龄、性别倾向、阅读习惯、雷点")}
          />
          <Input
            label={tr("对标作品")}
            maxLength={200}
            value={form.benchmarkBooks}
            onChange={(event) => update("benchmarkBooks", event.target.value)}
            hint={tr("用「、」或逗号分隔；给 AI 一个合格线的参照")}
          />
          <Textarea
            label={tr("过审追加词表")}
            rows={3}
            maxLength={2000}
            value={form.complianceWords}
            onChange={(event) => update("complianceWords", event.target.value)}
            placeholder={tr("一行一个。平台退稿时回传的词，粘进来就会参与全稿扫描")}
            hint={tr("只在记忆体检的过审扫描里生效，不写进正文提示词；填了就能在退稿后逐条复盘。")}
          />
        </div>
        <Textarea
          label={tr("作品简介")}
          rows={4}
          value={form.synopsis}
          onChange={(event) => update("synopsis", event.target.value)}
          placeholder={tr("这本书讲什么？主角是谁？想写出什么感觉？")}
        />
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-ink-2">{tr("写作风格基准")}</span>
            <Button
              variant="ghost"
              icon={<RotateCcw className="size-3.5" />}
              onClick={() => update("styleGuide", DEFAULT_STYLE_BASELINE)}
            >
              {tr("恢复默认基线")}
            </Button>
          </div>
          <Textarea
            rows={7}
            value={form.styleGuide}
            onChange={(event) => update("styleGuide", event.target.value)}
            hint={tr("写给 AI 的文风约定：视角、语言、节奏、镜头、对话与禁忌。随上下文注入写作助手，改完即生效。")}
            placeholder={tr("留空则不注入风格约定")}
          />
        </div>
        <Textarea
          label={tr("本书插画画风")}
          rows={3}
          maxLength={2000}
          value={form.illustrationStyle}
          onChange={(event) => update("illustrationStyle", event.target.value)}
          placeholder={tr("例如：冷寂克系废土，低饱和，广角远景，锈蚀金属质感")}
          hint={tr("留空沿用设置 → 图像生成里的默认画风；填了就只用于这本书的配图。")}
        />
        {error ? <p role="alert" className="text-[12px] text-danger">{error}</p> : null}
      </form>
    </Dialog>
  );
}
