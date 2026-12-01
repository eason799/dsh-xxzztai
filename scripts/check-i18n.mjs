import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const dictDir = path.join(root, "src/xxzztai/lib/i18n/en");
const keys = new Map(); // key -> file
const duplicates = [];
/**
 * 跨文件重复：同一个中文键出现在两个领域词典里。
 *
 * 以前只查「同一文件内」重复，跨文件的那一类完全看不见——187 组一直藏着。
 * 合并后值相同，运行时不会出错，但违反 §5.4「不要跨域重复」：
 * 改一处忘了另一处，就会出现同键两个译法（那条 DRIFT 检查只在真不同值时报警）。
 * 归属：通用词放 common，领域词放对应的领域文件，只留一处。
 */
const crossDuplicates = [];
for (const f of fs.readdirSync(dictDir)) {
  if (!f.endsWith(".ts")) continue;
  const src = fs.readFileSync(path.join(dictDir, f), "utf8");
  const re = /^\s*"((?:[^"\\]|\\.)*)"\s*:/gm;
  const local = new Set();
  let m;
  while ((m = re.exec(src))) {
    const key = JSON.parse('"' + m[1] + '"');
    if (local.has(key)) duplicates.push(`${f}: ${key}`);
    local.add(key);
    if (!keys.has(key)) keys.set(key, f);
    else if (keys.get(key) !== f) crossDuplicates.push(`${JSON.stringify(key)}: ${keys.get(key)} + ${f}`);
  }
}

const roots = ["src/xxzztai/components", "src/xxzztai/app", "client", "src/xxzztai/lib"];
const files = [];
function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name)) files.push(p);
  }
}
for (const r of roots) walk(path.join(root, r));

const used = new Map(); // key -> [file:line]
const callRe = /\b(?:tr|t)\(\s*"((?:[^"\\]|\\.)*)"/g;
for (const file of files) {
  if (file.includes(path.sep + "i18n" + path.sep)) continue;
  const lines = fs.readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    let m;
    callRe.lastIndex = 0;
    while ((m = callRe.exec(line))) {
      let key;
      try { key = JSON.parse('"' + m[1] + '"'); } catch { continue; }
      if (!key || !/[\u3400-\u9fff]/.test(key)) continue;
      if (!used.has(key)) used.set(key, []);
      used.get(key).push(`${path.relative(root, file)}:${i + 1}`);
    }
  });
}

const missing = [...used].filter(([k]) => !keys.has(k));
console.log(`dict keys: ${keys.size}, used CJK keys: ${used.size}, missing: ${missing.length}`);
for (const [k, locs] of missing) console.log(`MISSING ${JSON.stringify(k)}  <- ${locs.slice(0, 3).join(", ")}`);

/* ------------------------------------------------------------------ *
 * 服务端抛出的中文串也会直接显示给用户（API 错误信封、Agent 执行记录），
 * 但它们不经过 tr()，上面的字面量扫描看不到，这里单独扫一遍。
 * ------------------------------------------------------------------ */
const serverFiles = [];
function walkServer(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkServer(p);
    else if (/\.ts$/.test(e.name)) serverFiles.push(p);
  }
}
for (const dir of ["src/xxzztai/app/api", "src/xxzztai/lib/ai"]) walkServer(path.join(root, dir));

const throwRe = /(?:new\s+ApiError|new\s+ProviderError|\bbad\(|\bnotFound\(|throw\s+new\s+Error)\(\s*"((?:[^"\\]|\\.)*)"/g;
const serverMissing = new Map();
for (const file of serverFiles) {
  const text = fs.readFileSync(file, "utf8");
  let m;
  while ((m = throwRe.exec(text))) {
    let value;
    try { value = JSON.parse('"' + m[1] + '"'); } catch { continue; }
    if (!/[\u3400-\u9fff]/.test(value) || keys.has(value)) continue;
    const line = text.slice(0, m.index).split("\n").length;
    const loc = `${path.relative(root, file).replaceAll("\\", "/")}:${line}`;
    if (!serverMissing.has(value)) serverMissing.set(value, []);
    serverMissing.get(value).push(loc);
  }
}
if (serverMissing.size) {
  console.error(`server messages without an English entry: ${serverMissing.size}`);
  for (const [value, locs] of serverMissing) console.error(`MISSING ${JSON.stringify(value)}  <- ${locs.slice(0, 2).join(", ")}`);
}

/* ------------------------------------------------------------------ *
 * 拼接型错误（服务端先把标题拼好再发回来）走的是运行时规则，
 * 用真实的 translate() 跑一遍，确认英文界面下不会漏出中文。
 * ------------------------------------------------------------------ */
