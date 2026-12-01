/**
 * 统计 / 计划 / EPUB / CSV 的边界回归。
 *
 * 这些断言最初是「查 bug 时写的一次性探测脚本」，现在固化成常驻用例：
 * 直接把 lib/repo、EPUB 打包器和备份模块打进内存，用临时库跑边界条件，
 * 不经过 HTTP，所以能在几秒内把「跨月、闰年、删书、备份、转义」这些慢路径跑完。
 *
 * 运行：npm run test:stats-edge（npm test 会带上）
 */
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "src", "xxzztai");
const outDir = path.join(root, ".tmp-test", "stats-edge");
rmSync(outDir, { recursive: true, force: true });

await build({
  stdin: {
    contents: [
      `export * from "@/lib/repo";`,
      `export { buildEpub } from "@/app/api/_lib/epub";`,
      `export { createSnapshot, insertSelectedSnapshot } from "@/lib/db/backup";`,
      `export { csvResponse } from "@/app/api/_lib/csv";`,
      `export { closeDb } from "@/lib/db";`,
    ].join("\n"),
    resolveDir: srcRoot,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
  alias: { "@": srcRoot },
  outfile: path.join(outDir, "stats-edge.mjs"),
});

const dir = mkdtempSync(path.join(tmpdir(), "xz-stats-edge-"));
process.env.XXZZTAI_DB_PATH = path.join(dir, "edge.db");
process.env.DSH_HOME = dir;
const repo = await import(pathToFileURL(path.join(outDir, "stats-edge.mjs")).href);
// 先跑一次只读查询，让 repo 自己建库并跑完迁移，再开直连写测试数据
repo.getWritingStats();
const db = new DatabaseSync(process.env.XXZZTAI_DB_PATH);

let passed = 0;
let failed = 0;
const failures = [];

function check(name, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`ok    ${name}`);
    return;
  }
  failed += 1;
  failures.push({ name, detail });
  console.log(`FAIL  ${name}${detail ? ` -> ${detail}` : ""}`);
}

function checkEqual(name, actual, expected) {
  check(name, Object.is(actual, expected), `actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`);
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

const dayKey = (offset) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
};
const insertWord = db.prepare(
  "INSERT INTO word_snapshots (date, words, ai_tokens) VALUES (?, ?, 0) ON CONFLICT(date) DO UPDATE SET words = words + excluded.words",
);
const writeChapter = (novelId, words, title = "第一章") => {
  const chapter = repo.createChapter(novelId, { title });
  repo.updateChapter(chapter.id, { content: "字".repeat(words) });
  return chapter;
};

/* ============================== 删除作品：流水跟着消失 ============================== */
section("删除作品：按作品流水随外键级联清掉");
const ghost = repo.createNovel({ title: "幽灵书" });
writeChapter(ghost.id, 400);
repo.deleteNovel(ghost.id);
const ghostRows = db.prepare("SELECT COUNT(*) AS v FROM novel_word_snapshots WHERE novel_id = ?").get(ghost.id).v;
checkEqual("流水行已删除", ghostRows, 0);
check("历史里不再出现这本书", repo.getWritingHistory({ range: "day" }).byNovel.every((item) => item.id !== ghost.id));

/* ============================== 作品备份：带流水且换新 id ============================== */
section("作品备份：按作品流水随书复制");
const backupBook = repo.createNovel({ title: "备份账本" });
writeChapter(backupBook.id, 600);
const snapshot = repo.createSnapshot([backupBook.id], false, {});
const sourceRows = (snapshot.rows.novel_word_snapshots ?? []).filter((row) => row.novel_id === backupBook.id).length;
check("备份里带着这本书的流水", sourceRows > 0, `rows=${sourceRows}`);
const copied = repo.insertSelectedSnapshot(snapshot, [backupBook.id]);
const copiedId = copied.novelIds[0];
const copiedRows = db.prepare("SELECT COUNT(*) AS v FROM novel_word_snapshots WHERE novel_id = ?").get(copiedId).v;
checkEqual("复制导入的流水行数一致", copiedRows, sourceRows);
check("流水挂到了新 id 上", copiedId !== backupBook.id);
checkEqual("复制后的统计能看到这本书", repo.getWritingHistory({ range: "day", novelId: copiedId }).total, 600);

