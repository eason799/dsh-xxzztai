"use client";

import * as React from "react";
import { Download, ExternalLink, Table2 } from "lucide-react";
import { Button, Dialog, Segmented, Select, Skeleton, useToast } from "@/components/ui/kit";
import { apiGet } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { Novel, WritingHistory, WritingRange } from "@/lib/types";
import { BookShareTable } from "@/components/stats/BookShareTable";
import { MonthRecapCard } from "@/components/stats/MonthRecapCard";
import { WritingBars } from "@/components/stats/WritingBars";
import { YearReviewPanel } from "@/components/stats/YearReviewPanel";
import { downloadWritingCsv } from "@/components/stats/export";

export interface WritingHistoryDialogProps {
  open: boolean;
  onClose: () => void;
  novels: Pick<Novel, "id" | "title">[];
  /** 打开整页统计（弹窗只做快速查看） */
  onOpenFull?: () => void;
}

/**
 * 写作统计弹窗：日 / 周 / 月 / 年的快速查看。
 * 具体图表、年度面板、本月小结、按作品表都和整页统计共用同一套组件。
 */
export function WritingHistoryDialog({ open, onClose, novels, onOpenFull }: WritingHistoryDialogProps) {
  const tr = useT();
  const { toast } = useToast();
  const [range, setRange] = React.useState<WritingRange>("day");
  const [novelId, setNovelId] = React.useState("");
  const [year, setYear] = React.useState(() => new Date().getFullYear());
  const [data, setData] = React.useState<WritingHistory | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [exporting, setExporting] = React.useState<"buckets" | "books" | null>(null);

  React.useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    setLoading(true);
    setError("");
    const query = new URLSearchParams({ range });
    if (novelId) query.set("novelId", novelId);
    if (range === "year") query.set("year", String(year));
    apiGet<WritingHistory>(`/api/stats/writing/history?${query.toString()}`)
      .then((result) => {
        if (alive) setData(result);
      })
      .catch((cause: unknown) => {
        if (alive) setError(cause instanceof Error ? cause.message : tr("请稍后再试。"));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, range, novelId, year, tr]);

  const download = async (kind: "buckets" | "books") => {
    setExporting(kind);
    try {
      const filename = await downloadWritingCsv({
        kind,
        range,
        year,
        novelId: kind === "buckets" ? novelId || undefined : undefined,
      });
      toast({ title: tr("已导出统计"), description: filename, tone: "success" });
    } catch (cause) {
      toast({
        title: tr("导出失败"),
        description: cause instanceof Error ? cause.message : tr("请稍后再试。"),
        tone: "error",
      });
    } finally {
      setExporting(null);
    }
  };

  const buckets = data?.buckets ?? [];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr("写作统计")}
      description={tr("按天 / 周 / 月 / 年看更新量，也可以只看某一本书。")}
      width={720}
      footer={
        <>
          {onOpenFull ? (
            <Button variant="ghost" size="sm" icon={<ExternalLink className="size-3.5" />} onClick={onOpenFull}>
              {tr("打开完整统计")}
            </Button>
          ) : null}
          {novelId ? null : (
            <Button variant="ghost" size="sm" icon={<Table2 className="size-3.5" />} loading={exporting === "books"} onClick={() => void download("books")}>
              {tr("导出按作品")}
            </Button>
          )}
          <Button variant="secondary" size="sm" icon={<Download className="size-3.5" />} loading={exporting === "buckets"} onClick={() => void download("buckets")}>
            {tr("导出 CSV")}
          </Button>
          <Button size="sm" onClick={onClose}>
            {tr("关闭")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            options={[
              { value: "day", label: tr("按天") },
              { value: "week", label: tr("按周") },
              { value: "month", label: tr("按月") },
              { value: "year", label: tr("按年") },
            ]}
            value={range}
            onChange={(value) => setRange(value === "week" || value === "month" || value === "year" ? value : "day")}
          />
          <div className="min-w-[160px] flex-1">
            <Select
              aria-label={tr("按作品查看")}
              value={novelId}
              onChange={(event) => setNovelId(event.target.value)}
              options={[
                { value: "", label: tr("全部作品") },
                ...novels.map((novel) => ({ value: novel.id, label: novel.title })),
              ]}
            />
          </div>
        </div>

        {error ? (
          <p role="alert" className="text-[12px] text-danger">
            {tr("统计加载失败：{error}", { error })}
          </p>
        ) : null}

        {loading && !data ? (
          <Skeleton className="h-56 w-full" />
        ) : (
          <>
            {range === "month" && data?.recap ? <MonthRecapCard recap={data.recap} /> : null}

            {range === "year" && data?.review ? (
              <YearReviewPanel
                review={data.review}
                days={data.days ?? []}
                year={year}
                onYearChange={setYear}
                compact
              />
            ) : range === "year" ? null : (
              <WritingBars buckets={buckets} range={range} total={data?.total ?? 0} />
            )}

            {!novelId && data ? <BookShareTable books={data.byNovel} /> : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
