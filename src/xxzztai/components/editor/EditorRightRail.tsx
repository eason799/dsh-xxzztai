"use client";

import * as React from "react";
import { AiPanelSlot } from "./AiPanelSlot";
import { ChapterLedgerPanel } from "./ChapterLedgerPanel";
import { ChapterMetricsPanel } from "./ChapterMetricsPanel";
import { ChapterCognitionPanel } from "./ChapterCognitionPanel";
import { ChapterIllustrationPanel } from "./ChapterIllustrationPanel";
import { EditorErrorBoundary } from "./EditorErrorBoundary";
import { RailSectionProvider } from "./rail-section";
import { useT } from "@/lib/i18n";

interface EditorRightRailProps {
  novelId: string;
  chapterId: string | null;
  chapterTitle: string | null;
  onClose: () => void;
  /** 对账卡里点条目跳到对应章 */
  onOpenChapter: (chapterId: string) => void;
  /** 正文当前选中的纯文本，供「为选中段落配图」使用 */
  selectionText?: string;
  /** 生成成功后是否自动插入正文 */
  autoInsertIllustration?: boolean;
  /** 是否已经填过图像 API Key；未填时插图面板只给「去设置」，不给假入口 */
  imageReady?: boolean;
  /** 把插图插到当前选中段落之后；返回是否插入成功 */
  onInsertIllustration?: (item: { id: string; url: string }) => boolean;
  /** 删除插图记录时清掉正文里的图块；返回移除数量 */
  onRemoveIllustrationFromText?: (illustrationId: string) => number;
}

/** 右栏：开写前对账卡 + AI 协作面板（面板本体在 components/ai；快捷任务条挂在中栏正文顶部） */
export function EditorRightRail({
  novelId,
  chapterId,
  chapterTitle,
  onClose,
  onOpenChapter,
  selectionText,
  autoInsertIllustration,
  imageReady,
  onInsertIllustration,
  onRemoveIllustrationFromText,
}: EditorRightRailProps) {
  const tr = useT();
  // w-full + min-w-0：右栏宽度由外层 aside 的 style.width 决定，
  // 不给内层面板按内容撑破容器的机会（否则 AI 面板会把关闭按钮挤出视口）
  return (
    <aside className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-hidden border-l border-line bg-surface">
      <RailSectionProvider initial="ledger">
        <div className="flex min-h-0 flex-col overflow-hidden">
          {chapterId ? (
            <EditorErrorBoundary resetKey={`ledger:${novelId}:${chapterId}`} title={tr("本章账本")}>
              <ChapterLedgerPanel novelId={novelId} chapterId={chapterId} onOpenChapter={onOpenChapter} />
            </EditorErrorBoundary>
          ) : null}
          {chapterId ? (
            <EditorErrorBoundary resetKey={`cognition:${novelId}:${chapterId}`} title={tr("认知 / 记忆候选")}>
              <ChapterCognitionPanel novelId={novelId} chapterId={chapterId} />
            </EditorErrorBoundary>
          ) : null}
          {chapterId ? (
            <EditorErrorBoundary resetKey={`metrics:${novelId}:${chapterId}`} title={tr("本章节奏")}>
              <ChapterMetricsPanel novelId={novelId} chapterId={chapterId} onOpenChapter={onOpenChapter} />
            </EditorErrorBoundary>
          ) : null}
          {chapterId ? (
            <EditorErrorBoundary resetKey={`illustrations:${novelId}:${chapterId}`} title={tr("本章插图")}>
              <ChapterIllustrationPanel
                novelId={novelId}
                chapterId={chapterId}
                selectionText={selectionText}
                autoInsert={autoInsertIllustration}
                imageReady={imageReady}
                onInsert={onInsertIllustration}
                onRemoveFromText={onRemoveIllustrationFromText}
              />
            </EditorErrorBoundary>
          ) : null}
        </div>
        {/* AI 面板是主循环：给一个最小高度，辅助面板再展开也压不没它 */}
        <div className="flex min-h-[220px] min-w-0 flex-1 flex-col overflow-hidden">
          {/* AI 面板来自 components/ai，用错误边界隔离：面板异常不拖垮整个编辑器 */}
          <EditorErrorBoundary resetKey={`${novelId}:${chapterId ?? "none"}`} title={tr("AI 面板")}>
            <AiPanelSlot
              novelId={novelId}
              chapterId={chapterId}
              chapterTitle={chapterTitle}
              onClose={onClose}
              className="min-w-0"
            />
          </EditorErrorBoundary>
        </div>
      </RailSectionProvider>
    </aside>
  );
}
