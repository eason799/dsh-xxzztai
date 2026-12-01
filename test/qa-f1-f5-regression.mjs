/**
 * QA 回归验证（严过关 · QA）：F1-F5 五项融合改造的独立验证脚本。
 *
 * 纯函数模块（hard-contract / quote / memory-health / types.speechProfile /
 * http.invalidSpeechProfile）与 db 迁移、context 衰减、assembleContext 集成
 * 都在这里验证。源码零修改：私有衰减函数通过「源码文本 + 追加 export」的
 * esbuild stdin 打包方式暴露，不落地改动仓库文件。
 *
 * 运行：node test/qa-f1-f5-regression.mjs
 */
import { build } from "esbuild";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const importBundle = (rel) => import(pathToFileURL(path.join(outDir, rel)).href);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "src", "xxzztai");
const outDir = path.join(root, ".tmp-test", "qa-f1-f5");
rmSync(outDir, { recursive: true, force: true });

let passed = 0;
let failed = 0;
const failures = [];
function check(name, actual, expected) {
  const compare = (a, b) => {
    if (typeof b === "function") return b(a);
    if (a !== null && b !== null && typeof a === "object" && typeof b === "object") return JSON.stringify(a) === JSON.stringify(b);
    return Object.is(a, b);
  };
  const ok = compare(actual, expected);
  if (ok) {
    passed += 1;
  } else {
    failed += 1;
    failures.push({ name, actual, expected: typeof expected === "function" ? "(predicate)" : expected });
    console.error(`  FAIL ${name}\n    actual:   ${JSON.stringify(actual)}\n    expected: ${typeof expected === "function" ? "(predicate)" : JSON.stringify(expected)}`);
  }
}
function checkTrue(name, condition, detail = "") {
  check(name, condition, true);
  if (!condition && detail) console.error(`    detail: ${detail}`);
}
function section(title) {
  console.log(`\n== ${title} ==`);
}

/* ---------------- 打包 ---------------- */
const common = {
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
  alias: { "@": srcRoot },
};

await build({ ...common, entryPoints: ["src/xxzztai/lib/ai/hard-contract.ts", "src/xxzztai/lib/ai/quote.ts", "src/xxzztai/lib/ai/memory-health.ts", "src/xxzztai/lib/types.ts", "src/xxzztai/lib/db/index.ts", "src/xxzztai/app/api/_lib/http.ts", "src/xxzztai/lib/novel-status.ts"], outdir: outDir, outExtension: { ".js": ".mjs" } });

// context.ts 的私有衰减函数：源码文本 + 追加 export 打包（不改仓库源文件）
const contextSource = readFileSync(path.join(root, "src", "xxzztai", "lib", "ai", "context.ts"), "utf8");
await build({
  ...common,
  stdin: { contents: `${contextSource}\nexport { memoryScores, canonScores, recallPermission };\n`, resolveDir: path.join(srcRoot, "lib", "ai"), loader: "ts" },
  outfile: path.join(outDir, "context-ext.mjs"),
});

// 集成入口：repo + context + types + db 单实例打包
await build({
  ...common,
  stdin: {
    contents: [
      `export * from "@/lib/repo";`,
      `export * from "@/lib/ai/context";`,
      `export * from "@/lib/ai/agent/context";`,
      `export * from "@/lib/ai/agent/recall";`,
      `export { DEFAULT_CONTEXT_CONFIG } from "@/lib/types";`,
      `export { openBackupDatabase, applySchemaMigrations, SCHEMA_VERSION } from "@/lib/db";`,
    ].join("\n"),
    resolveDir: srcRoot,
    loader: "ts",
  },
  outfile: path.join(outDir, "qa-integration.mjs"),
});

/* ---------------- 导入被测模块 ---------------- */
const hardContract = await importBundle("lib/ai/hard-contract.mjs");
const quote = await importBundle("lib/ai/quote.mjs");
const memoryHealth = await importBundle("lib/ai/memory-health.mjs");
const types = await importBundle("lib/types.mjs");
const dbModule = await importBundle("lib/db/index.mjs");
const httpModule = await importBundle("app/api/_lib/http.mjs");
const novelStatus = await importBundle("lib/novel-status.mjs");
const contextExt = await importBundle("context-ext.mjs");

/* ================= F3：quote.ts 逐字锚句校验 ================= */
section("F3 containsQuote / extractQuoteAnchors / stripQuoteAnchor");
const { containsQuote, normalizeQuoteText, extractQuoteAnchors, stripQuoteAnchor, QUOTE_ANCHOR_PATTERN } = quote;

const manuscript = "他低声说道：“今天夜里，谁也不许回头。”说完便翻身上马，再没有说话。";
checkTrue("正常命中：原文片段逐字出现", containsQuote(manuscript, "谁也不许回头"));
checkTrue("全角/半角标点混排（quote 半角）", containsQuote("你好，世界！再见。", "你好,世界!"));
checkTrue("全角/半角标点混排（text 半角）", containsQuote("你好,世界!再见。", "你好，世界！"));
checkTrue("空白差异：多空格 / 换行 / 全角空格", containsQuote("他   说完了\n\n所有　的话", "他说完了所有的话"));
checkTrue("引号风格差异：直引号 vs 弯引号 vs 直角引号", containsQuote("「我叫林九。」他答道", "“我叫林九。”"));
checkTrue("破折号 / 省略号差异", containsQuote("我——不知道……也许吧。", "我-不知道...也许吧"));
// 第 2 轮补充：工程师追加的中文句号对称去除（quote.ts 修复第 4 点）
checkTrue("句号对称：引文带句号、正文截取不带", containsQuote("他只说了一句我不知道", "我不知道。"));
checkTrue("句号对称：反向（正文带句号、引文不带）", containsQuote("我不知道。后来就走了", "我不知道"));
checkTrue("句号 + 破折号 + 省略号混合差异", containsQuote("他——沉默了……许久。", "他-沉默了...许久"));
checkTrue("英文大小写折叠", containsQuote("Hello World, my friend", "hello  WORLD"));
checkTrue("假引文不命中：措辞被改写", !containsQuote(manuscript, "今天晚上谁也不能回头"));
checkTrue("半句拼接不命中", !containsQuote(manuscript, "谁也不许说话"));
check("空引文判不命中", containsQuote(manuscript, ""), false);
check("纯标点引文归一后为空 → 不命中", containsQuote(manuscript, "……—— 、、"), false);
check("normalizeQuoteText：全角折叠 + 去引号 + 小写", normalizeQuoteText("ＡＢＣ“测试”"), "abc测试");

