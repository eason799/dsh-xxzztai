"use client";

/**
 * 章节封存版本——定稿那一刻的正文快照，追加写、只增不改。
 *
 * 这里不提供任何编辑入口：封存一旦写进库就只读。界面能做的是
 * 「封一份」「看哈希」「复算一遍证明没被改过」「看它还是不是当前正文」。
 */
import * as React from "react";
import { Badge, Button, Card, Select, useToast } from "@/components/ui/kit";
import { apiGet, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { stripChapterNumber } from "@/components/outline/form-kit";

interface SealSummary {
  id: string;
  chapterId: string | null;
  chapterTitle: string;
  contentHash: string;
  wordCount: number;
  note: string;
  sealedAt: string;
  integrity: "ok" | "tampered";
}

interface SealDetail {
  seal: SealSummary & { content: string };
  integrity: "ok" | "tampered";
  drift: "current" | "drifted" | "orphan";
  chapterStatus: string | null;
  chapterUpdatedAt: string | null;
}

export function ChapterSealsSection({
  novelId,
  chapters,
}: {
  novelId: string;
  chapters: { id: string; orderIndex: number; title: string }[];
}) {
  const tr = useT();
  const { toast } = useToast();
  const listApi = useApi<{ items: SealSummary[] }>(`/api/seals?novelId=${novelId}`);
  const seals = listApi.data?.items ?? [];

  const [chapterId, setChapterId] = React.useState("");
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [openId, setOpenId] = React.useState("");
  const [detail, setDetail] = React.useState<SealDetail | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);

  const chapterOptions = chapters.map((chapter) => ({
    value: chapter.id,
    label: tr("第 {order} 章 · {title}", {
      order: chapter.orderIndex + 1,
      title: stripChapterNumber(chapter.title, tr),
    }),
  }));

  const seal = async () => {
    if (!chapterId) {
      toast({ title: tr("先选一章"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      const result = await apiPost<{ seal: SealSummary; supersedes: SealSummary | null }>("/api/seals", {
        novelId,
        chapterId,
        note: note.trim(),
      });
      toast({
        title: tr("已封存这一版"),
        description: result.seal.contentHash.slice(0, 12),
        tone: "success",
      });
      setNote("");
      await listApi.refresh();
      notifyDataChanged("seals");
    } catch (err) {
      // 内容没变时 409：封存的不是「操作成功」，而是「这一版确实是一个新版本」
      toast({ title: tr("没有封存"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const open = async (sealId: string) => {
    setOpenId(sealId);
    setDetail(null);
    setDetailLoading(true);
    try {
      const result = await apiGet<SealDetail>(`/api/seals/${sealId}`);
      setDetail(result);
    } catch (err) {
      toast({ title: tr("读取封存失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setDetailLoading(false);
    }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-serif text-[16px] text-ink">{tr("章节封存版本")}</h2>
        <p className="text-[11px] text-ink-3">{tr("封存是定稿那一刻的正文快照：入库即算 sha256，之后不能改、不能删；改稿后再封一次，旧的那一份留着当证据。")}</p>
      </div>

      <div className="mt-3 space-y-1.5">
        {seals.length === 0 ? (
          <p className="text-[11px] text-ink-3">{tr("还没有封存。挑一章已定稿的正文封一份，之后正文再改，也能证明当时那一版长什么样。")}</p>
        ) : (
          seals.map((item) => (
            <div key={item.id} className="rounded-lg border border-line px-3 py-2 text-[12px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink-1">{item.chapterTitle || tr("（章节已删除）")}</span>
                <Badge tone={item.integrity === "ok" ? "jade" : "danger"}>
                  {item.integrity === "ok" ? tr("哈希一致") : tr("内容被改过")}
                </Badge>
                <span className="text-ink-4">{tr("{words} 字", { words: item.wordCount })}</span>
                <span className="font-mono text-[10.5px] text-ink-4">{item.contentHash.slice(0, 12)}</span>
                <span className="text-ink-4">{item.sealedAt.slice(0, 16).replace("T", " ")}</span>
                {item.note ? <span className="text-ink-4">{item.note}</span> : null}
                <span className="ml-auto">
                  <Button variant="ghost" size="sm" onClick={() => void open(item.id)} loading={openId === item.id && detailLoading}>
                    {tr("查看与校验")}
                  </Button>
                </span>
              </div>
              {openId === item.id && detail ? (
                <div className="mt-2 rounded-md border border-line bg-surface-2/40 p-2.5">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <Badge tone={detail.integrity === "ok" ? "jade" : "danger"}>
                      {detail.integrity === "ok" ? tr("复算哈希一致：封存没被改过") : tr("复算哈希不一致：封存被改过")}
                    </Badge>
                    <Badge tone={detail.drift === "current" ? "jade" : detail.drift === "drifted" ? "gold" : "default"}>
                      {detail.drift === "current" ? tr("就是当前正文") : detail.drift === "drifted" ? tr("正文此后改过") : tr("章节已不存在")}
                    </Badge>
                    {detail.drift === "drifted" && detail.chapterUpdatedAt ? (
                      <span className="text-ink-4">{tr("正文最近更新 {time}", { time: detail.chapterUpdatedAt.slice(0, 16).replace("T", " ") })}</span>
                    ) : null}
                  </div>
                  <p className="mt-1.5 break-all font-mono text-[10px] text-ink-4">sha256: {detail.seal.contentHash}</p>
                  <div className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-surface p-2 text-[11.5px] leading-6 text-ink-2">
                    {detail.seal.content}
                  </div>
                </div>
              ) : null}
            </div>
          ))
        )}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3">
        <Select
          label={tr("封存哪一章")}
          value={chapterId}
          onChange={(event) => setChapterId(event.target.value)}
          options={chapterOptions.length ? chapterOptions : [{ value: "", label: tr("还没有章节") }]}
          hint={tr("内容与上一份完全相同会被拒（409）：封存用来标记「这一版定稿」，不是打卡。")}
        />
        <div>
          <label className="mb-1 block text-[11px] font-medium text-ink-3">{tr("备注（可选）")}</label>
          <input
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={tr("如：三审后定稿")}
            className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-1 outline-none focus:border-accent"
          />
        </div>
      </div>

      <div className="mt-3">
        <Button variant="secondary" size="sm" loading={saving} onClick={() => void seal()}>
          {tr("封存这一版")}
        </Button>
      </div>
    </Card>
  );
}
