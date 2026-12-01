"use client";

/**
 * 「开写前对账卡」（P0-1）
 *
 * 打开一章就默认显示本章的账本：状态取自哪份档案、谁本章之前没有状态、
 * 被抑制的卡、到期伏笔、未决冲突、认知边界、空账。
 * 数据来自 GET /api/novel/:novelId/ledger?chapterId=...（服务端只读汇总），
 * 本组件只做展示与跳章，不修改任何数据。
 */
import * as React from "react";
import { BookOpenCheck, ChevronDown, ChevronUp, RefreshCw, ShieldCheck } from "lucide-react";
import { IconButton } from "@/components/ui/kit";
import { useApi, useDataChanged } from "@/lib/client/api";
import { InlineError } from "@/components/outline/form-kit";
import { useT } from "@/lib/i18n";
import { useRailSection } from "./rail-section";
import type { ChapterLedger, ChapterLedgerItem, ChapterLedgerSectionCode, ChapterLedgerTone } from "@/lib/ai/chapter-ledger";

const TONE_DOT: Record<ChapterLedgerTone, string> = {
  ok: "bg-jade",
  warn: "bg-gold",
  info: "bg-accent",
};

/** 分组的展示名（中文原文，由 tr() 翻译） */
const SECTION_TITLE: Record<ChapterLedgerSectionCode, string> = {
  STATUS_NO_ARCHIVE: "本书还没有档案",
  STATUS_MISSING: "本章之前没有状态",
  STATUS_HIDDEN: "被抑制的卡",
  FORESHADOW_DUE: "到期伏笔",
  FORESHADOW_LINKED: "本章章纲伏笔",
  CONFLICT_PENDING: "未决冲突",
  COGNITION_UPCOMING: "本章不该知道",
  WEAK_ARCHIVE: "空账（不进提示词）",
  COGNITION_FRESH: "本章才获知",
  STATUS_AVAILABLE: "状态取自哪份档案",
};

export interface ChapterLedgerPanelProps {
  novelId: string;
  chapterId: string | null;
  /** 点条目跳到对应章节（伏笔埋设章 / 有冲突的档案章 / 空账所在章） */
  onOpenChapter: (chapterId: string) => void;
}