/* ============================== 月度小结：跨月边界 ============================== */
section("月度小结：跨月边界与环比");
const now = new Date();
const monthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const prevKey = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`;
const prevMonthDays = new Date(prevDate.getFullYear(), prevDate.getMonth() + 1, 0).getDate();
insertWord.run(`${prevKey}-03`, 300);
insertWord.run(`${prevKey}-${String(prevMonthDays).padStart(2, "0")}`, 200);
insertWord.run(`${monthKey}-01`, 100);
const recap = repo.getWritingHistory({ range: "month" }).recap;
const thisMonthDays = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
checkEqual("逐日序列铺满当月", recap.daily.length, thisMonthDays);
checkEqual("第一格是当月 1 号", recap.daily[0].date, `${monthKey}-01`);
check("当月 1 号计入本月", recap.daily[0].words >= 100, `d1=${recap.daily[0].words}`);
checkEqual("上月按整月累加（含月末）", recap.prevWords, 500);
check(
  "环比公式",
  recap.deltaPercent === Math.round(((recap.words - recap.prevWords) / recap.prevWords) * 100),
  `${recap.deltaPercent}`,
);

/* ============================== 计划线数学 ============================== */
section("计划线：应写字数 / 落后 / 每日补写 / 按本书节奏");
const planBook = repo.createNovel({ title: "计划书", wordGoal: 10000, deadline: dayKey(10) });
db.prepare("UPDATE novels SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 10 * 86400000).toISOString(), planBook.id);
writeChapter(planBook.id, 1000);
const plan = repo.getWritingStats(planBook.id).plan;
checkEqual("今天应写到 5000", plan.expectedWords, 5000);
checkEqual("落后 4000", plan.gap, -4000);
checkEqual("每天补 819", plan.perDayNeeded, 819);
checkEqual("状态 behind", plan.status, "behind");
check("有「落后计划」提醒", plan.reminders.some((item) => item.kind === "goal-behind"));
checkEqual("日均只算这本书（近 7 天）", plan.pace7, Math.round(1000 / 7));
checkEqual("日均只算这本书（近 30 天）", plan.pace30, Math.round(1000 / 30));

const bookMonth = repo.getWritingHistory({ range: "month", novelId: planBook.id }).recap;
checkEqual("选书后小结只算这本书", bookMonth.words, 1000);
checkEqual("选书后不给「主力作品」", bookMonth.topBooks.length, 0);
check("全库合计大于单本", recap.words > bookMonth.words, `${recap.words} vs ${bookMonth.words}`);

/* ============================== 截止边界 ============================== */
section("截止边界：当天 / 逾期 / 达成");
const todayBook = repo.createNovel({ title: "今日截止", wordGoal: 1000, deadline: dayKey(0) });
const todayPlan = repo.getWritingStats(todayBook.id).plan;
checkEqual("截止当天 daysLeft=0", todayPlan.daysLeft, 0);
checkEqual("截止当天每天要写剩余字数", todayPlan.perDayNeeded, 1000);
check("截止当天有 soon 提醒（days=0）", todayPlan.reminders.some((item) => item.kind === "deadline-soon" && item.days === 0));

repo.updateNovel(planBook.id, { deadline: dayKey(-2) });
const latePlan = repo.getWritingStats(planBook.id).plan;
checkEqual("逾期状态", latePlan.status, "overdue");
checkEqual("逾期 2 天", latePlan.daysLeft, -2);
check("有「已过截止」提醒", latePlan.reminders.some((item) => item.kind === "deadline-passed" && item.days === 2));

repo.updateNovel(planBook.id, { wordGoal: 1000 });
const donePlan = repo.getWritingStats(planBook.id).plan;
checkEqual("达成后状态 done", donePlan.status, "done");
checkEqual("第一条提醒是达成", donePlan.reminders[0]?.kind, "goal-met");

/* ============================== 年度边界 ============================== */
section("年度：闰年天数 / 不跨年 / 未来年份夹回今年");
const isLeap = (year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const currentYear = now.getFullYear();
let leapYear = currentYear;
while (!isLeap(leapYear)) leapYear -= 1;
let plainYear = currentYear;
while (isLeap(plainYear)) plainYear -= 1;
checkEqual("闰年天数", repo.getWritingHistory({ range: "year", year: leapYear }).days.length, 366);
checkEqual("平年天数", repo.getWritingHistory({ range: "year", year: plainYear }).days.length, 365);
const clamped = repo.getWritingHistory({ range: "year", year: currentYear + 5 }).review;
checkEqual("未来年份夹回今年", clamped.year, currentYear);
insertWord.run("2001-12-31", 800);
insertWord.run("2002-01-01", 800);
checkEqual("年度最长连续不跨年", repo.getWritingHistory({ range: "year", year: 2002 }).review.longestStreak, 1);

const week = repo.getWritingHistory({ range: "week" }).buckets;
const lastWeekStart = new Date(`${week[week.length - 1].key}T00:00:00`);
checkEqual("最后一周从周一开始", lastWeekStart.getDay(), 1);
check("周起点不晚于今天", week[week.length - 1].key <= dayKey(0));

/* ============================== EPUB 边界 ============================== */
section("EPUB：纯文本转义 / 缺图占位 / 空书");
const epubBook = repo.createNovel({ title: "EPUB 边界" });
const plainChapter = repo.createChapter(epubBook.id, { title: "纯文本章" });
repo.updateChapter(plainChapter.id, { content: "1 < 2 且 a & b" });
const missingChapter = repo.createChapter(epubBook.id, { title: "缺图章" });
repo.updateChapter(missingChapter.id, {
  content: '<p><img src="/api/illustrations/not-exist/image" alt="缺图说明"></p>',
});
const epub = await repo.buildEpub({
  novel: epubBook,
  scope: "book",
  volumes: [],
  looseChapters: repo.listChapters(epubBook.id),
  loadImage: async () => null,
});
check("能生成 EPUB", Boolean(epub));
if (epub) {
  const raw = Buffer.from(epub.bytes).toString("utf8");
  check("纯文本里的 < 已转义", raw.includes("1 &lt; 2"), "未找到转义结果");
  check("纯文本里的 & 已转义", raw.includes("a &amp; b"), "未找到转义结果");
  check("缺图的图只留 alt 文字", raw.includes("missing-illustration") && raw.includes("缺图说明"), "缺图占位缺失");
  check("包里有 mimetype", raw.includes("application/epub+zip"));
}

const emptyChapterBook = repo.createNovel({ title: "空正文" });
repo.createChapter(emptyChapterBook.id, { title: "没写的一章" });
const emptyEpub = await repo.buildEpub({
  novel: emptyChapterBook,
  scope: "book",
  volumes: [],
  looseChapters: repo.listChapters(emptyChapterBook.id),
  loadImage: async () => null,
});
check("空正文章节也能出书", Boolean(emptyEpub));

const noChapterBook = repo.createNovel({ title: "没有章节" });
const noChapterEpub = await repo.buildEpub({
  novel: noChapterBook,
  scope: "book",
  volumes: [],
  looseChapters: repo.listChapters(noChapterBook.id),
  loadImage: async () => null,
});
checkEqual("全书没有正文时返回 null", noChapterEpub, null);

/* ============================== CSV 边界 ============================== */
section("CSV：BOM / 引号转义 / 公式注入");
const csvResponse = repo.csvResponse(
  [
    ["日期", "字数"],
    ["2026-01-01", 5],
    ["=SUM(1,2)", -3],
    ['他说,"好"', 1],
  ],
  "统计.csv",
  "stats.csv",
);
// 用字节判 BOM：Response.text() 会按规范吞掉 BOM，看不出来
const csvBytes = new Uint8Array(await csvResponse.arrayBuffer());
const csv = new TextDecoder("utf-8").decode(csvBytes);
checkEqual("带 UTF-8 BOM", [csvBytes[0], csvBytes[1], csvBytes[2]].join(","), "239,187,191");
check("公式按文本转义", csv.includes("'=SUM(1,2)"), csv.replace(/\uFEFF/, "").slice(0, 80));
check("负数原样输出", csv.includes(",-3"), "负数被加了前缀");
check("逗号与引号被正确转义", csv.includes('"他说,""好"""'), "引号转义缺失");

/* ============================== 收尾 ============================== */
try {
  rmSync(outDir, { recursive: true, force: true });
} catch {
  /* 打包目录删不掉不影响结论 */
}
try {
  db.close();
  // repo 的单例连接不关，Windows 上临时文件删不掉
  repo.closeDb();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
} catch {
  console.log(`（提示：统计边界临时库未能删除：${process.env.XXZZTAI_DB_PATH}）`);
}

console.log("\n========================================");
console.log(`统计边界回归：通过 ${passed} / 失败 ${failed}`);
if (failed > 0) {
  console.log("失败清单：");
  for (const failure of failures) console.log(`- ${failure.name}（${failure.detail ?? "no detail"}）`);
  process.exit(1);
}
console.log("ALL PASS");
