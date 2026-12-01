"use client";

/**
 * 花费分布：把累计 token 按「生产流程的哪一步」摊开。
 * 只读、只展示前四名 + 其余合计；百分比以文本调用总量为分母（配图无 token，不计入）。
 */
import * as React from "react";
import { AI_STAGE_LABEL, type AiStageSpend } from "@/lib/types";
import { estimateAiCost, formatCny, type TokenPrice } from "@/lib/ai/cost";
import { useT } from "@/lib/i18n";
import { formatTokens } from "./utils";

const TOP = 4;

export function StageSpendList({ rows, totalTokens, price }: { rows: AiStageSpend[]; totalTokens: number; price?: TokenPrice }) {
  const tr = useT();
  if (!rows.length) return null;
  const sorted = [...rows]
    .filter((row) => row.calls > 0)
    .sort((left, right) => right.totalTokens - left.totalTokens || right.calls - left.calls);
  if (!sorted.length) return null;
  const top = sorted.slice(0, TOP);
  const rest = sorted.slice(TOP);
  const restTokens = rest.reduce((acc, row) => acc + row.totalTokens, 0);
  const restCalls = rest.reduce((acc, row) => acc + row.calls, 0);
  const percent = (tokens: number) => (totalTokens > 0 ? Math.round((tokens / totalTokens) * 100) : 0);
  const costOf = (row: AiStageSpend) => {
    if (!price) return "";
    const cost = estimateAiCost(row.promptTokens, row.completionTokens, price);
    return cost == null ? "" : ` · ${formatCny(cost)}`;
  };

  return (
    <div className="pt-1">
      <p className="text-[11px] font-medium text-ink-2">{tr("花费分布（按阶段）")}</p>
      <ul className="mt-0.5 space-y-0.5">
        {top.map((row) => (
          <li key={row.stage} className="flex items-baseline justify-between gap-3 text-[11.5px] text-ink-3">
            <span className="truncate">{tr(AI_STAGE_LABEL[row.stage])}</span>
            <span className="shrink-0 tabular-nums text-ink-2">
              {percent(row.totalTokens)}% · {formatTokens(row.totalTokens)} · {tr("{count} 次", { count: row.calls })}
              {costOf(row)}
            </span>
          </li>
        ))}
        {rest.length ? (
          <li className="flex items-baseline justify-between gap-3 text-[11.5px] text-ink-3">
            <span className="truncate">{tr("其余 {count} 个阶段", { count: rest.length })}</span>
            <span className="shrink-0 tabular-nums text-ink-2">
              {percent(restTokens)}% · {formatTokens(restTokens)} · {tr("{count} 次", { count: restCalls })}
            </span>
          </li>
        ) : null}
      </ul>
      <p className="mt-1 text-[10.5px] leading-relaxed text-ink-3">
        {tr("阶段按调用类型自动归类；配图按张计费，不在这张图里。")}
      </p>
    </div>
  );
}
