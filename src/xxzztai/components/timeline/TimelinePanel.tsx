"use client";

/**
 * 时间线 + 网格世界快照。
 *
 * 故事时间线把章节排布到「第几天 → 第几天」，世界快照则按固定间隔（默认 30 天）在网格点上
 * 记录那一刻的世界状态（世界观 / 角色 / 势力 / 关系 / 物品 / 事件）。写作时上下文会自动带上
 * 当前章节位置之前最近的一份快照，作者不必每次手动复述设定。
 *
 * 两个入口都在这里：概览页的摘要卡片，以及它打开的编辑对话框（间隔、起始日、章节排布、生成与删除）。
 */
import * as React from "react";
import { CalendarClock, Grid3x3, Trash2, Wand2 } from "lucide-react";
import { Badge, Button, Card, ConfirmDialog, Dialog, Input, Spinner, useToast } from "@/components/ui/kit";
import { apiDelete, apiGet, apiPatch, notifyDataChanged, streamSnapshotGenerate } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { Novel, StoryTimeline, TimelineFacts, TimelineChapterEntry, WorldSnapshot } from "@/lib/types";

interface TimelineResponse {
  timeline: StoryTimeline;
  facts: TimelineFacts;
}

interface SnapshotsResponse {
  items: WorldSnapshot[];
  facts: TimelineFacts;
}

