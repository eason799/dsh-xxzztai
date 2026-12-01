/**
 * 配图比例回归：比例是「尺寸 + 构图句」一起走的。
 *
 * 以前 `image.aspect` 在设置 PATCH 里被丢掉，所有插图都被静默画成方图；
 * 这里直接验纯函数层：四档尺寸、竖幅/横幅构图句、未知值回退，
 * 保证「选了什么比例，请求里就是什么尺寸和构图」，不会悄悄降级。
 *
 * 运行：node test/illustration-aspect.mjs
 */
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "xxzztai-aspect-"));

let passed = 0;
const failures = [];
function check(name, actual, expected) {
  const ok = typeof expected === "function" ? expected(actual) : actual === expected;
  if (ok) passed += 1;
  else failures.push(`${name}: 期望 ${String(expected)}，实际 ${String(actual)}`);
}

try {
  await build({
    stdin: {
      contents: `
        export * from "./src/xxzztai/lib/illustrations/aspect";
        export { buildIllustrationPrompt } from "./src/xxzztai/lib/ai/illustration-prompt";
      `,
      resolveDir: root,
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: path.join(outDir, "aspect.mjs"),
    logLevel: "silent",
  });
  const mod = await import(pathToFileURL(path.join(outDir, "aspect.mjs")).href);
  const { ILLUSTRATION_ASPECTS, ILLUSTRATION_SIZES, illustrationSize, aspectOf, buildIllustrationPrompt } = mod;

  check("四档比例", ILLUSTRATION_ASPECTS.join(" "), "1:1 2:3 3:2 16:9");
  check("方形尺寸", ILLUSTRATION_SIZES["1:1"].request, "1024x1024");
  check("竖幅尺寸", ILLUSTRATION_SIZES["2:3"].request, "1024x1536");
  check("竖幅宽高", `${ILLUSTRATION_SIZES["2:3"].width}x${ILLUSTRATION_SIZES["2:3"].height}`, "1024x1536");
  check("横幅尺寸", ILLUSTRATION_SIZES["3:2"].request, "1536x1024");
  check("宽幅尺寸", ILLUSTRATION_SIZES["16:9"].request, "1792x1024");
  check("未知比例回退方形", aspectOf("4:3"), "1:1");
  check("竖幅比例可识别", aspectOf("2:3"), "2:3");
  check("缺省按方形取尺寸", illustrationSize(undefined).request, "1024x1024");

  const base = {
    sourceText: "沈砚站在船尾，雾里浮出潮汐钟楼的斜顶。",
    chapterTitle: "雾里回港",
    chapterNo: 1,
    characters: [],
    style: "",
  };
  const portrait = buildIllustrationPrompt({ ...base, aspect: "2:3" }).prompt;
  const landscape = buildIllustrationPrompt({ ...base, aspect: "3:2" }).prompt;
  const square = buildIllustrationPrompt(base).prompt;
  check("竖幅构图句", portrait.includes("竖幅构图"), true);
  check("竖幅不混入方形构图", portrait.includes("方形构图"), false);
  check("横幅构图句", landscape.includes("横幅构图"), true);
  check("缺省构图句", square.includes("方形构图"), true);

  if (failures.length) {
    console.error("[dsh-xxzztai] illustration aspect FAILED");
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
  } else {
    console.log(`[dsh-xxzztai] illustration aspect ok (${passed} checks)`);
  }
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
