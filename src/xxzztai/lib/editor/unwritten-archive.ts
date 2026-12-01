/**
 * 「未写入」留档：作者没做决定就确认提交时，那几段不进正文。
 *
 * 为什么必须在提交**之前**取快照：`store.ts` 部分提交后会把 `change.after` 覆盖成
 * 混合内容（保留段=新、未写入段=原文），提交完成后服务端已经拿不到 AI 的原建议。
 * 所以快照只活在这个模块里，是会话级内存，刷新即失。
 *
 * 已知降级（明确写出，勿当 bug 修）：刷新后折叠区退化为只有计数，
 * 不做 localStorage —— 那会把作者没采纳的 AI 草稿长期留在本地，代价大于收益。
 */

export interface UnwrittenUnit {
  /** 在本次审阅范围内的序号，用于「第 n 处」定位 */
  index: number;
  beforeText: string;
  afterText: string;
}

export interface UnwrittenSnapshot {
  runId: string;
  changeId: string;
  chapterTitle: string;
  createdAt: number;
  units: UnwrittenUnit[];
}

const snapshots = new Map<string, UnwrittenSnapshot>();
const listeners = new Set<() => void>();

const keyOf = (runId: string, changeId: string) => `${runId}:${changeId}`;

export function saveUnwritten(snapshot: UnwrittenSnapshot): void {
  snapshots.set(keyOf(snapshot.runId, snapshot.changeId), snapshot);
  for (const listen of listeners) listen();
}

export function readUnwritten(runId: string, changeId: string): UnwrittenSnapshot | null {
  return snapshots.get(keyOf(runId, changeId)) ?? null;
}

/** 订阅变更；返回退订函数（组件 useEffect 直接 return 它）。 */
export function subscribeUnwritten(listen: () => void): () => void {
  listeners.add(listen);
  return () => { listeners.delete(listen); };
}
