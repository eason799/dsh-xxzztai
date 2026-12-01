import { routes } from "./generated/routes.js"

interface RouteModule {
  [method: string]: unknown
}

export interface NodeRequest {
  method?: string
  url?: string
  headers: Record<string, string | string[] | undefined>
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>
}

export interface NodeResponse {
  statusCode: number
  setHeader: (name: string, value: string | number | readonly string[]) => void
  getHeader?: (name: string) => unknown
  write: (chunk: Uint8Array) => boolean
  end: (chunk?: Uint8Array | string) => void
  on: (event: string, listener: () => void) => void
  once?: (event: string, listener: () => void) => void
  off?: (event: string, listener: () => void) => void
  headersSent?: boolean
  destroyed?: boolean
  flushHeaders?: () => void
}

interface CompiledRoute {
  pattern: string
  keys: string[]
  regex: RegExp
  score: number
  handlers: RouteModule & Record<string, unknown>
}

const compiled: CompiledRoute[] = routes
  .map((route) => {
    const keys: string[] = []
    const source = route.pattern
      .split("/")
      .map((part) => {
        if (part.startsWith(":")) {
          keys.push(part.slice(1))
          return "([^/]+)"
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      })
      .join("/")
    const score = route.pattern.split("/").filter((part) => part && !part.startsWith(":")).length * 10 + route.pattern.length
    return { pattern: route.pattern, keys, regex: new RegExp(`^${source}$`), score, handlers: route.handlers }
  })
  .sort((a, b) => b.score - a.score)

function rejection(ctx: { get?: (name: string) => unknown }, req: NodeRequest): number | null {
  try {
    const connection = ctx.get?.("connection") as { requestRejection?: (input: { headers: NodeRequest["headers"] }) => number | null | undefined } | undefined
    if (!connection || typeof connection.requestRejection !== "function") return 403
    const status = connection.requestRejection({ headers: req.headers })
    return status ? status : null
  } catch {
    return 403
  }
}

function json(res: NodeResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader("content-type", "application/json; charset=utf-8")
  res.setHeader("cache-control", "no-store")
  res.setHeader("content-length", Buffer.byteLength(text))
  res.end(text)
}

async function readBody(req: NodeRequest): Promise<Buffer> {
  if (!req[Symbol.asyncIterator]) return Buffer.alloc(0)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Uint8Array>) {
    const buffer = Buffer.from(chunk)
    size += buffer.length
    if (size > 32 * 1024 * 1024) {
      throw Object.assign(new Error("请求体过大"), { status: 413 })
    }
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function headersOf(req: NodeRequest): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (value == null) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else {
      headers.set(key, value)
    }
  }
  return headers
}

async function writeWebResponse(res: NodeResponse, response: Response): Promise<void> {
  res.statusCode = response.status
  response.headers.forEach((value, key) => {
    if (key === "transfer-encoding" || key === "content-length") return
    res.setHeader(key, value)
  })
  if (!response.body) {
    res.end()
    return
  }
  if (typeof res.flushHeaders === "function") res.flushHeaders()
  const reader = response.body.getReader()
  const cancel = () => {
    reader.cancel().catch(() => undefined)
  }
  res.on("close", cancel)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        if (!res.destroyed) res.end()
        return
      }
      if (res.destroyed) return
      const chunk = Buffer.from(value)
      if (!res.write(chunk)) {
        // 背压时只等 drain 会在客户端断开后永远挂住：socket 被销毁时 Node 只发 close，
        // drain 不会再触发，这个请求就永远收不尾（导出中途关页面会积压挂起的 handler）。
        await new Promise<void>((resolve) => {
          const settle = () => {
            res.off?.("drain", settle)
            res.off?.("close", settle)
            res.off?.("error", settle)
            resolve()
          }
          if (typeof res.once === "function") {
            res.once("drain", settle)
            res.once("close", settle)
            res.once("error", settle)
          } else {
            res.on("drain", settle)
            res.on("close", settle)
            res.on("error", settle)
          }
        })
        if (res.destroyed) return
      }
    }
  } finally {
    res.off?.("close", cancel)
  }
}

export async function handleHttp(
  ctx: { get?: (name: string) => unknown },
  req: NodeRequest,
  res: NodeResponse,
  prefix: string,
): Promise<void> {
  const denied = rejection(ctx, req)
  if (denied) {
    json(res, denied, { error: "未授权" })
    return
  }
  const url = new URL(req.url || "/", "http://xxzztai.local")
  const pathname = url.pathname.replace(new RegExp(`^${prefix}`), "") || "/"
  const method = (req.method || "GET").toUpperCase()
  // 跨站表单 / fetch 能把任意站点变成写接口的调用方。浏览器一定会带 Sec-Fetch-Site，
  // 非浏览器客户端（测试、脚本）不带这个头，照常放行；鉴权仍由宿主的 connection 负责。
  const fetchSite = Array.isArray(req.headers["sec-fetch-site"]) ? req.headers["sec-fetch-site"][0] : req.headers["sec-fetch-site"]
  if (method !== "GET" && method !== "HEAD" && fetchSite === "cross-site") {
    json(res, 403, { error: "拒绝跨站请求" })
    return
  }
  const match = compiled.find((route) => route.regex.test(pathname))
  if (!match) {
    json(res, 404, { error: `接口不存在：${method} ${pathname}` })
    return
  }
  const found = pathname.match(match.regex)
  const params: Record<string, string> = {}
  try {
    match.keys.forEach((key, index) => {
      params[key] = decodeURIComponent(found?.[index + 1] || "")
    })
  } catch (error) {
    if (!(error instanceof URIError)) throw error
    json(res, 400, { error: "URL 路径编码无效" })
    return
  }
  const handlers = match.handlers as Record<string, (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response> | Response>
  const handler = handlers[method]
  if (typeof handler !== "function") {
    json(res, 405, { error: `${method} 不被这个接口支持` })
    return
  }
  const controller = new AbortController()
  const onClose = () => controller.abort()
  res.on("close", onClose)
  try {
    const hasBody = method !== "GET" && method !== "HEAD"
    const body = hasBody ? await readBody(req) : undefined
    const request = new Request(url, {
      method,
      headers: headersOf(req),
      body: body && body.length > 0 ? new Uint8Array(body) : undefined,
      signal: controller.signal,
    })
    const response = await handler(request, { params: Promise.resolve(params) })
    if (res.headersSent || res.destroyed) return
    await writeWebResponse(res, response)
  } catch (error) {
    if (res.headersSent || res.destroyed) return
    const status = typeof (error as { status?: number }).status === "number" ? (error as { status: number }).status : 500
    // 内部错误原文可能带绝对路径或 SQL 片段，只回一句可展示的话；细节留在服务端日志。
    const message = status === 413 ? "请求体过大" : "服务器内部错误，请稍后重试"
    json(res, status, { error: message })
  } finally {
    res.off?.("close", onClose)
  }
}