const composed = [
  ["作品状态取值不合法", "book status is not a valid value"],
  ["字段 title 必须是字符串", "Field title must be a string"],
  ["缺少查询参数 作品", "Missing query parameter: book"],
  ["「张三」在生成后已有修改，请核对后重新生成", "“张三” has changed since it was generated; review it and generate again"],
  ["「张三」已经不存在，无需再删除", "“张三” no longer exists; there is nothing to delete"],
  ["「张三」已存在，请修改已有资料", "“张三” already exists; edit the existing entry"],
  ["标题不能为空", "Title is required"],
  ["余额查询失败（HTTP 500），请稍后刷新", "Balance lookup failed (HTTP 500), try again later"],
  // 设置校验错误带字段路径前缀，走「路径 + 必须是 X」的复合规则。
  ["defaultContext.includeNovelOutline 必须是布尔值", "defaultContext.includeNovelOutline must be a boolean"],
  ["models.chat 必须是对象", "models.chat must be an object"],
  ["models.chat.providerId 必须是字符串或 null", "models.chat.providerId must be a string or null"],
  // provider 超时：AbortSignal.timeout 抛的英文 TimeoutError 必须换成中文。
  ["模型服务响应超时（3 分钟）：网络或代理较慢，请稍后重试，或在设置中降低单次输出上限、换用更快的模型。",
    "The model service timed out after 3 minutes. The network or proxy is slow — try again later, or lower the per-response output limit and switch to a faster model in Settings."],
  // 首页常见问题（曾整块漏中文）。
  ["常见问题", "FAQ"],
  ["你可能想问的几件事", "A few things you may be wondering"],
  ["当前章节", "Current chapter"],
];
const translateProblems = [];
let dictionary = {};
try {
  const { build } = await import("esbuild");
  const bundle = await build({
    entryPoints: [path.join(root, "src/xxzztai/lib/i18n/core.ts")],
    bundle: true, format: "esm", platform: "node", write: false, logLevel: "silent",
  });
  const source = bundle.outputFiles[0].text;
  const mod = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
  dictionary = mod.en ?? {};
  for (const [key, expected] of composed) {
    const out = mod.translateFor("en", key);
    if (out !== expected) translateProblems.push(`${JSON.stringify(key)} -> ${JSON.stringify(out)} (expected ${JSON.stringify(expected)})`);
  }
} catch (error) {
  translateProblems.push(`无法运行 i18n 运行时：${error instanceof Error ? error.message : String(error)}`);
}
if (translateProblems.length) {
  console.error(`composed messages that still leak Chinese: ${translateProblems.length}`);
  for (const problem of translateProblems) console.error(`LEAK ${problem}`);
}

/* ------------------------------------------------------------------ *
 * 客户端中文文案闸门
 *
 * 上面的扫描只看 tr("字面量") 这种写法。FAQ 那次漏译是另一种形态：
 * 文案放在数组里，渲染时 tr(faq.q) —— 参数不是字面量，扫不到，
 * 英文首页就整块露出中文。
 *
 * 所以这里改成反向扫描：客户端代码里的每一条中文字面量，
 * 要么已在词典里（说明会被翻译），要么在白名单里并写明原因，
 * 否则报错。
 * ------------------------------------------------------------------ */
const { I18N_ALLOWLIST } = await import("./i18n-allowlist.mjs");
const allowKey = (file, text) => `${file.replaceAll("\\", "/")}\u0000${text}`;
const allowSet = new Set();
for (const group of I18N_ALLOWLIST) {
  for (const text of group.texts ?? []) allowSet.add(allowKey(group.file, text));
}

/** 去掉块注释，但保留换行以维持行号 */
function stripBlockComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "));
}

/**
 * 单遍扫描一行代码，分出三类东西：
 * - literals：字符串字面量的内容（用于「有没有英文词条」检查）
 * - jsxText：剥掉字符串 / 注释 / 正则之后剩下的文本（JSX 文本节点）
 * 一次扫描搞定，避免先剥字符串再剥注释导致的顺序错乱
 * （例如 "https://..." 里的 // 会被当成行注释）。
 */
