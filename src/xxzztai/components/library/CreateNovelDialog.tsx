"use client";

import * as React from "react";
import { BookPlus } from "lucide-react";
import { Button, Dialog, Input, Select, Textarea } from "@/components/ui/kit";
import { apiPost, notifyDataChanged } from "@/lib/client/api";
import { DEFAULT_STYLE_BASELINE } from "@/lib/defaults";
import { isValidNovelWordGoal, MAX_NOVEL_WORD_GOAL } from "@/lib/novel-goal";
import { GENRES, type Novel } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { CoverPicker } from "./CoverPicker";

export interface CreateNovelDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated: (novel: Novel) => void;
}

const EMPTY_FORM = {
  title: "",
  genre: GENRES[0] as string,
  subtitle: "",
  synopsis: "",
  volumeTitle: "",
  /** 目标字数是字符串：空串表示"先不设"，不能和 0 混在一起 */
  wordGoal: "",
  coverKey: "ink",
  styleGuide: DEFAULT_STYLE_BASELINE,
};

/** 新建作品 Dialog：基本信息 + 可选的初始卷。 */
export function CreateNovelDialog({ open, onClose, onCreated }: CreateNovelDialogProps) {
  const tr = useT();
  const [form, setForm] = React.useState(EMPTY_FORM);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setForm(EMPTY_FORM);
    setError(null);
    setSaving(false);
  }, [open]);

  const update = <K extends keyof typeof EMPTY_FORM>(key: K, value: (typeof EMPTY_FORM)[K]) => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const submit = async () => {
    const title = form.title.trim();
    if (!title) {
      setError(tr("先给作品起个名字吧。"));
      return;
    }
    const goalRaw = form.wordGoal.trim();
    const wordGoal = Number(goalRaw);
    if (goalRaw && (!/^\d+$/.test(goalRaw) || !isValidNovelWordGoal(wordGoal))) {
      setError(
        tr("目标字数需为 0 至 {max} 的整数；填 0 可不设置。", {
          max: MAX_NOVEL_WORD_GOAL.toLocaleString(),
        }),
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const novel = await apiPost<Novel>("/api/novels", {
        title,
        genre: form.genre,
        subtitle: form.subtitle.trim(),
        synopsis: form.synopsis.trim(),
        coverKey: form.coverKey,
        styleGuide: form.styleGuide.trim(),
        ...(wordGoal > 0 ? { wordGoal } : {}),
      });
      const volumeTitle = form.volumeTitle.trim();
      if (volumeTitle) {
        await apiPost(`/api/volumes`, { novelId: novel.id, title: volumeTitle });
      }
      notifyDataChanged("novels");
      onCreated(novel);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("创建失败，请稍后再试。"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr("新建作品")}
      description={tr("先建一个容器，之后可以随时补大纲、设定与角色。")}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {tr("取消")}
          </Button>
          <Button variant="primary" icon={<BookPlus className="size-4" />} onClick={submit} loading={saving}>
            {tr("创建作品")}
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
          label={tr("书名")}
          autoFocus
          maxLength={80}
          value={form.title}
          onChange={(event) => update("title", event.target.value)}
          placeholder={tr("例如：雾港无灯")}
          error={error}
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
        <CoverPicker value={form.coverKey} onChange={(coverKey) => update("coverKey", coverKey)} />
        <Textarea
          label={tr("作品简介")}
          rows={4}
          value={form.synopsis}
          onChange={(event) => update("synopsis", event.target.value)}
          placeholder={tr("这本书讲什么？主角是谁？想写出什么感觉？")}
        />
        <Input
          label={tr("全书目标字数（可选）")}
          type="number"
          min={0}
          max={MAX_NOVEL_WORD_GOAL}
          step={1000}
          inputMode="numeric"
          value={form.wordGoal}
          onChange={(event) => update("wordGoal", event.target.value)}
          placeholder={tr("例如 300000；留空则不设目标")}
          hint={tr("设了目标，概览页会显示「写作目标」进度；之后在「编辑作品信息」里也能改。")}
        />
        <Textarea
          label={tr("写作风格基准")}
          rows={6}
          value={form.styleGuide}
          onChange={(event) => update("styleGuide", event.target.value)}
          hint={tr("写给 AI 的文风约定，预填了通用基线，可整段改写或清空；之后在「编辑作品信息」里随时调整。")}
          placeholder={tr("留空则不注入风格约定")}
        />
        <Input
          label={tr("初始卷（可选）")}
          maxLength={60}
          value={form.volumeTitle}
          onChange={(event) => update("volumeTitle", event.target.value)}
          placeholder={tr("例如：卷一 雾里寻铃")}
          hint={tr("留空则稍后在大纲里创建")}
        />
      </form>
    </Dialog>
  );
}
