"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { novelBackTarget } from "@/lib/app-nav";
import type { Editor } from "@tiptap/react";
import { Feather, Plus } from "lucide-react";
import { Button, ConfirmDialog, EmptyState, Sheet, useToast } from "@/components/ui/kit";
import { AiTaskBar } from "@/components/ai/AiTaskBar";
import { ApiError, apiGet, apiPatch, apiPost, apiUrl, notifyDataChanged, useApi, useDataChanged } from "@/lib/client/api";
import { EditorBridgeProvider } from "@/lib/editor/bridge";
import { HAND_OFF_EVENT } from "@/lib/editor/hand-off";
import { emitFocusAi } from "@/lib/editor/events";
import { isSaveShortcut, navigateAfterSaving, useEditorSaveGuard } from "@/lib/editor/navigation";
import { toOne } from "@/lib/editor/normalize";
import { readEditorLayoutSettings } from "@/lib/editor/settings";
import { predictLayout } from "@/lib/editor/layout-metrics";
import { findChapter, findVolumeOfChapter, flattenChapters } from "@/lib/editor/types";
import type { ChapterVersionSummary } from "@/lib/chapter-version";
import type { ChapterPatch, SelectionInfo } from "@/lib/editor/types";
import { useChapterContent } from "@/lib/editor/useChapterContent";
import { sameChapterDraft } from "@/lib/editor/draft-recovery";
import { useChapterDraft, type ChapterDraft } from "@/lib/editor/useChapterDraft";
import { useEditorBridgeValue } from "@/lib/editor/useEditorBridgeValue";
import { useNovelTree } from "@/lib/editor/useNovelTree";
import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";
import { useHotkeys, useLocalStorageState, useResizePanel, useXxzztaiPanelBounds } from "@/lib/ui/hooks";
import { useOverlayMotion } from "@/lib/ui/overlay-motion";
import { applySurfaceDataset, applyTheme, readSurfaceTheme } from "@/lib/ui/theme";
import type { AppSettings, Chapter, ChapterBlueprint } from "@/lib/types";
import { ChapterHistory } from "./ChapterHistory";
import { CommandPalette } from "./CommandPalette";
import { stashPendingCodexCard } from "./CodexPanel";
import {
  autoReviewChange,
  reviewKey,
  chapterReviewSections,
  reviewUnits,
  updateAgentReview,
  type AgentReviewState,
} from "@/lib/editor/agent-review";
import { AGENT_REVIEW_READY, AGENT_UPDATED, isAgentCommitting } from "@/lib/ai/agent/client";
import { isChapterOperation, type AgentRun } from "@/lib/ai/agent/types";
import { EditorCanvas, type ChapterEditorPosition } from "./EditorCanvas";
import { EditorHeader, type EditorTheme } from "./EditorHeader";
import { EditorRightRail } from "./EditorRightRail";
import { EditorErrorBoundary } from "./EditorErrorBoundary";
import { EditorError, EditorLoading, EditorNotFound } from "./EditorStates";
import { LeftPanel, type EditorLeftTab } from "./LeftPanel";

const EMPTY_SELECTION: SelectionInfo = { text: "", from: 0, to: 0, empty: true };
// The host can remount the editor when switching DSH sessions.
const seenReviewKeys = new Set<string>();

interface EditorWorkbenchProps {
  novelId: string;
  initialChapterId?: string | null;
}

/** 一处待审的正文候选：只用于提示与计数，不含任何导航副作用。 */
interface PendingChapterChange {
  run: AgentRun;
  changeId: string;
  chapterId: string;
  chapterTitle: string;
  /** 正文改动处数（diff 单元），不是章节数 */
  count: number;
}

/**
 * 写作台总编排。
 * 职责：目录树 + 章节草稿 + 自动保存 + EditorBridge 注入 + 三栏布局 +
 * 沉浸模式 + 主题 + 快捷键 + 各种加载/错误态。
 */
