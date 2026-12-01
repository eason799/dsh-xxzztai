/**
 * 写作台的横向度量：唯一一处决定「右栏能不能内联」的地方。
 *
 * 判据是**正文可用宽**，不是面板宽。面板 1024 时左右并排，正文只剩 345px（≈15 字/行），
 * 面板够宽不等于写得下去。抽成纯函数是为了让阈值可复算：任何一处改了栏宽比例或拖拽条宽度，
 * 都能立刻算出五档宽度下正文还剩多少，而不是靠肉眼看截图。
 */

/** 一屏能写下去的下限。720 版心减两侧留白约 592（32.9 字/行 @18px），560 比它再窄一档。 */
export const MAIN_MIN_WIDTH = 560;
/** 栏间拖拽条 w-1 = 4px */
export const SEPARATOR_WIDTH = 4;
/** 左栏宽度上限占面板宽的比例 */
export const LEFT_PANEL_RATIO = 0.28;
/** 右栏宽度上限占面板宽的比例 */
export const RIGHT_PANEL_RATIO = 0.38;

export interface WorkbenchLayout {
  /** 左栏内联时的实际宽 */
  leftWidth: number;
  /** 右栏内联时的实际宽 */
  rightWidth: number;
  /** 左栏真正吃掉的横向空间（含拖拽条；折叠时为 0） */
  leftInlineWidth: number;
  /** 右栏若内联，正文还剩多宽 */
  mainWidthWithRight: number;
  /** 右栏是否内联：不够 MAIN_MIN_WIDTH 就走抽屉 */
  inlineRight: boolean;
  /** 实际正文宽（按 inlineRight 的结果算） */
  mainWidth: number;
}

export function predictLayout(
  panelWidth: number,
  leftPreferred: number,
  rightPreferred: number,
  leftInline: boolean,
): WorkbenchLayout {
  const leftWidth = Math.min(leftPreferred, panelWidth * LEFT_PANEL_RATIO);
  const rightWidth = Math.min(rightPreferred, panelWidth * RIGHT_PANEL_RATIO);
  const leftInlineWidth = leftInline ? leftWidth + SEPARATOR_WIDTH : 0;
  const mainWidthWithRight = panelWidth - leftInlineWidth - SEPARATOR_WIDTH - rightWidth;
  const inlineRight = mainWidthWithRight >= MAIN_MIN_WIDTH;
  const mainWidth = panelWidth - leftInlineWidth - (inlineRight ? rightWidth + SEPARATOR_WIDTH : 0);
  return { leftWidth, rightWidth, leftInlineWidth, mainWidthWithRight, inlineRight, mainWidth };
}