const anchorText = "他重伤未愈。【原文：他低声说道】后来醒来了。【原文:他翻身上马】空锚【原文：   】不算。";
check("extractQuoteAnchors：全/半角冒号都支持", JSON.stringify(extractQuoteAnchors(anchorText)), JSON.stringify(["他低声说道", "他翻身上马"]));
check("extractQuoteAnchors：空串返回空数组", JSON.stringify(extractQuoteAnchors("")), "[]");
checkTrue("QUOTE_ANCHOR_PATTERN 带 g 标志（matchAll 复用安全）", QUOTE_ANCHOR_PATTERN.global === true);
const stripped = stripQuoteAnchor("前句。【原文：甲】中间。【原文：乙】后句。", "甲");
checkTrue("stripQuoteAnchor 只剥目标锚", stripped.includes("【原文：乙】") && !stripped.includes("【原文：甲】"));
checkTrue("stripQuoteAnchor 保留其余文字", stripped.includes("前句。") && stripped.includes("后句。"));

/* ================= F1：hard-contract.ts ================= */
section("F1 collectHardContracts / deriveArchiveContracts / isCoveredByStructured");
const { collectHardContracts, deriveArchiveContracts, isCoveredByStructured, unregisteredDerivedContracts, formatHardContractLine, HARD_CONTRACT_LINE_LIMIT } = hardContract;
check("HARD_CONTRACT_LINE_LIMIT = 12", HARD_CONTRACT_LINE_LIMIT, 12);

const chIndexMap = new Map([["ch-1", 1], ["ch-2", 2]]);
const mkEvent = (id, title, chapterId, extra = {}) => ({ id, novelId: "n", runId: null, chapterId, parentEventId: null, title, actors: [], description: "北门失守", causality: "", worldDelta: "守军撤到内城", consequences: [], effects: [], effectsAppliedAt: null, source: "adopted", createdAt: "", updatedAt: "", ...extra });

// 正典事件：全量收集 + 章号解析
const contracts1 = collectHardContracts({
  events: [mkEvent("e1", "北门失守", "ch-2"), mkEvent("e2", "时间不明的事件", "ch-999"), mkEvent("e3", "无章事件", null)],
  characters: [], foreshadows: [], archives: [], chapterIndexById: chIndexMap,
});
check("正典事件全量收集（不在过滤范围内被剔除）", contracts1.length, 3);
check("正典事件 kind=causal / sourceType=canon", `${contracts1[0].kind}/${contracts1[0].sourceType}`, "causal/canon");
check("chapterId 可解 → 全书序号", contracts1[0].chapterIndex, 2);
check("chapterId 解不出序号 → null（按无章号处理）", contracts1[1].chapterIndex, null);
check("chapterId 为 null → null", contracts1[2].chapterIndex, null);
check("detail = description → worldDelta 拼接", contracts1[0].detail, "北门失守 → 守军撤到内城");

// 关系债：只收 open；kind 映射
const debtFixtures = [
  { id: "d1", target: "李四", kind: "promise", content: "守住北门", weight: 3, status: "open" },
  { id: "d2", target: "王五", kind: "debt", content: "欠五十两", weight: 2, status: "settled" },
  { id: "d3", target: "赵六", kind: "secret", content: "共同秘密", weight: 1, status: "open" },
  { id: "d4", target: "孙七", kind: "humiliation", content: "当众羞辱", weight: 1, status: "open" },
  { id: "d5", target: "周八", kind: "gratitude", content: "救命之恩", weight: 2, status: "broken" },
  { id: "d6", target: "吴九", kind: "trust", content: "信任背书", weight: 1, status: "open" },
  { id: "d7", target: "郑十", kind: "hate", content: "杀父之仇", weight: 5, status: "open" },
];
const mkCharacter = (debts) => ({ id: "c1", novelId: "n", name: "张三", aliases: [], role: "protagonist", gender: "", age: "", identity: "", appearance: "", personality: "", goals: "", secrets: "", arc: "", speechStyle: "", speechProfile: { catchphrases: [], forbidden: [] }, relations: [], currentState: "", selfNarrative: "", fear: "", obsession: "", bias: "", hiddenDesire: "", debts, emotion: "", emotionWeight: 0, cognition: [], memories: [], aiVisible: true, revealAtChapter: null, tags: [], pinned: false, createdAt: "", updatedAt: "" });
const contracts2 = collectHardContracts({ events: [], characters: [mkCharacter(debtFixtures)], foreshadows: [], archives: [], chapterIndexById: chIndexMap });
check("关系债只收 status=open（5 open / 7 total）", contracts2.length, 5);
check("closed（settled/broken）被过滤", contracts2.some((c) => c.sourceId === "d2" || c.sourceId === "d5"), false);
const kindById = Object.fromEntries(contracts2.map((c) => [c.sourceId, c.kind]));
check("kind 映射 promise→promise / secret→obligation / humiliation→relationship / trust→relationship / hate→relationship", JSON.stringify(kindById), JSON.stringify({ d1: "promise", d3: "obligation", d4: "relationship", d6: "relationship", d7: "relationship" }));
check("债 topic = 角色名 → 目标", contracts2.find((c) => c.sourceId === "d1").topic, "张三 → 李四");

// 伏笔：priority=high 且 planted/advanced
const mkForeshadow = (id, title, priority, status, plantedChapterId = "ch-1") => ({ id, novelId: "n", title, description: "刻着狼头的钥匙", plantedChapterId, payoffChapterId: null, status, priority, expectedPayoff: "", notes: "", createdAt: "", updatedAt: "" });
const contracts3 = collectHardContracts({
  events: [], characters: [], archives: [],
  foreshadows: [
    mkForeshadow("f1", "主线已埋", "high", "planted"),
    mkForeshadow("f2", "主线推进中", "high", "advanced"),
    mkForeshadow("f3", "支线已埋", "normal", "planted"),
    mkForeshadow("f4", "氛围推进", "low", "advanced"),
    mkForeshadow("f5", "主线已回收", "high", "resolved"),
    mkForeshadow("f6", "主线无章号", "high", "planted", null),
  ],
  chapterIndexById: chIndexMap,
});
check("伏笔只收 priority=high 且 planted/advanced（f1/f2/f6）", JSON.stringify(contracts3.map((c) => c.sourceId)), '["f1","f2","f6"]');
check("伏笔 kind=promise / sourceType=foreshadow", `${contracts3[0].kind}/${contracts3[0].sourceType}`, "promise/foreshadow");
check("埋设章号从 chapterIndexById 反解", contracts3[0].chapterIndex, 1);
check("plantedChapterId=null → chapterIndex null", contracts3.find((c) => c.sourceId === "f6").chapterIndex, null);

