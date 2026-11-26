/**
 * 类型检查用：页面文件沿用 Next.js App Router 的写法（`Metadata`、`layout.tsx`），
 * 但运行在 DSH 的 web 外壳里，不实际加载 next 包。这里只补类型，避免 tsc 报「找不到模块」。
 */
export interface Metadata {
  title?: string
  description?: string
  [key: string]: unknown
}
