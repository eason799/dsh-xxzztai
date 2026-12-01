"use client";

/**
 * 改稿影响面（档案浮窗顶部的只读投影）
 *
 * 改第 3 章的一句话，第 4–60 章的档案全部过期。作者此前只能看到一个「已过期 57」的计数，
 * 既不知道其中多少章已经发布，也不知道本章自己的档案、伏笔、正典事件全压在旧正文上。
 * 这张卡把这份清单摆出来，并且给一个显式动作：「重抽过期档案（N 章）」。
 * 重抽是逐章模型调用，所以要确认、可中止、显示进度——绝不后台静默开跑。
 */
import * as React from "react";
import { AlertTriangle, ChevronDown, RefreshCw, Square } from "lucide-react";
import { Button, ConfirmDialog, Progress, Skeleton, useToast } from "@/components/ui/kit";
import { notifyDataChanged, useApi } from "@/lib/client/api";
import type { EditImpact } from "@/lib/ai/edit-impact";
import { editImpactIsEmpty } from "@/lib/ai/edit-impact";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/ui/cn";
import { extractChapterArchive } from "./extract";

export interface EditImpactBlockProps {
  novelId: string;
  chapterId: string;
  /** 重抽结束后通知外层刷新档案列表 */
  onReextracted: () => void;
}

interface ReextractProgress {
  processed: number;
  total: number;
  done: number;
  failed: number;
}