// isCoveredByStructured：主体覆盖
const structured = collectHardContracts({
  events: [mkEvent("e1", "张三在北门战死", null)], characters: [mkCharacter([{ id: "d1", target: "李四", kind: "hate", content: "旧怨难消", weight: 3, status: "open" }])],
  foreshadows: [], archives: [], chapterIndexById: chIndexMap,
});
checkTrue("主体出现在结构化契约 topic → covered", isCoveredByStructured({ kind: "death", topic: "张三：他死了", detail: "他死了", sourceType: "archive", sourceId: "a1", chapterIndex: null }, structured));
checkTrue("主体出现在结构化契约 detail → covered", isCoveredByStructured({ kind: "relationship", topic: "李四：他背叛了", detail: "背叛", sourceType: "archive", sourceId: "a1", chapterIndex: null }, structured));
checkTrue("陌生主体 → uncovered", !isCoveredByStructured({ kind: "death", topic: "王五：他死了", detail: "他死了", sourceType: "archive", sourceId: "a2", chapterIndex: null }, structured));
checkTrue("topic 无「：」→ subject 取整段，uncovered", !isCoveredByStructured({ kind: "death", topic: "路人甲死了", detail: "死了", sourceType: "archive", sourceId: "a3", chapterIndex: null }, structured));

// formatHardContractLine
check("formatHardContractLine：带章号", formatHardContractLine({ kind: "death", topic: "张三", detail: "战死北门", sourceType: "canon", sourceId: "e1", chapterIndex: 3 }), "- 张三：战死北门（第3章）");
check("formatHardContractLine：无章号省略括号", formatHardContractLine({ kind: "death", topic: "张三", detail: "战死北门", sourceType: "canon", sourceId: "e1", chapterIndex: null }), "- 张三：战死北门");
check("formatHardContractLine：detail 内空白折叠", formatHardContractLine({ kind: "death", topic: "张三", detail: "战死  北门\n之后", sourceType: "canon", sourceId: "e1", chapterIndex: 1 }), "- 张三：战死 北门 之后（第1章）");

// deriveArchiveContracts：正则 + 一条一类别 + 只扫两个面
const mkArchive = (id, fields = {}) => ({ id, novelId: "n", chapterId: null, chapterTitle: "第一章", orderIndex: 0, chapterSummary: "", characterStates: [], settingStates: [], ledger: [], timeline: [], foreshadows: [], conflicts: [], status: "fresh", sourceWordCount: 0, generatedBy: "ai", model: "", createdAt: "", updatedAt: "", ...fields });
const archiveFixture = mkArchive("a1", {
  chapterId: "ch-1",
  characterStates: [{ name: "张三", state: "他在北境死了", changes: "" }],
  settingStates: [{ title: "狼头令牌", state: "令牌已传到北境" }],
  timeline: [{ storyTime: "第一日", event: "结盟仪式（timeline 面不扫）" }],
});
const derived1 = deriveArchiveContracts({ events: [], characters: [], foreshadows: [], archives: [archiveFixture], chapterIndexById: chIndexMap });
check("deriveArchiveContracts：characterStates + settingStates 各命中一条", derived1.length, 2);
check("死亡正则归类 death", derived1[0].kind, "death");
check("物品正则归类 item", derived1[1].kind, "item");
check("chapterId 反解章号", derived1[0].chapterIndex, 1);
check("timeline / ledger / foreshadows 面不参与派生", derived1.some((c) => c.detail.includes("结盟仪式")), false);

const multiHit = mkArchive("a2", { characterStates: [{ name: "张三", state: "他死了，此前我们立过承诺，还有信物", changes: "" }] });
const derived2 = deriveArchiveContracts({ events: [], characters: [], foreshadows: [], archives: [multiHit], chapterIndexById: chIndexMap });
check("一条事实只归第一个命中类别（death 优先）且不重复计数", derived2.length, 1);
check("第一个类别是 death", derived2[0].kind, "death");

const emptyScan = mkArchive("a3", { characterStates: [{ name: "  ", state: "他死了" }, { name: "李四", state: "   " }] });
check("空主体 / 空文本跳过", deriveArchiveContracts({ events: [], characters: [], foreshadows: [], archives: [emptyScan], chapterIndexById: chIndexMap }).length, 0);

const longText = "很长的描述".repeat(20);
const longTopic = deriveArchiveContracts({ events: [], characters: [], foreshadows: [], archives: [mkArchive("a4", { characterStates: [{ name: "张三", state: `他死了${longText}` }] })], chapterIndexById: chIndexMap });
check("topic 截断到 80 字（主体+冒号+80），detail 保留全文", [longTopic[0].topic.length, longTopic[0].detail.length], [83, 103]);

// unregisteredDerivedContracts
const unreg = unregisteredDerivedContracts({ events: [mkEvent("e1", "张三在北境战死", null)], characters: [], foreshadows: [], archives: [mkArchive("a5", { characterStates: [{ name: "张三", state: "他死了" }, { name: "王五", state: "他死了" }] })], chapterIndexById: chIndexMap });
check("unregisteredDerivedContracts：张三已被正典覆盖，只剩王五", JSON.stringify(unreg.map((c) => c.topic.split("：")[0])), '["王五"]');

/* ================= F2：记忆衰减 / 写权限分界（context.ts 私有函数） ================= */
section("F2 memoryScores 衰减公式 + recallPermission 0.55 分界");
const { memoryScores, canonScores, recallPermission } = contextExt;
const mkMemory = (kind, status, weight = 3) => ({ id: "m", content: "一条记忆内容", kind, weight, status });
const close = (value, expected, epsilon = 0.001) => Math.abs(value - expected) <= epsilon;

