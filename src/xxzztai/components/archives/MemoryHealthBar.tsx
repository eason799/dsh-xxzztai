"use client";

/**
 * 档案面板顶部「记忆体检」摘要条（F4）
 * 只读拉取 GET /api/novel/:novelId/health 的结构化报告：
 * - 折叠态：阻断 / 提醒 / 提示三档计数 + 重新体检按钮
 * - 展开态：逐条 issue（可跳转到对应章节或孤儿档案）与通过项清单
 * 报告由服务端 computeMemoryHealth 生成，这里只做展示与跳转，不修改任何数据。
 */
import * as React from "react";
import { Activity, ChevronDown, ChevronUp, RefreshCw, ShieldCheck } from "lucide-react";
import { IconButton } from "@/components/ui/kit";
import { useApi, useDataChanged } from "@/lib/client/api";
import type { HealthIssue, HealthSeverity, MemoryHealthReport } from "@/lib/ai/memory-health";
import { InlineError } from "@/components/outline/form-kit";
import { useT } from "@/lib/i18n";

/** 三档严重度的圆点配色（design tokens） */
const SEVERITY_DOT: Record<HealthSeverity, string> = {
  block: "bg-danger",
  warn: "bg-gold",
  info: "bg-accent",
};

export interface MemoryHealthBarProps {
  novelId: string;
  /** issue 跳转：打开对应章节的档案浮窗 */
  onOpenChapter: (chapterId: string) => void;
  /** issue 跳转：打开孤儿档案浮窗（章节已被删除的档案） */
  onOpenArchive: (archiveId: string) => void;
}

export function MemoryHealthBar({ novelId, onOpenChapter, onOpenArchive }: MemoryHealthBarProps) {
  const tr = useT();
  const [expanded, setExpanded] = React.useState(false);
  const healthApi = useApi<MemoryHealthReport>(`/api/novel/${encodeURIComponent(novelId)}/health`);
  const refreshHealth = React.useCallback(() => {
    void healthApi.refresh();
  }, [healthApi.refresh]);
  // 档案 / 章节 / 伏笔在其它面板或浮窗里变动后，自动重新体检。
  useDataChanged(refreshHealth);

  const report = healthApi.data;
  const issues = report?.issues ?? [];
  const passed = report?.passed ?? [];
  const counts = report?.counts ?? { block: 0, warn: 0, info: 0 };
  const totalIssues = counts.block + counts.warn + counts.info;
  const loading = healthApi.loading && !report;

  const openIssue = (issue: HealthIssue) => {
    if (!issue.action) return;
    if (issue.action.kind === "chapter") onOpenChapter(issue.action.id);
    else onOpenArchive(issue.action.id);
  };

  return (
    <div className="shrink-0 border-b border-line">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] leading-5 text-ink-3">
          <Activity className="size-3.5 shrink-0 text-ink-4" aria-hidden />
          <span className="shrink-0 font-medium text-ink-2">{tr("记忆体检")}</span>
          {loading ? (
            <span className="min-w-0 truncate text-ink-4">{tr("体检中…")}</span>
          ) : healthApi.error ? (
            <span className="min-w-0 truncate text-danger">{tr("体检报告加载失败")}</span>
          ) : totalIssues === 0 ? (
            <>
              <ShieldCheck className="size-3.5 shrink-0 text-jade" aria-hidden />
              <span className="min-w-0 truncate text-jade">{tr("体检通过，没有发现问题（只覆盖事实层与合规）")}</span>
            </>
          ) : null}
        </p>
        {!loading && !healthApi.error ? (
          <div className="flex shrink-0 items-center gap-1">
            {counts.block > 0 ? (
              <span className="inline-flex items-center gap-1 rounded bg-danger/10 px-1.5 py-px text-[10.5px] tabular-nums text-danger">
                <span className="size-1 rounded-full bg-danger" aria-hidden />
                {tr("阻断 {count}", { count: counts.block })}
              </span>
            ) : null}
            {counts.warn > 0 ? (
              <span className="inline-flex items-center gap-1 rounded bg-gold/10 px-1.5 py-px text-[10.5px] tabular-nums text-gold">
                <span className="size-1 rounded-full bg-gold" aria-hidden />
                {tr("提醒 {count}", { count: counts.warn })}
              </span>
            ) : null}
            {counts.info > 0 ? (
              <span className="inline-flex items-center gap-1 rounded bg-accent/10 px-1.5 py-px text-[10.5px] tabular-nums text-accent">
                <span className="size-1 rounded-full bg-accent" aria-hidden />
                {tr("提示 {count}", { count: counts.info })}
              </span>
            ) : null}
          </div>
        ) : null}
        {!loading && !healthApi.error ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <IconButton label={tr("重新体检")} size="sm" onClick={refreshHealth}>
              <RefreshCw className="size-3" />
            </IconButton>
            <IconButton
              label={expanded ? tr("收起") : tr("展开体检详情")}
              size="sm"
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            </IconButton>
          </div>
        ) : null}
      </div>
      {expanded && !loading && !healthApi.error ? (
        <div className="space-y-1 px-3 pb-2">
          {issues.map((issue, index) => (
            <div
              key={`${issue.code}-${index}`}
              className="flex items-start gap-2 rounded-md bg-surface-2/60 px-2 py-1.5"
            >
              <span
                className={`mt-1.5 size-1.5 shrink-0 rounded-full ${SEVERITY_DOT[issue.severity]}`}
                aria-hidden
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-[11.5px] leading-5 text-ink-2">
                  {tr(issue.message, issue.messageParams)}
                </p>
                {issue.details?.length ? (
                  <ul className="space-y-px">
                    {issue.details.map((detail, detailIndex) => (
                      <li key={detailIndex} className="truncate text-[11px] leading-4 text-ink-4">
                        · {detail}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              {issue.action ? (
                <button
                  type="button"
                  className="shrink-0 text-[11px] text-accent transition-colors hover:text-ink"
                  onClick={() => openIssue(issue)}
                >
                  {tr("查看")}
                </button>
              ) : null}
            </div>
          ))}
          {issues.length === 0 ? (
            <p className="px-2 py-1 text-[11.5px] leading-5 text-jade">{tr("体检通过，没有发现问题（只覆盖事实层与合规）")}</p>
          ) : null}
          {passed.length > 0 ? (
            <div className="space-y-0.5 pt-1">
              {passed.map((item, index) => (
                <p key={index} className="flex items-start gap-1.5 px-2 text-[11px] leading-5 text-ink-3">
                  <ShieldCheck className="mt-1 size-3 shrink-0 text-jade/70" aria-hidden />
                  <span className="min-w-0">{tr(item.message, item.messageParams)}</span>
                </p>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {healthApi.error ? (
        <div className="px-3 pb-2">
          <InlineError message={tr("体检报告加载失败：{error}", { error: healthApi.error })} onRetry={refreshHealth} />
        </div>
      ) : null}
    </div>
  );
}
