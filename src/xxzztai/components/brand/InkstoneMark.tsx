import { cn } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

/**
 * 小说写作台标识。内联矢量，不请求 /logo.svg。
 * 插件跑在 Harness 里，那个路径属于宿主，不是小说写作台的静态文件。
 *
 * 造型与仓库根目录的 icon.svg 一致：深墨底、宣纸页、朱砂印与笔锋 X。
 * 改这里就要同时改 icon.svg（插件列表、连接面板等宿主侧显示的是那一份）。
 */
export function InkstoneMark({ className }: { className?: string }) {
  const tr = useT();
  return (
    <svg viewBox="0 0 64 64" role="img" aria-label={tr("小说写作台")} className={cn("object-contain", className)}>
      <rect x="2" y="2" width="60" height="60" rx="16" fill="#201d18" />
      <rect x="6" y="6" width="52" height="52" rx="12" fill="#f5f1e8" />
      <path d="M16 15h24l8 8v26H16z" fill="#fffdf7" stroke="#201d18" strokeWidth="2.4" strokeLinejoin="round" />
      <path d="M40 15v8h8" fill="none" stroke="#201d18" strokeWidth="2.4" strokeLinejoin="round" />
      <rect x="23" y="25" width="22" height="22" rx="4" fill="#b5462f" />
      <path d="M28 30l12 12M40 30L28 42" fill="none" stroke="#fff7e8" strokeWidth="3.6" strokeLinecap="round" />
    </svg>
  );
}