const s = memoryScores(mkMemory("fact", "active"), 0);
checkTrue("age=0 → accessibility ≈ 0.95", close(s.accessibility, 0.95, 1e-9), String(s.accessibility));
checkTrue("familiarity = 0.12 + weight*0.16", close(s.familiarity, 0.6), String(s.familiarity));
checkTrue("fidelity 基线 0.26（无备注、短内容）", close(s.fidelity, 0.26), String(s.fidelity));
checkTrue("age=tau(40) fact → ≈0.413", close(memoryScores(mkMemory("fact", "active"), 40).accessibility, 0.10 + 0.85 * Math.exp(-1), 1e-9));
checkTrue("age=tau(12) emotion → 同公式 tau=12", close(memoryScores(mkMemory("emotion", "active"), 12).accessibility, 0.10 + 0.85 * Math.exp(-1), 1e-9));
checkTrue("age=tau(12) relation → 同公式", close(memoryScores(mkMemory("relation", "active"), 12).accessibility, 0.10 + 0.85 * Math.exp(-1), 1e-9));
checkTrue("age 超大 → 逼近 0.10 下限", (() => { const a = memoryScores(mkMemory("fact", "active"), 100000).accessibility; return a > 0.0999 && a < 0.1001; })());
checkTrue("age 为负 → 按处理 max(0,age)，等同 age=0", close(memoryScores(mkMemory("fact", "active"), -5).accessibility, 0.95), String(memoryScores(mkMemory("fact", "active"), -5).accessibility));
checkTrue("reinterpreted ×0.8（乘在衰减项上：0.10+0.85*0.8）", close(memoryScores(mkMemory("fact", "reinterpreted"), 0).accessibility, 0.78), String(memoryScores(mkMemory("fact", "reinterpreted"), 0).accessibility));
checkTrue("unresolved ×0.9（0.10+0.85*0.9）", close(memoryScores(mkMemory("fact", "unresolved"), 0).accessibility, 0.865), String(memoryScores(mkMemory("fact", "unresolved"), 0).accessibility));
checkTrue("age=null 回退旧基线（active）", close(memoryScores(mkMemory("fact", "active"), null).accessibility, 0.81), String(memoryScores(mkMemory("fact", "active"), null).accessibility));
checkTrue("age=null unresolved 基线 0.58+weight*0.03", close(memoryScores(mkMemory("fact", "unresolved"), null).accessibility, 0.67), String(memoryScores(mkMemory("fact", "unresolved"), null).accessibility));
checkTrue("带备注加保真", close(memoryScores({ ...mkMemory("fact", "active"), note: "备注" }, 0).fidelity, 0.44), String(memoryScores({ ...mkMemory("fact", "active"), note: "备注" }, 0).fidelity));
checkTrue("长内容（≥24 字）加保真", close(memoryScores({ ...mkMemory("fact", "active"), content: "一二三四五六七八九十一二三四五六七八九十一二三四" }, 0).fidelity, 0.36), String(memoryScores({ ...mkMemory("fact", "active"), content: "一二三四五六七八九十一二三四五六七八九十一二三四" }, 0).fidelity));
checkTrue("canon 不衰减：accessibility 恒 0.9（任意章距）", (() => { const a = canonScores(mkEvent("e1", "x", null), 999); const b = canonScores(mkEvent("e1", "x", null), null); return a.accessibility === 0.9 && b.accessibility === 0.9; })());
check("recallPermission 0.55 分界：acc=0.55/fid=0.7 → precise", recallPermission(0.55, 0.7), "precise");
check("acc=0.5499 → recall", recallPermission(0.5499, 0.7), "recall");
check("fid<0.7 且 acc 高 → gist（recall 需要 fidelity≥0.7）", recallPermission(0.95, 0.69), "gist");
check("fid 0.3~0.7 → gist", recallPermission(0.95, 0.3), "gist");
check("fid<0.3 → feeling", recallPermission(0.95, 0.29), "feeling");

/* ================= F5：normalizeSpeechProfile / invalidSpeechProfile ================= */
section("F5 speechProfile 收敛与 API 校验");
const { normalizeSpeechProfile } = types;
const { invalidSpeechProfile } = httpModule;
check("normalize(undefined) → 空卡", JSON.stringify(normalizeSpeechProfile(undefined)), '{"catchphrases":[],"forbidden":[]}');
check("normalize(null) → 空卡", JSON.stringify(normalizeSpeechProfile(null)), '{"catchphrases":[],"forbidden":[]}');
check("normalize(字符串) → 空卡", JSON.stringify(normalizeSpeechProfile("abc")), '{"catchphrases":[],"forbidden":[]}');
check("normalize(数组) → 空卡", JSON.stringify(normalizeSpeechProfile([1, 2])), '{"catchphrases":[],"forbidden":[]}');
check("catchphrases 传字符串 → 收敛为空数组", JSON.stringify(normalizeSpeechProfile({ catchphrases: "哎哟" }).catchphrases), "[]");
check("列表去空 + trim + 丢非字符串", JSON.stringify(normalizeSpeechProfile({ catchphrases: [" 哎哟 ", "", 123, null, "喂"], forbidden: ["不可能"] })), '{"catchphrases":["哎哟","喂"],"forbidden":["不可能"]}');
check("空文本字段不产出键", "signatureAction" in normalizeSpeechProfile({ signatureAction: "   " }), false);
check("合法字段保留并 trim", normalizeSpeechProfile({ rhythm: " 短句急促 ", signatureAction: "摩挲戒指" }).rhythm, "短句急促");
checkTrue("invalidSpeechProfile：合法空对象", invalidSpeechProfile({}) === false);
checkTrue("invalidSpeechProfile：合法完整卡", invalidSpeechProfile({ rhythm: "x", catchphrases: ["a"], forbidden: [], signatureAction: "y" }) === false);
checkTrue("invalidSpeechProfile：catchphrases 非数组拒收", invalidSpeechProfile({ catchphrases: "字符串" }) === true);
checkTrue("invalidSpeechProfile：forbidden 含非字符串拒收", invalidSpeechProfile({ forbidden: ["a", 1] }) === true);
checkTrue("invalidSpeechProfile：rhythm 非字符串拒收", invalidSpeechProfile({ rhythm: 5 }) === true);
checkTrue("invalidSpeechProfile：signatureAction 非字符串拒收", invalidSpeechProfile({ signatureAction: null }) === true);
checkTrue("invalidSpeechProfile：非对象拒收", invalidSpeechProfile("abc") === true && invalidSpeechProfile(null) === true);

/* ================= F4：computeMemoryHealth 七类体检 ================= */
section("F4 computeMemoryHealth：7 code 触发 / passed / 10 条上限");
const { computeMemoryHealth } = memoryHealth;

const mkChapter = (id, orderIndex, content = "<p>正文若干</p>") => ({ id, novelId: "n", volumeId: null, title: `第${orderIndex + 1}章`, content, summary: "", status: "done", orderIndex, wordCount: 10, startDay: -1, durationDays: 0, notes: "", createdAt: "", updatedAt: "" });
const chapterIndexById = (chapters) => new Map(chapters.map((c, i) => [c.id, i + 1]));

// 空 / 全通过场景
const emptyReport = computeMemoryHealth({ chapters: [], archives: [], foreshadows: [], events: [], characters: [], chapterIndexById: new Map(), chapterContentById: new Map(), currentChapterIndex: null });
check("空输入：0 issues", emptyReport.issues.length, 0);
check("空输入：counts 全 0", JSON.stringify(emptyReport.counts), '{"block":0,"warn":0,"info":0}');
checkTrue("空输入：passed 覆盖至少 6 项检查", emptyReport.passed.length >= 6, emptyReport.passed.length);
check("passed 含 7 项检查的通过文案", emptyReport.passed.map((p) => p.message).join("|").includes("硬事实都已完成结构化登记"), true);

