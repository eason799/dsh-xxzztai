"use client";

/**
 * 作品概览页的「文风」卡片。
 *
 * 作品级文风设定（novel.styleGuide）会进入每次写作的上下文，但作者往往写不出可执行的约束。
 * 这里提供一条闭环：从一章已经写完的正文里提炼可执行的文风条目 →（旧设定存在时）与旧设定合并
 * → 由作者确认后写回 styleGuide。正文与章纲都不动。
 */
import * as React from "react";
import { Sparkles } from "lucide-react";
import { Badge, Button, Card, Dialog, Select, Spinner, useToast } from "@/components/ui/kit";
import { apiPatch, notifyDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { ChapterSummary, Novel } from "@/lib/types";
import { cn, formatWords } from "@/lib/ui/cn";
import { extractWritingStyle, mergeWritingStyle } from "./style-profile";

interface StyleProfileCardProps {
  novel: Novel;
  chapters: ChapterSummary[];
  onSaved: (novel: Novel) => void;
}

type Phase = "select" | "extracting" | "extracted" | "merging";

/** 「第一章 xxx」里已经带章序，下拉菜单直接显示标题与字数即可 */
function chapterLabel(chapter: ChapterSummary): string {
  return `${chapter.title} · ${formatWords(chapter.wordCount)}`;
}

export function StyleProfileCard({ novel, chapters, onSaved }: StyleProfileCardProps) {
  const tr = useT();
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [phase, setPhase] = React.useState<Phase>("select");
  const [chapterId, setChapterId] = React.useState("");
  const [text, setText] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);

  /** 正文不足 200 字提炼出来的风格不可靠，直接不给选 */
  const usable = React.useMemo(
    () => chapters.filter((chapter) => chapter.wordCount >= 200),
    [chapters],
  );

  const busy = phase === "extracting" || phase === "merging";
  const hasStyle = novel.styleGuide.trim().length > 0;

  const openDialog = () => {
    setPhase("select");
    setText("");
    setError(null);
    setChapterId(usable[0]?.id ?? "");
    setOpen(true);
  };

  const closeDialog = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    if (busy) return;
    setOpen(false);
  };

  const startExtract = async () => {
    if (!chapterId) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase("extracting");
    setText("");
    setError(null);
    const result = await extractWritingStyle(
      { novelId: novel.id, chapterId },
      { signal: controller.signal, onDelta: setText },
    );
    abortRef.current = null;
    if (controller.signal.aborted) {
      setPhase("select");
      return;
    }
    if (!result.ok || !result.text) {
      setError(result.error ?? tr("提炼失败，请重试"));
      setPhase("select");
      return;
    }
    setText(result.text);
    setPhase("extracted");
  };

  const stopExtract = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPhase("select");
  };

  const writeBack = async () => {
    const extracted = text.trim();
    if (!extracted) return;
    setPhase("merging");
    setError(null);
    try {
      let finalText = extracted;
      if (hasStyle) {
        const merged = await mergeWritingStyle(
          { novelId: novel.id, current: novel.styleGuide, extracted },
          {},
        );
        if (!merged.ok || !merged.text) throw new Error(merged.error ?? tr("合并文风失败"));
        finalText = merged.text;
      }
      const saved = await apiPatch<Novel>(`/api/novels/${novel.id}`, { styleGuide: finalText });
      onSaved(saved);
      notifyDataChanged("novels");
      toast({
        title: tr("文风设定已更新"),
        description: tr("之后每次写正文都会带上这段约束。"),
        tone: "success",
      });
      setOpen(false);
      setPhase("select");
      setText("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("写入失败，请稍后再试"));
      setPhase("extracted");
    }
  };

  const footer =
    phase === "extracting" ? (
      <>
        <Button variant="ghost" onClick={stopExtract}>{tr("停止")}</Button>
        <Button variant="primary" loading disabled>
          {tr("正在提炼")}
        </Button>
      </>
    ) : phase === "merging" ? (
      <>
        <Button variant="ghost" disabled>{tr("取消")}</Button>
        <Button variant="primary" loading>{tr("正在合并")}</Button>
      </>
    ) : phase === "extracted" ? (
      <>
        <Button variant="ghost" onClick={closeDialog}>{tr("取消")}</Button>
        <Button variant="ghost" onClick={() => void startExtract()}>{tr("重新提炼")}</Button>
        <Button variant="primary" icon={<Sparkles className="size-4" />} onClick={() => void writeBack()}>
          {tr("写入文风")}
        </Button>
      </>
    ) : (
      <>
        <Button variant="ghost" onClick={closeDialog}>{tr("取消")}</Button>
        <Button
          variant="primary"
          icon={<Sparkles className="size-4" />}
          disabled={!chapterId}
          onClick={() => void startExtract()}
        >
          {tr("开始提炼")}
        </Button>
      </>
    );

  return (
    <>
      <Card className="p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
            <Sparkles className="size-3.5 text-ink-3" aria-hidden />
            {tr("文风设定")}
          </h3>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[10.5px]"
            onClick={openDialog}
          >
            {tr("从正文提炼")}
          </Button>
        </div>
        <p
          className={cn(
            "mt-2 whitespace-pre-wrap text-[11px] leading-5",
            hasStyle ? "line-clamp-4 text-ink-2" : "text-ink-3",
          )}
        >
          {hasStyle
            ? novel.styleGuide
            : tr("还没有写文风设定。写完一章之后，可以从正文里提炼一组能直接用的约束。")}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {novel.pov ? <Badge tone="default">{novel.pov}</Badge> : null}
          {novel.forbiddenWords.slice(0, 3).map((word) => (
            <Badge key={word} tone="gold">{word}</Badge>
          ))}
        </div>
      </Card>

      <Dialog
        open={open}
        onClose={closeDialog}
        title={tr("提炼文风")}
        description={tr("选一章已经写完的正文当样本；提炼结果先给你确认，确认后才写回作品。")}
        width={620}
        footer={footer}
      >
        <div className="space-y-3">
          <Select
            label={tr("样本章节")}
            value={chapterId}
            disabled={busy}
            onChange={(event) => setChapterId(event.target.value)}
            options={
              usable.length > 0
                ? usable.map((chapter) => ({ value: chapter.id, label: chapterLabel(chapter) }))
                : [{ value: "", label: tr("还没有写满 200 字的章节") }]
            }
          />

          {phase === "extracting" ? (
            <div className="flex items-center gap-2 text-[12px] text-ink-2">
              <Spinner className="size-3.5" />
              {tr("正在读正文提炼行文风格…")}
            </div>
          ) : null}

          {phase === "merging" ? (
            <div className="flex items-center gap-2 text-[12px] text-ink-2">
              <Spinner className="size-3.5" />
              {tr("正在把提炼结果与现有文风设定合并…")}
            </div>
          ) : null}

          {text || phase === "extracting" ? (
            <div className="scroll-thin max-h-[280px] overflow-y-auto rounded-md border border-line bg-surface-2/40 p-3">
              <p className="whitespace-pre-wrap font-mono text-[11.5px] leading-6 text-ink-2">
                {text || tr("（等待模型输出）")}
              </p>
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-[11.5px] text-danger">{error}</p>
          ) : null}

          {phase === "extracted" && hasStyle ? (
            <p className="text-[10.5px] leading-5 text-ink-3">
              {tr("作品已有文风设定，点「写入文风」会先让模型把两者合并成一段，再覆盖保存。")}
            </p>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}
