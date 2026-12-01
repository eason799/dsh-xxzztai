/**
 * E2E 宿主桩：把 dist/host.js 的插件跑起来，暴露 HTTP + 一个把客户端插件挂到
 * 假宿主槽位上的页面，供 Playwright 在真 Chromium 里点。
 * 这里不模拟 DSH 的完整界面，只提供插件真正依赖的三样东西：
 * 槽位（slots.inject/register）、语言快照（locale），以及 /xxzztai/api 路由。
 */
import { createServer } from "node:http"
import { Readable } from "node:stream"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { pathToFileURL } from "node:url"
import { build } from "esbuild"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const hostModule = await import(pathToFileURL(path.join(root, "dist/host.js")).href)
const pluginModule = hostModule.default ?? hostModule

const ctx = {
  get(name) {
    if (name === "connection") return { requestRejection: () => null }
    if (name === "credentials") return { resolve: async () => ({ value: "e2e-fixture" }) }
    return undefined
  },
  deepseekAccount: { getState: async () => ({ status: "signed-out" }) },
  llm: {
    listProviders: () => [{ id: "deepseek-account" }, { id: "deepseek-official" }],
    listModels: async () => [{ id: "deepseek-flash", label: "E2E model", contextWindow: 32000 }],
    async *stream() {
      yield { type: "text-delta", text: "E2E 固定回复" }
      yield { type: "finish", reason: { kind: "stop" } }
    },
  },
}
pluginModule.apply(ctx)
const handler = hostModule.createHttpHandler(ctx)

const depsSource = `
import * as React from "react"
import * as JSX from "react/jsx-runtime"
import * as ReactDOM from "react-dom"
import * as ReactDOMClient from "react-dom/client"
window.__DSH_E2E_DEPS__ = { react: React, "react/jsx-runtime": JSX, "react-dom": ReactDOM, "react-dom/client": ReactDOMClient }
`
const workDir = path.join(root, ".tmp-e2e")
await build({
  stdin: { contents: depsSource, resolveDir: root, loader: "js" },
  bundle: true,
  format: "iife",
  outfile: path.join(workDir, "deps.js"),
  logLevel: "silent",
})

const harness = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>xxzztai e2e harness</title>
<style>html,body{margin:0;height:100%;} #root{height:100vh;}</style>
<script src="/deps.js"></script>
<script>
  // DSH 客户端加载器的桩：接住 factory(require)，把它当成模块导出
  window.__ModuleLoader__ = {
    load({ id, factory }) {
      const deps = window.__DSH_E2E_DEPS__
      const require = name => {
        if (!deps[name]) throw new Error("missing dep " + name)
        return deps[name]
      }
      const exported = factory(require)
      window.__DSH_E2E_MODULE__ = exported && (exported.default ?? exported)
      window.__DSH_E2E_ID__ = id
    },
  }
</script>
<script src="/client.js"></script>
<div id="root"></div>
<script>
  (() => {
    const deps = window.__DSH_E2E_DEPS__
    const React = deps.react
    const ReactDOMClient = deps["react-dom/client"]
    const mod = window.__DSH_E2E_MODULE__
    if (!mod || typeof mod.apply !== "function") {
      document.getElementById("root").textContent = "插件模块没有导出 apply"
      return
    }
    const slots = {
      inject(key, register) {
        if (key !== "main") return () => {}
        const component = register()
        window.__DSH_E2E_MAIN__ = component
        return () => {}
      },
      register(_options, component) { return component },
    }
    mod.apply({
      slots,
      locale: { getSnapshot: () => ({ active: "zh-CN" }), subscribe: () => () => {} },
    })
    const Main = window.__DSH_E2E_MAIN__
    if (!Main) {
      document.getElementById("root").textContent = "main 槽位没有拿到组件"
      return
    }
    ReactDOMClient.createRoot(document.getElementById("root")).render(React.createElement(Main))
  })()
</script>
</html>`

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost")
  if (req.method === "GET" && url.pathname === "/favicon.ico") {
    // 浏览器总会要一张图标；这里不提供，但也不能让 404 冒充成"页面报错"
    res.writeHead(204)
    res.end()
    return
  }
  if (req.method === "GET" && url.pathname === "/e2e.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
    res.end(harness)
    return
  }
  if (req.method === "GET" && (url.pathname === "/client.js" || url.pathname === "/deps.js")) {
    const file = url.pathname === "/client.js" ? path.join(root, "dist/client.js") : path.join(workDir, "deps.js")
    if (!existsSync(file)) {
      res.writeHead(500, { "content-type": "text/plain" })
      res.end(`missing ${file}（先跑 npm run build）`)
      return
    }
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" })
    res.end(readFileSync(file))
    return
  }
  if (url.pathname.startsWith("/xxzztai/api")) {
    const chunks = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const inbound = Readable.from(chunks.length ? [Buffer.concat(chunks)] : [])
    inbound.method = req.method
    inbound.url = req.url
    inbound.headers = req.headers
    let started = false
    const start = () => {
      if (started) return
      started = true
      res.writeHead(out.statusCode, out.headers)
    }
    // 真 ServerResponse 在缓冲区写满时会返回 false 并稍后发 drain；
    // 宿主桩必须把 drain / close 如实转发，否则大响应（作品目录树、导出）
    // 会在 writeWebResponse 的背压等待里永远挂住。
    const listeners = new Map()
    const emit = event => {
      const list = listeners.get(event)
      if (!list) return
      for (const listener of [...list]) listener()
    }
    res.on("drain", () => emit("drain"))
    res.on("close", () => emit("close"))
    const out = {
      statusCode: 200,
      headers: {},
      setHeader(name, value) { this.headers[name.toLowerCase()] = value },
      write: chunk => { start(); return res.write(chunk) },
      end: chunk => { start(); res.end(chunk) },
      on(event, listener) {
        if (!listeners.has(event)) listeners.set(event, [])
        listeners.get(event).push(listener)
      },
      once(event, listener) {
        const wrapped = () => {
          this.off(event, wrapped)
          listener()
        }
        wrapped.listener = listener
        this.on(event, wrapped)
      },
      off(event, listener) {
        const list = listeners.get(event)
        if (!list) return
        listeners.set(event, list.filter(item => item !== listener && item.listener !== listener))
      },
      get destroyed() { return res.destroyed },
      get headersSent() { return res.headersSent },
    }
    await handler(inbound, out)
    return
  }
  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
  res.end("not found")
})

const port = Number(process.env.XXZZTAI_E2E_PORT ?? 4599)
server.listen(port, "127.0.0.1", () => {
  console.log(`[dsh-xxzztai] e2e harness on http://127.0.0.1:${port}/e2e.html`)
})
