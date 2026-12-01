"use client";

/**
 * 语言基因卡回填向导（P1-2）
 *
 * 只做「候选 → 作者确认」：从正文对白里算出的口头禅、动作短语与句长画像，
 * 勾选后写入角色草稿；禁说词仍由作者自己判断，向导不编。
 */
import * as React from "react";
import { Button, Dialog, Input, useToast } from "@/components/ui/kit";
import { useApi } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import type { Character, SpeechProfile } from "@/lib/types";
import type { SpeechSuggestion } from "@/lib/ai/speech-backfill";

export interface SpeechBackfillDialogProps {
  open: boolean;
  character: Character | null;
  onClose: () => void;
  onApply: (profile: Partial<SpeechProfile>) => void;
}

export function SpeechBackfillDialog({ open, character, onClose, onApply }: SpeechBackfillDialogProps) {
  const tr = useT();
  const { toast } = useToast();
  const api = useApi<SpeechSuggestion>(
    open && character ? `/api/characters/${encodeURIComponent(character.id)}/speech-suggestion` : null,
  );
  const data = api.data;

  const [rhythm, setRhythm] = React.useState("");
  const [catchphrases, setCatchphrases] = React.useState<string[]>([]);
  const [action, setAction] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open || !data) return;
    setRhythm(data.rhythm);
    setCatchphrases(data.catchphrases.slice(0, 3).map((item) => item.text));
    setAction(data.actions[0]?.text ?? null);
  }, [open, data]);

  const toggle = (text: string) => {
    setCatchphrases((prev) =>
      prev.includes(text) ? prev.filter((item) => item !== text) : prev.length >= 3 ? prev : [...prev, text],
    );
  };

  const apply = () => {
    const profile: Partial<SpeechProfile> = {
      rhythm: rhythm.trim() || undefined,
      catchphrases,
      signatureAction: action ?? undefined,
    };
    onApply(profile);
    toast({ title: tr("已填入语言基因"), description: tr("保存角色后生效；禁说词仍由你决定。"), tone: "success" });
    onClose();
  };

  const stats = data?.stats;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={tr("从正文回填语言基因")}
      description={tr("只统计这个角色在正文里说过的话与名字附近的动作，不调用模型，结果需要你确认。")}
      width={640}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr("取消")}
          </Button>
          <Button variant="primary" onClick={apply} disabled={!data}>
            {tr("填入草稿")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {api.error ? (
          <p className="rounded-md bg-danger/10 px-3 py-2 text-[12px] leading-5 text-danger">
            {tr("读取正文失败：{error}", { error: api.error })}
          </p>
        ) : null}

        {!data && !api.error ? (
          <p className="px-1 py-6 text-center text-[12px] text-ink-4">{tr("正在扫正文…")}</p>
        ) : null}

        {data ? (
          <>
            <div className="grid grid-cols-4 gap-2">
              {[
                [tr("对白条数"), stats?.lineCount ?? 0],
                [tr("覆盖章节"), stats?.chapterCount ?? 0],
                [tr("平均长度"), `${stats?.avgLength ?? 0} ${tr("字")}`],
                [tr("问句占比"), `${stats?.questionRatio ?? 0}%`],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-md bg-surface-2/60 px-2 py-1.5">
                  <p className="text-[10.5px] leading-4 text-ink-4">{label}</p>
                  <p className="text-[12px] leading-4 tabular-nums text-ink-1">{value}</p>
                </div>
              ))}
            </div>

            {stats?.lineCount === 0 ? (
              <p className="rounded-md bg-gold/10 px-3 py-2 text-[12px] leading-5 text-gold">
                {tr("正文里没有找到这个角色的署名对白。可以先在正文里用「名字 + 引号」写一两句，或手动填写。")}
              </p>
            ) : null}

            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-ink-2">{tr("句式节奏")}</label>
              <Input value={rhythm} onChange={(event) => setRhythm(event.target.value)} />
            </div>

            <div>
              <p className="mb-1.5 text-[12px] font-medium text-ink-2">
                {tr("口头禅候选（最多 3 条）")}
              </p>
              {data.catchphrases.length === 0 ? (
                <p className="text-[11.5px] text-ink-4">{tr("没有跨多条对白重复出现的片段。")}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {data.catchphrases.map((item) => {
                    const checked = catchphrases.includes(item.text);
                    return (
                      <button
                        key={item.text}
                        type="button"
                        onClick={() => toggle(item.text)}
                        className={`rounded border px-2 py-1 text-[12px] transition-colors ${
                          checked ? "border-accent bg-accent/10 text-ink" : "border-line text-ink-2 hover:border-ink-4"
                        }`}
                      >
                        {item.text}
                        <span className="ml-1 text-[10px] text-ink-4">{tr("{count} 条", { count: item.lines })}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <p className="mb-1.5 text-[12px] font-medium text-ink-2">{tr("标志性小动作候选")}</p>
              {data.actions.length === 0 ? (
                <p className="text-[11.5px] text-ink-4">{tr("名字附近没有跨章重复的动作短语。")}</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {data.actions.map((item) => {
                    const checked = action === item.text;
                    return (
                      <button
                        key={item.text}
                        type="button"
                        onClick={() => setAction(checked ? null : item.text)}
                        className={`rounded border px-2 py-1 text-[12px] transition-colors ${
                          checked ? "border-accent bg-accent/10 text-ink" : "border-line text-ink-2 hover:border-ink-4"
                        }`}
                      >
                        {item.text}
                        <span className="ml-1 text-[10px] text-ink-4">{tr("{count} 章", { count: item.lines })}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {data.sample.length > 0 ? (
              <div>
                <p className="mb-1.5 text-[12px] font-medium text-ink-2">{tr("抽样对白")}</p>
                <div className="max-h-40 space-y-1 overflow-y-auto rounded-md bg-surface-2/50 p-2">
                  {data.sample.map((line, index) => (
                    <p key={`${line.chapterId}-${index}`} className="text-[11.5px] leading-5 text-ink-2">
                      <span className="text-ink-4">{line.chapterTitle}：</span>
                      {line.text}
                    </p>
                  ))}
                </div>
              </div>
            ) : null}

            <p className="text-[10.5px] leading-4 text-ink-4">
              {tr("口径：只认段落里出现姓名/别名（或上一段署名）后的引号对白；动作取名字附近反复出现的动词短语。")}
            </p>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
