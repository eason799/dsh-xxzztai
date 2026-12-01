"use client";

/**
 * 本章节奏（P1-1）
 *
 * 只读展示六项文本度量：当前章 vs 全书分布，以及 ±2σ 的离群章。
 * 全部由 GET /api/novel/:id/metrics 服务端算好，组件不算数、不改稿。
 */
import * as React from "react";
import { Activity, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { IconButton } from "@/components/ui/kit";
import { useApi } from "@/lib/client/api";
import { InlineError } from "@/components/outline/form-kit";
import { useT } from "@/lib/i18n";
import { useRailSection } from "./rail-section";
import {
  TEXT_METRIC_KEYS,
  TEXT_METRIC_LABEL,
  TEXT_METRIC_UNIT,
  type ChapterMetricRow,
  type NovelTextMetrics,
  type TextMetricKey,
} from "@/lib/ai/text-metrics";

export interface ChapterMetricsPanelProps {
  novelId: string;
  chapterId: string | null;
  onOpenChapter: (chapterId: string) => void;
}

function isNumber(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function ChapterMetricsPanel({ novelId, chapterId, onOpenChapter }: ChapterMetricsPanelProps) {
  const tr = useT();
  const [expanded, toggleExpanded] = useRailSection("metrics");
  const metricsApi = useApi<NovelTextMetrics>(`/api/novel/${encodeURIComponent(novelId)}/metrics`);
  const refresh = React.useCallback(() => {
    void metricsApi.refresh();
  }, [metricsApi.refresh]);

  const data = metricsApi.data;
  const row: ChapterMetricRow | undefined = chapterId
    ? data?.chapters.find((item) => item.chapterId === chapterId)
    : undefined;
  const outliers = data?.outliers ?? [];

  const valueOf = (key: TextMetricKey): number | undefined => {
    const value = row?.metrics[key];
    return isNumber(value) ? value : undefined;
  };

  return (
    <div className="shrink-0 border-b border-line">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] leading-5 text-ink-3">
          <Activity className="size-3.5 shrink-0 text-ink-4" aria-hidden />
          <span className="shrink-0 font-medium text-ink-2">{tr("本章节奏")}</span>
          {metricsApi.loading && !data ? (
            <span className="min-w-0 truncate text-ink-4">{tr("度量中…")}</span>
          ) : metricsApi.error ? (
            <span className="min-w-0 truncate text-danger">{tr("度量加载失败")}</span>
          ) : row ? (
            <span className="min-w-0 truncate text-ink-4">
              {tr("对话 {dialogue}% · 句长 {sentences} 字", {
                dialogue: valueOf("dialogueRatio") ?? 0,
                sentences: valueOf("avgSentenceLen") ?? 0,
              })}
            </span>
          ) : (
            <span className="min-w-0 truncate text-ink-4">{tr("打开章节后显示")}</span>
          )}
        </p>
        {!metricsApi.loading && !metricsApi.error && data ? (
          <div className="flex shrink-0 items-center gap-1">
            {row && (row.outlierMetrics.length > 0 || row.lengthOutlier) ? (
              <span className="inline-flex items-center gap-1 rounded bg-gold/10 px-1.5 py-px text-[10.5px] text-gold">
                {tr("离群")}
              </span>
            ) : null}
            {outliers.length > 0 ? (
              <span className="inline-flex items-center gap-1 rounded bg-surface-2 px-1.5 py-px text-[10.5px] tabular-nums text-ink-3">
                {tr("全书 {count} 章离群", { count: outliers.length })}
              </span>
            ) : null}
            <IconButton label={tr("刷新度量")} size="sm" onClick={refresh}>
              <RefreshCw className="size-3" />
            </IconButton>
            <IconButton
              label={expanded ? tr("收起度量") : tr("展开度量")}
              size="sm"
              onClick={toggleExpanded}
            >
              {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            </IconButton>
          </div>
        ) : null}
      </div>

      {expanded && data ? (
        <div className="max-h-[30vh] space-y-2 overflow-y-auto px-3 pb-2">
          <div className="grid grid-cols-3 gap-1.5">
            {TEXT_METRIC_KEYS.map((key) => {
              const value = valueOf(key);
              const dist = data.distribution[key];
              const out = row?.outlierMetrics.includes(key) ?? false;
              return (
                <div
                  key={key}
                  className={`rounded-md px-2 py-1.5 ${out ? "bg-gold/10" : "bg-surface-2/60"}`}
                >
                  <p className="text-[10.5px] leading-4 text-ink-4">{tr(TEXT_METRIC_LABEL[key])}</p>
                  <p className="text-[12px] leading-4 text-ink-1 tabular-nums">
                    {value ?? "—"}
                    {value !== undefined ? (
                      <span className="text-[10.5px] text-ink-4">{TEXT_METRIC_UNIT[key]}</span>
                    ) : null}
                  </p>
                  <p className="text-[10px] leading-4 text-ink-4 tabular-nums">
                    {tr("P10–P90 {low}–{high}", { low: dist.p10, high: dist.p90 })}
                  </p>
                </div>
              );
            })}
          </div>

          {row?.lengthOutlier ? (
            <p className="rounded-md bg-gold/10 px-2 py-1 text-[11px] leading-4 text-gold">
              {row.lengthOutlier === "short"
                ? tr("本章体量偏短：{chars} 字，低于全书中位数的 50%", { chars: row.metrics.charCount })
                : tr("本章体量偏长：{chars} 字，高于全书中位数的 200%", { chars: row.metrics.charCount })}
            </p>
          ) : null}

          {outliers.length > 0 ? (
            <div className="space-y-1">
              <p className="px-0.5 text-[10.5px] font-medium tracking-wide text-ink-4">
                {tr("全书离群章")}
              </p>
              {outliers.slice(0, 8).map((item) => (
                <div key={item.chapterId} className="flex items-start gap-2 rounded-md bg-surface-2/60 px-2 py-1.5">
                  <p className="min-w-0 flex-1 text-[11.5px] leading-5 text-ink-2">
                    <span className="font-medium text-ink-1">{item.title}</span>
                    <span className="text-ink-3">
                      {" · "}
                      {item.metrics.length
                        ? item.metrics.map((key) => tr(TEXT_METRIC_LABEL[key])).join(" / ")
                        : tr("体量")}
                    </span>
                  </p>
                  <button
                    type="button"
                    className="shrink-0 text-[11px] text-accent transition-colors hover:text-ink"
                    onClick={() => onOpenChapter(item.chapterId)}
                  >
                    {tr("查看")}
                  </button>
                </div>
              ))}
              {outliers.length > 8 ? (
                <p className="px-2 text-[10.5px] leading-4 text-ink-4">
                  {tr("另有 {count} 章", { count: outliers.length - 8 })}
                </p>
              ) : null}
            </div>
          ) : (
            <p className="px-2 py-1 text-[11.5px] leading-5 text-jade">{tr("全书节奏分布正常")}</p>
          )}

          <p className="px-0.5 pt-1 text-[10.5px] leading-4 text-ink-4">
            {tr("口径：非 AI 统计，只看形态不评价好坏；章数少于 5 章不标离群。")}
          </p>
        </div>
      ) : null}

      {metricsApi.error ? (
        <div className="px-3 pb-2">
          <InlineError message={tr("度量加载失败：{error}", { error: metricsApi.error })} onRetry={refresh} />
        </div>
      ) : null}
    </div>
  );
}
