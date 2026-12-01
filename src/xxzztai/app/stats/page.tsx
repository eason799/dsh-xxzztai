"use client";

import * as React from "react";
import { Download, Table2 } from "lucide-react";
import AppShell from "@/components/layout/AppShell";
import { Button, Card, Skeleton, useToast } from "@/components/ui/kit";
import { WritingPulse } from "@/components/library/WritingPulse";
import { localDateKey } from "@/components/library/WritingHeatmap";
import { BookShareTable } from "@/components/stats/BookShareTable";
import { GoalReviewCard } from "@/components/stats/GoalReviewCard";
import { MonthRecapCard } from "@/components/stats/MonthRecapCard";
import { ReaderMetricsPanel } from "@/components/stats/ReaderMetricsPanel";
import { YearReviewPanel } from "@/components/stats/YearReviewPanel";
import { downloadWritingCsv } from "@/components/stats/export";
import { apiGet, useApi, useDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { formatWords } from "@/lib/ui/cn";
import type { WritingHistory, WritingStats } from "@/lib/types";

interface NovelSummary {
  id: string;
  title: string;
  wordGoal: number;
  wordCount: number;
  deadline: string;
}

/**
 * 写作统计整页：年度日历、本月小结、目标达成、按作品。
 * 数据口径与弹窗完全一致（同一批接口、同一套组件），这里只是给足空间。
 */
export default function StatsPage() {
  const tr = useT();
  const { toast } = useToast();
  const [year, setYear] = React.useState(() => new Date().getFullYear());
  const [yearHistory, setYearHistory] = React.useState<WritingHistory | null>(null);
  const [monthHistory, setMonthHistory] = React.useState<WritingHistory | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");
  const [exporting, setExporting] = React.useState<"year" | "books" | null>(null);

  const statsApi = useApi<WritingStats>("/api/stats/writing");
  const novelsApi = useApi<{ items: NovelSummary[] }>("/api/novels");

  React.useEffect(() => {
    let alive = true;
    setLoading(true);
    setError("");
    Promise.all([
      apiGet<WritingHistory>(`/api/stats/writing/history?range=year&year=${year}`),
      apiGet<WritingHistory>("/api/stats/writing/history?range=month"),
    ])
      .then(([yearResult, monthResult]) => {
        if (!alive) return;
        setYearHistory(yearResult);
        setMonthHistory(monthResult);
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
  }, [year, tr]);

  useDataChanged(() => {
    void statsApi.refresh();
    void novelsApi.refresh();
  }, ["chapters", "novels"]);

  const exportCsv = async (kind: "year" | "books") => {
    setExporting(kind);
    try {
      const filename = await downloadWritingCsv(
        kind === "books" ? { kind: "books", range: "month" } : { kind: "buckets", range: "year", year },
      );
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

  const novels = novelsApi.data?.items ?? [];
  const totalWords = novels.reduce((sum, novel) => sum + (novel.wordCount ?? 0), 0);
  const today = localDateKey(new Date());

  return (
    <AppShell active="stats">
      <div className="mx-auto w-full max-w-6xl px-4 py-6 md:px-8 md:py-8">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-ink-3">Stats</p>
            <h1 className="mt-1.5 font-serif text-[26px] leading-tight text-ink sm:text-[30px]">{tr("写作统计")}</h1>
            <p className="mt-2 text-[12.5px] text-ink-3">
              {tr("{books} 部作品 · 累计 {words} 字", {
                books: novels.length,
                words: formatWords(totalWords),
              })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              icon={<Table2 className="size-3.5" />}
              loading={exporting === "books"}
              onClick={() => void exportCsv("books")}
            >
              {tr("导出按作品")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<Download className="size-3.5" />}
              loading={exporting === "year"}
              onClick={() => void exportCsv("year")}
            >
              {tr("导出年度 CSV")}
            </Button>
          </div>
        </header>

        <WritingPulse stats={statsApi.data ?? null} />

        {error ? (
          <p role="alert" className="mt-4 rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-[12px] text-danger">
            {tr("统计加载失败：{error}", { error })}
          </p>
        ) : null}

        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <Card className="p-4 sm:p-5">
              <h2 className="text-[13.5px] font-medium text-ink">{tr("年度回顾")}</h2>
              <div className="mt-3">
                {loading && !yearHistory ? (
                  <Skeleton className="h-64 w-full" />
                ) : yearHistory?.review ? (
                  <YearReviewPanel
                    review={yearHistory.review}
                    days={yearHistory.days ?? []}
                    year={year}
                    onYearChange={setYear}
                  />
                ) : (
                  <p className="text-[12px] text-ink-3">{tr("这段时间还没有记录。")}</p>
                )}
              </div>
            </Card>

            {monthHistory?.recap ? <MonthRecapCard recap={monthHistory.recap} /> : null}
          </div>

          <aside className="space-y-4">
            <GoalReviewCard
              books={novels.map((novel) => ({
                id: novel.id,
                title: novel.title,
                words: novel.wordCount ?? 0,
                wordGoal: novel.wordGoal,
                deadline: novel.deadline ?? "",
              }))}
              today={today}
            />
            {yearHistory ? <BookShareTable books={yearHistory.byNovel} /> : null}
          </aside>
        </div>

        <div className="mt-4">
          <ReaderMetricsPanel novels={novels.map((novel) => ({ id: novel.id, title: novel.title }))} />
        </div>
      </div>
    </AppShell>
  );
}