export function EditorWorkbench({ novelId, initialChapterId = null }: EditorWorkbenchProps) {
  const router = useRouter();
  const pathname = usePathname();
  /** 插件自己的查询串（不是 window.location 那份）：切回界面时就是按它恢复的 */
  const searchString = useSearchParams().toString();
  const { toast } = useToast();
  const tr = useT();
  const saveGuard = useEditorSaveGuard();

  /* ---------------- 视图偏好（localStorage） ---------------- */

  const [tab, setTab] = useLocalStorageState<EditorLeftTab>(`xxzztai:editor:tab:${novelId}`, "toc");
  const [leftOpen, setLeftOpen] = useLocalStorageState<boolean>("xxzztai:editor:left-open", true);
  const [rightOpen, setRightOpen] = useLocalStorageState<boolean>("xxzztai:editor:right-open", true);
  const [immersive, setImmersive] = useLocalStorageState<boolean>("xxzztai:editor:immersive", false);
  /** 记住上次打开的章节（换作品时用新 key，互不干扰） */
  const [chapterId, setChapterId] = useLocalStorageState<string | null>(
    `xxzztai:editor:chapter:${novelId}`,
    null,
  );
  const [initialChapterPending, setInitialChapterPending] = React.useState(Boolean(initialChapterId));

  const [theme, setTheme] = React.useState<EditorTheme>("light");
  const [selection, setSelection] = React.useState<SelectionInfo>(EMPTY_SELECTION);
  const [mountedEditor, setMountedEditor] = React.useState<{ instance: Editor; chapterId: string } | null>(null);

  /* ---------------- 响应式断点 ----------------
   * 判据是「正文可用宽」，不是「面板宽」：1024 左右并排时正文只剩 345px（≈15 字/行），
   * 面板够宽不等于写得下去。所以先按当前栏宽预估并排后的正文宽，够 560 才允许内联，
   * 阈值于是自然落成「左开 1240 / 左收 910」（右栏按 0.38 收缩，所以比固定宽度时更早放行）。
   * ≥768：左栏内联（可拖宽/折叠）；<768：左栏改为 header 按钮唤起的抽屉
   */
  const panelWidth = useXxzztaiPanelBounds()?.width ?? 0;
  const isDesktop = panelWidth >= 768;
  const [drawerLeftOpen, setDrawerLeftOpen] = React.useState(false);
  const [drawerRightOpen, setDrawerRightOpen] = React.useState(false);
  const rightDrawerRef = React.useRef<HTMLElement>(null);
  const [historyChapterId, setHistoryChapterId] = React.useState<string | null>(null);
  /** ⌘K 命令面板 */
  const [paletteOpen, setPaletteOpen] = React.useState(false);

  /* ---------------- 应用设置（字号/行高/自动保存策略） ---------------- */

  const settingsApi = useApi<unknown>("/api/settings");
  const settings = toOne<AppSettings>(settingsApi.data);
  const fontSize = settings?.editorFontSize ?? 18;
  const lineHeight = settings?.editorLineHeight ?? 1.95;
  const firstLineIndent = settings?.firstLineIndent ?? true;
  const proseFont = settings?.proseFont ?? "serif";
  const autoSaveDelayMs = settings?.autoSaveDelayMs ?? 1200;
  const autoSave = settings?.autoSave ?? true;

  /** 排版：字重 / 字距 / 段间距 / 页边距 / 阅读宽度 / 状态条 / 动效 */
  const editorLayout = readEditorLayoutSettings(settings);

  /** 正文字体（设置页可切换）：sans 时由 globals.css 的 html[data-prose-font="sans"] 规则接管 */
  React.useEffect(() => {
    applySurfaceDataset("proseFont", proseFont === "sans" ? "sans" : null);
  }, [proseFont]);

  /* ---------------- 目录树 ---------------- */

  /**
   * 目录树只认「进入写作台那一刻」的深链章节。
   * 下面会把当前章写回路由，initialChapterId 因而会随换章变化；
   * 若直接透传，useNovelTree 的 load 依赖它，每次换章都会整树重载 —— 这里冻结住。
   */
  const treeInitialChapterId = React.useRef(initialChapterId).current;

  const onTreeError = React.useCallback(
    (message: string) => {
      toast({ title: tr("操作失败"), description: tr(message), tone: "error" });
    },
    [toast, tr],
  );
  const onTreeSuccess = React.useCallback(
    (message: string) => {
      toast({ title: tr(message), tone: "success" });
    },
    [toast, tr],
  );

  const { tree, initialChapter, loading, error, notFound, actions } = useNovelTree({
    novelId,
    initialChapterId: treeInitialChapterId,
    onError: onTreeError,
    onSuccess: onTreeSuccess,
  });

  const chapters = React.useMemo(() => flattenChapters(tree), [tree]);
  const chapterMeta = React.useMemo(() => findChapter(tree, chapterId), [tree, chapterId]);
  const chapterRequestId = initialChapterPending ? initialChapter?.id ?? null : chapterMeta?.id ?? null;
  const chapterApi = useChapterContent(chapterRequestId, initialChapter);
  // Never show the previous request's body while switching chapters.
  const chapter = React.useMemo(() => chapterMeta && chapterApi.data?.id === chapterMeta.id
    ? { ...chapterApi.data, volumeId: chapterMeta.volumeId, orderIndex: chapterMeta.orderIndex }
    : null, [chapterMeta, chapterApi.data]);
  const volume = React.useMemo(() => findVolumeOfChapter(tree, chapterId), [tree, chapterId]);

  /**
   * 本章章纲（只取目标字数给状态条用）。章纲面板保存后会广播 `blueprint`，
   * 这里跟着刷新，避免「刚改完目标、状态条还按旧目标算」。
   */
  const blueprintApi = useApi<ChapterBlueprint>(
    chapter ? `/api/chapters/${encodeURIComponent(chapter.id)}/blueprint` : null,
    [chapter?.id],
  );
  const refreshBlueprint = React.useCallback(() => {
    void blueprintApi.refresh();
  }, [blueprintApi.refresh]);
  useDataChanged(refreshBlueprint, ["blueprint"]);
  const targetWords = blueprintApi.data?.targetWords ?? 0;

  /** 当前章在全书顺序中的下标（-1 = 不在目录里，例如尚未加载/新建中） */
  const chapterIndex = React.useMemo(() => chapters.findIndex((item) => item.id === chapterId), [chapters, chapterId]);
  const prevChapter = chapterIndex > 0 ? chapters[chapterIndex - 1] : null;
  const nextChapter = chapterIndex >= 0 && chapterIndex < chapters.length - 1 ? chapters[chapterIndex + 1] : null;

  const searchParams = new URLSearchParams(searchString);
  const linkedChapterId = (searchParams.get("chapterId") ?? searchParams.get("chapter"))?.trim() || null;
  const linkedTab = searchParams.get("tab");
  const routeRef = React.useRef({ router, pathname, searchString });
  routeRef.current = { router, pathname, searchString };
  const appliedTabLink = React.useRef<string | null>(null);
  const seenChapterLink = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!linkedTab) {
      appliedTabLink.current = null;
      return;
    }
    if (!panelWidth || appliedTabLink.current === linkedTab) return;
    appliedTabLink.current = linkedTab;
    const tab = linkedTab === "bible" ? "codex" : linkedTab;
    if (tab === "toc" || tab === "outline" || tab === "codex" || tab === "archives" || tab === "assertions") {
      setTab(tab);
      if (isDesktop) setLeftOpen(true);
      else setDrawerLeftOpen(true);
    }
    const route = routeRef.current;
    const params = new URLSearchParams(route.searchString);
    params.delete("tab");
    route.searchString = params.toString();
    route.router.replace(route.searchString ? `${route.pathname}?${route.searchString}` : route.pathname);
  }, [linkedTab, panelWidth, isDesktop, setTab, setLeftOpen]);

  React.useEffect(() => {
    if ((tab as string) === "research") setTab("archives");
  }, [tab, setTab]);

  const syncChapterRoute = React.useCallback((id: string | null) => {
    seenChapterLink.current = id;
    const route = routeRef.current;
    const params = new URLSearchParams(route.searchString);
    params.delete("chapter");
    if (id) params.set("chapterId", id);
    else params.delete("chapterId");
    const query = params.toString();
    if (query !== route.searchString) {
      route.searchString = query;
      route.router.replace(query ? `${route.pathname}?${query}` : route.pathname);
    }
    const url = new URL(window.location.href);
    if (url.searchParams.get("chapterId") !== id || url.searchParams.has("chapter")) {
      url.searchParams.delete("chapter");
      if (id) url.searchParams.set("chapterId", id);
      else url.searchParams.delete("chapterId");
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);

  /* ---------------- 章节草稿 + 自动保存 ---------------- */

  const onSaveError = React.useCallback(
    (message: string) => {
      toast({ title: tr("保存失败"), description: message, tone: "error", duration: 6000 });
    },
    [toast, tr],
  );
  const onRecoveryError = React.useCallback(
    (message: string) => {
      toast({ title: tr("临时草稿提示"), description: message, tone: "error", duration: 8000 });
    },
    [toast, tr],
  );

  /** 真正落库：PATCH 成功后把结果同步回目录树（不整树刷新，避免打断写作） */
  const persistChapter = React.useCallback(
    async (id: string, patch: ChapterPatch, expectedUpdatedAt: string | null, baseline: ChapterDraft | null): Promise<Chapter> => {
      const { title, ...rest } = patch;
      const trimmedTitle = title?.trim();
      if (title !== undefined && !trimmedTitle) throw new Error(tr("章节标题不能为空，请填写标题后保存。"));
      const safePatch: ChapterPatch = trimmedTitle === undefined ? rest : { ...rest, title: trimmedTitle };
      const url = `/api/chapters/${id}`;
      const updated = await saveGuard.runExclusive<Chapter & { archiveJob?: string }>(id, async () => {
        try {
          return await apiPatch<Chapter & { archiveJob?: string }>(url, { ...safePatch, expectedUpdatedAt });
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 409 || !baseline) throw error;
          const latest = await apiGet<Chapter>(url);
          // A directory move can change the timestamp without changing the draft.
          if (!sameChapterDraft(baseline, { ...latest, chapterId: latest.id })) throw error;
          return apiPatch<Chapter & { archiveJob?: string }>(url, { ...safePatch, expectedUpdatedAt: latest.updatedAt });
        }
      });
      const { archiveJob, ...chapter } = updated;
      actions.patchChapterLocal(id, chapter as Chapter);
      // 定稿时后端会把档案抽取排进队列（P0-3）；告诉作者一次，之后由档案队列条与体检条跟进。
      if (archiveJob) {
        toast({
          title: tr("已定稿，档案已入队"),
          description: tr("第 {title} 章会后台抽取档案，完成后在档案页可见。", { title: chapter.title }),
          tone: "success",
        });
      }
      return chapter as Chapter;
    },
    [actions, saveGuard, toast, tr],
  );

  const {
    draft,
    saveState,
    lastSavedAt,
    hasUnsaved,
    hasUnsavedNow,
    getSavedRevision,
    recoveryDraft,
    hasConflict,
    restoreRecovery,
    discardRecovery,
    setTitle,
    setContent,
    setStatus,
    flush,
    adoptSaved,
  } = useChapterDraft({
    chapter,
    delayMs: autoSaveDelayMs,
    autoSave,
    onPersist: persistChapter,
    onError: onSaveError,
    onRecoveryError,
  });

  React.useEffect(() => saveGuard.register(flush), [saveGuard, flush]);

  /**
   * 发布台账：定稿之后单独记一次上架日期。
   * 定稿是「我认可了」，发布是「读者能看到了」——混在一起就算不出还剩几天存稿。
   */
  const togglePublished = React.useCallback(() => {
    if (!chapter) return;
    const next = chapter.publishedAt ? "" : new Date().toLocaleDateString("sv-SE");
    void (async () => {
      try {
        await flush();
        const saved = await apiPatch<Chapter>(`/api/chapters/${encodeURIComponent(chapter.id)}`, {
          publishedAt: next,
          expectedUpdatedAt: chapter.updatedAt,
        });
        actions.patchChapterLocal(saved.id, { publishedAt: saved.publishedAt, updatedAt: saved.updatedAt });
        void chapterApi.refresh();
        notifyDataChanged("chapters");
      } catch (error) {
        onSaveError(error instanceof Error ? error.message : tr("发布状态没有保存成功"));
      }
    })();
  }, [chapter, flush, actions, chapterApi, onSaveError, tr]);

  const saveChapter = React.useCallback(() => {
    void flush().catch((error) => {
      console.error("[xxzztai] 手动保存失败:", error);
    });
  }, [flush]);

  // 切章瞬间 draft 还停留在上一章，用 chapterId 对齐后再驱动 UI，避免标题/字数闪一下
  const activeDraft = draft && chapter && draft.chapterId === chapter.id ? draft : null;
  const activeRecovery = recoveryDraft && chapter && recoveryDraft.chapterId === chapter.id ? recoveryDraft : null;
  const [discardRecoveryOpen, setDiscardRecoveryOpen] = React.useState(false);
  const [discardRecoveryLoading, setDiscardRecoveryLoading] = React.useState(false);
  React.useEffect(() => setDiscardRecoveryOpen(false), [chapterId]);
  const editor = mountedEditor?.chapterId === chapterId ? mountedEditor?.instance ?? null : null;
  const currentChapterRef = React.useRef(chapterId);
  currentChapterRef.current = chapterId;
  const useSavedVersion = React.useCallback(async () => {
    if (!chapter || (!activeRecovery && !hasConflict)) return;
    setDiscardRecoveryLoading(true);
    try {
      await saveGuard.runExclusive(chapter.id, async () => {
        const saved = await apiGet<Chapter>(`/api/chapters/${chapter.id}`);
        if (currentChapterRef.current !== saved.id) return;
        adoptSaved(saved);
        actions.patchChapterLocal(saved.id, saved);
        discardRecovery(saved.id);
        if (editor && !editor.isDestroyed) {
          editor.commands.setContent(saved.content || "<p></p>", { emitUpdate: false });
        }
        setDiscardRecoveryOpen(false);
      });
    } catch (error) {
      toast({
        title: tr("读取已保存章节失败"),
        description: error instanceof Error ? error.message : tr("请稍后重试。"),
        tone: "error",
      });
    } finally {
      setDiscardRecoveryLoading(false);
    }
  }, [chapter, activeRecovery, hasConflict, saveGuard, adoptSaved, actions, discardRecovery, editor, toast, tr]);
  const directoryActions = React.useMemo(() => ({
    ...actions,
    renameChapter: async (id: string, nextTitle: string) => {
      if (id !== chapterId || !activeDraft || activeRecovery) return actions.renameChapter(id, nextTitle);
      setTitle(nextTitle);
      try {
        await flush();
        return true;
      } catch {
        return false;
      }
    },
  }), [actions, chapterId, activeDraft, activeRecovery, setTitle, flush]);

  const chapterSelection = React.useRef(0);
  const chapterPositions = React.useRef(new Map<string, ChapterEditorPosition>());
  const selectChapter = React.useCallback(async (nextId: string): Promise<boolean> => {
    const selection = ++chapterSelection.current;
    try {
      if (nextId !== chapterId) {
        await flush();
        if (selection !== chapterSelection.current) return false;
        setChapterId(nextId);
      }
      syncChapterRoute(nextId);
      setDrawerLeftOpen(false);
      return true;
    } catch {
      return false;
    }
  }, [chapterId, flush, setChapterId, syncChapterRoute]);

  const initializedChapter = React.useRef(false);
  React.useEffect(() => {
    if (!tree) return;
    const hasChapter = (id: string | null) => chapters.some((item) => item.id === id);
    if (!initializedChapter.current) {
      initializedChapter.current = true;
      seenChapterLink.current = linkedChapterId;
      const initial = hasChapter(linkedChapterId) ? linkedChapterId
        : hasChapter(chapterId) ? chapterId : chapters[0]?.id ?? null;
      setChapterId(initial);
      setInitialChapterPending(false);
      syncChapterRoute(initial);
      return;
    }
    if (linkedChapterId !== seenChapterLink.current) {
      seenChapterLink.current = linkedChapterId;
      if (linkedChapterId && hasChapter(linkedChapterId) && linkedChapterId !== chapterId) {
        void selectChapter(linkedChapterId).then((selected) => {
          const params = new URLSearchParams(routeRef.current.searchString);
          if (!selected && (params.get("chapterId") ?? params.get("chapter")) === linkedChapterId) {
            syncChapterRoute(chapterId);
          }
        });
        return;
      }
    }
    if (!hasChapter(chapterId)) {
      const fallback = chapters[0]?.id ?? null;
      if (fallback !== chapterId) setChapterId(fallback);
      syncChapterRoute(fallback);
    }
  }, [tree, chapters, chapterId, linkedChapterId, selectChapter, setChapterId, syncChapterRoute]);

  /* ---------------- EditorBridge：把编辑器能力注入整页 ---------------- */

  const handleEditorReady = React.useCallback((instance: Editor | null, id: string | null) => {
    setMountedEditor(current => instance && id ? { instance, chapterId: id } : current?.chapterId === id ? null : current);
  }, []);

  /** 配图自动插入：只认当前章已挂载的编辑器，插到选中段落所在顶层块之后。 */
  const insertIllustration = React.useCallback((item: { id: string; url: string }): boolean => {
    const mounted = mountedEditor;
    if (!mounted || mounted.chapterId !== chapterId || mounted.instance.isDestroyed) return false;
    const instance = mounted.instance;
    try {
      const selection = instance.state.selection;
      const $to = instance.state.doc.resolve(selection.to);
      // depth 1 是正文顶层块（段落 / 列表 / 引用）；插在它后面，不要把 img 塞进段内。
      const pos = $to.depth >= 1 ? $to.after(1) : instance.state.doc.content.size;
      return instance.chain().focus().insertContentAt(Math.min(pos, instance.state.doc.content.size), {
        type: "illustrationImage",
        attrs: {
          src: apiUrl(item.url),
          alt: "AI 配图",
          illustrationId: item.id,
        },
      }).run();
    } catch {
      return false;
    }
  }, [mountedEditor, chapterId]);

  /** 删除插图记录后清掉正文里的引用，避免留下破图。 */
  const removeIllustrationFromText = React.useCallback((illustrationId: string): number => {
    const mounted = mountedEditor;
    if (!mounted || mounted.chapterId !== chapterId || mounted.instance.isDestroyed) return 0;
    const instance = mounted.instance;
    const positions: number[] = [];
    instance.state.doc.descendants((node, pos) => {
      if (node.type.name === "illustrationImage" && node.attrs.illustrationId === illustrationId) positions.push(pos);
    });
    if (positions.length === 0) return 0;
    const tr = instance.state.tr;
    // 从后往前删，避免前面的删除把后面的位置推偏。
    for (const pos of positions.sort((a, b) => b - a)) tr.delete(pos, pos + 1);
    instance.view.dispatch(tr);
    return positions.length;
  }, [mountedEditor, chapterId]);
  const rawBridge = useEditorBridgeValue(editor);
  React.useEffect(() => setHistoryChapterId(null), [chapterId]);
  const syncSavedChapter = React.useCallback((saved: Chapter) => {
    if (currentChapterRef.current !== saved.id) return;
    adoptSaved(saved);
    actions.patchChapterLocal(saved.id, saved);
    editor?.commands.setContent(saved.content || "<p></p>", { emitUpdate: false });
  }, [adoptSaved, actions, editor]);
  const bridge = React.useMemo(() => rawBridge ? {
    ...rawBridge, getChapterId:()=>chapterId, flush,
    setReadOnly:(locked:boolean)=>editor?.setEditable(!locked,false),
    syncSaved: syncSavedChapter,
  } : null,[rawBridge,flush,syncSavedChapter,editor,chapterId]);

  async function withSavedChapter<T>(id: string, write: (expectedUpdatedAt: string) => Promise<T>): Promise<T> {
    const wasEditable = editor?.isEditable;
    if (wasEditable) editor?.setEditable(false, false);
    try {
      await flush();
      return await saveGuard.runExclusive(id, () => {
        const revision = getSavedRevision(id);
        if (currentChapterRef.current !== id || !revision) {
          throw new Error(tr("章节已有新修改，请重新打开后再操作"));
        }
        return write(revision);
      });
    } finally {
      if (wasEditable && editor && !editor.isDestroyed) editor.setEditable(true, false);
    }
  }
  /* ---------------- 正文改动审阅：手动入口 + 自动打开 ---------------- */

  /** 审阅状态与 ref 同步：事件监听读 ref，避免 state 变化导致监听器反复重挂。 */
  const reviewRef = React.useRef<AgentReviewState | null>(null);
  const [review, setReviewState] = React.useState<AgentReviewState | null>(null);
  const setReview = React.useCallback((next: AgentReviewState | null) => {
    reviewRef.current = next;
    setReviewState(next);
  }, []);
  /** 自动打开的请求在途标记，避免同一批事件重复拉取。 */
  const openingReviewRef = React.useRef(false);
  /**
   * 后台改完、还没审的正文候选（按章聚合）。作者在别的章写字时，这些只用来挂提示与计数，
   * 绝不 setChapterId —— AI 在后台改第 3 章，不该把正在写第 7 章的人搬走。
   */
  const [pendingOpens, setPendingOpens] = React.useState<PendingChapterChange[]>([]);
  const pendingByRun = React.useRef(new Map<string, PendingChapterChange[]>());
  /** 待审清单的指纹：流式运行时会连续广播，清单没变就不必重渲染整页 */
  const pendingSignature = React.useRef("");
  /** 作者为审阅离开的那一章；退出审阅时回到这里（滚动位置由 chapterPositions 还原） */
  const returnChapterRef = React.useRef<string | null>(null);
  /** 作者点过「稍后」的候选不再自动提醒；header 与目录标记仍是手动入口 */
  const dismissedNoticeRef = React.useRef(new Set<string>());
  /** 把某次 run 的待审正文候选并回全局计数（同 run 覆盖、跨 run 累加） */
  const syncPending = React.useCallback((value: AgentRun) => {
    const list: PendingChapterChange[] = [];
    for (const item of value.changes) {
      if (item.kind !== "chapter" || isChapterOperation(item) || item.state !== "pending") continue;
      const section = chapterReviewSections(item)[0];
      if (!section?.chapterId) continue;
      list.push({
        run: value,
        changeId: item.id,
        chapterId: section.chapterId,
        chapterTitle: section.title,
        count: reviewUnits(section.before, section.after).length,
      });
    }
    pendingByRun.current.set(value.id, list);
    const next = Array.from(pendingByRun.current.values()).flat();
    const signature = next.map((item) => `${item.run.id}:${item.changeId}:${item.count}:${item.chapterTitle}`).join("|");
    if (signature === pendingSignature.current) return;
    pendingSignature.current = signature;
    setPendingOpens(next);
  }, []);
  const novelIdRef = React.useRef(novelId);
  novelIdRef.current = novelId;

  /** 手动「在正文中审阅改动」与自动打开共用同一条打开序列。 */
  const openReview = React.useCallback(async (run: AgentRun, changeId: string, onlyIfPending: boolean) => {
    await flush();
    await actions.refresh();
    const latest = await apiGet<AgentRun>(`/api/ai/agent/${run.id}?novelId=${encodeURIComponent(novelId)}`);
    const change = latest.changes.find(c => c.id === changeId);
    if (!change || !chapterReviewSections(change).length) return;
    if (onlyIfPending) {
      if (change.state !== "pending") return;
      if (change.targetId) {
        const chapter = await apiGet<Chapter>(`/api/chapters/${encodeURIComponent(change.targetId)}`);
        if (chapter.content !== change.before?.content || chapter.updatedAt !== change.before?.updatedAt) return;
      }
      if (reviewRef.current || isAgentCommitting(run.id)) return;
    }
    const targetChapter = chapterReviewSections(change)[0]?.chapterId;
    if (targetChapter) {
      setChapterId(targetChapter);
      syncChapterRoute(targetChapter);
    }
    seenReviewKeys.add(reviewKey(latest.id, changeId));
    setDrawerRightOpen(false);
    setReview({ run: latest, changeId });
  }, [actions, flush, novelId, setChapterId, setReview, syncChapterRoute]);
  const openReviewRef = React.useRef(openReview);
  React.useEffect(() => { openReviewRef.current = openReview; });

  const closeReview = React.useCallback(() => {
    const current = reviewRef.current;
    setReview(null);
    const back = returnChapterRef.current;
    returnChapterRef.current = null;
    if (!current || !back) return;
    const change = current.run.changes.find((item) => item.id === current.changeId);
    const target = change ? chapterReviewSections(change)[0]?.chapterId : null;
    // 只在「作者还停在审阅那一章」时回原位；中途自己切章，说明他已经改了主意
    if (target && target === currentChapterRef.current && back !== target) {
      // 先落盘再换章：换章会重建编辑器，未保存的编辑会跟着丢
      void flush().then(() => {
        setChapterId(back);
        syncChapterRoute(back);
      }).catch(() => {});
    }
  }, [setReview, setChapterId, syncChapterRoute, flush]);

  React.useEffect(() => {
    const open = (event: Event) => {
      const value = (event as CustomEvent<{ run: AgentRun; changeId: string }>).detail;
      if (value.run.novelId !== novelId) return;
      void openReviewRef.current(value.run, value.changeId, false).catch(() => {});
    };
    const navigate = (event: Event) => {
      const value = (event as CustomEvent<{ kind: string; id: string; novelId?: string }>).detail;
      if (value.novelId && value.novelId !== novelId) return;
      if (value.kind === "character" || value.kind === "world" || value.kind === "location" || value.kind === "foreshadow") {
        const pending = { novelId, id: value.id, kind: value.kind } as const;
        stashPendingCodexCard(pending);
        setTab("codex");
        if (isDesktop) setLeftOpen(true);
        else setDrawerLeftOpen(true);
        window.setTimeout(() => window.dispatchEvent(new CustomEvent("xxzztai:open-card", { detail: pending })), 0);
        return;
      }
      if (value.kind === "axiom") {
        setTab("emergence");
        if (isDesktop) setLeftOpen(true);
        else setDrawerLeftOpen(true);
        return;
      }
      if (value.kind === "chapter" || value.kind === "blueprint") {
        setReview(null);
        // A newly applied chapter may not be in the stale directory yet. Refresh before
        // selecting it, otherwise the missing-chapter fallback sends the author to chapter one.
        void flush().then(() => actions.refresh()).then(() => {
          setChapterId(value.id);
          syncChapterRoute(value.id);
        }).catch(() => {});
      }
      if (value.kind === "outline" || value.kind === "volume-outline" || value.kind === "blueprint") {
        setTab("outline");
        setLeftOpen(true);
      }
    };
    window.addEventListener("xxzztai:agent-review", open);
    window.addEventListener("xxzztai:agent-navigate", navigate);
    return () => {
      window.removeEventListener("xxzztai:agent-review", open);
      window.removeEventListener("xxzztai:agent-navigate", navigate);
    };
  }, [novelId, flush, setChapterId, actions, setReview, setTab, setLeftOpen, isDesktop, syncChapterRoute]);

  // 助手一改完正文（任务进入 ready 且有待确认正文候选）：
  // 作者正好停在那一章 → 直接内联打开；作者在别的章写字 → 只挂一条非模态提示，绝不换章。
  React.useEffect(() => {
    const updated = (event: Event) => {
      const nextRun = (event as CustomEvent<AgentRun>).detail;
      if (nextRun.novelId === novelIdRef.current) syncPending(nextRun);
      // Applying from either the card or inline review must leave the author in the editable chapter.
      const next = updateAgentReview(reviewRef.current, nextRun);
      if (next !== reviewRef.current) setReview(next);
    };
    const ready = (event: Event) => {
      const nextRun = (event as CustomEvent<AgentRun>).detail;
      if (nextRun.novelId !== novelIdRef.current) return;
      syncPending(nextRun);
      if (nextRun.status !== "ready" || reviewRef.current || openingReviewRef.current) return;
      const change = autoReviewChange(nextRun, seenReviewKeys, currentChapterRef.current);
      if (!change) return;
      const target = chapterReviewSections(change)[0]?.chapterId;
      if (!target || target !== currentChapterRef.current) return;
      openingReviewRef.current = true;
      void openReviewRef.current(nextRun, change.id, true)
        .catch(() => {})
        .finally(() => { openingReviewRef.current = false; });
    };
    window.addEventListener(AGENT_UPDATED, updated);
    window.addEventListener(AGENT_REVIEW_READY, ready);
    return () => {
      window.removeEventListener(AGENT_UPDATED, updated);
      window.removeEventListener(AGENT_REVIEW_READY, ready);
    };
  }, [setReview, syncPending]);

  // 审阅绑定章节：切到别的章节就收起，避免旧稿 diff 盖住当前正文。
  React.useEffect(() => {
    if (!review) return;
    const change = review.run.changes.find(item => item.id === review.changeId);
    const target = change && chapterReviewSections(change)[0]?.chapterId;
    if (target && target !== chapterId) closeReview();
  }, [chapterId, review, closeReview]);

  /* ---------------- 主题 ---------------- */

  React.useEffect(() => {
    setTheme(readSurfaceTheme());
  }, []);

  const toggleTheme = React.useCallback(() => {
    const current: EditorTheme = readSurfaceTheme();
    const next: EditorTheme = current === "dark" ? "light" : "dark";
    applyTheme(next, true);
    setTheme(next);
  }, []);

  // 浏览器标签页标题跟着作品走
  React.useEffect(() => {
    if (!tree?.novel.title) return;
    document.title = `${tree.novel.title} · ${tr("写作台")}`;
  }, [tree?.novel.title, tr]);

  /* ---------------- 三栏 / 沉浸 ---------------- */

  const leftPanel = useResizePanel(288, { min: 240, max: 320, side: "left" });
  const rightPanel = useResizePanel(384, { min: 320, max: 480, side: "right" });

  /**
   * 正文可用宽预估，与下面的实际布局同源（两处都读这几个值，不再各算一遍）。
   * 560 是「一屏能写」的下限，判据写在 lib/editor/layout-metrics.ts 里。
   */
  const layout = predictLayout(panelWidth, leftPanel.width, rightPanel.width, isDesktop && leftOpen && !immersive);
  const leftPanelWidth = layout.leftWidth;
  const leftInlineVisible = layout.leftInlineWidth > 0;
  const isWide = layout.inlineRight;
  const { present: rightDrawerPresent, ...rightDrawerMotion } = useOverlayMotion(!isWide && drawerRightOpen, rightDrawerRef);

  /** 左栏：桌面折叠/展开内联栏；窄屏切换抽屉 */
  const toggleLeft = React.useCallback(() => {
    if (isDesktop) setLeftOpen((prev) => !prev);
    else setDrawerLeftOpen((prev) => !prev);
  }, [isDesktop, setLeftOpen]);
  /** 右栏：宽屏折叠/展开内联 AI 栏；窄屏切换 AI 抽屉 */
  const toggleRight = React.useCallback(() => {
    if (isWide) setRightOpen((prev) => !prev);
    else setDrawerRightOpen((prev) => !prev);
  }, [isWide, setRightOpen]);
  const toggleImmersive = React.useCallback(() => {
    setImmersive((prev) => {
      const next = !prev;
      if (next) {
        setRightOpen(false);
        setDrawerRightOpen(false);
        setDrawerLeftOpen(false);
      }
      return next;
    });
  }, [setImmersive, setRightOpen]);
  const exitImmersive = React.useCallback(() => setImmersive(false), [setImmersive]);

  /** AI 面板在当前断点下是否可见 */
  const aiPanelVisible = isWide ? rightOpen : drawerRightOpen;

  /** AI 面板聚焦：面板已展开时直接广播；未展开时先展开，等面板挂载后再广播 */
  const pendingAiFocusRef = React.useRef(false);
  const requestAiFocus = React.useCallback(() => {
    if (aiPanelVisible) {
      emitFocusAi();
      return;
    }
    pendingAiFocusRef.current = true;
    if (isWide) setRightOpen(true);
    else setDrawerRightOpen(true);
  }, [aiPanelVisible, isWide, setRightOpen]);

  React.useEffect(() => {
    if (!aiPanelVisible || !pendingAiFocusRef.current) return;
    pendingAiFocusRef.current = false;
    const timer = window.setTimeout(() => emitFocusAi(), 120);
    return () => window.clearTimeout(timer);
  }, [aiPanelVisible]);

  React.useEffect(()=>{
    window.addEventListener(HAND_OFF_EVENT,requestAiFocus);
    return()=>window.removeEventListener(HAND_OFF_EVENT,requestAiFocus);
  },[requestAiFocus]);

  const back = novelBackTarget(pathname, novelId);
  const navigate = React.useCallback((href: string) => {
    void navigateAfterSaving(flush, () => router.push(href)).catch((error) => {
      toast({
        title: tr("未能离开写作台"),
        description: error instanceof Error ? error.message : tr("请检查保存状态后重试。"),
        tone: "error",
      });
    });
  }, [flush, router, toast, tr]);
  const goBack = React.useCallback(() => navigate(back.href), [navigate, back.href]);
  const goOverview = React.useCallback(() => navigate(`/novel/${novelId}`), [navigate, novelId]);

  /* ---------------- 快捷键 ---------------- */

  /** 打开左栏某个页签（桌面展开内联栏 / 窄屏打开抽屉） */
  const openLeftTab = React.useCallback(
    (next: EditorLeftTab) => {
      setTab(next);
      if (isDesktop) setLeftOpen(true);
      else setDrawerLeftOpen(true);
    },
    [isDesktop, setTab, setLeftOpen],
  );

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSaveShortcut(event)) return;
      event.preventDefault();
      event.stopPropagation();
      saveChapter();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [saveChapter]);

  useHotkeys(
    {
      // 聚焦 AI 输入框（Ctrl/Cmd+J 被浏览器占用为下载页，改用 Alt+J）
      "alt+j": (event) => {
        event.preventDefault();
        requestAiFocus();
      },
      // 左栏 / 右栏 / 沉浸
      "alt+1": (event) => {
        event.preventDefault();
        toggleLeft();
      },
      "alt+2": (event) => {
        event.preventDefault();
        toggleRight();
      },
      "alt+3": (event) => {
        event.preventDefault();
        toggleImmersive();
      },
      // 直达左栏四个页签（浏览器保留 Ctrl/Cmd+1..9，改用 mod+shift+数字）
      "mod+shift+1": (event) => {
        event.preventDefault();
        openLeftTab("toc");
      },
      "mod+shift+2": (event) => {
        event.preventDefault();
        openLeftTab("outline");
      },
      "mod+shift+3": (event) => {
        event.preventDefault();
        openLeftTab("codex");
      },
      "mod+shift+4": (event) => {
        event.preventDefault();
        openLeftTab("archives");
      },
      // 命令面板
      "mod+k": (event) => {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
      },
      // Esc 退出沉浸 / 关闭抽屉（useHotkeys 的 key 是 event.key.toLowerCase()）
      esc: () => {
        if (drawerRightOpen) setDrawerRightOpen(false);
        else if (drawerLeftOpen) setDrawerLeftOpen(false);
        else if (immersive) exitImmersive();
      },
      escape: () => {
        if (drawerRightOpen) setDrawerRightOpen(false);
        else if (drawerLeftOpen) setDrawerLeftOpen(false);
        else if (immersive) exitImmersive();
      },
    },
    [flush, requestAiFocus, toggleLeft, toggleRight, toggleImmersive, immersive, exitImmersive, drawerLeftOpen, drawerRightOpen, openLeftTab],
  );

  /* ---------------- 离开页面提示 ---------------- */

  React.useEffect(() => {
    if (!hasUnsaved) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedNow()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasUnsaved, hasUnsavedNow]);

  React.useEffect(() => {
    const openPanel = (event: Event) => {
      const next = (event as CustomEvent<{ tab?: EditorLeftTab }>).detail?.tab;
      if (next !== "toc" && next !== "outline" && next !== "codex" && next !== "archives") return;
      openLeftTab(next);
    };
    const openAi = () => {
      if (isWide) setRightOpen(true);
      else setDrawerRightOpen(true);
    };
    window.addEventListener("xxzztai:editor-panel", openPanel);
    window.addEventListener("xxzztai:hand-off", openAi);
    return () => {
      window.removeEventListener("xxzztai:editor-panel", openPanel);
      window.removeEventListener("xxzztai:hand-off", openAi);
    };
  }, [isWide, openLeftTab]);

  /* ---------------- 后台待审：只提示，不换章 ---------------- */

  const [, bumpDismiss] = React.useReducer((n: number) => n + 1, 0);
  /** 当前章以外最靠前的一条待审：只在提示条里露一次，不抢焦点、不换章 */
  const notice = pendingOpens.find((item) =>
    item.chapterId !== chapterId && !dismissedNoticeRef.current.has(reviewKey(item.run.id, item.changeId))) ?? null;
  const pendingChapterCounts = React.useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of pendingOpens) counts[item.chapterId] = (counts[item.chapterId] ?? 0) + item.count;
    return counts;
  }, [pendingOpens]);
  const pendingReviewTotal = pendingOpens.reduce((sum, item) => sum + item.count, 0);
  const openPendingChange = (item: PendingChapterChange) => {
    dismissedNoticeRef.current.delete(reviewKey(item.run.id, item.changeId));
    if (item.chapterId !== currentChapterRef.current) returnChapterRef.current = currentChapterRef.current;
    void openReview(item.run, item.changeId, false).catch(() => {});
  };

  /* ---------------- 渲染 ---------------- */

  if (loading && !tree) return <EditorLoading />;
  if (notFound) return <EditorNotFound />;
  if (error && !tree) return <EditorError message={error} onRetry={() => void actions.refresh()} />;

  const title = activeDraft?.title ?? chapter?.title ?? "";
  const wordCount = activeDraft?.wordCount ?? chapter?.wordCount ?? 0;
  const status = activeDraft?.status ?? chapter?.status ?? "draft";

  /* 内联栏只在对应断点渲染；窄屏一律走抽屉，避免挤压正文 */
  const showRightInline = isWide && rightOpen;

  /** 打开目录（桌面展开内联栏 / 窄屏打开抽屉），并切到目录页签 */
  const openToc = () => { setImmersive(false); openLeftTab("toc"); };

  return (
    <EditorBridgeProvider value={bridge}>
      <div
        className="flex h-full min-h-0 flex-col overflow-hidden bg-paper text-ink"
      >
        {historyChapterId && historyChapterId === chapterId ? (
          <ChapterHistory
            key={historyChapterId}
            chapterId={historyChapterId}
            onClose={() => setHistoryChapterId(null)}
            onCreate={() => withSavedChapter(historyChapterId, (expectedUpdatedAt) =>
              apiPost<ChapterVersionSummary>(`/api/chapters/${historyChapterId}/versions`, { expectedUpdatedAt }),
            )}
            onRestore={(versionId) => withSavedChapter(historyChapterId, async (expectedUpdatedAt) => {
              const restored = await apiPatch<Chapter>(`/api/chapters/${historyChapterId}/versions/${versionId}`, { expectedUpdatedAt });
              syncSavedChapter(restored);
              notifyDataChanged("archives");
            })}
          />
        ) : null}
        {immersive ? null : (
          <EditorHeader
            novelId={novelId}
            novel={tree?.novel ?? null}
            volumeTitle={volume?.title ?? null}
            title={title}
            saveState={activeRecovery ? "dirty" : saveState}
            lastSavedAt={lastSavedAt}
            immersive={immersive}
            leftCollapsed={isDesktop ? !leftOpen : !drawerLeftOpen}
            rightCollapsed={isWide ? !rightOpen : !drawerRightOpen}
            theme={theme}
            onBack={goBack}
            onOverview={goOverview}
            onSave={saveChapter}
            canSave={Boolean(activeDraft) && !activeRecovery}
            onOpenHistory={chapterId && activeDraft && !activeRecovery ? () => setHistoryChapterId(chapterId) : undefined}
            backLabel={back.label}
            onToggleLeft={toggleLeft}
            onToggleRight={toggleRight}
            onToggleImmersive={toggleImmersive}
            onToggleTheme={toggleTheme}
            chapterPosition={chapterIndex >= 0 ? chapterIndex + 1 : null}
            chapterTotal={chapters.length}
            prevChapterTitle={prevChapter?.title ?? null}
            nextChapterTitle={nextChapter?.title ?? null}
            onPrevChapter={prevChapter ? () => selectChapter(prevChapter.id) : undefined}
            onNextChapter={nextChapter ? () => selectChapter(nextChapter.id) : undefined}
            pendingReviewCount={pendingReviewTotal}
            onOpenPendingReview={() => { const first = pendingOpens[0]; if (first) openPendingChange(first); }}
          />
        )}

        {/* 后台改完但作者在别的章：一条非模态提示，不换章、不抢焦点 */}
        {notice && !immersive ? (
          <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-accent/20 bg-accent-soft px-3 py-1.5 text-[12px] text-ink">
            <p className="min-w-0 flex-1 truncate">
              {tr("「{title}」的 {n} 处改动已生成，你还在写当前章。", { title: notice.chapterTitle, n: notice.count })}
            </p>
            <Button size="sm" variant="secondary" className="h-7 shrink-0 px-2 text-[11px]" onClick={() => openPendingChange(notice)}>
              {tr("去审阅")}
            </Button>
            <button
              type="button"
              className="shrink-0 rounded px-1 text-[11px] text-ink-3 transition-colors duration-150 hover:text-ink"
              onClick={() => { dismissedNoticeRef.current.add(reviewKey(notice.run.id, notice.changeId)); bumpDismiss(); }}
            >
              {tr("稍后")}
            </button>
          </div>
        ) : null}

        <div className="relative flex min-h-0 flex-1">
          {/* 左栏：目录 / 章纲 / 设定 / 档案（仅 ≥768 内联）。
              桌面下始终挂载，折叠 / 沉浸只切显隐：各面板不卸载，页签、草稿与已拉取的数据都保留 */}
          {isDesktop ? (
            <>
              <aside
                style={{ width: leftPanelWidth }}
                className={cn("min-h-0 shrink-0 overflow-hidden", leftInlineVisible ? "flex" : "hidden")}
                aria-label={tr("目录、章纲、设定与档案")}
                aria-hidden={leftInlineVisible ? undefined : true}
              >
                <LeftPanel
                  novelId={novelId}
                  tree={tree}
                  loading={loading}
                  currentChapterId={chapterId}
                  currentVolumeId={volume?.id ?? null}
                  tab={tab}
                  onTabChange={setTab}
                  actions={directoryActions}
                  onSelectChapter={selectChapter}
                  pendingCounts={pendingChapterCounts}
                />
              </aside>
              {leftInlineVisible ? (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={tr("拖拽调整左栏宽度")}
                  onPointerDown={leftPanel.onPointerDown}
                  className="w-1 shrink-0 cursor-col-resize border-r border-line bg-surface-2/40 transition-colors duration-150 hover:bg-accent-soft"
                />
              ) : null}
            </>
          ) : null}

          {/* 中栏：正文 */}
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            {hasConflict && !activeRecovery ? (
              <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2 text-sm text-ink">
                <p className="flex-1">{tr("章节已有新修改。请复制需要保留的内容，再打开已保存版本合并。")}</p>
                <Button size="sm" variant="secondary" onClick={() => setDiscardRecoveryOpen(true)}>{tr("使用已保存版本")}</Button>
              </div>
            ) : null}
            <ConfirmDialog
              open={discardRecoveryOpen}
              title={tr("丢弃临时草稿？")}
              description={tr("临时草稿将被删除，无法撤销；数据库中已保存的章节不会改变。")}
              confirmText={tr("丢弃草稿")}
              danger
              loading={discardRecoveryLoading}
              onClose={() => setDiscardRecoveryOpen(false)}
              onConfirm={() => void useSavedVersion()}
            />
            {chapterApi.error && !chapter ? (
              <div role="alert" className="m-auto space-y-3 p-6 text-sm text-ink-3">
                <p>{tr("正文加载失败：{error}", { error: chapterApi.error })}</p>
                <button type="button" className="text-accent" onClick={() => void chapterApi.refresh()}>{tr("重新加载")}</button>
              </div>
            ) : chapterMeta && !chapter ? (
              <p role="status" className="m-auto text-sm text-ink-4">{tr("正在加载正文…")}</p>
            ) : chapter && !activeDraft ? (
              <p role="status" className="m-auto text-sm text-ink-4">{tr("正在加载草稿…")}</p>
            ) : chapter && activeRecovery ? (
              <div className="flex h-full items-center justify-center">
                <EmptyState
                  icon={<Feather className="size-5" />}
                  title={tr("发现未保存的临时草稿")}
                  description={tr("上次离开时未能确认保存。恢复草稿后可以核对内容。如果已保存版本有变化，请手动合并需要保留的内容。临时草稿只保存在此浏览器标签页中。")}
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button variant="primary" onClick={restoreRecovery}>{tr("恢复临时草稿")}</Button>
                      <Button variant="secondary" onClick={() => setDiscardRecoveryOpen(true)}>{tr("使用已保存版本")}</Button>
                    </div>
                  }
                />
              </div>
            ) : chapter && activeDraft ? (
              <EditorCanvas
                key={chapter.id}
                chapterId={chapter.id}
                chapterPositions={chapterPositions.current}
                initialContent={activeDraft.content}
                title={title}
                status={status}
                publishedAt={chapter.publishedAt}
                onTogglePublish={togglePublished}
                wordCount={wordCount}
                targetWords={targetWords}                saveState={saveState}
                lastSavedAt={lastSavedAt}
                updatedAt={chapter.updatedAt}
                immersive={immersive}
                fontSize={fontSize}
                lineHeight={lineHeight}
                firstLineIndent={firstLineIndent}
                fontWeight={editorLayout.editorFontWeight}
                letterSpacing={editorLayout.editorLetterSpacing}
                paragraphSpacing={editorLayout.paragraphSpacing}
                pagePaddingX={editorLayout.pagePaddingX}
                pagePaddingY={editorLayout.pagePaddingY}
                maxContentWidth={editorLayout.maxContentWidth}
                showStatusBar={editorLayout.showStatusBar}
                showInlineHints={editorLayout.showInlineHints}
                onTitleChange={setTitle}
                onContentChange={setContent}
                onStatusChange={setStatus}
                onEditorReady={handleEditorReady}
                onSelectionChange={setSelection}
                onAskAi={requestAiFocus}
                onExitImmersive={exitImmersive}
                onSave={saveChapter}
                review={review}
                onCloseReview={closeReview}
                aiBar={
                  <EditorErrorBoundary
                    resetKey={`tasks:${chapter.id}`}
                    title={tr("AI 快捷任务")}
                  >
                    <AiTaskBar
                      novelId={novelId}
                      chapterId={chapter.id}
                      selection={selection.empty ? undefined : selection.text}
                      context={settings?.defaultContext}
                    />
                  </EditorErrorBoundary>
                }
              />
            ) : (
              <div className="flex h-full items-center justify-center px-6">
                <EmptyState
                  icon={<Feather className="size-5" />}
                  title={chapters.length === 0 ? tr("这份作品还没有章节") : tr("选择一章开始写")}
                  description={
                    chapters.length === 0
                      ? tr("先在左侧目录新建一章；写下的每个字都会自动保存在本地。")
                      : tr("从左侧目录点开一章，或者新建一章继续往下写。")
                  }
                  action={
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Plus className="size-3.5" />}
                      onClick={openToc}
                    >
                      {tr("打开目录")}
                    </Button>
                  }
                />
              </div>
            )}
          </main>

          {/* 右栏：AI 协作。正文够宽才内联；不够则与正文并排，宽度取一半，绝不盖住正文 */}
          {showRightInline ? <div role="separator" aria-orientation="vertical" aria-label={tr("拖拽调整右栏宽度")} onPointerDown={rightPanel.onPointerDown} className="w-1 shrink-0 cursor-col-resize border-l border-line bg-surface-2/40 hover:bg-accent-soft" /> : null}
          {/* Keep one panel mounted across collapse, immersion and responsive layouts. */}
          <aside
            ref={rightDrawerRef}
            {...(!isWide ? rightDrawerMotion : {})}
            style={{ width: isWide ? layout.rightWidth : Math.min(440, panelWidth * 0.5), maxWidth: "100%" }}
            className={cn("min-h-0 min-w-0 shrink-0 overflow-hidden bg-surface", isWide ? (showRightInline ? "flex" : "hidden") : (rightDrawerPresent ? "xz-drawer-motion relative z-30 flex border-l border-line shadow-float" : "hidden"))}
            aria-label={tr("AI 协作面板")}
          >
            <EditorRightRail novelId={novelId} chapterId={chapterMeta?.id??null} chapterTitle={chapter ? title : chapterMeta?.title ?? null} selectionText={selection.empty ? undefined : selection.text} autoInsertIllustration={settings?.image?.autoInsert ?? false} imageReady={Boolean(settings?.image?.apiKey)} onInsertIllustration={insertIllustration} onRemoveIllustrationFromText={removeIllustrationFromText} onOpenChapter={(id)=>setChapterId(id)} onClose={()=>isWide?setRightOpen(false):setDrawerRightOpen(false)}/>
          </aside>
        </div>

        {/* 窄屏：目录 / 章纲 / 设定 / 档案 抽屉 */}
        <Sheet
          open={!isDesktop && drawerLeftOpen && !immersive}
          onClose={() => setDrawerLeftOpen(false)}
          title={tr("目录与资料")}
          width={356}
          side="left"
          layer="drawer"
        >
          <div className="flex h-full min-h-0 flex-col">
            <LeftPanel
              novelId={novelId}
              tree={tree}
              loading={loading}
              currentChapterId={chapterId}
              currentVolumeId={volume?.id ?? null}
              tab={tab}
              onTabChange={setTab}
              actions={directoryActions}
              onSelectChapter={selectChapter}
            />
          </div>
        </Sheet>

        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          novelId={novelId}
          chapters={chapters}
          onOpenChapter={selectChapter}
          onOpenTab={openLeftTab}
        />

        {/* 选区状态给屏幕阅读器（视觉上已在正文状态条展示） */}
        <span className="sr-only" aria-live="polite">
          {selection.empty ? "" : tr("已选中 {n} 字", { n: selection.text.length })}
        </span>
      </div>
    </EditorBridgeProvider>
  );
}
