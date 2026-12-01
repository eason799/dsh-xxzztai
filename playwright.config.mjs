/**
 * Playwright 配置：只跑一个真浏览器烟囱（Chromium + 假宿主页面）。
 * 页面由 scripts/e2e/server.mjs 提供：它把 dist/host.js 的插件跑在本地 HTTP 上，
 * 同时把 dist/client.js 挂进一个最小槽位宿主，UI 就能在真浏览器里渲染和点击。
 */
import { defineConfig, devices } from "@playwright/test"

const port = Number(process.env.XXZZTAI_E2E_PORT ?? 4599)

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    trace: "retain-on-failure",
  },
  projects: [{
    // 默认用 Playwright 自己的 Chromium；本机下不动浏览器时（公司网络挡 CDN），
    // 可以设 PLAYWRIGHT_CHANNEL=msedge 直接借系统的 Edge/Chrome 跑同一套用例。
    name: process.env.PLAYWRIGHT_CHANNEL ?? "chromium",
    use: {
      ...devices["Desktop Chrome"],
      viewport: { width: 1440, height: 900 },
      ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
    },
  }],
  webServer: {
    command: "node scripts/e2e/server.mjs",
    url: `http://127.0.0.1:${port}/e2e.html`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
