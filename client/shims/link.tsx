import React from "react"
import { navigate } from "./navigation"

type Href = string | { pathname?: string; search?: string; hash?: string }

function hrefOf(href: Href): string {
  if (typeof href === "string") return href
  const path = href.pathname || "/"
  const search = href.search ? (href.search.startsWith("?") ? href.search : `?${href.search}`) : ""
  return `${path}${search}${href.hash || ""}`
}

export function useLinkStatus(): { pending: boolean } {
  return { pending: false }
}

export default function Link({
  href,
  replace,
  children,
  onClick,
  onNavigate,
  ...rest
}: {
  href: Href
  replace?: boolean
  children?: React.ReactNode
  /**
   * 自定义跳转前钩子（对应 Next.js Link 的旧写法）：调用方通常先 preventDefault，
   * 再在保存队列 flush 之后自己 push。不实现它的话，属性会被当成未知 DOM 属性丢掉，
   * 点击会直接走下面的 navigate，最后一次自动保存前的输入就可能被跳过。
   */
  onNavigate?: (event: React.MouseEvent<HTMLAnchorElement>) => void
  onClick?: (event: React.MouseEvent<HTMLAnchorElement>) => void
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick">) {
  const url = hrefOf(href)
  return (
    <a
      {...rest}
      href={url}
      onClick={(event) => {
        onNavigate?.(event)
        onClick?.(event)
        if (event.defaultPrevented) return
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
        event.preventDefault()
        navigate(url, replace ? "replace" : "push")
      }}
    >
      {children}
    </a>
  )
}
