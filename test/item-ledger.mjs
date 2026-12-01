/**
 * 物品账本单元考卷：持有投影 + 重复获得检查。
 *
 * 它证明的是「账本上记了什么，就能算出谁手里有什么，并拿它比对正文」；
 * 它不证明「知道所有物品」——没登记的物品不在账上，这里不会假装知道。
 *
 * 运行：node test/item-ledger.mjs
 */
import { build } from "esbuild";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(root, "src", "xxzztai");
const outDir = path.join(root, ".tmp-test", "item-ledger");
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
  entryPoints: ["src/xxzztai/lib/ai/item-ledger.ts"],
  outdir: outDir,
  outExtension: { ".js": ".mjs" },
});

const items = await import(pathToFileURL(path.join(outDir, "lib/ai/item-ledger.mjs")).href);
const { normalizeItemName, projectHeldItems, heldQuantity, formatHeldItemsContext, checkItemReacquisition } = items;

const orderOf = new Map([["c1", 1], ["c2", 2], ["c3", 3]]);
const entry = (id, itemName, holderName, action, quantity, chapterId = null) => ({
  id, novelId: "n", itemName, holderName, action, quantity, chapterId, quote: "", note: "", createdAt: "", updatedAt: "",
});

/* ---------------- 归一化 ---------------- */

check("空白与标点不制造第二件物品", normalizeItemName("玄铁 剑。"), normalizeItemName("《玄铁剑》"));
check("大小写与全角归一（英文物品名）", normalizeItemName("ＲＩＮＧ"), "ring");

/* ---------------- 持有投影 ---------------- */

const ledger = [
  entry("i1", "玄铁剑", "柳月", "acquired", 1, "c1"),
  entry("i2", "玄铁剑", "柳月", "acquired", 1, "c2"),
  entry("i3", "铜镜", "阿禾", "acquired", 1, "c1"),
  entry("i4", "玄铁剑", "柳月", "lost", 1, "c3"),
];

check("写到第 1 章之前：还没有任何持有", projectHeldItems(ledger, orderOf, 1).length, 0);
const beforeTwo = projectHeldItems(ledger, orderOf, 2);
check("写到第 2 章之前：玄铁剑 ×1", beforeTwo.find((item) => item.itemName === "玄铁剑"), { itemName: "玄铁剑", holderName: "柳月", quantity: 1, lastChapterId: "c1" });
const beforeThree = projectHeldItems(ledger, orderOf, 3);
check("写到第 3 章之前：玄铁剑 ×2（两笔获得都算）", beforeThree.find((i) => i.itemName === "玄铁剑")?.quantity, 2);
const all = projectHeldItems(ledger, orderOf, null);
check("全书最新：第 3 章丢了一把 → ×1", all.find((i) => i.itemName === "玄铁剑")?.quantity, 1);
check("持有按持有人分开算（阿禾的铜镜不混进柳月）", all.length, 2);

const oversold = [...ledger, entry("i5", "玄铁剑", "柳月", "lost", 5, "c3")];
check("丢掉超过持有量 → 投影里直接消失（不做负数）", projectHeldItems(oversold, orderOf, null).find((i) => i.itemName === "玄铁剑"), undefined);

const noted = [entry("i6", "玄铁剑", "柳月", "note", 0, "c1")];
check("备注不算持有", projectHeldItems(noted, orderOf, null).length, 0);

const unanchored = [entry("i7", "罗盘", "柳月", "acquired", 1, null)];
check("补录（未锚定章节）从最早计入，写第 1 章之前就在手里", projectHeldItems(unanchored, orderOf, 1).length, 1);

check("持有量查询：第 3 章之前柳月有 2 把玄铁剑", heldQuantity(ledger, orderOf, "柳月", "玄铁剑", 3), 2);
check("持有量查询：换成别名写法也查得到（归一化）", heldQuantity(ledger, orderOf, "柳月", "玄铁 剑", 3), 2);

/* ---------------- 上下文行 ---------------- */

const contextLine = formatHeldItemsContext(beforeThree, orderOf);
check("上下文行带持有人 / 物品 / 数量 / 最近章", contextLine.split("\n")[0], "- 柳月：玄铁剑 ×2（最近记录：第 2 章）");
check("超出上限写省略行", formatHeldItemsContext(beforeThree, orderOf, 1).split("\n")[1], "其余 1 件已按上下文预算省略");
check("没有持有就不产上下文", formatHeldItemsContext([], orderOf), "");

/* ---------------- 重复获得检查 ---------------- */

const held = [{ itemName: "玄铁剑", holderName: "柳月", quantity: 1, lastChapterId: "c1" }];
const hits = checkItemReacquisition("柳月走进来，第一次捡到玄铁剑。", held);
check("已持有 + 「第一次捡到」→ 报一条", hits.length, 1);
check("冲突标题点名物品", hits[0].topic, "物品可能重复获得：玄铁剑");
check("证据是原句", hits[0].quote, "柳月走进来，第一次捡到玄铁剑。");

check("只是握着 / 使用 → 不报", checkItemReacquisition("柳月握着玄铁剑。", held).length, 0);
check("同一句只报一次（两个触发词不重复计）", checkItemReacquisition("她第一次拿到玄铁剑，又捡到玄铁剑。", held).length, 1);
check("句子里写的是别人拿到 → 不报（可能是别人的东西）", checkItemReacquisition("阿禾第一次捡到玄铁剑。", [
  ...held,
  { itemName: "铜镜", holderName: "阿禾", quantity: 1, lastChapterId: "c1" },
]).length, 0);
check("物品名只有一个字 → 不去索引（误报率太高）", checkItemReacquisition("他捡到剑。", [{ itemName: "剑", holderName: "柳月", quantity: 1, lastChapterId: "c1" }]).length, 0);
check("空正文不报", checkItemReacquisition("", held).length, 0);
check("没有持有记录就不报（没账本等于不知道）", checkItemReacquisition("他第一次捡到玄铁剑。", []).length, 0);
check("上限生效", checkItemReacquisition("第一次拿到玄铁剑。又捡到玄铁剑。再次得到玄铁剑。", held, { limit: 1 }).length, 1);

console.log("\n========================================");
console.log(`考卷结果：通过 ${passed} / 失败 ${failed}`);
if (failed > 0) {
  console.error(failures.map((name) => `- ${name}`).join("\n"));
  process.exit(1);
}
console.log("HARD PASS");
