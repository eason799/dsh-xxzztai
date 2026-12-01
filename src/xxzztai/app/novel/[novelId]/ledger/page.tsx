"use client";

/**
 * 资料账本页：物品账本 + 章节封存版本。
 *
 * 两块都是「事实层」的东西，跟设定断言一样不该藏在某张卡的浮窗里：
 * 一个记持有变化，一个记定稿快照。放在一页是因为它们的动作都很短——
 * 记一笔、封一版，看完就走。
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import AppShell from "@/components/layout/AppShell";
import { Skeleton } from "@/components/ui/kit";
import { useApi } from "@/lib/client/api";
import type { Novel } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { ItemLedgerSection } from "@/components/cards/ItemLedgerSection";
import { ChapterSealsSection } from "@/components/archives/ChapterSealsSection";

interface TreeResponse {
  novel: Novel;
  volumes: { chapters: { id: string; orderIndex: number; title: string }[] }[];
  looseChapters: { id: string; orderIndex: number; title: string }[];
}

export default function LedgerPage() {
  const params = useParams<{ novelId: string }>();
  const novelId = params?.novelId ?? "";
  const tr = useT();
  const treeApi = useApi<TreeResponse>(novelId ? `/api/novels/${novelId}/tree?view=summary` : null);

  const chapters = React.useMemo(() => {
    const tree = treeApi.data;
    if (!tree) return [];
    return [...tree.volumes.flatMap((volume) => volume.chapters), ...tree.looseChapters];
  }, [treeApi.data]);

  return (
    <AppShell novelId={novelId} active="bible">
      <div className="mx-auto w-full max-w-4xl space-y-4 px-4 py-6 md:px-8">
        <div>
          <Link href={`/novel/${novelId}`} className="inline-flex items-center gap-1 text-[11.5px] text-ink-3 hover:text-ink">
            <ArrowLeft className="size-3.5" aria-hidden />
            {tr("返回概览")}
          </Link>
          <h1 className="mt-1 font-serif text-[24px] text-ink">{tr("资料账本")}</h1>
          <p className="mt-1 max-w-2xl text-[12.5px] leading-6 text-ink-3">
            {tr("物品账本记「谁在第几章拿到 / 丢掉什么」，封存记「定稿那一刻的正文长什么样」。两样都只增不改，都能回到原文核对。")}
          </p>
        </div>

        {treeApi.data ? (
          <>
            <ItemLedgerSection novelId={novelId} chapters={chapters} />
            <ChapterSealsSection novelId={novelId} chapters={chapters} />
          </>
        ) : (
          <div className="space-y-4">
            <Skeleton className="h-36 w-full" />
            <Skeleton className="h-36 w-full" />
          </div>
        )}
      </div>
    </AppShell>
  );
}
