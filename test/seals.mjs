/**
 * 章节封存单元考卷：哈希、完整性、与当前正文的漂移。
 *
 * 它证明「封存写进去之后改了能被发现」；它不证明「作者不会在别处改正文」——
 * 那是 drift 的职责（正文改过是合法的，只是封存不再是当前版本）。
 *
 * 运行：node test/seals.mjs
 */
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "src", "xxzztai");
const outDir = path.join(root, ".tmp-test", "seals");
rmSync(outDir, { recursive: true, force: true });

let passed = 0;
let failed = 0;
const failures = [];

function check(name, actual, expected) {
  const ok = typeof expected === "function" ? expected(actual) : JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    return;
  }
  failed += 1;
  failures.push(name);
  console.error(`  FAIL ${name}\n    actual:   ${JSON.stringify(actual)}\n    expected: ${typeof expected === "function" ? "(predicate)" : JSON.stringify(expected)}`);
}

await build({
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
  alias: { "@": srcRoot },
  outbase: srcRoot,
  entryPoints: ["src/xxzztai/lib/ai/seals.ts"],
  outdir: outDir,
  outExtension: { ".js": ".mjs" },
});

const seals = await import(pathToFileURL(path.join(outDir, "lib/ai/seals.mjs")).href);
const { hashSealContent, countSealWords, verifySealIntegrity, sealDrift, sealSummary } = seals;

const body = "<p>灯灭了，风起了。</p>";
const hash = hashSealContent(body);

check("哈希是 64 位十六进制", hash, (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value));
check("同一段正文哈希稳定", hashSealContent(body), hash);
check("改一个字哈希就变", hashSealContent("<p>灯灭了，风停了。</p>") === hash, false);
check("哈希按原文算（HTML 标签也算进去）", hashSealContent("<p>灯灭了，风起了。</p>") === hashSealContent("<p>灯灭了，风起了。</p><p></p>"), false);
check("字数按纯文本算（含标点，与章节字数口径一致）", countSealWords("<p>灯灭了，风起了。</p>"), 8);

const seal = { content: body, contentHash: hash };
check("原样封存 → 完整性 ok", verifySealIntegrity(seal), "ok");
check("库里的正文被手改过 → tampered", verifySealIntegrity({ content: "<p>灯灭了。</p>", contentHash: hash }), "tampered");
check("库里的哈希被手改过 → tampered", verifySealIntegrity({ content: body, contentHash: "0".repeat(64) }), "tampered");

check("正文没变 → current", sealDrift(seal, body), "current");
check("正文封存后改过 → drifted", sealDrift(seal, "<p>灯又灭了。</p>"), "drifted");
check("章节被删 → orphan", sealDrift(seal, null), "orphan");

const summary = sealSummary({
  id: "s1", novelId: "n", chapterId: "c1", chapterTitle: "第1章", content: body,
  contentHash: hash, wordCount: 7, note: "三审", sealedAt: "2026-12-01T10:00:00.000Z",
});
check("摘要不带正文（列表不用背整章）", Object.hasOwn(summary, "content"), false);
check("摘要带完整性结论", summary.integrity, "ok");
check("摘要保留哈希与字数", [summary.contentHash, summary.wordCount], [hash, 7]);

console.log("\n========================================");
console.log(`考卷结果：通过 ${passed} / 失败 ${failed}`);
if (failed > 0) {
  console.error(failures.map((name) => `- ${name}`).join("\n"));
  process.exit(1);
}
console.log("HARD PASS");