function scanLine(line) {
  const literals = [];
  let jsxText = "";
  let index = 0;
  while (index < line.length) {
    const char = line[index];
    if (char === "/" && line[index + 1] === "/") break; // 行注释
    if (char === "/") {
      const before = jsxText.replace(/\s+$/, "");
      const previous = before.slice(-1);
      const word = (before.match(/([A-Za-z_$][\w$]*)$/) ?? [""])[1];
      // } 后面几乎总是除法；return /.../ 这类关键字后面才是正则。
      const startsRegex = previous === "" || "(,=:[!&|?;>".includes(previous) ||
        ["return", "typeof", "case", "in", "of", "do", "else", "yield", "await", "void", "delete"].includes(word);
      let end = index + 1;
      let closed = false;
      let quoted = false;
      while (end < line.length) {
        if (line[end] === "\\") { end += 2; continue; }
        if (line[end] === '"' || line[end] === "'") { quoted = true; break; }
        if (line[end] === "/") { closed = true; break; }
        end += 1;
      }
      if (closed && !quoted) {
        jsxText += " ";
        index = end + 1;
        while (index < line.length && /[a-z]/.test(line[index])) index += 1;
        continue;
      }
      jsxText += char;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      let end = index + 1;
      let value = "";
      while (end < line.length) {
        if (line[end] === "\\") { value += line[end] + (line[end + 1] ?? ""); end += 2; continue; }
        if (line[end] === char) break;
        value += line[end];
        end += 1;
      }
      if (char !== "`") literals.push(value);
      jsxText += " ";
      index = end + 1;
      continue;
    }
    jsxText += char;
    index += 1;
  }
  return { literals, jsxText };
}

const clientRoots = ["src/xxzztai/components", "client"];
const clientFiles = [];
function walkClient(dir) {
  if (!fs.existsSync(path.join(root, dir))) return;
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkClient(p);
    else if (/\.(ts|tsx)$/.test(entry.name)) clientFiles.push(p);
  }
}
for (const dir of clientRoots) walkClient(dir);

const clientMissing = new Map();
const jsxMissing = new Map();
for (const relative of clientFiles) {
  const file = path.join(root, relative);
  const lines = stripBlockComments(fs.readFileSync(file, "utf8")).split("\n");
  lines.forEach((line, index) => {
    const { literals, jsxText } = scanLine(line);
    const location = `${relative.replaceAll("\\", "/")}:${index + 1}`;

    // (a) JSX 文本节点里的中文：剥掉字符串与注释后仍然存在 → 直接显示给人看。
    const text = jsxText.trim();
    if (/[\u3400-\u9fff]/.test(text) && !allowSet.has(allowKey(relative, text))) {
      if (!jsxMissing.has(text)) jsxMissing.set(text, []);
      jsxMissing.get(text).push(location);
    }

    // (b) 字符串字面量里的中文：要么在词典里（会被翻译），要么在白名单里。
    for (const raw of literals) {
      let value;
      try { value = JSON.parse('"' + raw.replace(/\\'/g, "'").replace(/"/g, '\\"') + '"'); } catch { continue; }
      if (!/[\u3400-\u9fff]/.test(value)) continue;
      if (keys.has(value)) continue;
      if (allowSet.has(allowKey(relative, value))) continue;
      if (!clientMissing.has(value)) clientMissing.set(value, []);
      clientMissing.get(value).push(location);
    }
  });
}
if (clientMissing.size) {
  console.error(`client UI strings without an English entry: ${clientMissing.size}`);
  for (const [value, locs] of clientMissing) {
    console.error(`MISSING ${JSON.stringify(value)}  <- ${locs.slice(0, 3).join(", ")}`);
  }
}
if (jsxMissing.size) {
  console.error(`hardcoded Chinese in JSX text: ${jsxMissing.size}`);
  for (const [value, locs] of jsxMissing) {
    console.error(`JSX ${JSON.stringify(value).slice(0, 120)}  <- ${locs.slice(0, 3).join(", ")}`);
  }
}

/* ------------------------------------------------------------------ *
 * 英文词条的值里不该有中文。
 * 例外：英文句子里引用中文原文（“碎成细小的光”）——那是作者内容，按 §5.4 保持原文。
 * ------------------------------------------------------------------ */
const CJK_RE = /[\u3400-\u9fff]/;
/** 先去掉成对中文引号里的引用内容：英文句子里引用中文原文属于作者内容 */
const stripQuoted = (value) => value.replace(/[“「][^”」]*[”」]/g, "");
const valueCjk = [];
for (const [key, value] of Object.entries(dictionary)) {
  if (typeof value !== "string") continue;
  if (CJK_RE.test(stripQuoted(value))) valueCjk.push(`${JSON.stringify(key)} => ${JSON.stringify(value)}`);
}
if (valueCjk.length) {
  console.error(`English entries still containing Chinese: ${valueCjk.length}`);
  for (const item of valueCjk) console.error("CJK " + item);
}

