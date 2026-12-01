/**
 * 运行时键登记表（i18n 动态键盲区）
 *
 * 有几种键不会以 `tr("字面量")` 的形式出现，check-i18n 的字面量扫描看不到：
 * - 上下文抽屉的分节标题：服务端给出 `labelKey`，客户端是 `tr(labelKey, params)`；
 * - 任何「键先存进数据、渲染时才取出来翻译」的路径。
 *
 * 这类键的规矩：
 * 1. 键本身只能写在这里（`RuntimeKey` 类型由它推导），服务端传 `labelKey` 时由 tsc 把关；
 * 2. 带作者内容的部分用 `{占位符}` + `labelParams`，不要把卷名/人名拼进键里；
 * 3. 每个键都必须在 `en` 词典里有词条 —— `node scripts/check-i18n.mjs` 会核对。
 */
export const RUNTIME_KEYS = [
  "卷纲（{title}）",
  "世界快照 · 第 {day} 天",
  "翻旧账（按写权限）",
  "L0 硬契约",
] as const;

export type RuntimeKey = (typeof RUNTIME_KEYS)[number];
