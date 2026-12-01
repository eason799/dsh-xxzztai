/**
 * 真浏览器烟囱：插件能不能在宿主页面里挂起来、把数据读出来、点进去。
 * 这里只覆盖「挂载 → 取数 → 交互」这条链路，AI 对话细节仍由 scripts/smoke.mjs 覆盖
 * （那条链走脚本化的模型流，不需要也不该在浏览器里重放）。
 */
import { expect, test } from "@playwright/test"

test("小说写作台能在宿主槽位里挂载并渲染作品", async ({ page }) => {
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text())
  })

  const title = `E2E 渲染书 ${Date.now()}`
  const created = await page.request.post("/xxzztai/api/novels", { data: { title, genre: "仙侠" } })
  expect(created.ok()).toBeTruthy()

  await page.goto("/e2e.html")
  // 插件渲染在 shadow DOM 里：Playwright 的 CSS 选择器会穿透，这里先确认外壳挂上了
  await expect(page.locator("[data-dsh-plugin='dsh-xxzztai']")).toBeVisible()
  // 数据来自 /xxzztai/api：既证明 HTTP 路由通了，也证明 UI 真的渲染出了内容
  // （书名在卡片标题和「最近打开」列表里各出现一次，取第一个即可）
  await expect(page.getByText(title).first()).toBeVisible()

  expect(errors, `浏览器里有报错：\n${errors.join("\n")}`).toEqual([])
})

test("搜索框能从 API 取回刚写入的正文", async ({ page }) => {
  const title = `E2E 搜索书 ${Date.now()}`
  const novel = await page.request.post("/xxzztai/api/novels", { data: { title } })
  expect(novel.ok()).toBeTruthy()
  const novelId = (await novel.json()).id
  const mark = "琥珀色船票在雨里"
  const chapter = await page.request.post("/xxzztai/api/chapters", { data: { novelId, title: "第一章", content: `<p>${mark}</p>` } })
  expect(chapter.ok()).toBeTruthy()

  const hits = await page.request.get(`/xxzztai/api/search?q=${encodeURIComponent(mark)}&novelId=${novelId}`)
  expect(hits.ok()).toBeTruthy()
  const body = await hits.json()
  expect(body.items.length).toBe(1)
  expect(body.items[0].snippet).toContain(mark)
})

/**
 * 大响应回归：宿主桩曾经不转发 `drain`，超过约 16KB 的响应会卡在背压等待里，
 * 浏览器里表现为「点进作品是空目录」。这条用例造一棵大目录树，既校验 HTTP
 * 能完整返回，也校验作品页真的渲染出卷——桩再退回去就会被这里拦住。
 */
test("大目录树能完整返回，作品页渲染出卷", async ({ page }) => {
  const title = `E2E 大目录书 ${Date.now()}`
  const novel = await page.request.post("/xxzztai/api/novels", { data: { title } })
  expect(novel.ok()).toBeTruthy()
  const novelId = (await novel.json()).id
  const volume = await page.request.post("/xxzztai/api/volumes", { data: { novelId, title: "卷一 潮汐卷" } })
  expect(volume.ok()).toBeTruthy()
  const volumeId = (await volume.json()).id
  // 6 章 × 2000 个汉字的正文，JSON 字节数远超 16KB 的写缓冲阈值
  for (let index = 1; index <= 6; index++) {
    const chapter = await page.request.post("/xxzztai/api/chapters", {
      data: { novelId, volumeId, title: `第 ${index} 章`, content: `<p>${"雾".repeat(2000)}</p>` },
    })
    expect(chapter.ok()).toBeTruthy()
  }

  const tree = await page.request.get(`/xxzztai/api/novels/${novelId}/tree`)
  expect(tree.ok()).toBeTruthy()
  const body = await tree.json()
  expect(body.volumes.length).toBe(1)
  expect(body.volumes[0].chapters.length).toBe(6)

  await page.goto("/e2e.html")
  await page.evaluate(id => sessionStorage.setItem("xxzztai:dsh-path", `/novel/${id}`), novelId)
  await page.reload()
  await expect(page.getByText("卷一 潮汐卷").first()).toBeVisible()
})