/* 逐份再扫一遍：合并后的 dictionary 只能证明「界面此刻会不会露中文」，
 * 而一个坏值只要被同名的后续模块覆盖就查不出来——common.ts 里那条
 * 「保存失败」的英文值混着中文，一直躲在 editor.ts 的同名键后面。
 * 两份都扫，才算把「隐藏的坏值」也挡住。 */
const perFileCjk = [];
/** key -> [{ file, text }]：用来查「同一个中文键在不同文件里译法不同」 */
const perFileValues = new Map();
try {
  const { build: esbuildBuild } = await import("esbuild");
  const dictFiles = fs.readdirSync(dictDir).filter((f) => f.endsWith(".ts"));
  const built = await esbuildBuild({
    entryPoints: dictFiles.map((f) => path.join(dictDir, f)),
    bundle: true, format: "esm", platform: "node", write: false, outdir: "out", logLevel: "silent",
  });
  for (const output of built.outputFiles) {
    const name = path.basename(output.path);
    const source = output.text;
    const mod = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
    const group = Object.values(mod).find((v) => v && typeof v === "object" && !Array.isArray(v)) ?? {};
    for (const [key, value] of Object.entries(group)) {
      const texts = typeof value === "string" ? [value] : Object.values(value ?? {});
      for (const entryText of texts) {
        if (typeof entryText !== "string") continue;
        if (CJK_RE.test(stripQuoted(entryText))) perFileCjk.push(`${name}: ${JSON.stringify(key)} => ${JSON.stringify(entryText)}`);
      }
      if (!perFileValues.has(key)) perFileValues.set(key, []);
      perFileValues.get(key).push({ file: name, text: JSON.stringify(value) });
    }
  }
} catch (error) {
  perFileCjk.push(`无法逐份扫描英文词典：${error instanceof Error ? error.message : String(error)}`);
}
if (perFileCjk.length) {
  console.error(`English entries in a single dictionary file still containing Chinese: ${perFileCjk.length}`);
  for (const item of perFileCjk) console.error("CJK-FILE " + item);
}

/* 同一个中文键必须只有一个英文说法。键是中文源串：作者在中文界面看到的是
 * 同一句话，英文界面就该是同一个词——否则同一个动作在书架叫 Back to shelf、
 * 在成品叫 Back to library，读起来像两个功能。
 * 真·同词异义（Off vs Close、Type vs Genre）列在 i18n-allowlist.mjs 里并写明原因。 */
const { I18N_SEMANTIC_KEY_COLLISIONS } = await import("./i18n-allowlist.mjs");
const collisions = [];
for (const [key, defs] of perFileValues) {
  if (defs.length < 2) continue;
  if (new Set(defs.map((entry) => entry.text)).size === 1) continue;
  if (Object.hasOwn(I18N_SEMANTIC_KEY_COLLISIONS, key)) continue;
  collisions.push(`${JSON.stringify(key)}: ${defs.map((entry) => `${entry.file}=${entry.text}`).join(" | ")}`);
}
if (collisions.length) {
  console.error(`Same Chinese key translated differently across dictionary files: ${collisions.length}`);
  for (const item of collisions) console.error("DRIFT " + item);
}

/* ------------------------------------------------------------------ *
 * 运行时键登记表：labelKey 这类「键存在数据里、渲染时才取出来翻译」的路径
 *
 * tr("字面量") 扫描和客户端中文扫描都看不到它们。漏一个词条，英文界面的
 * 分节标题就会回退成中文原文（这条路径真的漏过一次）。
 * 登记表由 lib/i18n/runtime-keys.ts 维护，服务端传 labelKey 时由 `RuntimeKey`
 * 类型把关；这里核对登记表与 en 词典是否一致，并拒绝用模板拼出来的键。
 * ------------------------------------------------------------------ */
