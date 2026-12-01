"use client";

/**
 * 读者数据与弃书点（手动录入平台后台的数字）。
 *
 * 平台只给一张单调下降的曲线，不给原因。这一层把「相邻两章掉了多少人」算出来，
 * 掉得最狠的那一章就是弃书点——作者才有机会回去看那一章到底哪里劝退。
 * 数字只能手录：没有平台 API 的时候，宁可让作者抄一次，也不假装有数据。
 */
import * as React from "react";
import { BarChart3, Save, Trash2 } from "lucide-react";
import { Badge, Button, Card, EmptyState, Select, Spinner, useToast } from "@/components/ui/kit";
import { apiDelete, apiGet, apiPut, notifyDataChanged } from "@/lib/client/api";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

interface ReaderPoint {
  chapterId: string;
  chapterTitle: string;
  chapterIndex: number;
  publishedAt: string;
  readers: number | null;
  completionRate: number | null;
  favorites: number | null;
  recordedAt: string;
  dropCount: number | null;
  dropRate: number | null;
}

interface ReaderCurve {
  points: ReaderPoint[];
  summary: {
    chapters: number;
    tracked: number;
    latestReaders: number | null;
    avgCompletion: number | null;
    worstChapterId: string;
    worstChapterTitle: string;
    worstDropRate: number | null;
  };
}

interface Draft {
  readers: string;
  completionRate: string;
  favorites: string;
}

export interface ReaderMetricsPanelProps {
  novels: { id: string; title: string }[];
}

function draftOf(point: ReaderPoint): Draft {
  return {
    readers: point.readers === null ? "" : String(point.readers),
    completionRate: point.completionRate === null ? "" : String(point.completionRate),
    favorites: point.favorites === null ? "" : String(point.favorites),
  };
}