// ARCHIVE_MISSING + 10 条上限 + 合并汇总
const twelveChapters = Array.from({ length: 12 }, (_, i) => mkChapter(`ch-${i}`, i));
const missingReport = computeMemoryHealth({ chapters: twelveChapters, archives: [], foreshadows: [], events: [], characters: [], chapterIndexById: chapterIndexById(twelveChapters), chapterContentById: new Map(), currentChapterIndex: null });
const missingIssues = missingReport.issues.filter((i) => i.code === "ARCHIVE_MISSING");
check("12 章无档案 → 10 条逐条 + 1 条汇总", missingIssues.length, 11);
check("汇总行 count = 2", missingIssues[missingIssues.length - 1].messageParams.count, 2);
checkTrue("逐条带章节号与标题参数", missingIssues[0].messageParams.n >= 1 && missingIssues[0].action.kind === "chapter");

// ARCHIVE_STALE
const staleArchive = mkArchive("a-stale", { chapterId: "ch-0", status: "stale", chapterTitle: "第一章" });
const staleReport = computeMemoryHealth({ chapters: [twelveChapters[0]], archives: [staleArchive], foreshadows: [], events: [], characters: [], chapterIndexById: chapterIndexById([twelveChapters[0]]), chapterContentById: new Map([["ch-0", "<p>x</p>"]]), currentChapterIndex: null });
check("stale 档案 → ARCHIVE_STALE 1 条", staleReport.issues.filter((i) => i.code === "ARCHIVE_STALE").length, 1);
checkTrue("stale 档案同时不会触发 ARCHIVE_MISSING（有档案即豁免）", staleReport.issues.every((i) => i.code !== "ARCHIVE_MISSING"));

// CONFLICT_PENDING（resolution 缺省视为 pending）
const conflictArchive = mkArchive("a-conflict", { chapterId: "ch-0", status: "fresh", conflicts: [{ topic: "人数", detail: "三人/四人", status: "pending" }, { topic: "时间", detail: "白天/夜晚", status: "pending", resolution: "chapter" }] });
const conflictReport = computeMemoryHealth({ chapters: [twelveChapters[0]], archives: [conflictArchive], foreshadows: [], events: [], characters: [], chapterIndexById: chapterIndexById([twelveChapters[0]]), chapterContentById: new Map(), currentChapterIndex: null });
const conflictIssues = conflictReport.issues.filter((i) => i.code === "CONFLICT_PENDING");
check("只数 resolution 缺省/pending 的冲突，已裁决不数", JSON.stringify([conflictIssues.length, conflictIssues[0].messageParams.count]), "[1,1]");

// FORESHADOW_OVERDUE：埋设章起算 + 优先级上限 + 边界
const foreshadowSet = [
  mkForeshadow("f-over", "超限伏笔", "high", "planted", "ch-0"),
  mkForeshadow("f-ok", "未超限", "high", "planted", "ch-5"),
  mkForeshadow("f-normal", "支线未超限", "normal", "planted", "ch-0"),
];
const overReport = computeMemoryHealth({ chapters: twelveChapters.slice(0, 11), archives: [], foreshadows: foreshadowSet, events: [], characters: [], chapterIndexById: chapterIndexById(twelveChapters.slice(0, 11)), chapterContentById: new Map(), currentChapterIndex: 11 });
const overIssues = overReport.issues.filter((i) => i.code === "FORESHADOW_OVERDUE");
check("high 埋于第 1 章、当前第 11 章（age=10=上限）→ 触发", overIssues.length, 1);
check("messageParams age/limit/label", JSON.stringify(overIssues[0].messageParams), '{"title":"超限伏笔","age":10,"label":"主线级","limit":10}');
checkTrue("未超限（age=6）与支线（limit 15）不触发", overReport.issues.every((i) => i.code !== "FORESHADOW_OVERDUE") === false && overIssues.every((i) => i.messageParams.title === "超限伏笔"));
const notYetReport = computeMemoryHealth({ chapters: twelveChapters.slice(0, 10), archives: [], foreshadows: foreshadowSet, events: [], characters: [], chapterIndexById: chapterIndexById(twelveChapters.slice(0, 10)), chapterContentById: new Map(), currentChapterIndex: 10 });
check("age=9（差 1 章到限）→ 不触发", notYetReport.issues.filter((i) => i.code === "FORESHADOW_OVERDUE").length, 0);
checkTrue("无章距上下文（currentChapterIndex=null）→ 跳过并记 passed", computeMemoryHealth({ chapters: twelveChapters, archives: [], foreshadows: foreshadowSet, events: [], characters: [], chapterIndexById: chapterIndexById(twelveChapters), chapterContentById: new Map(), currentChapterIndex: null }).passed.some((p) => p.message === "活跃伏笔都在推进时限内"));
const orphanForeshadow = [mkForeshadow("f-orphan", "埋设章丢失", "high", "planted", "ch-404")];
check("plantedChapterId 解不出章号 → 跳过（无锚点不误报）", computeMemoryHealth({ chapters: twelveChapters, archives: [], foreshadows: orphanForeshadow, events: [], characters: [], chapterIndexById: chapterIndexById(twelveChapters), chapterContentById: new Map(), currentChapterIndex: 11 }).issues.filter((i) => i.code === "FORESHADOW_OVERDUE").length, 0);

// 复读不算推进：档案把同一伏笔再抄一遍（status=planted），不能重置「未推进」的计时，
// 否则「复读旧信息不算推进」这条纪律永远数不出来。
const echoArchives = [4, 5, 6].map((i) => mkArchive(`a-echo${i}`, { chapterId: `ch-${i}`, foreshadows: [{ title: "超限伏笔", status: "planted", note: "这一章又提了一句" }] }));
const echoForeshadow = [mkForeshadow("f-over", "超限伏笔", "high", "planted", "ch-0")];
const echoBody = (archives) => computeMemoryHealth({ chapters: twelveChapters.slice(0, 11), archives, foreshadows: echoForeshadow, events: [], characters: [], chapterIndexById: chapterIndexById(twelveChapters.slice(0, 11)), chapterContentById: new Map(), currentChapterIndex: 11 });
check("档案里只有复读（status=planted）→ 不重置计时，仍按埋设章触发", echoBody(echoArchives).issues.filter((i) => i.code === "FORESHADOW_OVERDUE").length, 1);
const advancedArchives = [4, 5, 6].map((i) => mkArchive(`a-adv${i}`, { chapterId: `ch-${i}`, foreshadows: [{ title: "超限伏笔", status: "advanced", note: "钥匙的来历又露了一角" }] }));
check("档案里 status=advanced 才重置计时 → 不触发", echoBody(advancedArchives).issues.filter((i) => i.code === "FORESHADOW_OVERDUE").length, 0);
const paidArchives = [6].map((i) => mkArchive(`a-paid${i}`, { chapterId: `ch-${i}`, foreshadows: [{ title: "超限伏笔", status: "paid", note: "钥匙回收" }] }));
check("status=paid 同样算推进", echoBody(paidArchives).issues.filter((i) => i.code === "FORESHADOW_OVERDUE").length, 0);

