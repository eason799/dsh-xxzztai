"use client";

/**
 * 写作台左栏「断言」页签：把设定断言从设定卡浮窗里拿出来，变成写作时随手能翻的一栏。
 *
 * 同一个 `SettingAssertionsSection` 组件在独立页面也用着——两处不各写一套，
 * 免得口径漂移（一份说 409 是硬闸门，另一份偷偷放行）。
 */
import * as React from "react";
import { ShieldCheck } from "lucide-react";
import { useApi } from "@/lib/client/api";
import type { WorldSetting } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { SettingAssertionsSection } from "./SettingAssertionsSection";

export function AssertionPanel({
  novelId,
  chapters,
}: {
  novelId: string;
  chapters: { id: string; orderIndex: number; title: string }[];
}) {
  const tr = useT();
  const worldApi = useApi<{ items: WorldSetting[] }>(`/api/world?novelId=${novelId}`);

  return (
    <div className="@container flex h-full min-h-0 flex-col overflow-y-auto">
      <div className="shrink-0 border-b border-line px-3 py-2.5">
        <h2 className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
          <ShieldCheck className="size-3.5 text-ink-3" aria-hidden />
          {tr("设定断言（作者钦定）")}
        </h2>
        <p className="mt-1 text-[10.5px] leading-5 text-ink-3">
          {tr("写这一章时它们会随上下文注入，标着「不得与之矛盾」。同主体同谓词、值不同的两条互斥，保存会被拒。")}
        </p>
      </div>
      <div className="min-h-0 flex-1 px-3 py-3">
        {worldApi.data ? (
          <SettingAssertionsSection novelId={novelId} worldSettings={worldApi.data.items} chapters={chapters} />
        ) : (
          <p className="text-[11px] text-ink-3">{tr("加载中…")}</p>
        )}
      </div>
    </div>
  );
}
