"use client";

/**
 * 右栏手风琴：同一时刻只允许一块「本章」辅助面板展开。
 *
 * 背景：右栏一列里挤了账本 / 认知 / 节奏 / 插图四个可展开面板，每个内容区
 * 各自 `max-h-[46vh]`，而 AI 面板是 `flex-1 min-h-0`。两块同时展开到上限时，
 * AI 消息区按算术会被压到 0。这里把「展开哪个」提到 Provider 统一管理：
 *
 * - 有 Provider（写作台右栏）：同点同一块 = 收起，点另一块 = 前一块自动收起；
 * - 没有 Provider（组件被单独复用）：退回本地状态，行为不变。
 *
 * 面板内容区的高度上限同步收到 30vh（见各面板），保证 AI 面板在任何一档
 * 高度下都留得下可写/可读的位置。
 */
import * as React from "react";

interface RailSectionContextValue {
  active: string | null;
  toggle: (id: string) => void;
}

const RailSectionContext = React.createContext<RailSectionContextValue | null>(null);

export function RailSectionProvider({
  initial = null,
  children,
}: {
  /** 初始展开的面板 id；null = 全部收起 */
  initial?: string | null;
  children: React.ReactNode;
}): React.ReactElement {
  const [active, setActive] = React.useState<string | null>(initial);
  const toggle = React.useCallback((id: string) => {
    setActive((current) => (current === id ? null : id));
  }, []);
  const value = React.useMemo(() => ({ active, toggle }), [active, toggle]);
  return <RailSectionContext.Provider value={value}>{children}</RailSectionContext.Provider>;
}

/** 返回 [是否展开, 切换]。id 在同一个 Provider 内唯一。 */
export function useRailSection(id: string, defaultOpen = false): [boolean, () => void] {
  const context = React.useContext(RailSectionContext);
  const [localOpen, setLocalOpen] = React.useState(defaultOpen);
  if (context) {
    return [context.active === id, () => context.toggle(id)];
  }
  return [localOpen, () => setLocalOpen((open) => !open)];
}
