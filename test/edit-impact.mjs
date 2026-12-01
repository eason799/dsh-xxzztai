/**
 * 改稿影响面单元考卷：把「改了第 N 章之后，谁还停在旧正文上」钉成可执行断言。
 *
 * 规则与 canon-cases 一致：调用产品函数（esbuild 打包，不重抄实现），断言失败即非 0 退出。
 * 运行：node test/edit-impact.mjs
 */
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "src", "xxzztai");
const outDir = path.join(root, ".tmp-test", "edit-impact");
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
  entryPoints: ["src/xxzztai/lib/ai/edit-impact.ts"],
  outdir: outDir,
  outExtension: { ".js": ".mjs" },
});

const mod = await import(pathToFileURL(path.join(outDir, "lib/ai/edit-impact.mjs")).href);
const { computeEditImpact, editImpactIsEmpty } = mod;

/* ---------------- 夹具 ---------------- */

const mkChapter = (id, orderIndex, fields = {}) => ({
  id, novelId: "n", volumeId: "v", title: `第${orderIndex}章`, content: "<p>正文</p>", summary: "",
  status: "draft", orderIndex, wordCount: 800, startDay: -1, durationDays: 0, publishedAt: "", notes: "",
  createdAt: "", updatedAt: "", ...fields,
});
const mkArchive = (chapterId, fields = {}) => ({
  id: `a-${chapterId}`, novelId: "n", chapterId, chapterTitle: "", orderIndex: 0, chapterSummary: "",
  characterStates: [], settingStates: [], ledger: [], timeline: [], foreshadows: [],
  knowledge: [], knowledgeUse: [], conflicts: [],
  status: "fresh", sourceWordCount: 0, generatedBy: "ai", model: "", createdAt: "", updatedAt: "", ...fields,
});

// 刻意打乱顺序：影响面必须按全书序号排，不认调用方给的数组顺序
const chapters = [
  mkChapter("ch-5", 5, { status: "done", publishedAt: "2026-11-01" }),
  mkChapter("ch-1", 1, { status: "done" }),
  mkChapter("ch-3", 3, { content: "<p>改过的正文</p>" }),
  mkChapter("ch-4", 4, { status: "done", publishedAt: "2026-11-20" }),
  mkChapter("ch-2", 2),
  mkChapter("ch-6", 6, { status: "done", wordCount: 0, content: "" }),
];
const chapterIndexById = new Map(chapters.map((chapter) => [chapter.id, chapter.orderIndex]));
const archives = [
  mkArchive("ch-1", {
    characterStates: [{ name: "张三", state: "活着", changes: "" }, { name: "李四", state: "在场", changes: "" }],
    settingStates: [{ title: "雾港", state: "封港" }],
    ledger: [{ name: "银两", delta: "-3", balance: "7", note: "" }],
    timeline: [{ storyTime: "当夜", event: "封港" }],
    knowledge: [{ name: "张三", key: "封港令", action: "learn", statement: "港封了", quote: "封港" }],
    knowledgeUse: [{ name: "张三", key: "封港令", quote: "封港" }],
    conflicts: [],
  }),
  mkArchive("ch-2"),
  mkArchive("ch-3", { status: "stale" }),
  mkArchive("ch-5", { conflicts: [{ topic: "档案与正文不一致：封港", detail: "", status: "pending" }] }),
];
const foreshadows = [
  { id: "f-1", novelId: "n", title: "狼头钥匙", plantedChapterId: "ch-1", payoffChapterId: "ch-5", status: "planted", priority: "high" },
  { id: "f-2", novelId: "n", title: "灯下信", plantedChapterId: "ch-3", payoffChapterId: "ch-1", status: "paid", priority: "sub" },
];
const events = [
  { id: "e-1", novelId: "n", chapterId: "ch-1", title: "封港", actors: [], description: "", causality: "", worldDelta: "" },
  { id: "e-2", novelId: "n", chapterId: "ch-2", title: "别的", actors: [], description: "", causality: "", worldDelta: "" },
];

const base = { chapters, archives, foreshadows, events, chapterIndexById };

/* ---------------- 考卷 ---------------- */

console.log("\n== 改稿影响面 ==");

const impact1 = computeEditImpact({ ...base, chapterId: "ch-1" });
check("第 1 章：后续 5 章", impact1.downstream.chapters, 5);
check("后续里已发布 2 章、已定稿 3 章", [impact1.downstream.published, impact1.downstream.done], [2, 3]);
check("后续已有档案 3 份（ch-2 / ch-3 / ch-5）", impact1.downstream.archived, 3);
check("其中过期 1 份、仍最新 2 份", [impact1.downstream.staleArchives, impact1.downstream.freshArchives], [1, 2]);
check("后续档案待确认冲突 1 条", impact1.downstream.openConflicts, 1);
check("本章档案里的硬事实条数如实统计", impact1.ownArchive.facts, {
  characterStates: 2, settingStates: 1, ledger: 1, timeline: 1, knowledge: 1, knowledgeUse: 1,
});
check("本章埋设的伏笔被列出", impact1.foreshadows.planted, ["狼头钥匙"]);
check("本章回收的伏笔被列出", impact1.foreshadows.paid, ["灯下信"]);
check("挂在本章的已登记正典事件 1 条", impact1.canonEvents, 1);
check("只把过期且有正文的章排进重抽（ch-3）", impact1.staleChapterIds, ["ch-3"]);

const impact3 = computeEditImpact({ ...base, chapterId: "ch-3" });
check("第 3 章：自己的过期档案排在最前", impact3.staleChapterIds, ["ch-3"]);

// 空正文的过期档案不排重抽：没有正文，抽出来只会得到一份空账
const impactEmptyArchive = computeEditImpact({
  ...base,
  chapterId: "ch-1",
  archives: [...archives.filter((archive) => archive.chapterId !== "ch-3"), mkArchive("ch-6", { status: "stale" })],
});
check("过期但空正文的章不排重抽", impactEmptyArchive.staleChapterIds, []);

// 没有档案的章：清单照旧给出下游影响，ownArchive 为 null（不编造事实条数）
const impactNoArchive = computeEditImpact({ ...base, chapterId: "ch-4" });
check("本章没有档案时 ownArchive 为 null", impactNoArchive.ownArchive, null);
check("没有档案也不影响下游统计", impactNoArchive.downstream.chapters, 2);

// 空书：整张卡不显示
check("空作品 → editImpactIsEmpty", editImpactIsEmpty(computeEditImpact({
  chapterId: "ch-x", chapters: [], archives: [], foreshadows: [], events: [], chapterIndexById: new Map(),
})), true);
check("有下游章节 → 不是空的", editImpactIsEmpty(impact1), false);

// 降级：序号解析不到的章节（不在目录树里）仍然返回下游 0，不猜
const impactUnknown = computeEditImpact({ ...base, chapterId: "ch-9", chapterIndexById: new Map() });
check("序号解析不到 → 后续 0 章，且不误报自己有过期档案", [impactUnknown.downstream.chapters, impactUnknown.staleChapterIds.length], [0, 0]);

console.log("\n========================================");
if (failed > 0) {
  console.error(`考卷失败：通过 ${passed} / 失败 ${failed}\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log(`考卷结果：通过 ${passed} / 失败 0\nHARD PASS`);