// UNREGISTERED_HARD_FACT + 覆盖豁免
const unregisteredArchive = mkArchive("a-unreg", { chapterId: "ch-0", characterStates: [{ name: "王五", state: "他在北境死了", changes: "" }] });
const unregReport = computeMemoryHealth({ chapters: [twelveChapters[0]], archives: [unregisteredArchive], foreshadows: [], events: [], characters: [], chapterIndexById: chapterIndexById([twelveChapters[0]]), chapterContentById: new Map(), currentChapterIndex: null });
check("未登记硬事实 → 1 条 warn", unregReport.issues.filter((i) => i.code === "UNREGISTERED_HARD_FACT").length, 1);
check("messageParams.topic = 主体：文本", unregReport.issues.find((i) => i.code === "UNREGISTERED_HARD_FACT").messageParams.topic, "王五：他在北境死了");
const coveredReport = computeMemoryHealth({ chapters: [twelveChapters[0]], archives: [unregisteredArchive], foreshadows: [], events: [mkEvent("e1", "王五在北境战死", null)], characters: [], chapterIndexById: chapterIndexById([twelveChapters[0]]), chapterContentById: new Map(), currentChapterIndex: null });
check("主体已被正典事件覆盖 → 不报", coveredReport.issues.filter((i) => i.code === "UNREGISTERED_HARD_FACT").length, 0);

// L0_OVERLOAD：结构化 > 12 条
const thirteenEvents = Array.from({ length: 13 }, (_, i) => mkEvent(`e-${i}`, `正典事件${i + 1}`, null));
const overloadReport = computeMemoryHealth({ chapters: [], archives: [], foreshadows: [], events: thirteenEvents, characters: [], chapterIndexById: new Map(), chapterContentById: new Map(), currentChapterIndex: null });
const overloadIssues = overloadReport.issues.filter((i) => i.code === "L0_OVERLOAD");
check("13 条结构化硬契约 → L0_OVERLOAD 触发", overloadIssues.some((i) => i.messageParams.count === 13 && i.messageParams.limit === 12), true);
checkTrue("恰好 12 条不触发", computeMemoryHealth({ chapters: [], archives: [], foreshadows: [], events: thirteenEvents.slice(0, 12), characters: [], chapterIndexById: new Map(), chapterContentById: new Map(), currentChapterIndex: null }).issues.every((i) => i.code !== "L0_OVERLOAD"));
// 派生占比分支：derived>=3 且 share>0.4
const threeDerivedArchives = ["x", "y", "z"].map((id, i) => mkArchive(`a-d${i}`, { characterStates: [{ name: `人物${i}`, state: "他死了" }] }));
const shareReport = computeMemoryHealth({ chapters: [], archives: threeDerivedArchives, foreshadows: [], events: [], characters: [], chapterIndexById: new Map(), chapterContentById: new Map(), currentChapterIndex: null });
check("3 条派生 / 0 结构化 → 占比 100% 触发", shareReport.issues.some((i) => i.messageParams && i.messageParams.percent === 100), true);
checkTrue("占比分支需要 derived>=3：2 条不触发", computeMemoryHealth({ chapters: [], archives: threeDerivedArchives.slice(0, 2), foreshadows: [], events: [], characters: [], chapterIndexById: new Map(), chapterContentById: new Map(), currentChapterIndex: null }).issues.every((i) => !(i.code === "L0_OVERLOAD" && i.messageParams.percent !== undefined)));

// QUOTE_NOT_FOUND：仅过期档案复验 + 上限
const quoteAnchorArchive = mkArchive("a-quote", { chapterId: "ch-0", status: "stale", characterStates: [{ name: "张三", state: "【原文：这句正文里没有】备注", changes: "" }] });
const quoteReport = computeMemoryHealth({ chapters: [twelveChapters[0]], archives: [quoteAnchorArchive], foreshadows: [], events: [], characters: [], chapterIndexById: chapterIndexById([twelveChapters[0]]), chapterContentById: new Map([["ch-0", "<p>正文里是另一句话</p>"]]), currentChapterIndex: null });
const quoteIssues = quoteReport.issues.filter((i) => i.code === "QUOTE_NOT_FOUND");
check("锚句不在正文 → QUOTE_NOT_FOUND（info）", quoteIssues.length, 1);
check("severity=info", quoteIssues[0].severity, "info");
const freshQuoteArchive = { ...quoteAnchorArchive, status: "fresh" };
check("fresh 档案不参与锚句复验", computeMemoryHealth({ chapters: [twelveChapters[0]], archives: [freshQuoteArchive], foreshadows: [], events: [], characters: [], chapterIndexById: chapterIndexById([twelveChapters[0]]), chapterContentById: new Map([["ch-0", "<p>x</p>"]]), currentChapterIndex: null }).issues.filter((i) => i.code === "QUOTE_NOT_FOUND").length, 0);
const matchedQuoteArchive = { ...quoteAnchorArchive, characterStates: [{ name: "张三", state: "【原文：另一句话】", changes: "" }] };
const matchedPlain = "<p>正文里是，另一句话！</p>";
checkTrue("锚句（标点差异后）命中正文 → 不报", computeMemoryHealth({ chapters: [twelveChapters[0]], archives: [matchedQuoteArchive], foreshadows: [], events: [], characters: [], chapterIndexById: chapterIndexById([twelveChapters[0]]), chapterContentById: new Map([["ch-0", matchedPlain]]), currentChapterIndex: null }).issues.filter((i) => i.code === "QUOTE_NOT_FOUND").length === 0);
checkTrue("锚句命中 → passed 含「档案锚句与正文一致」", computeMemoryHealth({ chapters: [twelveChapters[0]], archives: [matchedQuoteArchive], foreshadows: [], events: [], characters: [], chapterIndexById: chapterIndexById([twelveChapters[0]]), chapterContentById: new Map([["ch-0", matchedPlain]]), currentChapterIndex: null }).passed.some((p) => p.message === "档案锚句与正文一致"));
// 12 个失败锚 → 只列 10 条
const manyAnchorStates = Array.from({ length: 12 }, (_, i) => ({ name: `角色${i}`, state: `【原文：缺失引文${i}】`, changes: "" }));
const cappedReport = computeMemoryHealth({ chapters: [twelveChapters[0]], archives: [{ ...quoteAnchorArchive, characterStates: manyAnchorStates }], foreshadows: [], events: [], characters: [], chapterIndexById: chapterIndexById([twelveChapters[0]]), chapterContentById: new Map([["ch-0", "<p>x</p>"]]), currentChapterIndex: null });
check("12 个失败锚句只列 10 条（每类上限）", cappedReport.issues.filter((i) => i.code === "QUOTE_NOT_FOUND").length, 10);
check("info 计数 = 10", cappedReport.counts.info, 10);

