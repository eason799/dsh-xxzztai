"use client";

/**
 * 本章插图（按需配图）
 *
 * 只根据作者在正文里选中的一段生成单张图，记录在 illustrations 表。
 * 生成成功后默认插到选中段落之后；关掉自动插入时只留在列表里。
 */
import * as React from "react";
import { ChevronDown, ChevronUp, Download, FilePlus2, Image as ImageIcon, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { Button, ConfirmDialog, IconButton, Spinner, useToast } from "@/components/ui/kit";
import { apiDelete, apiPost, apiUrl, useApi } from "@/lib/client/api";
import { InlineError } from "@/components/outline/form-kit";
import { openSettingsDialog } from "@/components/settings/open";
import { useRailSection } from "./rail-section";
import { useT } from "@/lib/i18n";
import type { Illustration } from "@/lib/types";

interface IllustrationItem extends Illustration {
  url: string;
}

interface IllustrationList {
  items: IllustrationItem[];
  total: number;
}

export interface ChapterIllustrationPanelProps {
  novelId: string;
  chapterId: string | null;
  /** 正文当前选中的纯文本；为空时不允许生成，避免误对整章出图 */
  selectionText?: string;
  /** 生成成功后自动插到选中段落之后 */
  autoInsert?: boolean;
  /** 是否已配置图像 API Key；false 时只给「去设置」，不给可点的生成按钮 */
  imageReady?: boolean;
  /** 把插图插进正文；返回是否成功 */
  onInsert?: (item: IllustrationItem) => boolean;
  /** 删除插图记录时，把正文里引用同一 id 的图块一并移除；返回移除数量 */
  onRemoveFromText?: (illustrationId: string) => number;
}

function promptTail(prompt: string): string {
  const line = prompt.trim().split("\n").slice(-1)[0] ?? "";
  return line.replace(/^画风：/, "");
}

export function ChapterIllustrationPanel({ novelId, chapterId, selectionText, autoInsert, imageReady, onInsert, onRemoveFromText }: ChapterIllustrationPanelProps) {
  const tr = useT();
  const { toast } = useToast();
  const [expanded, toggleExpanded] = useRailSection("illustration");
  const [generating, setGenerating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = React.useState<IllustrationItem | null>(null);

  const listUrl = chapterId
    ? `/api/novel/${encodeURIComponent(novelId)}/illustrations?chapterId=${encodeURIComponent(chapterId)}`
    : null;
  const listApi = useApi<IllustrationList>(listUrl);
  const items = listApi.data?.items ?? [];
  const selected = (selectionText ?? "").trim();
  const chapterRef = React.useRef(chapterId);
  React.useEffect(() => {
    chapterRef.current = chapterId;
  }, [chapterId]);

  const refresh = React.useCallback(() => {
    void listApi.refresh();
  }, [listApi.refresh]);

  const insertIntoText = (item: IllustrationItem, auto: boolean): boolean => {
    if (!onInsert) {
      toast({ title: tr("插图已生成，但没有插入正文"), description: tr("编辑器还没就绪，可以稍后点缩略图下面的「插入正文」。"), tone: "error" });
      return false;
    }
    const ok = onInsert(item);
    toast({
      title: ok ? (auto ? tr("已自动插到选中段落之后") : tr("已插入正文")) : tr("插入失败"),
      description: ok ? tr("不满意就在正文里按 Ctrl+Z 撤回。") : tr("当前章节编辑器未就绪，图还留在插图列表里。"),
      tone: ok ? "success" : "error",
    });
    return ok;
  };

  const generate = async () => {
    if (!chapterId || !selected || generating) return;
    setGenerating(true);
    setError(null);
    try {
      const result = await apiPost<{ item: IllustrationItem }>(
        `/api/novel/${encodeURIComponent(novelId)}/illustrations/generate`,
        { chapterId, text: selected },
      );
      // 生成期间换章：图已经花钱生成了，但不要再往新章里插。
      if (chapterRef.current !== chapterId) return;
      listApi.setData((previous) => ({
        items: [result.item, ...(previous?.items ?? [])],
        total: (previous?.total ?? 0) + 1,
      }));
      if (autoInsert) {
        insertIntoText(result.item, true);
      } else {
        toast({ title: tr("插图已生成"), tone: "success" });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : tr("生成失败");
      setError(message);
    } finally {
      setGenerating(false);
    }
  };

  const remove = async (item: IllustrationItem) => {
    if (deletingId) return;
    setDeletingId(item.id);
    try {
      await apiDelete(`/api/illustrations/${encodeURIComponent(item.id)}`);
      // 记录和文件没了，正文里还留着图块就会变成破图；同一张图可能被插过多次，一并移除。
      const removed = onRemoveFromText?.(item.id) ?? 0;
      listApi.setData((previous) => ({
        items: (previous?.items ?? []).filter((row) => row.id !== item.id),
        total: Math.max(0, (previous?.total ?? 1) - 1),
      }));
      toast({
        title: tr("插图已删除"),
        description: removed > 0 ? tr("正文里引用这张图的 {n} 处图块也已移除。", { n: removed }) : undefined,
        tone: "success",
      });
    } catch (err) {
      toast({ title: tr("删除失败"), description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="shrink-0 border-b border-line">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] leading-5 text-ink-3">
          <ImageIcon className="size-3.5 shrink-0 text-ink-4" aria-hidden />
          <span className="shrink-0 font-medium text-ink-2">{tr("本章插图")}</span>
          {listApi.loading && !listApi.data ? (
            <span className="min-w-0 truncate text-ink-4">{tr("读取中…")}</span>
          ) : listApi.error ? (
            <span className="min-w-0 truncate text-danger">{tr("插图读取失败")}</span>
          ) : chapterId ? (
            <span className="min-w-0 truncate text-ink-4">
              {items.length > 0
                ? tr("{n} 张 · {style}", { n: items.length, style: promptTail(items[0].prompt) || tr("未设画风") })
                : tr("还没配图")}
            </span>
          ) : (
            <span className="min-w-0 truncate text-ink-4">{tr("打开章节后可用")}</span>
          )}
        </p>
        {chapterId ? (
          <div className="flex shrink-0 items-center gap-1">
            <IconButton label={tr("刷新插图")} size="sm" onClick={refresh}>
              <RefreshCw className="size-3" />
            </IconButton>
            <IconButton
              label={expanded ? tr("收起插图") : tr("展开插图")}
              size="sm"
              onClick={toggleExpanded}
            >
              {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            </IconButton>
          </div>
        ) : null}
      </div>

      {expanded && chapterId ? (
        <div className="max-h-[30vh] space-y-2 overflow-y-auto px-3 pb-3">
          {imageReady === false ? (
            <div className="rounded-md border border-dashed border-line px-2 py-2.5">
              <p className="text-[11px] leading-4 text-ink-3">
                {tr("还没配置图像 API Key，配图暂时不可用。Key、模型和画风都在设置里。")}
              </p>
              <div className="mt-2">
                <Button variant="secondary" size="sm" onClick={() => openSettingsDialog("image")}>
                  {tr("去配置图像生成")}
                </Button>
              </div>
            </div>
          ) : (
          <div className="rounded-md bg-surface-2/60 px-2 py-2">
            {selected ? (
              <p className="line-clamp-2 text-[11px] leading-4 text-ink-3">
                {tr("选中 {n} 字：{text}", { n: selected.length, text: selected })}
              </p>
            ) : (
              <p className="text-[11px] leading-4 text-ink-4">
                {tr("先在正文里选中一段（至少 12 个字），再点生成。不会自动给整章配图。")}
              </p>
            )}
            <div className="mt-2 flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                icon={<Sparkles className="size-3.5" />}
                loading={generating}
                disabled={!selected || generating}
                onClick={() => void generate()}
              >
                {generating ? tr("生成中…") : tr("为选中段落生成")}
              </Button>
              {generating ? <Spinner className="size-3.5" /> : null}
            </div>
            {error ? (
              <div className="mt-2">
                <InlineError message={error} />
              </div>
            ) : null}
            <p className="mt-1.5 text-[10.5px] leading-4 text-ink-4">
              {autoInsert
                ? tr("生成成功会自动插到选中段落之后，Ctrl+Z 可撤回；关掉自动插入请到设置 → 图像生成。")
                : tr("当前只留在插图列表，不写正文；可在缩略图下面点「插入正文」。")}
            </p>
          </div>
          )}

          {items.length > 0 ? (
            <div className="grid grid-cols-2 gap-2">
              {items.map((item) => (
                <div key={item.id} className="group relative overflow-hidden rounded-md border border-line bg-surface-2">
                  <img
                    src={apiUrl(item.url)}
                    alt={tr("本章插图")}
                    className="w-full cursor-zoom-in object-cover"
                    style={{ aspectRatio: `${item.width || 1} / ${item.height || 1}` }}
                    loading="lazy"
                    onClick={() => window.open(apiUrl(item.url), "_blank", "noopener,noreferrer")}
                  />
                  <div className="absolute right-1 top-1 flex gap-1 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
                    <a
                      className="inline-flex size-6 items-center justify-center rounded bg-black/55 text-white"
                      href={apiUrl(item.url)}
                      download
                      title={tr("下载插图")}
                      aria-label={tr("下载插图")}
                    >
                      <Download className="size-3" />
                    </a>
                    <button
                      type="button"
                      className="inline-flex size-6 items-center justify-center rounded bg-black/55 text-white disabled:opacity-50"
                      disabled={deletingId === item.id}
                      onClick={() => setPendingDelete(item)}
                      title={tr("删除插图")}
                      aria-label={tr("删除插图")}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                  <button
                    type="button"
                    className="flex w-full items-center justify-center gap-1 border-t border-line py-1 text-[10px] text-ink-3 transition hover:bg-surface-2 hover:text-ink"
                    onClick={() => insertIntoText(item, false)}
                  >
                    <FilePlus2 className="size-3" />
                    {tr("插入正文")}
                  </button>
                  <details className="border-t border-line px-1.5 py-1">
                    <summary className="cursor-pointer text-[10px] text-ink-4">{tr("看提示词")}</summary>
                    <p className="mt-1 max-h-28 overflow-y-auto whitespace-pre-wrap text-[10px] leading-4 text-ink-4">
                      {item.prompt}
                    </p>
                  </details>
                </div>
              ))}
            </div>
          ) : (
            <p className="px-1 text-[11px] leading-5 text-ink-4">{tr("本章还没有插图。选中一段正文后生成第一张。")}</p>
          )}
        </div>
      ) : null}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={tr("删除这张插图？")}
        description={tr("插图记录和图片文件会删除，正文里引用这张图的图块也会一起移除。")}
        confirmText={tr("删除")}
        danger
        loading={Boolean(pendingDelete && deletingId === pendingDelete.id)}
        onConfirm={() => {
          const item = pendingDelete;
          setPendingDelete(null);
          if (item) void remove(item);
        }}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}
