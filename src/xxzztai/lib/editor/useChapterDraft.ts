"use client";

import * as React from "react";
import { ApiError } from "@/lib/client/api";
import type { Chapter, ChapterStatus } from "@/lib/types";
import { readRecoveryDraft, removeMatchingRecoveryDraft, sameChapterDraft, writeRecoveryDraft } from "./draft-recovery";
import { createSaveQueue } from "./save-queue";
import type { ChapterPatch, SaveState } from "./types";

/** 当前章节的本地草稿（编辑器的唯一事实来源） */
export interface ChapterDraft {
  chapterId: string;
  expectedUpdatedAt?: string | null;
  title: string;
  content: string;
  summary: string;
  status: ChapterStatus;
  wordCount: number;
}

function toDraft(chapter: Chapter): ChapterDraft {
  return {
    chapterId: chapter.id,
    expectedUpdatedAt: chapter.updatedAt,
    title: chapter.title,
    content: chapter.content,
    summary: chapter.summary,
    status: chapter.status,
    wordCount: chapter.wordCount,
  };
}

interface UseChapterDraftOptions {
  /** 当前选中章节；null 表示没有打开任何章节 */
  chapter: Chapter | null;
  /** 停止输入后多久自动保存（取 AppSettings.autoSaveDelayMs，默认 1200） */
  delayMs?: number;
  /** 是否自动保存（AppSettings.autoSave） */
  autoSave?: boolean;
  /** 真正落库的 PATCH，由调用方接 /api/chapters/[id] */
  onPersist: (chapterId: string, patch: ChapterPatch, expectedUpdatedAt: string | null, baseline: ChapterDraft | null) => Promise<Chapter>;
  /** 保存失败提示 */
  onError?: (message: string) => void;
  /** 浏览器临时草稿不可用时的提示 */
  onRecoveryError?: (message: string) => void;
}

/** 自动保存失败后的重试次数与退避间隔（3s → 6s → 12s → 24s → 30s） */
const MAX_SAVE_RETRIES = 5;
const RETRY_BASE_MS = 3000;
const RETRY_MAX_MS = 30000;
/** 连续失败到用尽重试次数后的收尾提示 */
const SAVE_GAVE_UP_MESSAGE = "自动保存连续失败，临时草稿已保留在浏览器中，请检查网络后手动保存。";

export interface ChapterDraftApi {
  draft: ChapterDraft | null;
  saveState: SaveState;
  lastSavedAt: string | null;
  /** 是否存在尚未落库的改动（用于离开页面提示） */
  hasUnsaved: boolean;
  hasUnsavedNow: () => boolean;
  getSavedRevision: (chapterId: string) => string | null;
  recoveryDraft: ChapterDraft | null;
  hasConflict: boolean;
  restoreRecovery: () => void;
  discardRecovery: (chapterId: string) => void;
  setTitle: (title: string) => void;
  setContent: (html: string, wordCount: number) => void;
  setSummary: (summary: string) => void;
  setStatus: (status: ChapterStatus) => void;
  /** 立即保存（Ctrl/Cmd+S、切章前、离开页面时） */
  flush: () => Promise<void>;
  /** 取消待执行的自动保存（卸载时用） */
  cancel: () => void;
  adoptSaved: (chapter: Chapter) => void;
}

/**
 * 章节草稿与自动保存。
 * - 停输入 delayMs 后自动 PATCH；
 * - 保存期间继续输入不会丢：pending 标记保留，保存成功后再排一次；
 * - 切章时由调用方先 flush，本 hook 也会在 chapterId 变化时清空状态。
 */