/* ================= 迁移安全：v16 speech_profile ================= */
section("v16 迁移：新建库 + 旧库升档 + 重复执行");
checkTrue("SCHEMA_VERSION 是正整数（≥16，随迁移增长）", Number.isInteger(dbModule.SCHEMA_VERSION) && dbModule.SCHEMA_VERSION >= 16, dbModule.SCHEMA_VERSION);
const freshDb = dbModule.openBackupDatabase();
const columnsOf = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
checkTrue("新建库 characters 含 speech_profile", columnsOf(freshDb, "characters").has("speech_profile"));
freshDb.exec("PRAGMA foreign_keys = OFF");
freshDb.exec("INSERT INTO characters (id, novel_id, name, created_at, updated_at) VALUES ('c-old', 'n-x', '旧角色', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
const oldRow = freshDb.prepare("SELECT speech_profile FROM characters WHERE id='c-old'").get();
check("未写入 speech_profile 的旧行读出缺省 '{}'", oldRow.speech_profile, "{}");

// 模拟 v15 旧库：完整 schema 去掉 speech_profile，user_version=15
const legacyDb = dbModule.openBackupDatabase();
let dropSupported = true;
try {
  legacyDb.exec("ALTER TABLE characters DROP COLUMN speech_profile");
} catch {
  dropSupported = false;
}
if (dropSupported) {
  checkTrue("v15 模拟库无 speech_profile", !columnsOf(legacyDb, "characters").has("speech_profile"));
  let migrateError = null;
  try {
    dbModule.applySchemaMigrations(legacyDb, 15);
  } catch (error) {
    migrateError = error;
  }
  check("v15 → v16 迁移无异常", migrateError, null);
  checkTrue("迁移后 speech_profile 列存在", columnsOf(legacyDb, "characters").has("speech_profile"));
  let rerunError = null;
  try {
    dbModule.applySchemaMigrations(legacyDb, 15);
  } catch (error) {
    rerunError = error;
  }
  check("对已有列重复执行 v16 迁移不报错（幂等）", rerunError, null);
} else {
  // 老版本 SQLite 不支持 DROP COLUMN：手工建无列旧表验证 v16 路径
  const manualDb = new (Object.getPrototypeOf(freshDb).constructor)(":memory:");
  manualDb.exec("CREATE TABLE characters (id TEXT PRIMARY KEY, name TEXT NOT NULL)");
  dbModule.applySchemaMigrations(manualDb, 15);
  checkTrue("旧表升档后 speech_profile 列存在", columnsOf(manualDb, "characters").has("speech_profile"));
}

/* ================= 集成：assembleContext 硬契约分节 + 截断算数 + F5 语言基因 ================= */
section("集成 assembleContext：hard-contracts 12 条边界 / brief+full 语言基因 / 伏笔无锚回退");
process.env.XXZZTAI_DB_PATH = path.join(mkdtempSync(path.join(tmpdir(), "qa-xxzztai-")), "integration.db");
const app = await importBundle("qa-integration.mjs");
const { createNovel, createVolume, createChapter, createCharacter, createForeshadow, createEmergenceEvent, assembleContext, DEFAULT_CONTEXT_CONFIG, updateChapter, getChapter, getWritingStats, deleteNovel } = app;

const novel = createNovel({ title: "QA 融合回归测试" });
const volume = createVolume(novel.id, { title: "第一卷" });
const ch1 = createChapter(novel.id, { volumeId: volume.id, title: "第一章", content: "<p>北门的风很大。</p>" });
const ch2 = createChapter(novel.id, { volumeId: volume.id, title: "第二章", content: "<p>张三捡到钥匙。</p>" });
const ch3 = createChapter(novel.id, { volumeId: volume.id, title: "第三章", content: "<p>他站在城头。</p>" });
createCharacter(novel.id, {
  name: "张三",
  identity: "北门守将",
  currentState: "守城",
  speechProfile: { rhythm: "短句急促", catchphrases: ["哎哟喂"], forbidden: ["不可能"], signatureAction: "摩挲戒指" },
  debts: [
    { id: "d1", target: "李四", kind: "promise", content: "替他守住北门", weight: 3, status: "open" },
    { id: "d2", target: "王五", kind: "debt", content: "欠他五十两", weight: 2, status: "settled" },
  ],
  memories: [{ id: "m1", content: "那一夜张三发誓报仇", kind: "fact", weight: 4 }],
});
createForeshadow(novel.id, { title: "狼头钥匙", description: "刻着狼头的钥匙来历不明", status: "planted", priority: "high", plantedChapterId: ch1.id });
createForeshadow(novel.id, { title: "无锚伏笔", description: "没有埋设章的伏笔", status: "planted", priority: "high", plantedChapterId: null });
for (let i = 1; i <= 13; i += 1) {
  createEmergenceEvent(novel.id, { title: `正典事件${i}`, description: `第 ${i} 条已成立的事实`, chapterId: ch1.id });
}

const baseConfig = { ...DEFAULT_CONTEXT_CONFIG, includeAxioms: false, includeWorld: false, includeWorldSnapshot: false, includeStyleGuide: false, includeArchives: false, includeNovelOutline: false, includeVolumeOutline: false, includeChapterBlueprint: false, includeChapterSummaries: 0, includeForeshadows: false, characterDetail: "brief" };
const briefResult = assembleContext({ novelId: novel.id, chapterId: ch3.id, config: baseConfig });
const hardSection = briefResult.sections.find((s) => s.id === "hard-contracts");
checkTrue("hard-contracts 分节存在（priority 24）", hardSection && hardSection.priority === 24);
const hardLines = hardSection.text.split("\n").filter((line) => line.startsWith("- "));
// 契约总数：13 正典事件 + 1 open 关系债 + 2 high/planted 伏笔（狼头钥匙 + 无锚伏笔）= 16
check("16 条契约 → 12 条正文行 + 1 条提示行", [hardLines.length, hardSection.text.split("\n").filter((l) => l.startsWith("另有")).length], [12, 1]);
const droppedMatch = hardSection.text.match(/另有 (\d+) 条未列入/);
checkTrue("提示行算数：契约总数 - 正文行 = 未列入条数", Boolean(droppedMatch) && Number(droppedMatch[1]) === 16 - hardLines.length, hardSection.text);
checkTrue("settled 关系债（王五）不进硬契约", !hardSection.text.includes("王五"));
checkTrue("brief 档口头禅注入", briefResult.sections.find((s) => s.id === "characters").text.includes("口头禅：哎哟喂"));
checkTrue("brief 档不含语言基因行", !briefResult.sections.find((s) => s.id === "characters").text.includes("语言基因"));

const fullResult = assembleContext({ novelId: novel.id, chapterId: ch3.id, config: { ...baseConfig, characterDetail: "full" } });
const fullCharacters = fullResult.sections.find((s) => s.id === "characters").text;
checkTrue("full 档语言基因行含句式/口头禅/禁说/小动作", ["语言基因（对话要守住）", "句式节奏 短句急促", "口头禅 哎哟喂", "禁说 不可能", "标志性小动作 摩挲戒指"].every((needle) => fullCharacters.includes(needle)));
checkTrue("full 档未结关系债只含 open（李四，不含 settled 王五）", fullCharacters.includes("李四") && !fullCharacters.includes("王五"));

// 正好 12 条契约 → 无提示行
const twelveEventsNovel = createNovel({ title: "QA 十二条边界" });
for (let i = 1; i <= 12; i += 1) createEmergenceEvent(twelveEventsNovel.id, { title: `事件${i}`, description: "事实" });
const twelveResult = assembleContext({ novelId: twelveEventsNovel.id, chapterId: null, config: { ...baseConfig } });
const twelveSection = twelveResult.sections.find((s) => s.id === "hard-contracts");
check("12 条契约 → 恰好 12 行且无提示行", twelveSection.text.split("\n").filter((l) => l.startsWith("- ")).length, 12);
checkTrue("无「另有」提示", !twelveSection.text.includes("另有"));

// 伏笔章距锚点缺失 → 回退旧基线（可及 0.7），有锚 → 按 age 衰减
const recallResult = assembleContext({ novelId: novel.id, chapterId: ch3.id, config: { ...baseConfig, includeForeshadows: false } });
const recallSection = recallResult.sections.find((s) => s.id === "recall");
checkTrue("recall 分节存在", Boolean(recallSection));
const anchorLine = recallSection.text.split("\n").find((l) => l.includes("狼头钥匙"));
const anchorlessLine = recallSection.text.split("\n").find((l) => l.includes("无锚伏笔"));
checkTrue("有埋设章：age=2 衰减可及 ≈0.79（0.10+0.85*e^(-2/10)）", anchorLine && /可及 0\.8 /.test(anchorLine), anchorLine);
checkTrue("埋设章缺失：回退基线可及 0.7（0.68+0）", anchorlessLine && /可及 0\.7 /.test(anchorlessLine), anchorlessLine);
const canonLine = recallSection.text.split("\n").find((l) => l.includes("正典事件"));
checkTrue("正典事件不衰减：可及恒 0.9", canonLine && /可及 0\.9 /.test(canonLine), canonLine);

// 对话路径的写手只拿本轮读过的对象：这里补的「写前提醒」必须真的进提示词（P1-2）。
const chapterRecallText = app.chapterRecall({ novelId: novel.id, chapterId: ch3.id, config: { ...baseConfig, includeChapterSummaries: 2 } });
checkTrue("chapterRecall 产出内容且含 L0 正典事件", typeof chapterRecallText === "string" && chapterRecallText.includes("正典事件"), chapterRecallText.slice(0, 140));
const writerBase = { style: "", customInstruction: "", forbiddenWords: [], materials: [], current: { content: "他站在城头。" }, request: "续写", instruction: "续写", words: 600, mode: "append", changes: [] };
const writerPlain = app.writerMessages(writerBase);
const writerWithRecall = app.writerMessages({ ...writerBase, recall: chapterRecallText });
check("写前提醒作为独立一条消息注入写手", writerWithRecall.length - writerPlain.length, 1);
checkTrue("提醒内容进入写手提示词", writerWithRecall.some((message) => typeof message.content === "string" && message.content.includes("正典事件")));

// 无章节上下文（chapterId=null）→ 全部回退基线且体检/伏笔不误判
const noChapterResult = assembleContext({ novelId: novel.id, chapterId: null, config: { ...baseConfig } });
checkTrue("chapterId=null 也能装配且 hard-contracts 仍在", noChapterResult.sections.some((s) => s.id === "hard-contracts") && noChapterResult.chapterIndex === null);

/* ---------------- 写作统计：只改正文也要重算字数 ---------------- */
section("写作统计账本：只改正文也会重算字数");
const wcNovel = createNovel({ title: "字数兜底回归", wordGoal: 2000 });
const wcChapter = createChapter(wcNovel.id, { title: "第一章" });
// 故意不传 wordCount：调用方漏传时，字数、统计、EPUB 都不能停在旧值
const wcSaved = updateChapter(wcChapter.id, { content: "<p>一二三四五</p>" });
check("updateChapter 自动重算字数", wcSaved.wordCount, 5);
check("字数已落库", getChapter(wcChapter.id).wordCount, 5);
check("作品字数跟着走", getWritingStats(wcNovel.id).novel?.words, 5);
check("写作流水记的是正文字数", getWritingStats().today >= 5, true);
deleteNovel(wcNovel.id);

/* ---------------- 作品状态：按章节完成度推导「已完结」 ---------------- */
section("作品状态推导：resolveNovelStatus");
const { resolveNovelStatus } = novelStatus;
check("全书定稿 → 已完结", resolveNovelStatus("serializing", 3, 3), "completed");
check("全书定稿（草稿存值）→ 已完结", resolveNovelStatus("draft", 3, 3), "completed");
check("有章未定稿 → 保持原值", resolveNovelStatus("serializing", 3, 2), "serializing");
check("空书不推导完结", resolveNovelStatus("serializing", 0, 0), "serializing");
check("已完结后又改回未定稿 → 退回连载中", resolveNovelStatus("completed", 3, 2), "serializing");
check("已完结且仍全定稿 → 保持已完结", resolveNovelStatus("completed", 3, 3), "completed");
check("归档是终态，不被完成度覆盖", resolveNovelStatus("archived", 3, 3), "archived");
check("归档优先于完结推导", resolveNovelStatus("archived", 0, 0), "archived");

/* ---------------- 清理与结论 ---------------- */
try {
  rmSync(outDir, { recursive: true, force: true });
} catch {}
try {
  rmSync(path.dirname(process.env.XXZZTAI_DB_PATH), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
} catch {
  console.log(`（提示：集成测试临时库未能删除：${process.env.XXZZTAI_DB_PATH}）`);
}

console.log(`\n========================================`);
console.log(`QA 回归结果：通过 ${passed} / 失败 ${failed}`);
if (failed > 0) {
  console.log("失败清单：");
  for (const f of failures) console.log(`- ${f.name} (actual: ${JSON.stringify(f.actual)})`);
  process.exit(1);
}
console.log("ALL PASS");
