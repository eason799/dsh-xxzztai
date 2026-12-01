"use client";

/**
 * 本章认知/记忆候选（P1-4）
 *
 * 数据来自 GET /api/novel/:id/cognition-candidates?chapterId=...：
 * 只读当章档案，按「信息揭露事件 + 在场角色」推候选，不读正文、不调模型。
 * 作者点「写入」才 PATCH 到角色卡，写入时带 fromChapter，后续章节按时间窗过滤。
 */
import * as React from "react";
import { Brain, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { Button, IconButton, useToast } from "@/components/ui/kit";
import { apiGet, apiPatch, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import { InlineError } from "@/components/outline/form-kit";
import { useT } from "@/lib/i18n";
import { useRailSection } from "./rail-section";
import type { Character } from "@/lib/types";
import { COGNITION_CERTAINTY_LABEL, MEMORY_KIND_LABEL } from "@/lib/types";
import type { CognitionCandidate } from "@/lib/ai/cognition-candidates";

interface CognitionCandidatePayload {
  chapterId: string;
  chapterNo: number;
  hasArchive: boolean;
  candidates: CognitionCandidate[];
  skipped: number;
}

export interface ChapterCognitionPanelProps {
  novelId: string;
  chapterId: string | null;
}

export function ChapterCognitionPanel({ novelId, chapterId }: ChapterCognitionPanelProps) {
  const tr = useT();
  const { toast } = useToast();
  const [expanded, toggleExpanded] = useRailSection("cognition");
  const [applying, setApplying] = React.useState<string | null>(null);
  const [applied, setApplied] = React.useState<string[]>([]);

  const url = chapterId
    ? `/api/novel/${encodeURIComponent(novelId)}/cognition-candidates?chapterId=${encodeURIComponent(chapterId)}`
    : null;
  const api = useApi<CognitionCandidatePayload>(url, [novelId, chapterId]);
  const refresh = React.useCallback(() => void api.refresh(), [api.refresh]);
  useDataChanged(refresh);

  const data = api.data;
  const pending = (data?.candidates ?? []).filter((candidate) => !applied.includes(candidate.key));

  const apply = async (candidate: CognitionCandidate) => {
    setApplying(candidate.key);
    try {
      const character = await apiGet<Character>(`/api/characters/${encodeURIComponent(candidate.characterId)}`);
      if (candidate.kind === "cognition") {
        const entry = {
          id: `cog_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          topic: candidate.topic,
          content: candidate.content,
          certainty: candidate.certainty,
          note: tr("据第 {n} 章档案事件", { n: candidate.fromChapter }),
          fromChapter: candidate.fromChapter,
          untilChapter: null,
        };
        await apiPatch(`/api/characters/${encodeURIComponent(candidate.characterId)}`, {
          cognition: [...character.cognition, entry],
          expectedUpdatedAt: character.updatedAt,
        });
      } else {
        const entry = {
          id: `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          content: candidate.content,
          kind: candidate.memoryKind,
          weight: candidate.weight,
          status: "active",
          note: tr("据第 {n} 章档案事件", { n: candidate.fromChapter }),
          fromChapter: candidate.fromChapter,
          untilChapter: null,
        };
        await apiPatch(`/api/characters/${encodeURIComponent(candidate.characterId)}`, {
          memories: [...character.memories, entry],
          expectedUpdatedAt: character.updatedAt,
        });
      }
      setApplied((prev) => [...prev, candidate.key]);
      notifyDataChanged("characters");
      toast({
        title: candidate.kind === "cognition" ? tr("已写入认知") : tr("已写入记忆"),
        description: `${candidate.characterName} · ${candidate.topic || candidate.content.slice(0, 24)}`,
        tone: "success",
      });
    } catch (error) {
      toast({
        title: tr("写入失败"),
        description: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setApplying(null);
    }
  };

  const candidateMeta = (candidate: CognitionCandidate) =>
    candidate.kind === "cognition"
      ? `${tr(COGNITION_CERTAINTY_LABEL[candidate.certainty])} · ${tr("第 {n} 章起", { n: candidate.fromChapter })}`
      : `${tr(MEMORY_KIND_LABEL[candidate.memoryKind])} · w${candidate.weight} · ${tr("第 {n} 章起", { n: candidate.fromChapter })}`;

  return (
    <div className="shrink-0 border-b border-line">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] leading-5 text-ink-3">
          <Brain className="size-3.5 shrink-0 text-ink-4" aria-hidden />
          <span className="shrink-0 font-medium text-ink-2">{tr("认知 / 记忆候选")}</span>
          {api.loading && !data ? (
            <span className="min-w-0 truncate text-ink-4">{tr("推导中…")}</span>
          ) : api.error ? (
            <span className="min-w-0 truncate text-danger">{tr("候选加载失败")}</span>
          ) : data && !data.hasArchive ? (
            <span className="min-w-0 truncate text-ink-4">{tr("本章还没档案")}</span>
          ) : data && pending.length === 0 ? (
            <span className="min-w-0 truncate text-jade">{tr("没有待写入的候选")}</span>
          ) : (
            <span className="min-w-0 truncate text-ink-4">
              {tr("{count} 条待确认", { count: pending.length })}
            </span>
          )}
        </p>
        {data ? (
          <div className="flex shrink-0 items-center gap-1">
            {(data.skipped ?? 0) > 0 ? (
              <span className="rounded bg-surface-2 px-1.5 py-px text-[10.5px] text-ink-4">
                {tr("已存在 {count}", { count: data.skipped })}
              </span>
            ) : null}
            <IconButton label={tr("刷新候选")} size="sm" onClick={refresh}>
              <RefreshCw className="size-3" />
            </IconButton>
            <IconButton
              label={expanded ? tr("收起候选") : tr("展开候选")}
              size="sm"
              onClick={toggleExpanded}
            >
              {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            </IconButton>
          </div>
        ) : null}
      </div>

      {expanded ? (
        <div className="max-h-[30vh] space-y-1.5 overflow-y-auto px-3 pb-2">
          {data && !data.hasArchive ? (
            <p className="px-1 py-1 text-[11.5px] leading-5 text-ink-4">
              {tr("先提取本章档案；认知 / 记忆候选只从档案事件推导，不从正文猜。")}
            </p>
          ) : pending.length === 0 ? (
            <p className="px-1 py-1 text-[11.5px] leading-5 text-ink-4">
              {tr("档案里没有新的信息揭露事件，或已有认知/记忆已覆盖。")}
            </p>
          ) : (
            pending.map((candidate) => (
              <div key={candidate.key} className="rounded-md bg-surface-2/60 px-2 py-1.5">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-[11.5px] leading-5 text-ink-1">
                      <span className="font-medium">{candidate.characterName}</span>
                      <span className="text-ink-4">
                        {" · "}
                        {candidate.kind === "cognition" ? tr("认知") : tr("记忆")}
                      </span>
                      {candidate.topic ? <span className="text-ink-3"> · {candidate.topic}</span> : null}
                    </p>
                    <p className="text-[11px] leading-4 text-ink-4">
                      {candidateMeta(candidate)}
                      {candidate.reason === "change" ? ` · ${tr("由本章状态变化推得")}` : ""}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={applying === candidate.key}
                    onClick={() => void apply(candidate)}
                  >
                    {candidate.kind === "cognition" ? tr("写入认知") : tr("写入记忆")}
                  </Button>
                </div>
                <p className="mt-1 max-h-16 overflow-hidden text-[11px] leading-4 text-ink-2">{candidate.content}</p>
              </div>
            ))
          )}
          <p className="px-0.5 pt-1 text-[10.5px] leading-4 text-ink-4">
            {tr("口径：只认档案时间线里的信息揭露句与在场角色；写入时带本章起始章号，后文不会提前知道。")}
          </p>
        </div>
      ) : null}

      {api.error ? (
        <div className="px-3 pb-2">
          <InlineError message={tr("候选加载失败：{error}", { error: api.error })} onRetry={refresh} />
        </div>
      ) : null}
    </div>
  );
}
