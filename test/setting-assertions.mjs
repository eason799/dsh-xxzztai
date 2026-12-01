/**
 * 设定断言单元考卷：把「哪些互斥算得出来、哪些算不出来」钉成可执行断言。
 *
 * 被测函数全部来自产品源码（esbuild 打包，不重抄实现）。
 * 考卷只为「断言闸门」本身作证：它证明同主体同谓词异值会被拒、归一化不误杀、
 * 停用不堵新断言、档案对账只覆盖能映射的两类；它不能证明自由文本设定之间被比过。
 *
 * 运行：node test/setting-assertions.mjs
 */
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "src", "xxzztai");
const outDir = path.join(root, ".tmp-test", "setting-assertions");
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
  entryPoints: ["src/xxzztai/lib/ai/setting-assertions.ts"],
  outdir: outDir,
  outExtension: { ".js": ".mjs" },
});

const mod = await import(pathToFileURL(path.join(outDir, "lib/ai/setting-assertions.mjs")).href);
const {
  normalizeAssertionText,
  assertionSubjectKey,
  assertionIdentity,
  findAssertionClashes,
  assertionInputError,
  formatSettingAssertions,
  checkAssertionsAgainstArchive,
} = mod;

const mk = (fields) => ({
  id: "a", novelId: "n", subjectKind: "place", subjectName: "雾港", predicate: "place.status",
  value: "已封港", note: "", chapterId: null, quote: "", status: "confirmed", createdAt: "", updatedAt: "",
  ...fields,
});

console.log("\n== 设定断言 ==");

/* 归一化：只做字符级确定的事，不做语义推断 */
check("全角/大小写/空白/标点被归一", normalizeAssertionText("ＡＢＣ 已封港。"), "abc已封港");
check("主体键带类型前缀（同名角色与地点不是同一主体）",
  [assertionSubjectKey({ subjectKind: "character", subjectName: "雾港" }), assertionSubjectKey({ subjectKind: "place", subjectName: "雾港" })],
  ["character:雾港", "place:雾港"]);
check("身份 = 主体 + 谓词", assertionIdentity(mk({})), "place:雾港|place.status");

/* 互斥：同主体同谓词异值 → 冲突；空值不比 */
check("同主体同谓词异值 → 1 条互斥", findAssertionClashes(mk({ value: "开放" }), [mk({ id: "old" })]).length, 1);
check("值归一后相同 → 不冲突", findAssertionClashes(mk({ value: " 已封港 " }), [mk({ id: "old" })]).length, 0);
check("值为空的新断言 → 不判（先拦在输入校验上）", findAssertionClashes(mk({ value: "  " }), [mk({ id: "old" })]).length, 0);
check("主体名带标点差异 → 仍是同一主体", findAssertionClashes(mk({ value: "开放", subjectName: "雾·港" }), [mk({ id: "old", subjectName: "雾港" })]).length, 0);
check("同名但类型不同 → 不是同一主体（角色雾港 vs 地点雾港）",
  findAssertionClashes(
    mk({ subjectKind: "character", subjectName: "雾港", predicate: "character.state", value: "在场" }),
    [mk({ subjectKind: "place", subjectName: "雾港", predicate: "place.status", value: "已封港" })],
  ).length, 0);
check("同类型同谓词异值 → 冲突", findAssertionClashes(
  mk({ subjectKind: "character", subjectName: "雾港", predicate: "character.state", value: "已死" }),
  [mk({ id: "old", subjectKind: "character", subjectName: "雾港", predicate: "character.state", value: "在场" })],
).length, 1);
check("停用旧断言 → 新断言放行", findAssertionClashes(mk({ value: "开放" }), [mk({ id: "old", status: "retired" })]).length, 0);

/* 输入闭集：谓词与主体类型必须匹配 */
check("未知谓词被拒", assertionInputError({ subjectKind: "place", subjectName: "雾港", predicate: "place.mood", value: "烦" }), (value) => typeof value === "string" && value.includes("闭集"));
check("角色状态挂到地点 → 被拒", assertionInputError({ subjectKind: "place", subjectName: "雾港", predicate: "character.state", value: "在场" }), (value) => typeof value === "string" && value.includes("不能挂在"));
check("空主体被拒", assertionInputError({ subjectKind: "custom", subjectName: " ", predicate: "world.rule", value: "x" }), (value) => typeof value === "string" && value.includes("主体"));
check("空值被拒", assertionInputError({ subjectKind: "custom", subjectName: "魔法本源", predicate: "world.rule", value: "" }), (value) => typeof value === "string" && value.includes("值"));
check("合法输入 → 无错", assertionInputError({ subjectKind: "place", subjectName: "雾港", predicate: "place.status", value: "已封港" }), null);

/* 上下文行：带引文、停用不注入、超上限说清省略几条 */
const long = Array.from({ length: 45 }, (_, index) => mk({ id: `a${index}`, value: `状态${index}` }));
const capped = formatSettingAssertions(long, 40);
check("上限 40 条，其余写明被省略", `${capped.split("\n").length}/${capped.includes("其余 5 条")}`, "41/true");
check("有引文时带原文", formatSettingAssertions([mk({ quote: "港口封了三天" })], 40), "- 雾港 · 地点状态：已封港（原文「港口封了三天」）");
check("全是停用断言 → 返回空串（不注入空标题）", formatSettingAssertions([mk({ status: "retired" })], 40), "");

/* 档案对账：只覆盖 place.status / character.state */
const archive = {
  characterStates: [
    { name: "柳月", state: "断左臂" },
    { name: "萍姐", state: "在场" },
  ],
  settingStates: [
    { title: "雾港", state: "开放" },
    { title: "灯楼", state: "已焚毁" },
  ],
};
const placeMismatch = checkAssertionsAgainstArchive([mk({ value: "已封港" })], archive);
check("地点状态对立 → 1 条", placeMismatch.length, 1);
check("标题点名主体与谓词", placeMismatch[0].topic, "设定断言与本章档案冲突：雾港 · 地点状态");
check("detail 同时给出钦定值与档案值", placeMismatch[0].detail.includes("已封港") && placeMismatch[0].detail.includes("开放"), true);
check("档案里没有这个主体 → 不产冲突", checkAssertionsAgainstArchive([mk({ subjectName: "冰原" })], archive).length, 0);
check("角色状态断言也对得上", checkAssertionsAgainstArchive(
  [mk({ subjectKind: "character", subjectName: "柳月", predicate: "character.state", value: "毫发无伤" })], archive,
).length, 1);
check("能力上限没有档案字段 → 不做对账", checkAssertionsAgainstArchive(
  [mk({ subjectKind: "character", subjectName: "柳月", predicate: "character.ability", value: "只会一招" })], archive,
).length, 0);
check("停用断言不参与对账", checkAssertionsAgainstArchive([mk({ value: "开放" })], archive).length, 0);

/* 反向：一致时不能报冲突（否则每次抽取都刷冲突） */
check("状态一致 → 0 条", checkAssertionsAgainstArchive([mk({ value: "开放" })], { characterStates: [], settingStates: [{ title: "雾港", state: "开放" }] }).length, 0);

console.log("\n========================================");
if (failed > 0) {
  console.error(`考卷失败：通过 ${passed} / 失败 ${failed}\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`考卷结果：通过 ${passed} / 失败 0\nHARD PASS`);
