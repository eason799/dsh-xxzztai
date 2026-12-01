"use client";

import { BarChart3 } from "lucide-react";
import { Card, Progress } from "@/components/ui/kit";
import { cn, formatWordsExact } from "@/lib/ui/cn";
import { useT } from "@/lib/i18n";

export interface GoalReviewBook {
  id: string;
  title: string;
  words: number;
  wordGoal: number;
  deadline: string;
}

/**
 * 目标达成回顾：所有设了目标的作品放在一张表里看。
 * 状态只看事实：字数够没够、截止过没过；没有预计日期就不硬凑一个。
 */
export function GoalReviewCard({ books, today }: { books: GoalReviewBook[]; today: string }) {
  const tr = useT();
  const withGoal = books.filter((book) => book.wordGoal > 0);
  const done = withGoal.filter((book) => book.words >= book.wordGoal).length;
  const rate = withGoal.length > 0 ? Math.round((done / withGoal.length) * 100) : 0;

  const rows = withGoal
    .map((book) => {
      const percent = Math.min(100, Math.round((book.words / book.wordGoal) * 100));
      const reached = book.words >= book.wordGoal;
      const started = book.words > 0;
      const overdue = !reached && Boolean(book.deadline) && book.deadline < today;
      const status = reached ? "done" : overdue ? "overdue" : started ? "active" : "idle";
      return { ...book, percent, status };
    })
    // 超期的排最前，其次进行中，然后未开始，达成的放最后
    .sort((left, right) => {
      const order: Record<string, number> = { overdue: 0, active: 1, idle: 2, done: 3 };
      return order[left.status] - order[right.status] || right.percent - left.percent;
    });

  const STATUS_LABEL: Record<string, string> = {
    done: tr("已达成"),
    overdue: tr("已超期"),
    active: tr("进行中"),
    idle: tr("未开始"),
  };
  const STATUS_CLASS: Record<string, string> = {
    done: "bg-jade-soft text-jade",
    overdue: "bg-danger/10 text-danger",
    active: "bg-accent-soft text-accent",
    idle: "bg-surface-2 text-ink-3",
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h3 className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
          <BarChart3 className="size-3.5 text-ink-3" aria-hidden />
          {tr("目标达成")}
        </h3>
        <span className="text-[11px] text-ink-3">
          {withGoal.length > 0
            ? tr("已达成 {done} / {total} 本 · 达标率 {percent}%", { done, total: withGoal.length, percent: rate })
            : tr("还没有设目标的作品")}
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="mt-3 rounded-md border border-dashed border-line px-3 py-6 text-center text-[11.5px] text-ink-3">
          {tr("在作品信息里填目标字数，这里就会开始记录达成情况。")}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line/70">
          {rows.map((book) => (
            <li key={book.id} className="py-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink" title={book.title}>
                  {book.title}
                </span>
                <span className={cn("shrink-0 rounded-sm px-1.5 py-0.5 text-[10px]", STATUS_CLASS[book.status])}>
                  {STATUS_LABEL[book.status]}
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <Progress value={book.percent} max={100} tone={book.status === "done" ? "jade" : "accent"} className="flex-1" />
                <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-ink-3">
                  {tr("{current} / {goal} 字", { current: formatWordsExact(book.words), goal: formatWordsExact(book.wordGoal) })}
                </span>
              </div>
              {book.deadline ? (
                <p className="mt-1 text-[10.5px] text-ink-3">
                  {tr("截止 {date}", { date: book.deadline })}
                  {book.status === "done"
                    ? ""
                    : book.status === "overdue"
                      ? tr(" · 已超期")
                      : book.percent > 0
                        ? tr(" · 已完成 {percent}%", { percent: book.percent })
                        : ""}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
