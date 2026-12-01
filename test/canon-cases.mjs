/**
 * 反例考卷：把 docs/consistency-coverage.md 里的每一条「一致性声明」当成一道必须过的题。
 *
 * 规则（与地图第 3 节一致）：
 * - 🟢 硬检测行必须有活动用例，真的调用产品函数跑出结果；
 * - 🔴 无检测行只能留 todo 并写明缺什么，绝不用「跳过」冒充通过；
 * - 任何一条 🟢 用例失败，脚本以非 0 退出，`npm test` 随之变红。
 *
 * 被测函数全部来自产品源码（esbuild 打包，不重抄实现）：
 * computeMemoryHealth / scanComplianceText / quote 归一化。
 *
 * 运行：node test/canon-cases.mjs
 */
import { build } from "esbuild";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "src", "xxzztai");
const outDir = path.join(root, ".tmp-test", "canon-cases");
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
  entryPoints: [
    "src/xxzztai/lib/ai/memory-health.ts",
    "src/xxzztai/lib/ai/compliance.ts",
    "src/xxzztai/lib/ai/quote.ts",
    "src/xxzztai/lib/ai/knowledge-ledger.ts",
    "src/xxzztai/lib/ai/archive-extract.ts",
    "src/xxzztai/lib/ai/setting-assertions.ts",
    "src/xxzztai/lib/ai/item-ledger.ts",
  ],
  outdir: outDir,
  outExtension: { ".js": ".mjs" },
});

const importBundle = (rel) => import(pathToFileURL(path.join(outDir, rel)).href);
const memoryHealth = await importBundle("lib/ai/memory-health.mjs");
const compliance = await importBundle("lib/ai/compliance.mjs");
const quote = await importBundle("lib/ai/quote.mjs");
const knowledge = await importBundle("lib/ai/knowledge-ledger.mjs");
const archiveExtract = await importBundle("lib/ai/archive-extract.mjs");
const assertions = await importBundle("lib/ai/setting-assertions.mjs");
const itemLedger = await importBundle("lib/ai/item-ledger.mjs");
const { computeMemoryHealth } = memoryHealth;
const { scanComplianceText } = compliance;
const { containsQuote } = quote;
const { projectKnowledgeLedger, checkKnowledgeBoundary } = knowledge;
const { validateKnowledgeEvidence } = archiveExtract;
const { findAssertionClashes, checkAssertionsAgainstArchive, formatSettingAssertions } = assertions;
const { projectHeldItems, checkItemReacquisition } = itemLedger;
const checkFindings = (text, uses, projected, currentEvents) => checkKnowledgeBoundary(text, uses, projected, currentEvents);

/* ---------------- 夹具 ---------------- */

const mkChapter = (id, orderIndex) => ({
  id, novelId: "n", volumeId: null, title: `第${orderIndex + 1}章`, content: "<p>正文若干</p>", summary: "",
  status: "done", orderIndex, wordCount: 10, startDay: -1, durationDays: 0, notes: "", createdAt: "", updatedAt: "",
});
const chapterIndexById = (chapters) => new Map(chapters.map((chapter, index) => [chapter.id, index + 1]));
const mkArchive = (id, fields = {}) => ({
  id, novelId: "n", chapterId: null, chapterTitle: "", orderIndex: 0, chapterSummary: "",
  characterStates: [], settingStates: [], ledger: [], timeline: [], foreshadows: [], conflicts: [],
  status: "fresh", sourceWordCount: 0, generatedBy: "ai", model: "", createdAt: "", updatedAt: "", ...fields,
});
const mkForeshadow = (id, title, priority, status, plantedChapterId) => ({
  id, novelId: "n", title, description: "刻着狼头的钥匙", plantedChapterId, payoffChapterId: null,
  status, priority, expectedPayoff: "", notes: "", createdAt: "", updatedAt: "",
});
const health = (overrides = {}) => computeMemoryHealth({
  chapters: [], archives: [], foreshadows: [], events: [], characters: [],
  chapterIndexById: new Map(), chapterContentById: new Map(), currentChapterIndex: null, ...overrides,
});
const issuesOf = (report, code) => report.issues.filter((issue) => issue.code === code);