const runtimeKeyFile = path.join(root, "src/xxzztai/lib/i18n/runtime-keys.ts");
const runtimeProblems = [];
if (!fs.existsSync(runtimeKeyFile)) {
  runtimeProblems.push("缺少 src/xxzztai/lib/i18n/runtime-keys.ts");
} else {
  const src = fs.readFileSync(runtimeKeyFile, "utf8");
  const start = src.indexOf("RUNTIME_KEYS = [");
  const end = start >= 0 ? src.indexOf("] as const;", start) : -1;
  if (start < 0 || end < 0) {
    runtimeProblems.push(`${path.relative(root, runtimeKeyFile)}: 找不到 RUNTIME_KEYS 数组`);
  } else {
    const block = src.slice(start, end);
    if (block.includes("${")) runtimeProblems.push("RUNTIME_KEYS: 不能用模板字符串拼键，占位符请写成 {name}");
    const re = /"((?:[^"\\]|\\.)*)"/g;
    const registered = [];
    let m;
    while ((m = re.exec(block))) {
      let value;
      try { value = JSON.parse('"' + m[1] + '"'); } catch { continue; }
      if (!value) continue;
      registered.push(value);
      if (!keys.has(value)) runtimeProblems.push(`MISSING ${JSON.stringify(value)}  <- runtime-keys.ts（运行时键必须有 en 词条）`);
    }
    if (registered.length === 0) runtimeProblems.push("RUNTIME_KEYS: 登记表是空的，labelKey 会全部回退中文");
  }
}
if (runtimeProblems.length) {
  console.error(`runtime keys not covered: ${runtimeProblems.length}`);
  for (const item of runtimeProblems) console.error("RUNTIME " + item);
}
/* ------------------------------------------------------------------ *
 * 数据驱动的 label：常量表里放中文，渲染时却忘了 tr()
 *
 * `const OPTIONS = [{ value, label: SOME_LABEL.x }]` 这种写法，字符串扫描
 * 看到的只是 `SOME_LABEL.x`，JSX 扫描也看不到——于是漏掉 tr() 就没人管。
 * 这条规则盯的是「渲染点」：`options={X}` / `label={x.label}` 这类把数据
 * 直接塞进控件的写法，只要同一行没有 tr(，就报出来。
 * 真需要原样渲染的（数字标签、作者内容）列在 ALLOWLIST 里。
 * ------------------------------------------------------------------ */
const RAW_LABEL_ALLOWLIST = new Set([
  // 权重下拉：label 就是数字本身，不需要翻译。
  "src/xxzztai/components/cards/CharacterEditor.tsx:286",
  "src/xxzztai/components/cards/CharacterEditor.tsx:369",
]);
const rawLabelProblems = [];
/**
 * 只盯「数据原样进控件」的两种写法：
 * - `options={IDENT}`：Select / Segmented 按 item.label 渲染
 * - `label={x.label}`：裸字段（没有 tr() 包着）
 *
 * 判据是「这个标识符里的 label 有没有被翻译过」——但静态扫描看不到定义处，
 * 所以只报那些从常量表直接拿标签的已知形状（*_OPTIONS），
 * 其它（chapterOptions / themeOptions / 运行时拼出来的 options）不报。
 * 这正是漏掉 tr() 的那一类：`options={AXIOM_KIND_OPTIONS}`。
 */
const CONST_OPTIONS_RE = /\boptions=\{([A-Z][A-Z0-9_]*_OPTIONS)\}/;
const LABEL_PROP_RE = /(?<![\w-])label=\{([a-z][\w$]*\.[\w$]*(?:\.label|Label))\}/;
for (const relative of clientFiles) {
  const file = path.join(root, relative);
  const lines = stripBlockComments(fs.readFileSync(file, "utf8")).split("\n");
  lines.forEach((line, index) => {
    const location = `${relative.replaceAll("\\", "/")}:${index + 1}`;
    if (RAW_LABEL_ALLOWLIST.has(location)) return;
    if (!CONST_OPTIONS_RE.test(line) && !LABEL_PROP_RE.test(line)) return;
    // 同一行已经在翻译就没问题（tr(...) / t(...)）。
    if (/\btr\(|\bt\(/.test(line)) return;
    rawLabelProblems.push(location);
  });
}
if (rawLabelProblems.length) {
  console.error(`labels rendered without tr(): ${rawLabelProblems.length}`);
  for (const item of rawLabelProblems) console.error("RAW-LABEL " + item);
}
if (crossDuplicates.length) {
  console.error(`same key defined in more than one dictionary file: ${crossDuplicates.length}`);
  for (const item of crossDuplicates) console.error("CROSS-DUP " + item);
}
if (duplicates.length) {
  console.error(`duplicate dictionary keys: ${duplicates.length}`);
  for (const d of duplicates) console.error("DUPLICATE " + d);
}
if (missing.length || duplicates.length || crossDuplicates.length || serverMissing.size || translateProblems.length || clientMissing.size || jsxMissing.size || valueCjk.length || perFileCjk.length || collisions.length || runtimeProblems.length || rawLabelProblems.length) process.exit(1);