export function ReaderMetricsPanel({ novels }: ReaderMetricsPanelProps) {
  const tr = useT();
  const { toast } = useToast();
  const [novelId, setNovelId] = React.useState<string>(novels[0]?.id ?? "");
  const [curve, setCurve] = React.useState<ReaderCurve | null>(null);
  const [drafts, setDrafts] = React.useState<Record<string, Draft>>({});
  const [loading, setLoading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    if (!novelId && novels[0]) setNovelId(novels[0].id);
  }, [novelId, novels]);

  const load = React.useCallback(async (id: string) => {
    if (!id) return;
    setLoading(true);
    setError("");
    try {
      const data = await apiGet<ReaderCurve>(`/api/reader-metrics?novelId=${encodeURIComponent(id)}`);
      setCurve(data);
      const next: Record<string, Draft> = {};
      for (const point of data.points) next[point.chapterId] = draftOf(point);
      setDrafts(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("读者数据加载失败"));
    } finally {
      setLoading(false);
    }
  }, [tr]);

  React.useEffect(() => {
    void load(novelId);
  }, [novelId, load]);

  const dirty = React.useMemo(() => {
    if (!curve) return [];
    return curve.points.filter((point) => {
      const draft = drafts[point.chapterId];
      if (!draft) return false;
      if (draft.readers.trim() === "" && point.readers === null) return false;
      return (
        draft.readers !== (point.readers === null ? "" : String(point.readers)) ||
        draft.completionRate !== (point.completionRate === null ? "" : String(point.completionRate)) ||
        draft.favorites !== (point.favorites === null ? "" : String(point.favorites))
      );
    });
  }, [curve, drafts]);

  const saveAll = async () => {
    if (!novelId || dirty.length === 0) return;
    setSaving(true);
    setError("");
    try {
      for (const point of dirty) {
        const draft = drafts[point.chapterId];
        if (!draft || draft.readers.trim() === "") {
          // 清空追读 = 撤掉这一章的录入，回到「没数据」而不是记成 0。
          await apiDelete(`/api/reader-metrics?novelId=${encodeURIComponent(novelId)}&chapterId=${encodeURIComponent(point.chapterId)}`);
          continue;
        }
        await apiPut("/api/reader-metrics", {
          novelId,
          chapterId: point.chapterId,
          readers: Number(draft.readers) || 0,
          completionRate: Number(draft.completionRate) || 0,
          favorites: Number(draft.favorites) || 0,
        });
      }
      toast({ title: tr("已保存读者数据"), tone: "success" });
      notifyDataChanged("reader-metrics");
      await load(novelId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("保存失败，请稍后再试。"));
    } finally {
      setSaving(false);
    }
  };

  const maxDrop = Math.max(1, ...(curve?.points.map((point) => point.dropRate ?? 0) ?? [0]));
  const summary = curve?.summary;

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <BarChart3 className="size-4 shrink-0 text-ink-3" aria-hidden />
          <p className="text-[13.5px] font-medium text-ink">{tr("读者数据与弃书点")}</p>
          {summary && summary.tracked > 0 ? (
            <span className="text-[11.5px] text-ink-3">
              {tr("已录 {tracked}/{chapters} 章", { tracked: summary.tracked, chapters: summary.chapters })}
            </span>
          ) : null}
        </div>
        <Select
          value={novelId}
          onChange={(event) => setNovelId(event.target.value)}
          options={novels.map((novel) => ({ value: novel.id, label: novel.title }))}
          aria-label={tr("选择作品")}
          className="w-40"
        />
        <Button
          variant="primary"
          size="sm"
          icon={<Save className="size-3.5" />}
          onClick={() => void saveAll()}
          disabled={dirty.length === 0 || saving}
          loading={saving}
        >
          {tr("保存本页")}
        </Button>
      </div>

      {summary && summary.tracked > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-ink-3">
          <span>{tr("最新章追读 {count}", { count: (summary.latestReaders ?? 0).toLocaleString() })}</span>
          <span>{tr("平均完读率 {percent}%", { percent: summary.avgCompletion ?? 0 })}</span>
          {summary.worstChapterTitle ? (
            <span className="text-danger">
              {tr("掉得最狠：第 {n} 章《{title}》（-{rate}%）", {
                n: curve?.points.find((point) => point.chapterId === summary.worstChapterId)?.chapterIndex ?? 0,
                title: summary.worstChapterTitle,
                rate: summary.worstDropRate ?? 0,
              })}
            </span>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-[12px] text-ink-3">
          <Spinner size="sm" /> {tr("读取中…")}
        </div>
      ) : curve && curve.points.length === 0 ? (
        <EmptyState icon={<BarChart3 className="size-5" />} title={tr("这本书还没有章节")} description={tr("先创建章节，再把平台后台的数字抄进来。")} />
      ) : curve ? (
        <div className="space-y-1.5">
          <div className="grid grid-cols-[1fr_repeat(3,84px)_1fr] items-center gap-2 px-1 text-[10.5px] uppercase tracking-wide text-ink-4">
            <span>{tr("章节")}</span>
            <span className="text-right">{tr("追读")}</span>
            <span className="text-right">{tr("完读率%")}</span>
            <span className="text-right">{tr("收藏")}</span>
            <span className="pl-2">{tr("本章流失")}</span>
          </div>
          {curve.points.map((point) => {
            const draft = drafts[point.chapterId] ?? draftOf(point);
            const isWorst = summary?.worstChapterId === point.chapterId && (point.dropRate ?? 0) > 0;
            return (
              <div
                key={point.chapterId}
                className={cn(
                  "grid grid-cols-[1fr_repeat(3,84px)_1fr] items-center gap-2 rounded-md px-1 py-1",
                  isWorst ? "bg-danger/5" : "hover:bg-surface-2/60",
                )}
              >
                <span className="min-w-0 truncate text-[12px] text-ink-2">
                  <span className="text-ink-4">{point.chapterIndex}.</span> {point.chapterTitle}
                  {point.publishedAt ? (
                    <Badge tone="jade" className="ml-1.5">
                      {tr("已发布")}
                    </Badge>
                  ) : null}
                </span>
                {(["readers", "completionRate", "favorites"] as const).map((key) => (
                  <input
                    key={key}
                    type="number"
                    min={0}
                    max={key === "completionRate" ? 100 : undefined}
                    inputMode="numeric"
                    value={draft[key]}
                    onChange={(event) =>
                      setDrafts((previous) => ({
                        ...previous,
                        [point.chapterId]: { ...draft, [key]: event.target.value },
                      }))
                    }
                    placeholder="–"
                    aria-label={`${point.chapterTitle} ${key}`}
                    className="h-7 w-full rounded border border-line bg-surface px-1.5 text-right text-[12px] tabular-nums text-ink outline-none focus:border-accent"
                  />
                ))}
                <span className="flex items-center gap-1.5 pl-2">
                  {point.dropRate === null ? (
                    <span className="text-[11px] text-ink-4">{tr("—")}</span>
                  ) : (
                    <>
                      <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                        <span
                          className={cn("block h-full rounded-full", isWorst ? "bg-danger" : "bg-gold/70")}
                          style={{ width: `${Math.min(100, Math.round(((point.dropRate ?? 0) / maxDrop) * 100))}%` }}
                        />
                      </span>
                      <span className={cn("w-12 shrink-0 text-right text-[11px] tabular-nums", isWorst ? "text-danger" : "text-ink-3")}>
                        {point.dropRate}%
                      </span>
                    </>
                  )}
                </span>
              </div>
            );
          })}
          <p className="flex items-start gap-1.5 px-1 pt-1 text-[11px] leading-5 text-ink-4">
            <Trash2 className="mt-1 size-3 shrink-0" aria-hidden />
            {tr("清空「追读」就撤掉这一章的录入；平台没有接口，数字只能手抄，但抄一次就能看出哪一章在掉人。")}
          </p>
        </div>
      ) : null}

      {error ? <p role="alert" className="text-[12px] text-danger">{error}</p> : null}
    </Card>
  );
}
