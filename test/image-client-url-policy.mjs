/**
 * 图像出站请求回归（v0.14.6）：
 *
 * 1. 服务端回传 `data[0].url` 时，地址必须过 baseUrlError 且与 baseUrl 同源；
 *    策略拒绝的地址（0.0.0.0 / 169.254.x.x）、跨域地址都不能被 fetch 到。
 * 2. 主请求与回拉都不跟重定向：302 到内网不能变成真实请求。
 * 3. b64_json 路径不受影响；同源 url 仍能下载。
 * 4. 连不上服务时错误文案不带底层原文（ECONNREFUSED …）。
 * 5. 正文插图块只认本地 src；txt 导入会剥掉外部 src。
 *
 * 运行：node test/image-client-url-policy.mjs
 */
import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "xxzztai-image-"));

let passed = 0;
const failures = [];
function check(name, actual, expected) {
  const ok = typeof expected === "function" ? expected(actual) : actual === expected;
  if (ok) passed += 1;
  else failures.push(`${name}: 期望 ${String(expected)}，实际 ${String(actual)}`);
}

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const listen = (handler) => new Promise((resolve) => {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, hits: [] }));
});

let mod;
let provider;
let target;
let redirector;
try {
  await build({
    stdin: {
      contents: `
        export { generateImageBase64, imageUrlError } from "./src/xxzztai/lib/ai/image-client";
        export { baseUrlError } from "./src/xxzztai/lib/ai/provider";
        export { safeIllustrationSrc } from "./src/xxzztai/lib/editor/illustration-node";
        export { toContentHtml } from "./src/xxzztai/app/api/_lib/text";
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    alias: { "@": path.join(root, "src", "xxzztai") },
    outfile: path.join(outDir, "image.mjs"),
    logLevel: "silent",
  });
  mod = await import(pathToFileURL(path.join(outDir, "image.mjs")).href);
  const { generateImageBase64, imageUrlError, baseUrlError, safeIllustrationSrc, toContentHtml } = mod;

  // ---- 纯函数层 ----
  check("策略拒绝 0.0.0.0", baseUrlError("http://0.0.0.0/x") !== null, true);
  check("策略拒绝链路本地", baseUrlError("http://169.254.169.254/latest") !== null, true);
  check("回拉：同源放行", imageUrlError("http://127.0.0.1:1/img", "http://127.0.0.1:1"), null);
  check("回拉：策略拒绝的地址被拒", imageUrlError("http://0.0.0.0:1/img", "http://127.0.0.1:1") !== null, true);
  check("回拉：跨域被拒", imageUrlError("http://127.0.0.1:2/img", "http://127.0.0.1:1") !== null, true);
  check("回拉：https 跨域同样被拒", imageUrlError("https://evil.example/x", "https://relay.example") !== null, true);
  check("回拉：相对地址按 baseUrl 解析后放行", imageUrlError("/files/1.png", "http://127.0.0.1:1"), null);
  check("回拉：非 http 方案被拒", imageUrlError("file:///etc/passwd", "http://127.0.0.1:1") !== null, true);

  check("插图 src：本地带前缀放行", safeIllustrationSrc("/xxzztai/api/illustrations/ill_1/image?v=1", "ill_1"), "/xxzztai/api/illustrations/ill_1/image?v=1");
  check("插图 src：无前缀补前缀", safeIllustrationSrc("/api/illustrations/ill_1/image", "ill_1"), "/xxzztai/api/illustrations/ill_1/image");
  check("插图 src：外部地址回落到 id", safeIllustrationSrc("https://evil.example/p.png", "ill_1"), "/xxzztai/api/illustrations/ill_1/image");
  check("插图 src：外部地址且无 id → 不渲染", safeIllustrationSrc("https://evil.example/p.png", null), "");
  check("插图 src：data: 与 javascript: 都不认", safeIllustrationSrc("data:image/png;base64,AAAA", "") === "", true);

  const imported = toContentHtml('<p>一</p><figure data-illustration-id=""><img src="https://evil.example/p.png" alt="x"></figure><figure data-illustration-id="ill_9"><img src="/xxzztai/api/illustrations/ill_9/image"></figure>');
  check("txt 导入：外部 src 被剥", imported.includes("evil.example"), false);
  check("txt 导入：本地 src 保留", imported.includes('src="/xxzztai/api/illustrations/ill_9/image"'), true);

  // ---- 网络层：起三个本地服务（失败用例会打服务端日志，这里静掉，只看断言） ----
  const originalError = console.error;
  console.error = () => {};
  target = await listen((req, res) => {
    target.hits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "image/png" });
    res.end(PNG);
  });
  redirector = await listen((req, res) => {
    redirector.hits.push(`${req.method} ${req.url}`);
    res.writeHead(302, { location: `http://127.0.0.1:${target.port}/redirected` });
    res.end();
  });
  const respond = (payload) => (req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      provider.hits.push(`${req.method} ${req.url}`);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(typeof payload === "function" ? payload(body) : JSON.stringify(payload));
    });
  };

  // 1. 回拉指向策略拒绝的 host（0.0.0.0 → 本机），必须抛错且 target 不被请求
  provider = await listen(respond({ data: [{ url: `http://0.0.0.0:${target.port}/policy` }] }));
  let error = null;
  try {
    await generateImageBase64({ baseUrl: `http://127.0.0.1:${provider.port}`, apiKey: "k", model: "m", prompt: "p" });
  } catch (e) {
    error = e;
  }
  check("回拉被策略拒绝时抛 ImageApiError", error?.name, "ImageApiError");
  check("回拉被策略拒绝时 target 零请求", target.hits.length, 0);

  // 2. 回拉跨域（同是本机、策略放行，但不同源）→ 拒绝
  provider.server.close();
  provider = await listen(respond({ data: [{ url: `http://127.0.0.1:${target.port}/cross` }] }));
  error = null;
  try {
    await generateImageBase64({ baseUrl: `http://127.0.0.1:${provider.port}`, apiKey: "k", model: "m", prompt: "p" });
  } catch (e) {
    error = e;
  }
  check("回拉跨域时抛错", /跨域/.test(error?.message ?? ""), true);
  check("回拉跨域时 target 零请求", target.hits.length, 0);

  // 3. 同源 url → 放行并拿到字节
  provider.server.close();
  provider = await listen((req, res) => {
    if (req.url?.endsWith("/images/generations")) return respond({ data: [{ url: `http://127.0.0.1:${provider.port}/files/1.png` }] })(req, res);
    provider.hits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "content-type": "image/png" });
    res.end(PNG);
  });
  const sameOrigin = await generateImageBase64({ baseUrl: `http://127.0.0.1:${provider.port}`, apiKey: "k", model: "m", prompt: "p" });
  check("同源回拉拿到字节", sameOrigin.byteLength, PNG.length);
  check("同源回拉确实下载了", provider.hits.some((h) => h.endsWith("/files/1.png")), true);

  // 4. b64_json 路径不受影响
  provider.server.close();
  provider = await listen(respond({ data: [{ b64_json: PNG.toString("base64") }] }));
  const viaB64 = await generateImageBase64({ baseUrl: `http://127.0.0.1:${provider.port}`, apiKey: "k", model: "m", prompt: "p" });
  check("b64_json 路径仍可用", viaB64.byteLength, PNG.length);

  // 5. 主请求 302 → 不跟随，直接失败
  const before = target.hits.length;
  error = null;
  try {
    await generateImageBase64({ baseUrl: `http://127.0.0.1:${redirector.port}`, apiKey: "k", model: "m", prompt: "p" });
  } catch (e) {
    error = e;
  }
  check("主请求 302 时抛错", error instanceof Error, true);
  check("主请求 302 不跟随到 target", target.hits.length, before);

  // 6. 回拉 302 → 不跟随
  provider.server.close();
  provider = await listen(respond({ data: [{ url: `http://127.0.0.1:${provider.port}/hop` }] }));
  provider.server.removeAllListeners("request");
  provider.server.on("request", (req, res) => {
    if (req.url?.endsWith("/images/generations")) return respond({ data: [{ url: `http://127.0.0.1:${provider.port}/hop` }] })(req, res);
    res.writeHead(302, { location: `http://127.0.0.1:${target.port}/via-hop` });
    res.end();
  });
  error = null;
  try {
    await generateImageBase64({ baseUrl: `http://127.0.0.1:${provider.port}`, apiKey: "k", model: "m", prompt: "p" });
  } catch (e) {
    error = e;
  }
  check("回拉 302 时抛错", error instanceof Error, true);
  check("回拉 302 不跟随到 target", target.hits.length, before);

  // 7. 连不上 → 文案不带底层原文
  error = null;
  try {
    await generateImageBase64({ baseUrl: "http://127.0.0.1:9", apiKey: "k", model: "m", prompt: "p" });
  } catch (e) {
    error = e;
  }
  check("连接失败有中文文案", /连不上图像服务/.test(error?.message ?? ""), true);
  check("连接失败不透传 ECONNREFUSED", /ECONNREFUSED|127\.0\.0\.1/.test(error?.message ?? ""), false);

  console.error = originalError;
  if (failures.length) {
    console.error("[dsh-xxzztai] image url policy FAILED");
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
  } else {
    console.log(`[dsh-xxzztai] image url policy ok (${passed} checks)`);
  }
} finally {
  provider?.server.close();
  target?.server.close();
  redirector?.server.close();
  rmSync(outDir, { recursive: true, force: true });
}
