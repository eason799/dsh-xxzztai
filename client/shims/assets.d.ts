/**
 * 类型检查用：构建时 CSS 由 esbuild / Tailwind 产出，仓库里没有 .css 的模块声明。
 * - `import "./styles.generated.css"` 走 esbuild 的 text loader，运行时是字符串；
 * - CSS Module 只取键名，运行时是 { 类名: 类名 }。
 * 两条规则都落在同一批文件名上，tsc 只认最先匹配的通配声明，所以统一声明成
 * 「字符串 & 键名映射」：取属性不报错，当作字符串用也不报错（client/index.tsx 里显式转换）。
 */
declare module "*.css" {
  const content: string & Record<string, string>
  export default content
}
