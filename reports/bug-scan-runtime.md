# 实跑验证命令排查报告（runtime / build）

- Task: #5 实跑验证命令排查运行时与构建报错（typecheck/i18n/smoke）
- 执行人: 青岚（执行）
- 时间: 2026-11-28
- 工作目录: `C:\Users\Admin\Desktop\dsh\dsh-xxzztai-main0.6`
- 环境: Node v24.21.0（DSH 自带运行时 `C:\Users\Admin\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`），满足 package.json engines 要求 `node >= 22.19.0`
- 源码改动: 无（只跑验证与构建命令取证）

## 结论

**命令全部通过，退出码均为 0，未发现运行时或构建报错。**

| 命令 | 对应 package.json 脚本 | 退出码 | 结果 |
| --- | --- | --- | --- |
| `tsc --noEmit -p tsconfig.json` | `npm run typecheck` | 0 | 通过，无任何输出（0 个类型错误） |
| `node scripts/check-i18n.mjs` | `npm run check:i18n` / check 的一环 | 0 | `dict keys: 3535, used CJK keys: 2309, missing: 0` |
| `node scripts/check.mjs` | `npm run check` 的一环 | 0 | `[dsh-xxzztai] check ok`（manifest / README 命令 / 产物 / i18n 检查通过） |
| `node scripts/smoke.mjs` | `npm run smoke` | 0 | `[dsh-xxzztai] smoke ok` + `[dsh-xxzztai] backup smoke ok`，覆盖 2 部小说、卷/档案/设置重启/模型同步/会话重试/本地编辑/蓝图分页/候选修订/过期复核/来源证据/部分应用与撤销/涌现提案/事件锚点/EPUB 导出/写作统计/年度回顾/目标提醒/备份导入导出与原子回滚等 |
| `node scripts/build.mjs` | `npm run build`（补充取证） | 0 | `routes 87`，产出 `dist/host.js`（3.2mb）、`dist/client.js`（2.0mb） |

## 执行方式说明（与 npm run 的等价性）

本机 PATH 上没有 node/npm，DSH 运行时目录只附带 node.exe 与 pnpm（无 npm）。因此没有直接执行 `npm run <script>`，而是用同一 Node 运行时直接调用各脚本真实命令，命令本身逐字取自 `package.json` 的 `scripts` 字段：

- `typecheck` 脚本原文即 `tsc --noEmit -p tsconfig.json`，实际调用 `node node_modules\typescript\bin\tsc --noEmit -p tsconfig.json`
- 其余脚本原文即 `node scripts/check-i18n.mjs` / `node scripts/check.mjs` / `node scripts/smoke.mjs` / `node scripts/build.mjs`，逐字执行

`npm run check` 是 `typecheck && check.mjs && check-i18n.mjs` 三步串联，三步已分别独立实跑且全部退出码 0，串联结果等价于通过。未执行 `npm test` 全链（其中包含 lint、build、qa 回归等超出本卡范围的命令）。

## 环境备注（非源码 bug，仅供后续成员参考）

1. **系统 PATH 无 node/npm（严重程度: 低，环境问题）**
   - 触发命令: `node --version`（pwsh）
   - 现象: `CommandNotFoundException`；常见安装位置（Program Files、LOCALAPPDATA、APPDATA\npm）均未找到 node.exe / npm.cmd；DSH 运行时目录 `dependencies\node` 内只有 node.exe，无 npm。
   - 判断依据: 多个路径探测均不存在（本报告上方环境节）。这是本机环境状况，不是仓库源码问题。
   - 建议排查方向: 若后续需要完整 `npm test` / `npm run lint` / `npm run test:qa`，需要先在本机安装含 npm 的 Node 22.19+，或用 pnpm 直接调用等价命令。

## 报告自检

- [x] 每条命令记录真实退出码（全部 0）
- [x] 报告开头写明「命令全部通过」并附退出码
- [x] 只跑验证与构建命令，未修改任何源码文件
- [x] build 生成的 `dist/`、`src/generated/routes.js`、`client/styles.generated.css` 为脚本自动产物，未手工编辑
