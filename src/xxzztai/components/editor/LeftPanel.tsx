"use client";

import * as React from "react";
import { Archive, BookOpen, ListTree, ScrollText, ShieldCheck, Sprout } from "lucide-react";
import { type TabItem } from "@/components/ui/kit";
import type { EditorTab, NovelTree, TreeActions } from "@/lib/editor/types";
import { cn } from "@/lib/ui/cn";
import { ArchiveInlinePanel } from "./ArchiveInlinePanel";
import { ChapterTree } from "./ChapterTree";
import { CodexPanel } from "./CodexPanel";
import { OutlineInlinePanel } from "./OutlineInlinePanel";
import { AssertionPanel } from "@/components/cards/AssertionPanel";
import { EmergencePanel } from "@/components/emergence/EmergencePanel";
import { useT } from "@/lib/i18n";

/** 左栏六个标签页：目录 / 章纲 / 设定 / 档案 / 推演 / 断言 */
export type EditorLeftTab = EditorTab | "codex" | "emergence" | "assertions";

function isEditorLeftTab(value: unknown): value is EditorLeftTab {
  return value === "toc" || value === "outline" || value === "codex" || value === "archives" || value === "emergence" || value === "assertions";
}

interface LeftPanelProps {
  novelId: string;
  tree: NovelTree | null;
  loading: boolean;
  currentChapterId: string | null;
  currentVolumeId: string | null;
  tab: EditorLeftTab;
  onTabChange: (tab: EditorLeftTab) => void;
  actions: TreeActions;
  onSelectChapter: (chapterId: string) => Promise<boolean>;
  /** 每章待审的正文改动处数；只在目录章行上打点，不影响章节名 */
  pendingCounts?: Record<string, number>;
}

/** 编辑器左栏：目录 / 章纲 / 设定 / 档案 四个标签页 */
export const LeftPanel = React.memo(function LeftPanel({
  novelId,
  tree,
  loading,
  currentChapterId,
  currentVolumeId,
  tab,
  onTabChange,
  actions,
  onSelectChapter,
  pendingCounts,
}: LeftPanelProps) {
  const tr = useT();

  // 页签保活：只在首次打开时挂载，之后切回不再重新拉数据
  const [visited, setVisited] = React.useState<Set<EditorLeftTab>>(() => new Set([tab]));

  React.useEffect(() => {
    setVisited((prev) => (prev.has(tab) ? prev : new Set(prev).add(tab)));
  }, [tab]);

  const tabs: TabItem[] = [
    { value: "toc", label: tr("目录"), icon: <ListTree className="size-3.5" /> },
    { value: "outline", label: tr("章纲"), icon: <ScrollText className="size-3.5" /> },
    { value: "codex", label: tr("设定"), icon: <BookOpen className="size-3.5" /> },
    { value: "archives", label: tr("档案"), icon: <Archive className="size-3.5" /> },
    { value: "emergence", label: tr("推演"), icon: <Sprout className="size-3.5" /> },
    { value: "assertions", label: tr("断言"), icon: <ShieldCheck className="size-3.5" /> },
  ];

  // 断言锚定章节用到的章序表：直接来自左栏已有的 tree，不再单独拉一次目录
  const chapters = React.useMemo(() => {
    if (!tree) return [];
    return [
      ...tree.volumes.flatMap((volume) => volume.chapters),
      ...tree.looseChapters,
    ].map((chapter) => ({ id: chapter.id, orderIndex: chapter.orderIndex, title: chapter.title }));
  }, [tree]);

  return (
    <div data-xz-reference-sidebar className="flex h-full min-h-0 w-full min-w-0 flex-col bg-surface">
      <div className="shrink-0 border-b border-line px-2 py-1.5">
        <div className="flex gap-1" role="tablist" aria-label={tr("左栏页签")}>
          {tabs.map((item) => {
            const active = item.value === tab;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  if (isEditorLeftTab(item.value)) onTabChange(item.value);
                }}
                className={cn(
                  "flex min-w-0 flex-1 items-center justify-center rounded-md px-0.5 py-1 text-[11.5px] leading-tight transition-colors duration-150",
                  active
                    ? "bg-surface-2 font-medium text-ink shadow-sm"
                    : "text-ink-3 hover:bg-surface-2/70 hover:text-ink",
                )}
              >
                <span className="max-w-full break-words">{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="min-h-0 w-full min-w-0 flex-1 overflow-hidden">
        {visited.has("toc") ? (
          <div className={tab === "toc" ? "h-full min-h-0" : "hidden"}>
            <ChapterTree
              novelId={novelId}
              tree={tree}
              loading={loading}
              currentChapterId={currentChapterId}
              currentVolumeId={currentVolumeId}
              actions={actions}
              onSelectChapter={onSelectChapter}
              pendingCounts={pendingCounts}
            />
          </div>
        ) : null}
        {visited.has("outline") ? (
          <div className={tab === "outline" ? "h-full min-h-0" : "hidden"}>
            <OutlineInlinePanel
              novelId={novelId}
              chapterId={currentChapterId}
              onSelectChapter={onSelectChapter}
            />
          </div>
        ) : null}
        {visited.has("codex") ? (
          <div className={tab === "codex" ? "h-full min-h-0" : "hidden"}>
            <CodexPanel novelId={novelId} chapterId={currentChapterId} />
          </div>
        ) : null}
        {visited.has("archives") ? (
          <div className={tab === "archives" ? "h-full min-h-0" : "hidden"}>
            <ArchiveInlinePanel novelId={novelId} />
          </div>
        ) : null}
        {visited.has("emergence") ? (
          <div className={tab === "emergence" ? "h-full min-h-0" : "hidden"}>
            <EmergencePanel novelId={novelId} />
          </div>
        ) : null}
        {visited.has("assertions") ? (
          <div className={tab === "assertions" ? "h-full min-h-0" : "hidden"}>
            <AssertionPanel novelId={novelId} chapters={chapters} />
          </div>
        ) : null}
      </div>
    </div>
  );
});