export function useChapterDraft({
  chapter,
  delayMs = 1200,
  autoSave = true,
  onPersist,
  onError,
  onRecoveryError,
}: UseChapterDraftOptions): ChapterDraftApi {
  const [draft, setDraft] = React.useState<ChapterDraft | null>(null);
  const [saveState, setSaveState] = React.useState<SaveState>("idle");
  const [lastSavedAt, setLastSavedAt] = React.useState<string | null>(null);
  const [hasUnsaved, setHasUnsaved] = React.useState(false);
  const [recoveryDraft, setRecoveryDraft] = React.useState<ChapterDraft | null>(null);

  const [hasConflict, setHasConflict] = React.useState(false);
  const conflictRef = React.useRef<ApiError | null>(null);
  const draftRef = React.useRef<ChapterDraft | null>(null);
  const baselineRef = React.useRef<ChapterDraft | null>(null);
  const pendingRef = React.useRef(false);
  const unsavedRef = React.useRef(false);
  const recoveryRef = React.useRef<ChapterDraft | null>(null);
  const timerRef = React.useRef<number | null>(null);
  const chapterRef = React.useRef<Chapter | null>(chapter);
  /** 连续自动保存失败次数：驱动退避重试，并保证提示只出现一次 */
  const retryCountRef = React.useRef(0);
  /** 重试要回到保存队列；队列在 saveNext 之后才建好，这里用 ref 兜住调用时机 */
  const runSaveQueueRef = React.useRef<() => Promise<void>>(async () => {});

  const onPersistRef = React.useRef(onPersist);
  const onErrorRef = React.useRef(onError);
  const onRecoveryErrorRef = React.useRef(onRecoveryError);
  React.useEffect(() => {
    onPersistRef.current = onPersist;
    onErrorRef.current = onError;
    onRecoveryErrorRef.current = onRecoveryError;
    chapterRef.current = chapter;
  });

  const reportRecoveryError = React.useCallback((message: string, error: unknown) => {
    console.error("[xxzztai] 临时草稿:", error);
    onRecoveryErrorRef.current?.(message);
  }, []);

  const setRecovery = React.useCallback((value: ChapterDraft | null) => {
    recoveryRef.current = value;
    setRecoveryDraft(value);
  }, []);

  const getSavedRevision = React.useCallback((chapterId: string) => {
    const baseline = baselineRef.current;
    return baseline?.chapterId === chapterId ? baseline.expectedUpdatedAt ?? null : null;
  }, []);

  const hasUnsavedNow = React.useCallback(() =>
    unsavedRef.current || recoveryRef.current !== null, []);

  const stashUnsaved = React.useCallback(() => {
    const current = draftRef.current;
    if (!current || !unsavedRef.current) return;
    try {
      writeRecoveryDraft(window.sessionStorage, current);
    } catch (error) {
      reportRecoveryError("无法保存浏览器临时草稿，请留在写作台并复制正文后重试保存。", error);
    }
  }, [reportRecoveryError]);

  const clearTimer = React.useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const saveNext = React.useCallback(async (): Promise<void> => {
    const current = draftRef.current;
    if (!current) return;
    pendingRef.current = false;
    setSaveState("saving");
    try {
      const saved = await onPersistRef.current(current.chapterId, {
        title: current.title, content: current.content, summary: current.summary,
        status: current.status, wordCount: current.wordCount,
      }, current.expectedUpdatedAt ?? null, baselineRef.current);
      try {
        removeMatchingRecoveryDraft(window.sessionStorage, current);
      } catch (error) {
        reportRecoveryError("章节已保存，但无法清理浏览器临时草稿。", error);
      }
      if (draftRef.current?.chapterId === current.chapterId) {
        const baseline = toDraft(saved);
        baselineRef.current = baseline;
        const next = pendingRef.current
          ? { ...draftRef.current, expectedUpdatedAt: saved.updatedAt }
          : baseline;
        draftRef.current = next;
        setDraft(next);
        unsavedRef.current = pendingRef.current;
        setLastSavedAt(saved.updatedAt);
        setSaveState(pendingRef.current ? "dirty" : "saved");
        setHasUnsaved(pendingRef.current);
      }
      retryCountRef.current = 0;
    } catch (err) {
      const conflict = err instanceof ApiError && err.status === 409;
      const sameChapter = draftRef.current?.chapterId === current.chapterId;
      let firstFailure = false;
      let exhausted = false;
      if (sameChapter) {
        pendingRef.current = true;
        unsavedRef.current = true;
        setSaveState("error"); setHasUnsaved(true);
        if (conflict) {
          conflictRef.current = err;
          setHasConflict(true);
          stashUnsaved();
        } else {
          // 网络抖动等临时故障：先落一份浏览器临时草稿兜底，再按退避重试，
          // 否则一次失败就让自动保存彻底停摆，作者的改动一直只留在内存里。
          stashUnsaved();
          retryCountRef.current += 1;
          firstFailure = retryCountRef.current === 1;
          if (retryCountRef.current <= MAX_SAVE_RETRIES) {
            const delay = Math.min(RETRY_BASE_MS * 2 ** (retryCountRef.current - 1), RETRY_MAX_MS);
            clearTimer();
            timerRef.current = window.setTimeout(() => {
              timerRef.current = null;
              void runSaveQueueRef.current().catch(() => {});
            }, delay);
          } else {
            exhausted = true;
            retryCountRef.current = 0;
          }
        }
      }
      // 退避重试期间不重复弹提示：只在首次失败与用尽次数时出声。
      if (!conflict && (firstFailure || exhausted || !sameChapter)) {
        onErrorRef.current?.(exhausted
          ? SAVE_GAVE_UP_MESSAGE
          : err instanceof Error ? err.message : "保存失败");
      }
      throw err;
    }
  }, [clearTimer, reportRecoveryError, stashUnsaved]);

  const [runSaveQueue] = React.useState(() =>
    createSaveQueue(() => pendingRef.current && draftRef.current !== null, saveNext),
  );
  React.useEffect(() => { runSaveQueueRef.current = runSaveQueue; }, [runSaveQueue]);

  const flush = React.useCallback(async (): Promise<void> => {
    clearTimer();
    if (recoveryRef.current) {
      const message = "请先恢复或丢弃当前章节的临时草稿。";
      onRecoveryErrorRef.current?.(message);
      throw new Error(message);
    }
    if (conflictRef.current) throw conflictRef.current;
    await runSaveQueue();
  }, [clearTimer, runSaveQueue]);

  /** 排自动保存定时器 */
  const schedule = React.useCallback((): void => {
    clearTimer();
    if (!autoSave || conflictRef.current) return;
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flush().catch(() => {});
    }, delayMs);
  }, [autoSave, delayMs, clearTimer, flush]);

  /** 切章：重置草稿与状态（先清 timer，调用方负责 flush 旧章） */
  const chapterId = chapter?.id ?? null;
  React.useEffect(() => {
    clearTimer();
    if (draftRef.current && draftRef.current.chapterId !== chapterId) stashUnsaved();
    pendingRef.current = false;
    unsavedRef.current = false;
    retryCountRef.current = 0;
    setRecovery(null);
    conflictRef.current = null;
    setHasConflict(false);
    baselineRef.current = null;
    const next = chapterRef.current;
    if (!next) {
      draftRef.current = null;
      setDraft(null);
      setSaveState("idle");
      setLastSavedAt(null);
      setHasUnsaved(false);
      return;
    }
    const fresh = toDraft(next);
    baselineRef.current = fresh;
    draftRef.current = fresh;
    setDraft(fresh);
    setSaveState("idle");
    setLastSavedAt(next.updatedAt);
    setHasUnsaved(false);
    try {
      const recovered = readRecoveryDraft(window.sessionStorage, next.id);
      if (recovered && sameChapterDraft(recovered, fresh)) {
        removeMatchingRecoveryDraft(window.sessionStorage, recovered);
      } else {
        setRecovery(recovered);
      }
    } catch (error) {
      reportRecoveryError("无法读取浏览器临时草稿，请确认浏览器存储可用。", error);
    }
    // 只按 id 重置：同章内容更新（保存回写、AI 应用）不能重置草稿
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);

  /** 统一修改草稿：标脏 + 重排自动保存 */
  const patchDraft = React.useCallback(
    (fields: Partial<Omit<ChapterDraft, "chapterId">>): void => {
      const previous = draftRef.current;
      if (!previous) return;
      const next: ChapterDraft = { ...previous, ...fields };
      draftRef.current = next;
      setDraft(next);
      pendingRef.current = true;
      unsavedRef.current = true;
      setHasUnsaved(true);
      if (conflictRef.current) stashUnsaved();
      else {
        setSaveState("dirty");
        schedule();
      }
    },
    [schedule, stashUnsaved],
  );

  const setTitle = React.useCallback((title: string) => patchDraft({ title }), [patchDraft]);
  const setContent = React.useCallback(
    (content: string, wordCount: number) => patchDraft({ content, wordCount }),
    [patchDraft],
  );
  const setSummary = React.useCallback((summary: string) => patchDraft({ summary }), [patchDraft]);
  const setStatus = React.useCallback(
    (status: ChapterStatus) => patchDraft({ status }),
    [patchDraft],
  );

  React.useEffect(() => {
    window.addEventListener("pagehide", stashUnsaved);
    return () => {
      window.removeEventListener("pagehide", stashUnsaved);
      stashUnsaved();
      if (unsavedRef.current) {
        void flush().catch((error) => {
          console.error("[xxzztai] 离开写作台时保存失败:", error);
        });
      }
    };
  }, [flush, stashUnsaved]);

  const restoreRecovery = React.useCallback(() => {
    if (!recoveryDraft || draftRef.current?.chapterId !== recoveryDraft.chapterId) return;
    if (baselineRef.current?.expectedUpdatedAt !== recoveryDraft.expectedUpdatedAt) {
      baselineRef.current = null;
    }
    draftRef.current = recoveryDraft;
    pendingRef.current = true;
    unsavedRef.current = true;
    setDraft(recoveryDraft);
    setHasUnsaved(true);
    setSaveState("dirty");
    setRecovery(null);
  }, [recoveryDraft, setRecovery]);

  const discardRecovery = React.useCallback((id: string) => {
    if (draftRef.current?.chapterId !== id) return;
    try {
      const stored = readRecoveryDraft(window.sessionStorage, id);
      if (stored) removeMatchingRecoveryDraft(window.sessionStorage, stored);
      setRecovery(null);
    } catch (error) {
      reportRecoveryError("无法移除浏览器临时草稿，请检查浏览器存储后重试。", error);
    }
  }, [reportRecoveryError, setRecovery]);

  const adoptSaved = React.useCallback((saved: Chapter) => {
    if (draftRef.current?.chapterId !== saved.id) return;
    clearTimer();
    const next = toDraft(saved);
    baselineRef.current = next;
    conflictRef.current = null;
    setHasConflict(false);
    draftRef.current=next; pendingRef.current=false; unsavedRef.current=false;
    setDraft(next); setHasUnsaved(false); setSaveState("saved"); setLastSavedAt(saved.updatedAt);
  },[clearTimer]);

  return {
    draft,
    saveState,
    lastSavedAt,
    hasUnsaved: hasUnsaved || recoveryDraft !== null,
    hasUnsavedNow,
    getSavedRevision,
    recoveryDraft,
    hasConflict,
    restoreRecovery,
    discardRecovery,
    setTitle,
    setContent,
    setSummary,
    setStatus,
    flush,
    cancel: clearTimer,
    adoptSaved,
  };
}
