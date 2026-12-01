"use client";

/**
 * 档案抽取队列条（P0-3）
 *
 * 定稿即入队，抽取在宿主内后台跑。这条只做两件事：
 * - 有活跃任务时轮询进度（排队 / 抽取中），完成或失败后广播 data-changed，让档案列表自己刷新；
 * - 失败的行列出原因，作者可以一键重试。
 * 没有活跃任务、也没有失败记录时整条隐藏，不占版面。
 */
import * as React from "react";
import { ChevronDown, ChevronUp, ListChecks, RotateCw } from "lucide-react";
import { IconButton, useToast } from "@/components/ui/kit";
import { apiPost, useApi, useDataChanged, notifyDataChanged } from "@/lib/client/api";
import { InlineError } from "@/components/outline/form-kit";
import { useT } from "@/lib/i18n";
import type { ArchiveJob } from "@/lib/archive-jobs";

interface ArchiveJobsResponse {
  items: ArchiveJob[];
  counts: { pending: number; running: number; failed: number; done: number };
}

export interface ArchiveJobBarProps {
  novelId: string;
}

const POLL_MS = 3500;

export function ArchiveJobBar({ novelId }: ArchiveJobBarProps) {
  const tr = useT();
  const { toast } = useToast();
  const [expanded, setExpanded] = React.useState(false);
  const [retrying, setRetrying] = React.useState<string | null>(null);
  const jobsApi = useApi<ArchiveJobsResponse>(`/api/novel/${encodeURIComponent(novelId)}/archive-jobs`);
  const refresh = React.useCallback(() => {
    void jobsApi.refresh();
  }, [jobsApi.refresh]);
  useDataChanged(refresh);

  const counts = jobsApi.data?.counts;
  const active = (counts?.pending ?? 0) + (counts?.running ?? 0);
  const failed = counts?.failed ?? 0;
  const prevActive = React.useRef(0);

  // 有任务在跑就轮询；跑完了广播一次数据变更，档案列表/体检条跟着刷新。
  React.useEffect(() => {
    if (active === 0) {
      if (prevActive.current > 0) {
        prevActive.current = 0;
        notifyDataChanged("archives");
        refresh();
      }
      return;
    }
    prevActive.current = active;
    const timer = window.setInterval(refresh, POLL_MS);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  const retry = async (job: ArchiveJob) => {
    setRetrying(job.id);
    try {
      await apiPost(`/api/archive-jobs/${encodeURIComponent(job.id)}/retry`);
      toast({ title: tr("已重新排队"), description: tr("第 {title} 章的档案会重新抽取。", { title: job.chapterTitle }), tone: "success" });
      await jobsApi.refresh();
    } catch (error) {
      toast({
        title: tr("重试失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setRetrying(null);
    }
  };

  if (jobsApi.error) {
    return (
      <div className="shrink-0 border-b border-line px-3 py-2">
        <InlineError message={tr("档案队列加载失败：{error}", { error: jobsApi.error })} onRetry={refresh} />
      </div>
    );
  }
  if (!jobsApi.data || (active === 0 && failed === 0)) return null;

  const failedJobs = jobsApi.data.items.filter((job) => job.status === "failed");

  return (
    <div className="shrink-0 border-b border-line">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] leading-5 text-ink-3">
          <ListChecks className="size-3.5 shrink-0 text-ink-4" aria-hidden />
          <span className="shrink-0 font-medium text-ink-2">{tr("档案队列")}</span>
          <span className="min-w-0 truncate text-ink-4">
            {counts?.running
              ? tr("抽取中 {count}", { count: counts.running })
              : counts?.pending
                ? tr("排队 {count}", { count: counts.pending })
                : null}
          </span>
        </p>
        {failed > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-gold/10 px-1.5 py-px text-[10.5px] tabular-nums text-gold">
            {tr("失败 {count}", { count: failed })}
          </span>
        ) : null}
        {failed > 0 ? (
          <IconButton
            label={expanded ? tr("收起失败详情") : tr("展开失败详情")}
            size="sm"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
          </IconButton>
        ) : null}
      </div>
      {expanded ? (
        <div className="space-y-1 px-3 pb-2">
          {failedJobs.map((job) => (
            <div key={job.id} className="flex items-start gap-2 rounded-md bg-surface-2/60 px-2 py-1.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[11.5px] leading-5 text-ink-2">{tr("《{title}》", { title: job.chapterTitle })}</p>
                <p className="text-[11px] leading-4 text-ink-4">{job.error}</p>
              </div>
              <button
                type="button"
                disabled={retrying === job.id}
                className="inline-flex shrink-0 items-center gap-1 text-[11px] text-accent transition-colors hover:text-ink disabled:opacity-50"
                onClick={() => void retry(job)}
              >
                <RotateCw className="size-3" aria-hidden />
                {tr("重试")}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
