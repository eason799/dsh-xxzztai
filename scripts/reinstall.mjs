#!/usr/bin/env node
/**
 * 本地重装：构建插件 → 拷进正在使用的 DSH profile。
 *
 * 用法：
 *   node scripts/reinstall.mjs            # 默认装进 desktop profile
 *   node scripts/reinstall.mjs xxzztai-dev
 *
 * 注意：宿主侧代码（dist/host.js）在 DSH 启动时加载，装完后必须**完全退出 DSH 再重开**，
 * 只刷新页面不够。desktop profile 里市场安装的插件可能落在 `node_modules/.ignored/dsh-xxzztai`，
 * 而不是普通的 `node_modules/dsh-xxzztai`；这里优先更新实际存在的那一份。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const profile = process.argv[2] || "desktop";
const profileDir = path.join(homedir(), ".dsh", "profiles", profile);
const normalDest = path.join(profileDir, "node_modules", "dsh-xxzztai");
const ignoredDest = path.join(profileDir, "node_modules", ".ignored", "dsh-xxzztai");
const dest = existsSync(ignoredDest) ? ignoredDest : normalDest;

const run = (script) =>
  execFileSync(process.execPath, [path.join(root, "scripts", script)], { cwd: root, stdio: "inherit" });

console.log(`[reinstall] profile = ${profile}`);
if (!existsSync(profileDir)) {
  console.error(`[reinstall] 找不到 profile 目录：${profileDir}`);
  process.exit(1);
}

run("build.mjs");
run("check.mjs");

const files = ["package.json", "README.md", "README.en.md", "LICENSE", "icon.svg", "cordis.patch.yml", "client", "dist", "src"];
/* 先拷到暂存目录再整体换上去。
 * 旧版是「rm 旧目录 → 直接往正式目录拷」，而这台机器上 cpSync 会硬崩
 * （exit 0xC0000409），后果是正在用的那份被拆成半个安装：有 client 没有 dist，
 * 宿主下次启动直接找不到入口。现在：不碰正式目录 → 拷进暂存 → 校验 → 改名换上去。
 * Windows 上改用 robocopy 拷贝，绕开 cpSync 的崩溃。 */
const copyTree = (from, to) => {
  if (process.platform !== "win32") {
    cpSync(from, to, { recursive: true });
    return;
  }
  const result = spawnSync("robocopy", [from, to, "/E", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"], { stdio: "ignore" });
  if (result.error) throw new Error(`robocopy 无法启动：${result.error.message}`);
  // robocopy：0 = 无变化，1 = 已拷贝，2/3 = 目标有额外文件（暂存目录本来就是空的，属正常）；
  // 4–7 表示有文件不匹配或没拷全，不能当成功，否则会换上一份缺文件的安装。
  if (result.status === null || result.status > 3) throw new Error(`robocopy 失败（${result.status}）：${from}`);
};
const stage = path.join(profileDir, "node_modules", `.dsh-xxzztai-staging-${process.pid}`);
const backup = `${dest}.old-${process.pid}`;
rmSync(stage, { recursive: true, force: true });
rmSync(backup, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
try {
  for (const entry of files) {
    const from = path.join(root, entry);
    if (!existsSync(from)) continue;
    const to = path.join(stage, entry);
    if (statSync(from).isDirectory()) copyTree(from, to);
    else copyFileSync(from, to);
  }
  // 完整性校验：入口与关键资源必须存在，且大小与仓库一致
  for (const key of ["package.json", "dist/host.js", "dist/client.js", "client/styles.generated.css"]) {
    const source = path.join(root, key);
    if (!existsSync(source)) continue;
    const copied = path.join(stage, key);
    if (!existsSync(copied)) throw new Error(`暂存目录缺少 ${key}`);
    const sourceSize = statSync(source).size;
    const copiedSize = statSync(copied).size;
    if (sourceSize !== copiedSize) throw new Error(`${key} 大小不一致（${sourceSize} vs ${copiedSize}）`);
  }
  rmSync(backup, { recursive: true, force: true });
  if (existsSync(dest)) renameSync(dest, backup);
  renameSync(stage, dest);
  rmSync(backup, { recursive: true, force: true });
} catch (error) {
  // 暂存目录清掉，正式目录保持原样
  rmSync(stage, { recursive: true, force: true });
  if (!existsSync(dest) && existsSync(backup)) renameSync(backup, dest);
  console.error(`[reinstall] 安装失败，正在使用的版本未改动：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const md5 = (file) => createHash("md5").update(readFileSync(file)).digest("hex");
const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
console.log(`[reinstall] 已安装 dsh-xxzztai ${version} → ${dest}`);
console.log(`[reinstall] client.js ${md5(path.join(root, "dist", "client.js"))}`);
console.log(`[reinstall] host.js   ${md5(path.join(root, "dist", "host.js"))}`);
console.log("[reinstall] 下一步：完全退出 DeepSeek Harness（任务管理器里确认没有残留进程）再重新打开。");
console.log("[reinstall] 重开后到「小说写作台 → 设置 → 关于」核对「构建」时间是否为刚构建的那次。");