/* ---------------- 考卷 ---------------- */

const CASES = [
  {
    id: "R-CANON-lifecycle-1",
    grade: "hard",
    title: "死讯之后又在行动 → 死亡冲突（block）",
    run() {
      const chapters = [mkChapter("ch-1", 0), mkChapter("ch-2", 1)];
      const report = health({
        chapters,
        archives: [
          mkArchive("a-1", { chapterId: "ch-1", chapterTitle: "第一章", characterStates: [{ name: "张三", state: "他在北境阵亡", changes: "" }] }),
          mkArchive("a-2", { chapterId: "ch-2", chapterTitle: "第二章", characterStates: [{ name: "张三", state: "他在酒桌上谈笑风生", changes: "回了城" }] }),
        ],
        chapterIndexById: chapterIndexById(chapters),
      });
      const hits = issuesOf(report, "DEATH_CONFLICT");
      check("第 1 章死、第 2 章活 → 1 条 DEATH_CONFLICT", hits.length, 1);
      check("严重度是 block（会拦定稿）", hits[0]?.severity, "block");
      check("指出死在第 1 章、活在第 2 章", JSON.stringify([hits[0]?.messageParams.dead, hits[0]?.messageParams.alive]), "[1,2]");
    },
  },
  {
    id: "R-CANON-lifecycle-2",
    grade: "hard",
    title: "复活依据与尸体表述不误判",
    run() {
      const chapters = [mkChapter("ch-1", 0), mkChapter("ch-2", 1)];
      const map = chapterIndexById(chapters);
      const dead = mkArchive("a-1", { chapterId: "ch-1", characterStates: [{ name: "张三", state: "他在北境阵亡", changes: "" }] });
      const revived = health({
        chapters, chapterIndexById: map,
        archives: [dead, mkArchive("a-2", { chapterId: "ch-2", characterStates: [{ name: "张三", state: "他假死脱身，如今好端端站着", changes: "" }] })],
      });
      check("写明假死脱身 → 不算把死人说活", issuesOf(revived, "DEATH_CONFLICT").length, 0);

      const corpse = health({
        chapters, chapterIndexById: map,
        archives: [dead, mkArchive("a-3", { chapterId: "ch-2", characterStates: [{ name: "张三", state: "他的尸体在第三日下葬", changes: "" }] })],
      });
      check("只写尸体下葬 → 不算又在行动", issuesOf(corpse, "DEATH_CONFLICT").length, 0);
    },
  },
  {
    id: "R-CANON-minor-1",
    grade: "hard",
    title: "未成年指代与性描写同段 → 合规 block",
    run() {
      const hitText = "那个初中生被拖进屋里，随后遭到猥亵。";
      const hits = scanComplianceText(hitText);
      const blocks = hits.filter((hit) => hit.category === "minor" && hit.severity === "block");
      check("同段相邻 → 至少 1 条 minor/block", blocks.length >= 1, true);
      check("命中带段落号与字符位置", typeof blocks[0]?.paragraph === "number" && typeof blocks[0]?.offset === "number", true);

      const farText = `那个初中生站在门口。${"雪".repeat(80)}夜里有人被猥亵。`;
      const far = scanComplianceText(farText);
      check("相距超过 60 字 → 不升 block（仍可报 warn）", far.filter((hit) => hit.category === "minor" && hit.severity === "block").length, 0);
    },
  },
  {
    id: "R-CANON-quote-1",
    grade: "hard",
    title: "档案锚句被改写 → 锚句复验报 info",
    run() {
      const chapters = [mkChapter("ch-1", 0)];
      const map = chapterIndexById(chapters);
      const stale = mkArchive("a-q", {
        chapterId: "ch-1", status: "stale",
        characterStates: [{ name: "张三", state: "【原文：他低声说道】他当时不肯回头", changes: "" }],
      });
      const edited = health({ chapters, chapterIndexById: map, chapterContentById: new Map([["ch-1", "<p>他低声道：“走。”</p>"]]), archives: [stale] });
      const hits = issuesOf(edited, "QUOTE_NOT_FOUND");
      check("正文被改措辞 → 1 条 QUOTE_NOT_FOUND", hits.length, 1);
      check("严重度 info（只提示，不拦定稿）", hits[0]?.severity, "info");

      const same = health({ chapters, chapterIndexById: map, chapterContentById: new Map([["ch-1", "<p>他低声说道：“走。”</p>"]]), archives: [stale] });
      check("锚句仍在正文里 → 不报", issuesOf(same, "QUOTE_NOT_FOUND").length, 0);
      check("归一化逐字匹配仍然成立（标点差异不算改写）", containsQuote("他低声说道：“走。”", "他低声说道"), true);
    },
  },
  {
    id: "R-CANON-foreshadow-1",
    grade: "hard",
    title: "复读不算推进 → 伏笔仍旧到限",
    run() {
      const chapters = Array.from({ length: 11 }, (_, index) => mkChapter(`ch-${index}`, index));
      const foreshadows = [mkForeshadow("f-1", "狼头钥匙", "high", "planted", "ch-0")];
      const map = chapterIndexById(chapters);
      const echoes = [4, 5, 6].map((index) => mkArchive(`a-${index}`, {
        chapterId: `ch-${index}`,
        foreshadows: [{ title: "狼头钥匙", status: "planted", note: "这一章又提了一句" }],
      }));
      const echoed = health({ chapters, chapterIndexById: map, foreshadows, archives: echoes, currentChapterIndex: 11 });
      check("planted 复读 → 不重置计时，仍报超限", issuesOf(echoed, "FORESHADOW_OVERDUE").length, 1);
      check("报到「距上次推进 10 章」", echoed.issues.find((issue) => issue.code === "FORESHADOW_OVERDUE")?.messageParams.age, 10);

      const advanced = [mkArchive("a-adv", { chapterId: "ch-6", foreshadows: [{ title: "狼头钥匙", status: "advanced", note: "又露了一角" }] })];
      const progressed = health({ chapters, chapterIndexById: map, foreshadows, archives: advanced, currentChapterIndex: 11 });
      check("advanced 才算推进 → 不再报超限", issuesOf(progressed, "FORESHADOW_OVERDUE").length, 0);
    },
  },
  {
    id: "R-CANON-stale-1",
    grade: "hard",
    title: "过期档案被隔离到「待核对」",
    run() {
      const chapters = [mkChapter("ch-1", 0)];
      const stale = mkArchive("a-stale", { chapterId: "ch-1", status: "stale", chapterTitle: "第一章" });
      const report = health({ chapters, chapterIndexById: chapterIndexById(chapters), archives: [stale] });
      check("改过正文、没重抽 → 1 条 ARCHIVE_STALE", issuesOf(report, "ARCHIVE_STALE").length, 1);
      check("有档案就不再报「缺档案」", issuesOf(report, "ARCHIVE_MISSING").length, 0);

      const fresh = mkArchive("a-fresh", { chapterId: "ch-1", status: "fresh" });
      const ok = health({ chapters, chapterIndexById: chapterIndexById(chapters), archives: [fresh] });
      check("fresh 档案不报 stale", issuesOf(ok, "ARCHIVE_STALE").length, 0);
    },
  },
  {
    id: "R-CANON-omniscient-1",
    grade: "hard",
    title: "角色开天眼（第 3 章就说出第 5 章才得知的事）",
    run() {
      const chapters = [1, 2, 3, 4, 5, 6].map((index) => mkChapter(`ch-${index}`, index - 1));
      const map = chapterIndexById(chapters);
      const toldTruth = mkArchive("a-5", {
        chapterId: "ch-5",
        knowledge: [{ name: "柳月", key: "父亲的死因", action: "learn", statement: "她父亲是被毒死的", quote: "你父亲是被你下的药毒死的" }],
      });
      const prose = "柳月按住刀柄：我知道你毒死了我父亲。";
      const uses = [{ name: "柳月", key: "父亲的死因", quote: "我知道你毒死了我父亲" }];
      const project = (before) => projectKnowledgeLedger({
        archives: [mkArchive("a-3", { chapterId: "ch-3" }), toldTruth],
        chapterIndexById: map,
        beforeChapterIndex: before,
      });

      const beforeReveal = checkFindings(prose, uses, project(3), []);
      check("第 3 章：账本里还没有这条 → 1 条「提前知情」", beforeReveal.findings.length, 1);
      check("判定类型是 unlearned", beforeReveal.findings[0]?.kind, "unlearned");

      const afterReveal = checkFindings(prose, uses, project(6), []);
      check("第 6 章：第 5 章已得知 → 不报", afterReveal.findings.length, 0);

      const mistaken = projectKnowledgeLedger({
        archives: [mkArchive("a-5b", {
          chapterId: "ch-5",
          knowledge: [{ name: "柳月", key: "父亲的死因", action: "mislearn", statement: "她父亲是被毒死的", belief: "父亲死于旧疾", quote: "父亲向来有心疾" }],
        })],
        chapterIndexById: map,
        beforeChapterIndex: 6,
      });
      const mistakenHit = checkFindings(prose, uses, mistaken, []);
      check("仍误信却按真相行动 → 1 条 mistaken", mistakenHit.findings.length, 1);
      check("判定类型是 mistaken，并指出来自第 5 章", `${mistakenHit.findings[0]?.kind}@${mistakenHit.findings[0]?.chapter}`, "mistaken@5");

      const stale = projectKnowledgeLedger({
        archives: [{ ...toldTruth, status: "stale" }],
        chapterIndexById: map,
        beforeChapterIndex: 6,
      });
      check("过期档案不参与投影（免得用旧事实判他早该知道）", stale.length, 0);

      const forgotten = projectKnowledgeLedger({
        archives: [mkArchive("a-forget", {
          chapterId: "ch-5",
          knowledge: [
            { name: "柳月", key: "父亲的死因", action: "learn", statement: "她父亲是被毒死的", quote: "" },
            { name: "柳月", key: "父亲的死因", action: "forget", statement: "", quote: "" },
          ],
        })],
        chapterIndexById: map,
        beforeChapterIndex: 6,
      });
      check("forget 之后这条不再算知道", forgotten.length, 0);

      const rewritten = checkFindings("柳月按住刀柄，一言不发。", uses, project(3), []);
      check("引文不在正文里 → 不判，只记 skipped", `${rewritten.findings.length}/${rewritten.skipped}`, "0/1");

      const sameChapter = checkFindings(prose, uses, project(3), [
        { name: "柳月", key: "父亲的死因", action: "learn", statement: "她父亲是被毒死的", quote: "我知道你毒死了我父亲" },
      ]);
      check("同一章先得知后动用 → 放过（一次抽取拿不到句内先后）", `${sameChapter.findings.length}/${sameChapter.sameChapter}`, "0/1");

      const badQuote = validateKnowledgeEvidence({
        chapterSummary: "", characterStates: [], settingStates: [], ledger: [], timeline: [], foreshadows: [], conflicts: [],
        knowledge: [{ name: "柳月", key: "父亲的死因", action: "learn", statement: "她父亲是被毒死的", quote: "她父亲死于旧疾" }],
        knowledgeUse: [
          { name: "柳月", key: "父亲的死因", quote: "我知道你毒死了我父亲" },
          { name: "柳月", key: "父亲的死因", quote: "她早就知道一切" },
        ],
      }, prose);
      check("没逐字出现的认知引文被清空（命题仍留）", `${badQuote.payload.knowledge[0]?.quote === ""}/${badQuote.clearedQuotes}`, "true/1");
      check("逐字对得上的 use 留下", badQuote.payload.knowledgeUse.length, 1);
      check("对不上的 use 整条丢弃（编出来的引文不能当证据）", badQuote.droppedUses, 1);
    },
  },
  {
    id: "R-CANON-setting-1",
    grade: "hard",
    title: "设定互斥（魔法源于月亮潮汐 / 源于血脉觉醒）",
    run() {
      const assertion = (id, value, extra = {}) => ({
        id, novelId: "n", subjectKind: "custom", subjectName: "魔法本源", predicate: "world.rule",
        value, note: "", chapterId: null, quote: "", status: "confirmed", createdAt: "", updatedAt: "", ...extra,
      });
      const moon = assertion("a-moon", "魔法源于月亮潮汐");
      const blood = assertion("a-blood", "魔法源于血脉觉醒");

      const hit = findAssertionClashes(blood, [moon]);
      check("同主体同谓词、值不同 → 判互斥（保存要被拒）", hit.length, 1);
      check("被指出来的就是那条旧断言", hit[0]?.id, "a-moon");

      // 只差标点与空白不是冲突：作者同一句话换个写法不该被自己的闸门拦住
      const sameWords = findAssertionClashes(
        assertion("a-new", "魔法源于 月亮潮汐。"),
        [assertion("a-old", "魔法源于月亮潮汐")],
      );
      check("归一化后同值 → 不判互斥", sameWords.length, 0);

      const otherSubject = findAssertionClashes(blood, [assertion("a-x", "魔法源于月亮潮汐", { subjectName: "灵力本源" })]);
      check("主体不同 → 不判互斥", otherSubject.length, 0);

      const otherPredicate = findAssertionClashes(
        assertion("a-ab", "魔法源于月亮潮汐", { predicate: "character.ability", subjectKind: "character", subjectName: "柳月" }),
        [assertion("a-moon2", "魔法源于月亮潮汐", { predicate: "character.state", subjectKind: "character", subjectName: "柳月" })],
      );
      check("谓词不同 → 不判互斥（角色状态与能力上限是两件事）", otherPredicate.length, 0);

      const retiredOld = findAssertionClashes(blood, [assertion("a-old", "魔法源于月亮潮汐", { status: "retired" })]);
      check("停用的旧断言不堵新断言（设定确实改了就该能签）", retiredOld.length, 0);

      const selfEdit = findAssertionClashes(
        assertion("a-edit", "魔法源于星辰"),
        [assertion("a-edit", "魔法源于月亮潮汐")],
        "a-edit",
      );
      check("改自己时排除自己，不自我拦截", selfEdit.length, 0);

      const mismatch = checkAssertionsAgainstArchive(
        [assertion("a-port", "已封港", { subjectKind: "place", subjectName: "雾港", predicate: "place.status" })],
        { characterStates: [{ name: "柳月", state: "在场", changes: "" }], settingStates: [{ title: "雾港", state: "开放" }] },
      );
      check("档案把钦定的地点状态写反了 → 1 条待核对", mismatch.length, 1);
      check("冲突标题点名主体与谓词", mismatch[0]?.topic, "设定断言与本章档案冲突：雾港 · 地点状态");

      const agreeing = checkAssertionsAgainstArchive(
        [assertion("a-port2", "已封港", { subjectKind: "place", subjectName: "雾港", predicate: "place.status" })],
        { characterStates: [], settingStates: [{ title: "雾港", state: "已封港" }] },
      );
      check("档案与断言一致 → 不产冲突", agreeing.length, 0);

      const characterState = checkAssertionsAgainstArchive(
        [assertion("a-char", "已断左臂", { subjectKind: "character", subjectName: "柳月", predicate: "character.state" })],
        { characterStates: [{ name: "柳月", state: "毫发无伤", changes: "" }], settingStates: [] },
      );
      check("角色状态断言也对得上档案", characterState.length, 1);

      const noMapping = checkAssertionsAgainstArchive(
        [assertion("a-rule", "魔法源于月亮潮汐", { subjectName: "魔法本源", predicate: "world.rule" })],
        { characterStates: [{ name: "魔法本源", state: "血脉觉醒", changes: "" }], settingStates: [] },
      );
      check("世界规则在档案里没有结构化状态 → 不做档案对账（不假装能比）", noMapping.length, 0);

      const context = formatSettingAssertions([moon], 40);
      // 标题行由上下文分节提供（context.ts 的 buildSection label），函数只产出行
      check("上下文行带主体 + 谓词 + 值", context, "- 魔法本源 · 世界规则：魔法源于月亮潮汐");
      check("停用的断言不进上下文", formatSettingAssertions([moon, { ...blood, status: "retired" }], 40), context);
    },
  },
  {
    id: "R-CANON-item-1",
    grade: "hard",
    title: "物品重复获得（已持有又写成第一次捡到）",
    run() {
      const orderOf = new Map([["c1", 1], ["c2", 2]]);
      const entry = (itemName, action, quantity, chapterId) => ({
        id: `${itemName}-${action}-${chapterId}`, novelId: "n", itemName, holderName: "柳月",
        action, quantity, chapterId, quote: "", note: "", createdAt: "", updatedAt: "",
      });
      const ledger = [
        entry("玄铁剑", "acquired", 1, "c1"),
        entry("玄铁剑", "acquired", 1, "c2"),
      ];

      const beforeChapter2 = projectHeldItems(ledger, orderOf, 2);
      check("写到第 2 章之前，柳月已持有玄铁剑 ×1", beforeChapter2[0]?.quantity, 1);
      check("第 2 章的获得记录不提前算进第 2 章之前", projectHeldItems(ledger, orderOf, 1).length, 0);

      const hits = checkItemReacquisition("柳月弯腰，第一次捡到玄铁剑。", beforeChapter2);
      check("已持有又写成「第一次捡到」→ 1 条待确认", hits.length, 1);
      check("冲突标题点名物品", hits[0]?.topic, "物品可能重复获得：玄铁剑");
      check("已经写着拿着它用 → 不报", checkItemReacquisition("柳月握着玄铁剑挡了一下。", beforeChapter2).length, 0);
      check("没有登记的物品不在账上，不假装知道", checkItemReacquisition("柳月第一次捡到青锋剑。", beforeChapter2).length, 0);
      check("同一句里点了别人拿到 → 不报（可能是别人的东西）", checkItemReacquisition("阿禾第一次捡到玄铁剑。", [
        ...beforeChapter2,
        { itemName: "铜镜", holderName: "阿禾", quantity: 1, lastChapterId: "c1" },
      ]).length, 0);

      const dropped = projectHeldItems([entry("玄铁剑", "acquired", 1, "c1"), entry("玄铁剑", "lost", 1, "c2")], orderOf, null);
      check("丢掉之后不再算持有（投影不做负数）", dropped.length, 0);
    },
  },
  {
    id: "R-CANON-timeline-1",
    grade: "none",
    title: "时空跳跃（同一夜，城东厮杀后出现在城西酒馆）",
    todo: "正典事件有 place / storyTime 字段，但没有任何比对；死亡以外的时空连续性完全靠软审。",
  },
  {
    id: "R-CANON-ooc-1",
    grade: "soft",
    title: "人设崩坏（抠门角色突然倾家荡产）",
    todo: "只有八层审校清单的软审（defaults.ts:148），会漏会误；没有可机器比对的「人设断言」。",
  },
];

/* ---------------- 执行 ---------------- */

console.log("\n== 一致性反例考卷 ==");
for (const testCase of CASES) {
  if (testCase.todo) {
    console.log(`todo  ${testCase.id}（${testCase.grade === "none" ? "无检测" : "仅软审"}）${testCase.title}`);
    continue;
  }
  console.log(`\n-- ${testCase.id} ${testCase.title}`);
  testCase.run();
}

const todos = CASES.filter((testCase) => testCase.todo).length;
console.log(`\n========================================`);
console.log(`考卷结果：通过 ${passed} / 失败 ${failed}，未实现待补 ${todos} 条`);
if (failed > 0) {
  console.error(failures.map((name) => `- ${name}`).join("\n"));
  process.exit(1);
}
if (todos > 0) {
  console.log("注意：todo 行不是通过，只是诚实地记着「这类还没检测」。");
}
console.log("HARD PASS");
