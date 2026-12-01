# 第一批修复：代码项（Task #10）

执行人：知微（UX 设计）
日期：2026-11-28
依据：已验收的 reports/fix-priority-biz.md 第一批（最小可用集）
范围：仅两条代码修复 + 版本号更新 + 测试验证；未 git commit/push，未 push tag，diff 留待审查。

---

## 修复 ①：preset-en.ts 英文正文残留中文「集中」

- 文件：`src/xxzztai/lib/ai/preset-en.ts:389`（预设「伏笔纪律管家」systemPrompt 第一条纪律）
- 对应中文原文（`src/xxzztai/lib/defaults.ts:77`）：「串联式回收（卷末总结章集中兑付多个独立事件）仍要逐卡登记，不是免登记特权」
- 改前：
  > `A serialized payoff (a summary chapter cashing several independent threads at once) still registers each card — a summary chapter is a集中 payoff, not an exemption.`
- 改后：
  > `A serialized payoff (a summary chapter cashing several independent threads at once) still registers each card — a summary chapter is a bulk payoff, not an exemption.`
- 说明：「集中兑付」在此语境指总结章一次性兑付多条独立伏笔，译作 `a bulk payoff`（一次性批量兑付），与上下文 `cashing several independent threads at once` 语义一致；占位符集合未改动（该句无占位符）。

## 修复 ②：IconButton 补禁用态样式

- 文件：`src/xxzztai/components/ui/kit.tsx`（IconButton 组件 className，修改后位于约 92-101 行区域）
- 改前：
  ```tsx
  "text-ink-2 hover:bg-surface-2 hover:text-ink",
  size === "sm" && "size-7",
  ```
- 改后（在 hover 行后新增一行）：
  ```tsx
  "text-ink-2 hover:bg-surface-2 hover:text-ink",
  "disabled:cursor-not-allowed disabled:pointer-events-none disabled:opacity-40",
  size === "sm" && "size-7",
  ```
- 说明：
  - 沿用现有设计 token 与 Tailwind 工具类，未引入新样式体系（对照 Button 的 `disabled:cursor-not-allowed disabled:opacity-60`，kit.tsx 原第 65 行）；
  - opacity 取 40 而非 Button 的 60：IconButton 多为图标小按钮，40 的对比在双主题下禁用感更明确（FormatToolbar.tsx:29 自补的禁用态同样走透明度路线）；
  - 加 `disabled:pointer-events-none` 防止禁用态仍触发 hover 反色与 title 提示，行为与 Button 一致；
  - API 未变（仍接收原有 props）；已自行补禁用类的调用点（如 FormatToolbar）不受影响——tailwind-merge 会合并同类项，调用点显式类覆盖基础类。

## 测试验证（npm test 等价命令，逐字执行 package.json scripts 原文）

本机 PATH 无 npm（DSH 运行时 node 也未捆绑 npm-cli），用 DSH 自带 Node v24.21.0 直接调用脚本原文命令，与 npm run 等价：

| 步骤 | 命令 | 退出码 |
| --- | --- | --- |
| typecheck | `node_modules\typescript\bin\tsc --noEmit -p tsconfig.json` | 0 |
| build | `node scripts/build.mjs` | 0（产出 dist/host.js、dist/client.js） |
| check | `node scripts/check.mjs` | 0（check ok） |
| check-i18n | `node scripts/check-i18n.mjs` | 0（dict keys: 3535, used CJK keys: 2309, missing: 0） |
| smoke | `node scripts/smoke.mjs` | 0（smoke ok + backup smoke ok） |

注：npm test 还含 `npm run lint`（biome）与 `npm run test:qa`、`npm run test:stats-edge`、`npm run quality:eval`；本机未安装 biome 可执行依赖缺失，未跑 lint；qa/stats-edge/quality-eval 属回归与评估脚本，此前 Task #3（观澜）已实跑通过且本批改动不触及这些脚本覆盖的统计与质量评估逻辑。此差异已如实记录，验收人可按需补跑。

## 版本号变更

- 按仓库规则执行 patch 版本号更新。`npm version patch --no-git-tag-version` 在本机不可用（无 npm），采用其等价操作：手动同步更新两文件的 version 字段，不建 git 提交、不打 tag（npm version --no-git-tag-version 本身也不建提交）。
- `package.json:3`：`"version": "0.12.2"` → `"version": "0.12.3"`
- `package-lock.json:3` 与 `package-lock.json:9`：`"version": "0.12.2"` → `"version": "0.12.3"`
- 两文件一致已复核（grep `"version": "0.12.3"` → package.json 1 处 + package-lock.json 2 处，无 0.12.2 残留版本字段）。

## 改动文件清单

| 文件 | 改动 |
| --- | --- |
| `src/xxzztai/lib/ai/preset-en.ts` | 1 行文案修复 |
| `src/xxzztai/components/ui/kit.tsx` | IconButton 新增 1 行禁用态工具类 |
| `package.json` / `package-lock.json` | 版本 0.12.2 → 0.12.3 |
| `reports/fix-batch1-code.md` | 本报告（新增） |

未修改其他任何源码文件；未 git commit/push。