export function ChapterLedgerPanel({ novelId, chapterId, onOpenChapter }: ChapterLedgerPanelProps) {
  const tr = useT();
  // 与其余三块「本章」面板共用手风琴：同时只展开一块，给 AI 面板留住高度
  const [expanded, toggleExpanded] = useRailSection("ledger", true);
  const url = chapterId
    ? `/api/novel/${encodeURIComponent(novelId)}/ledger?chapterId=${encodeURIComponent(chapterId)}`
    : null;
  const ledgerApi = useApi<ChapterLedger>(url, [chapterId]);
  const refresh = React.useCallback(() => {
    void ledgerApi.refresh();
  }, [ledgerApi.refresh]);
  // 档案抽取 / 伏笔增改 / 角色卡改动后，账本要跟着变。
  useDataChanged(refresh);

  const ledger = ledgerApi.data;
  const loading = ledgerApi.loading && !ledger;
  const counts = ledger?.counts;
  const attention = counts?.attention ?? 0;
  const statusTotal = (counts?.statusAvailable ?? 0) + (counts?.statusMissing ?? 0);

  const openItem = (item: ChapterLedgerItem) => {
    if (item.action?.kind === "chapter") onOpenChapter(item.action.id);
  };

  return (
    <div className="shrink-0 border-b border-line">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] leading-5 text-ink-3">
          <BookOpenCheck className="size-3.5 shrink-0 text-ink-4" aria-hidden />
          <span className="shrink-0 font-medium text-ink-2">{tr("本章账本")}</span>
          {loading ? (
            <span className="min-w-0 truncate text-ink-4">{tr("对账中…")}</span>
          ) : ledgerApi.error ? (
            <span className="min-w-0 truncate text-danger">{tr("账本加载失败")}</span>
          ) : !ledger ? null : attention === 0 ? (
            <>
              <ShieldCheck className="size-3.5 shrink-0 text-jade" aria-hidden />
              <span className="min-w-0 truncate text-jade">{tr("没有需要动笔前核对的事")}</span>
            </>
          ) : (
            <span className="min-w-0 truncate text-ink-4">
              {tr("{count} 项待核对", { count: attention })}
            </span>
          )}
        </p>
        {!loading && !ledgerApi.error && ledger ? (
          <div className="flex shrink-0 items-center gap-1">
            {statusTotal > 0 ? (
              <span className="inline-flex items-center gap-1 rounded bg-surface-2 px-1.5 py-px text-[10.5px] tabular-nums text-ink-3">
                {tr("状态 {available}/{total}", { available: counts?.statusAvailable ?? 0, total: statusTotal })}
              </span>
            ) : null}
            {(counts?.dueForeshadows ?? 0) > 0 ? (
              <span className="inline-flex items-center gap-1 rounded bg-gold/10 px-1.5 py-px text-[10.5px] tabular-nums text-gold">
                {tr("伏笔 {count}", { count: counts?.dueForeshadows })}
              </span>
            ) : null}
            {(counts?.conflicts ?? 0) > 0 ? (
              <span className="inline-flex items-center gap-1 rounded bg-gold/10 px-1.5 py-px text-[10.5px] tabular-nums text-gold">
                {tr("冲突 {count}", { count: counts?.conflicts })}
              </span>
            ) : null}
            <IconButton label={tr("刷新账本")} size="sm" onClick={refresh}>
              <RefreshCw className="size-3" />
            </IconButton>
            <IconButton
              label={expanded ? tr("收起账本") : tr("展开账本")}
              size="sm"
              onClick={toggleExpanded}
            >
              {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            </IconButton>
          </div>
        ) : null}
      </div>

      {expanded && !loading && !ledgerApi.error && ledger ? (
        <div className="max-h-[30vh] space-y-2 overflow-y-auto px-3 pb-2">
          {ledger.sections.length === 0 ? (
            <p className="px-2 py-1 text-[11.5px] leading-5 text-jade">{tr("没有需要动笔前核对的事")}</p>
          ) : (
            ledger.sections.map((sect) => (
              <div key={sect.code} className="space-y-1">
                <p className="px-0.5 text-[10.5px] font-medium tracking-wide text-ink-4">
                  {tr(SECTION_TITLE[sect.code])}
                </p>
                {sect.items.map((item, index) => {
                  const clickable = item.action?.kind === "chapter";
                  return (
                    <div
                      key={`${sect.code}-${index}`}
                      className="flex items-start gap-2 rounded-md bg-surface-2/60 px-2 py-1.5"
                    >
                      <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${TONE_DOT[item.tone]}`} aria-hidden />
                      <p className="min-w-0 flex-1 text-[11.5px] leading-5 text-ink-2">
                        <span className="font-medium text-ink-1">{tr(item.label)}</span>
                        <span className="text-ink-3"> · {tr(item.detail, item.detailParams)}</span>
                        {item.note ? (
                          <span className="block truncate text-[11px] leading-4 text-ink-4">{item.note}</span>
                        ) : null}
                      </p>
                      {clickable ? (
                        <button
                          type="button"
                          className="shrink-0 text-[11px] text-accent transition-colors hover:text-ink"
                          onClick={() => openItem(item)}
                        >
                          {tr("查看")}
                        </button>
                      ) : null}
                    </div>
                  );
                })}
                {sect.more > 0 ? (
                  <p className="px-2 text-[10.5px] leading-4 text-ink-4">{tr("另有 {count} 条", { count: sect.more })}</p>
                ) : null}
              </div>
            ))
          )}
          <p className="px-0.5 pt-1 text-[10.5px] leading-4 text-ink-4">
            {tr("口径：状态只看本章之前的档案，角色卡上的全书终态不顶账；空账与占位行不进提示词。")}
          </p>
        </div>
      ) : null}

      {ledgerApi.error ? (
        <div className="px-3 pb-2">
          <InlineError message={tr("账本加载失败：{error}", { error: ledgerApi.error })} onRetry={refresh} />
        </div>
      ) : null}
    </div>
  );
}