/** 快照里的一段实体清单；空清单直接不渲染 */
function EntityList({ label, items }: { label: string; items: { name: string; desc: string }[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1">
      <div className="text-[11px] font-medium text-ink-3">{label}</div>
      <ul className="space-y-0.5 text-[12px] leading-relaxed text-ink-2">
        {items.map((item, index) => (
          <li key={`${item.name}-${index}`}>
            <span className="font-medium text-ink">{item.name}</span>
            {item.desc ? <span className="text-ink-2">：{item.desc}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function SnapshotBody({ snapshot }: { snapshot: WorldSnapshot }) {
  const tr = useT();
  return (
    <div className="space-y-3 rounded-md border border-line bg-surface-2/60 p-3">
      {snapshot.world ? <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-ink-2">{snapshot.world}</p> : null}
      {snapshot.summary ? <p className="text-[12px] leading-relaxed text-ink-3">{snapshot.summary}</p> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <EntityList label={tr("角色")} items={snapshot.characters} />
        <EntityList label={tr("势力")} items={snapshot.factions} />
        <EntityList label={tr("物品")} items={snapshot.items} />
      </div>
      {snapshot.relations.length > 0 ? (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-ink-3">{tr("关系")}</div>
          <ul className="space-y-0.5 text-[12px] leading-relaxed text-ink-2">
            {snapshot.relations.map((relation, index) => (
              <li key={index}>{relation}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {snapshot.events.length > 0 ? (
        <div className="space-y-1">
          <div className="text-[11px] font-medium text-ink-3">{tr("事件")}</div>
          <ul className="space-y-0.5 text-[12px] leading-relaxed text-ink-2">
            {snapshot.events.map((event, index) => (
              <li key={`${event.title}-${index}`}>
                <span className="text-ink-3">
                  {event.day === null ? tr("时间不详") : tr("第 {day} 天", { day: event.day })}
                </span>
                {` · ${event.title}`}
                {event.desc ? <span className="text-ink-2">：{event.desc}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

interface TimelineCardProps {
  novel: Novel;
}

/** 概览页卡片：只读摘要 + 打开编辑对话框 */
export function TimelineCard({ novel }: TimelineCardProps) {
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  const [facts, setFacts] = React.useState<TimelineFacts | null>(null);
  const [loading, setLoading] = React.useState(true);

  const load = React.useCallback(async () => {
    try {
      const data = await apiGet<TimelineResponse>(`/api/novels/${novel.id}/timeline`);
      setFacts(data.facts);
    } catch {
      setFacts(null);
    } finally {
      setLoading(false);
    }
  }, [novel.id]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const placed = facts ? facts.schedule.filter((entry) => entry.placed).length : 0;
  const total = facts ? facts.schedule.length : 0;

  return (
    <>
      <Card className="p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
              <CalendarClock className="h-3.5 w-3.5 text-ink-3" />
              {tr("时间线")}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-ink-3">
              {loading ? tr("读取中…") : tr("把章节排到故事天数上，按网格记录世界快照。")}
            </p>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[10.5px]"
            onClick={() => setOpen(true)}
          >
            {tr("打开")}
          </Button>
        </div>
        {facts ? (
          <div className="mt-2 space-y-1.5 text-[11px] text-ink-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone={placed > 0 ? "success" : "default"}>
                {tr("{placed}/{total} 章已排", { placed, total })}
              </Badge>
              <Badge>{tr("每 {days} 天一份", { days: facts.unitDays })}</Badge>
              {facts.snapshotDays.length > 0 ? (
                <Badge tone="accent">{tr("{count} 份快照", { count: facts.snapshotDays.length })}</Badge>
              ) : null}
            </div>
            <div className="flex items-center gap-1 text-ink-3">
              <Grid3x3 className="h-3 w-3" />
              {tr("故事已走到第 {day} 天", { day: facts.storyEnd })}
              {facts.latestSnapshotDay > 0
                ? tr("，最新快照在第 {day} 天", { day: facts.latestSnapshotDay })
                : tr("，还没有快照")}
            </div>
          </div>
        ) : null}
      </Card>
      <TimelineDialog novel={novel} open={open} onClose={() => setOpen(false)} onChanged={load} />
    </>
  );
}

interface TimelineDialogProps {
  novel: Novel;
  open: boolean;
  onClose: () => void;
  onChanged?: () => void;
}

interface DraftRow {
  chapterId: string;
  title: string;
  index: number;
  startDay: number;
  durationDays: number;
  hasMaterial: boolean;
}

function toDraftRows(facts: TimelineFacts): DraftRow[] {
  return facts.schedule.map((entry: TimelineChapterEntry) => ({
    chapterId: entry.chapterId,
    title: entry.title,
    index: entry.index,
    startDay: entry.startDay,
    durationDays: entry.durationDays,
    hasMaterial: entry.hasMaterial,
  }));
}

export function TimelineDialog({ novel, open, onClose, onChanged }: TimelineDialogProps) {
  const tr = useT();
  const { toast } = useToast();
  const [loading, setLoading] = React.useState(true);
  const [timeline, setTimeline] = React.useState<StoryTimeline | null>(null);
  const [facts, setFacts] = React.useState<TimelineFacts | null>(null);
  const [snapshots, setSnapshots] = React.useState<WorldSnapshot[]>([]);
  const [rows, setRows] = React.useState<DraftRow[]>([]);
  const [unitInput, setUnitInput] = React.useState("");
  const [originInput, setOriginInput] = React.useState("");
  const [savingSettings, setSavingSettings] = React.useState(false);
  const [savingRows, setSavingRows] = React.useState(false);
  const [running, setRunning] = React.useState(false);
  const [log, setLog] = React.useState<string[]>([]);
  const [expanded, setExpanded] = React.useState<number | null>(null);
  const [pending, setPending] = React.useState<{ kind: "day"; day: number } | { kind: "all" } | null>(null);
  const abortRef = React.useRef<AbortController | null>(null);

  const apply = React.useCallback((data: TimelineResponse, options?: { items?: WorldSnapshot[]; keepRows?: boolean }) => {
    setTimeline(data.timeline);
    setFacts(data.facts);
    if (!options?.keepRows) setRows(toDraftRows(data.facts));
    setUnitInput(String(data.timeline.unitDays));
    setOriginInput(data.timeline.origin);
    if (options?.items) setSnapshots(options.items);
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const [timelineData, snapshotData] = await Promise.all([
        apiGet<TimelineResponse>(`/api/novels/${novel.id}/timeline`),
        apiGet<SnapshotsResponse>(`/api/novels/${novel.id}/snapshots`),
      ]);
      apply(timelineData, { items: snapshotData.items });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setLoading(false);
    }
  }, [apply, novel.id, toast]);

  React.useEffect(() => {
    if (open) void load();
  }, [open, load]);

  React.useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      setRunning(false);
      setLog([]);
      setExpanded(null);
      setPending(null);
    }
  }, [open]);

  const dirtyRows = React.useMemo(() => {
    if (!facts) return false;
    return rows.some((row, index) => {
      const base = facts.schedule[index];
      if (!base) return true;
      return row.startDay !== base.startDay || row.durationDays !== base.durationDays;
    });
  }, [rows, facts]);

  const settingsDirty = Boolean(facts) &&
    (unitInput.trim() !== String(timeline?.unitDays ?? facts?.unitDays) || originInput.trim() !== (timeline?.origin ?? ""));

  const saveSettings = async () => {
    setSavingSettings(true);
    try {
      const data = await apiPatch<TimelineResponse>(`/api/novels/${novel.id}/timeline`, {
        unitDays: Number(unitInput),
        origin: originInput.trim(),
      });
      apply(data, { keepRows: true });
      onChanged?.();
      toast({ title: tr("时间线设置已保存"), description: tr("改间隔后，已有快照不会自动挪位。"), tone: "success" });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setSavingSettings(false);
    }
  };

  const saveRows = async () => {
    setSavingRows(true);
    try {
      const data = await apiPatch<TimelineResponse>(`/api/novels/${novel.id}/timeline`, {
        schedule: rows.map((row) => ({
          chapterId: row.chapterId,
          startDay: row.startDay,
          durationDays: row.durationDays,
        })),
      });
      apply(data);
      notifyDataChanged("chapters");
      onChanged?.();
      toast({ title: tr("章节排布已保存"), tone: "success" });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setSavingRows(false);
    }
  };

  const autoPlace = async () => {
    setSavingRows(true);
    try {
      const data = await apiPatch<TimelineResponse>(`/api/novels/${novel.id}/timeline`, { autoPlace: true });
      apply(data);
      notifyDataChanged("chapters");
      onChanged?.();
      toast({ title: tr("已按卷章顺序重排"), tone: "success" });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setSavingRows(false);
    }
  };

  const generate = async () => {
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setLog([]);
    let failure: string | null = null;
    try {
      await streamSnapshotGenerate(
        { novelId: novel.id, targetDay: facts?.storyEnd },
        {
          signal: controller.signal,
          onEvent: (event) => {
            if (event.type === "stage") setLog((prev) => [...prev, event.label]);
            if (event.type === "error") failure = event.message;
          },
        },
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        failure = error instanceof Error ? error.message : String(error);
      }
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
    if (failure) {
      setLog((prev) => [...prev, tr("生成中断：{message}", { message: failure })]);
      toast({ title: failure, tone: "error" });
    } else {
      toast({ title: tr("世界快照已更新"), description: tr("写作时会自动带上离本章最近的一份。"), tone: "success" });
    }
    await load();
    onChanged?.();
  };

  const removeSnapshots = async () => {
    if (!pending) return;
    try {
      const data = await apiDelete<SnapshotsResponse>(
        `/api/novels/${novel.id}/snapshots`,
        pending.kind === "day" ? { day: pending.day } : {},
      );
      setSnapshots(data.items);
      setFacts(data.facts);
      onChanged?.();
      toast({ title: tr("快照已删除"), tone: "success" });
    } catch (error) {
      toast({ title: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setPending(null);
    }
  };

  const targetDay = facts ? Math.floor(facts.storyEnd / Math.max(1, facts.unitDays)) * Math.max(1, facts.unitDays) : 0;
  const upToDate = facts ? facts.latestSnapshotDay >= targetDay && targetDay > 0 : false;

  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title={tr("时间线 · 世界快照")}
        description={tr("章节排到故事天数上；世界快照按固定间隔记录那一刻的设定。")}
        width={760}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {tr("关闭")}
            </Button>
            <Button onClick={generate} loading={running} disabled={loading || !facts || facts.storyEnd <= 0 || upToDate}>
              <Wand2 className="h-3.5 w-3.5" />
              {upToDate ? tr("快照已是最新") : tr("补齐快照到第 {day} 天", { day: targetDay })}
            </Button>
          </>
        }
      >
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <Spinner />
          </div>
        ) : (
          <div className="max-h-[68vh] space-y-5 overflow-auto pr-1">
            <section className="space-y-2">
              <div className="text-[12px] font-medium text-ink">{tr("网格")}</div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  label={tr("快照间隔（天）")}
                  type="number"
                  min={1}
                  max={3650}
                  value={unitInput}
                  onChange={(event) => setUnitInput(event.target.value)}
                  hint={tr("每满这么多天，网格上就该有一份快照。")}
                />
                <Input
                  label={tr("故事第 0 天")}
                  type="date"
                  value={originInput}
                  onChange={(event) => setOriginInput(event.target.value)}
                  hint={tr("留空则只按天数计。")}
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-ink-3">
                  {tr("故事走到第 {day} 天，最新快照在第 {day2} 天。", {
                    day: facts?.storyEnd ?? 0,
                    day2: facts?.latestSnapshotDay ?? 0,
                  })}
                </span>
                <Button size="sm" onClick={saveSettings} loading={savingSettings} disabled={!settingsDirty}>
                  {tr("保存设置")}
                </Button>
              </div>
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[12px] font-medium text-ink">{tr("章节排布")}</div>
                <div className="flex items-center gap-1.5">
                  <Button size="sm" variant="ghost" onClick={autoPlace} loading={savingRows} disabled={running}>
                    {tr("按顺序排布")}
                  </Button>
                  <Button size="sm" onClick={saveRows} loading={savingRows} disabled={!dirtyRows || running}>
                    {tr("保存排布")}
                  </Button>
                </div>
              </div>
              {rows.length === 0 ? (
                <p className="text-[12px] text-ink-3">{tr("这部作品还没有章节。")}</p>
              ) : (
                <div className="max-h-56 overflow-auto rounded-md border border-line">
                  <table className="w-full text-[11.5px]">
                    <thead className="sticky top-0 bg-surface-2 text-ink-3">
                      <tr>
                        <th className="px-2 py-1.5 text-left font-medium">{tr("章节")}</th>
                        <th className="w-20 px-2 py-1.5 text-left font-medium">{tr("起始天")}</th>
                        <th className="w-20 px-2 py-1.5 text-left font-medium">{tr("跨度")}</th>
                        <th className="w-16 px-2 py-1.5 text-left font-medium">{tr("结束天")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row, index) => {
                        const placed = row.startDay >= 0;
                        const span = row.durationDays > 0 ? row.durationDays : 1;
                        const lastDay = row.startDay + span - 1;
                        return (
                          <tr key={row.chapterId} className="border-t border-line">
                            <td className="max-w-[240px] truncate px-2 py-1" title={row.title}>
                              {row.title}
                              {row.hasMaterial ? null : <span className="ml-1 text-ink-3">{tr("（空章）")}</span>}
                            </td>
                            <td className="px-2 py-1">
                              <input
                                className="w-16 rounded border border-line bg-surface px-1 py-0.5 text-[11.5px] text-ink outline-none focus:border-accent"
                                type="number"
                                min={-1}
                                value={row.startDay < 0 ? "" : row.startDay}
                                placeholder={tr("未排")}
                                onChange={(event) => {
                                  const raw = event.target.value;
                                  const value = raw === "" ? -1 : Math.max(-1, Math.round(Number(raw)));
                                  setRows((prev) =>
                                    prev.map((item, itemIndex) =>
                                      itemIndex === index ? { ...item, startDay: value } : item,
                                    ),
                                  );
                                }}
                              />
                            </td>
                            <td className="px-2 py-1">
                              <input
                                className="w-16 rounded border border-line bg-surface px-1 py-0.5 text-[11.5px] text-ink outline-none focus:border-accent"
                                type="number"
                                min={0}
                                value={row.durationDays || ""}
                                placeholder="1"
                                onChange={(event) => {
                                  const raw = event.target.value;
                                  const value = raw === "" ? 0 : Math.max(0, Math.round(Number(raw)));
                                  setRows((prev) =>
                                    prev.map((item, itemIndex) =>
                                      itemIndex === index ? { ...item, durationDays: value } : item,
                                    ),
                                  );
                                }}
                              />
                            </td>
                            <td className="px-2 py-1 text-ink-3">{placed ? lastDay : "—"}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="text-[11px] leading-relaxed text-ink-3">
                {tr("起始天填 -1 表示未排；一份快照只读它覆盖范围内结束的章节，不会被两份快照重复读。")}
              </p>
              <p className="text-[11px] leading-relaxed text-ink-3">
                {tr("「按顺序排布」让每章默认占一个快照间隔。")}
              </p>
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[12px] font-medium text-ink">
                  {tr("世界快照（{count}）", { count: snapshots.length })}
                </div>
                {snapshots.length > 0 ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setPending({ kind: "all" })}
                    disabled={running}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {tr("清空")}
                  </Button>
                ) : null}
              </div>
              {snapshots.length === 0 ? (
                <p className="text-[12px] text-ink-3">{tr("还没有快照。排好章节后点上面的「补齐快照」。")}</p>
              ) : (
                <div className="space-y-1.5">
                  {snapshots.map((snapshot) => (
                    <div key={snapshot.id} className="rounded-md border border-line">
                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
                        <button
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px] text-ink"
                          onClick={() => setExpanded((prev) => (prev === snapshot.day ? null : snapshot.day))}
                          aria-expanded={expanded === snapshot.day}
                        >
                          <span className="font-medium">{tr("第 {day} 天", { day: snapshot.day })}</span>
                          <Badge tone={snapshot.source === "ai" ? "accent" : "default"}>
                            {snapshot.source === "ai"
                              ? tr("模型生成")
                              : snapshot.source === "carry"
                                ? tr("沿用上一版")
                                : tr("手工")}
                          </Badge>
                          <span className="truncate text-[11px] text-ink-3">
                            {tr("{characters} 角色 · {events} 事件", {
                              characters: snapshot.characters.length,
                              events: snapshot.events.length,
                            })}
                          </span>
                        </button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5 text-[10.5px]"
                          onClick={() => setPending({ kind: "day", day: snapshot.day })}
                          disabled={running}
                          aria-label={tr("删除这一天的快照")}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                      {expanded === snapshot.day ? (
                        <div className="border-t border-line p-2.5">
                          <SnapshotBody snapshot={snapshot} />
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
              {log.length > 0 ? (
                <div className="max-h-32 overflow-auto rounded-md border border-line bg-surface-2/60 p-2 text-[11px] leading-relaxed text-ink-3">
                  {log.map((line, index) => (
                    <div key={index}>{line}</div>
                  ))}
                </div>
              ) : null}
            </section>
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        open={pending !== null}
        title={pending?.kind === "all" ? tr("清空全部世界快照？") : tr("删除第 {day} 天的快照？", { day: pending && pending.kind === "day" ? pending.day : 0 })}
        description={tr("删除后写作时不再带这份快照，可以重新生成。")}
        danger
        onConfirm={removeSnapshots}
        onClose={() => setPending(null)}
      />
    </>
  );
}