export function EditImpactBlock({ novelId, chapterId, onReextracted }: EditImpactBlockProps) {
  const tr = useT();
  const { toast } = useToast();
  const impactApi = useApi<EditImpact>(`/api/chapters/${encodeURIComponent(chapterId)}/impact`);
  const impact = impactApi.data ?? null;

  const [expanded, setExpanded] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [progress, setProgress] = React.useState<ReextractProgress | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  const staleIds = impact?.staleChapterIds ?? [];

  const startReextract = async () => {
    if (!impact || staleIds.length === 0 || abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setConfirmOpen(false);
    setProgress({ processed: 0, total: staleIds.length, done: 0, failed: 0 });
    let done = 0;
    let failed = 0;
    try {
      for (const [position, id] of staleIds.entries()) {
        if (controller.signal.aborted) break;
        const result = await extractChapterArchive({ novelId, chapterId: id, signal: controller.signal });
        if (result.ok) done += 1;
        else if (!result.aborted) failed += 1;
        setProgress({ processed: position + 1, total: staleIds.length, done, failed });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setProgress(null);
      const aborted = controller.signal.aborted;
      if (done > 0) {
        await impactApi.refresh();
        onReextracted();
        notifyDataChanged("archives");
      }
      if (aborted) {
        toast({ title: tr("已中止重抽"), description: tr("本次完成 {done} 章。", { done }), tone: "default" });
      } else if (failed > 0) {
        toast({ title: tr("重抽完成，部分失败"), description: tr("成功 {done} 章，失败 {failed} 章：可在档案页逐章重试。", { done, failed }), tone: "error" });
      } else {
        toast({ title: tr("过期档案已重抽"), description: tr("成功 {done} 章。", { done }), tone: "success" });
      }
    }
  };

  if (impactApi.loading && !impact) {
    return <Skeleton className="mx-4 mt-3 h-9" />;
  }
  if (!impact || editImpactIsEmpty(impact)) return null;

  const { downstream, ownArchive, foreshadows, canonEvents } = impact;
  const summary = tr("后续 {n} 章中 {done} 章已定稿、{published} 章已发布", {
    n: downstream.chapters,
    done: downstream.done,
    published: downstream.published,
  });

  return (
    <div className="mx-4 mt-3 rounded-md border border-line bg-surface-2/40">
      <button
        type="button"
        className="flex w-full items-start gap-2 px-3 py-2 text-left"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
      >
        <AlertTriangle
          className={cn("mt-0.5 size-3.5 shrink-0", staleIds.length > 0 ? "text-gold" : "text-ink-4")}
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] font-medium text-ink-2">
            {tr("改稿影响面")}
            {staleIds.length > 0 ? (
              <span className="rounded bg-gold/15 px-1 py-px text-[10.5px] font-normal text-gold">
                {tr("过期档案 {n}", { n: staleIds.length })}
              </span>
            ) : null}
          </span>
          <span className="mt-0.5 block text-[11px] leading-5 text-ink-3">{summary}</span>
        </span>
        <ChevronDown className={cn("mt-0.5 size-3.5 shrink-0 text-ink-4 transition-transform", expanded && "rotate-180")} aria-hidden />
      </button>

      {expanded ? (
        <div className="space-y-1.5 border-t border-line px-3 py-2 text-[11px] leading-relaxed text-ink-3">
          {ownArchive ? (
            <p>
              {tr("本章档案：{status} · 冲突 {conflicts} 条", {
                status: tr(ownArchive.status === "stale" ? "已过期，需重抽" : ownArchive.status === "pending" ? "待确认" : "最新"),
                conflicts: ownArchive.openConflicts,
              })}
              <br />
              <span className="text-ink-4">
                {tr("其中的事实全部来自旧正文：人物状态 {characters} · 设定 {settings} · 总账 {ledger} · 时间线 {timeline} · 认知 {knowledge}", {
                  characters: ownArchive.facts.characterStates,
                  settings: ownArchive.facts.settingStates,
                  ledger: ownArchive.facts.ledger,
                  timeline: ownArchive.facts.timeline,
                  knowledge: ownArchive.facts.knowledge,
                })}
              </span>
            </p>
          ) : (
            <p>{tr("本章还没有档案：这一章改过什么，下游只能从正文里自己猜。")}</p>
          )}
          <p>
            {tr("后续档案：{stale} 份已过期、{fresh} 份仍最新、待确认冲突 {conflicts} 条", {
              stale: downstream.staleArchives,
              fresh: downstream.freshArchives,
              conflicts: downstream.openConflicts,
            })}
          </p>
          {foreshadows.planted.length > 0 || foreshadows.paid.length > 0 || canonEvents > 0 ? (
            <p>
              {foreshadows.planted.length > 0 ? tr("埋设在本章的伏笔：{titles}", { titles: foreshadows.planted.join("、") }) : null}
              {foreshadows.planted.length > 0 && (foreshadows.paid.length > 0 || canonEvents > 0) ? <br /> : null}
              {foreshadows.paid.length > 0 ? tr("回收到本章的伏笔：{titles}", { titles: foreshadows.paid.join("、") }) : null}
              {foreshadows.paid.length > 0 && canonEvents > 0 ? <br /> : null}
              {canonEvents > 0 ? tr("挂在本章的正典事件：{n} 条", { n: canonEvents }) : null}
            </p>
          ) : null}
          {staleIds.length > 0 ? (
            <div className="flex items-center justify-between gap-2 pt-0.5">
              <span className="min-w-0 text-[11px] text-ink-4">
                {progress
                  ? tr("重抽中 {done}/{total}", { done: progress.done, total: progress.total })
                  : tr("重抽会逐章调用模型，{n} 章约 {n} 次。", { n: staleIds.length })}
              </span>
              {progress ? (
                <button
                  type="button"
                  className="inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] text-danger transition-colors hover:bg-danger/10"
                  onClick={() => abortRef.current?.abort()}
                >
                  <Square className="size-2.5" aria-hidden />
                  {tr("中止")}
                </button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw className="size-3.5" />}
                  onClick={() => setConfirmOpen(true)}
                >
                  {tr("重抽过期档案（{n} 章）", { n: staleIds.length })}
                </Button>
              )}
            </div>
          ) : null}
          {progress ? <Progress value={progress.processed} max={Math.max(progress.total, 1)} tone="accent" className="mt-1 h-0.5" /> : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        title={tr("重抽过期档案？")}
        description={tr("将按章序逐章重抽 {n} 章的档案，每章一次模型调用；作者手动校订过的内容会被保留。随时可以中止。", { n: staleIds.length })}
        confirmText={tr("开始重抽")}
        onConfirm={() => void startReextract()}
        onClose={() => setConfirmOpen(false)}
      />
    </div>
  );
}
