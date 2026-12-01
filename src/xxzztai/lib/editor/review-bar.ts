/**
 * 审阅底条的四态判定。抽成纯函数的原因很具体：
 *
 * 上一轮出过一个错 —— 为了不让 `kept=0` 时主操作位空着，把「全部还原」升成 `primary`
 * 又给它 `aria-disabled`，得到一个"满身强调色但点不动"的按钮。单看两条规则都合规
 * （"主槽要有东西"、"没决定时不能还原"），叠起来是"这个按钮很关键，但它坏了"。
 *
 * 所以判据写成**不变量**而不是表格：同一个按钮永远是"强调"与"可用"二选一的互补关系，
 * 不能既是 primary 又 aria-disabled。这个文件就是那条不变量的可执行版本。
 */

export type Slot = "primary" | "enabled" | "disabled" | "hidden";

export interface ReviewBar {
  /** 点过「保留」的段 */
  kept: number;
  /** 做过决定的段（保留 + 还原） */
  decided: number;
  /** 没看过的段 */
  undecided: number;
  /** 「确认审阅结果」是否渲染（kept=0 时不渲染：没有东西可确认，空着才对） */
  confirm: boolean;
  /** 「全部保留」：kept=total 时动作已完成 → 变灰保留原位，不消失 */
  keepAll: Slot;
  /** 「全部还原」：只有成为唯一前进动作时才升 primary 并搬到右槽 */
  revertAll: Slot;
  /** 陈述行档位：四态常驻，不出现空行 */
  statement: "idle" | "partial" | "reverted" | "complete" | "batch";
}

export function reviewBar(units: number, kept: number, decided: number, batch = false): ReviewBar {
  const undecided = Math.max(0, units - decided);
  if (batch) {
    // 整批候选不能逐段审：主按钮含义仍是"确认审阅结果"，只是结果=整批，靠确认框说清
    return { kept, decided, undecided, confirm: true, keepAll: "hidden", revertAll: "enabled", statement: "batch" };
  }
  if (decided === 0) {
    // S0 未开始：右槽留空（空白就是"没事可确认"），全部还原点不动但不消失
    return { kept: 0, decided: 0, undecided: units, confirm: false, keepAll: "enabled", revertAll: "disabled", statement: "idle" };
  }
  if (kept === 0) {
    // S3 全否：此时「全部还原」是唯一前进动作 → 升 primary 搬到右槽
    return { kept: 0, decided, undecided, confirm: false, keepAll: "enabled", revertAll: "primary", statement: "reverted" };
  }
  const complete = kept === units;
  return {
    kept,
    decided,
    undecided,
    confirm: true,
    keepAll: complete ? "disabled" : "enabled",
    revertAll: "enabled",
    statement: complete ? "complete" : "partial",
  };
}
