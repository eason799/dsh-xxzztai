"use client";

/**
 * 设定断言的独立入口。
 *
 * 断言是小说级的东西，不属于某一张设定卡——之前挂在设定卡编辑浮窗里，
 * 想签一条就得先打开一张无关的卡，等于藏起来了。这里给它一个自己的页面，
 * 也从概览的快捷入口直接进得来。
 *
 * 页面只负责取数据（章节 / 设定卡）与排版；互斥判定、主体闭集、引文校验
 * 全在服务端，组件本身不实现第二套口径。
 */
import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import AppShell from "@/components/layout/AppShell";
import { Card, Skeleton } from "@/components/ui/kit";
import { useApi } from "@/lib/client/api";
import type { Novel, WorldSetting } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { SettingAssertionsSection } from "@/components/cards/SettingAssertionsSection";

interface TreeResponse {
  novel: Novel;
  volumes: { chapters: { id: string; orderIndex: number; title: string }[] }[];
  looseChapters: { id: string; orderIndex: number; title: string }[];
}

export default function AssertionsPage() {
  const params = useParams<{ novelId: string }>();
  const novelId = params?.novelId ?? "";
  const tr = useT();
  const treeApi = useApi<TreeResponse>(novelId ? `/api/novels/${novelId}/tree?view=summary` : null);
  const worldApi = useApi<{ items: WorldSetting[] }>(novelId ? `/api/world?novelId=${novelId}` : null);

  const chapters = React.useMemo(() => {
    const tree = treeApi.data;
    if (!tree) return [];
    return [...tree.volumes.flatMap((volume) => volume.chapters), ...tree.looseChapters];
  }, [treeApi.data]);

  return (
    <AppShell novelId={novelId} active="bible">
      <div className="mx-auto w-full max-w-4xl space-y-4 px-4 py-6 md:px-8">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <Link href={`/novel/${novelId}`} className="inline-flex items-center gap-1 text-[11.5px] text-ink-3 hover:text-ink">
              <ArrowLeft className="size-3.5" aria-hidden />
              {tr("返回概览")}
            </Link>
            <h1 className="mt-1 font-serif text-[24px] text-ink">{tr("设定断言")}</h1>
            <p className="mt-1 max-w-2xl text-[12.5px] leading-6 text-ink-3">
              {tr("作者亲手签的「某主体在某属性上是什么」。同主体同谓词、值不同的两条断言互斥，保存会被拒；自由文本设定之间仍不比对。")}
            </p>
          </div>
        </div>

        {!treeApi.data || !worldApi.data ? (
          <Card className="p-4">
            <Skeleton className="h-6 w-40" />
            <Skeleton className="mt-3 h-24 w-full" />
          </Card>
        ) : (
          <Card className="p-4 @container">
            <SettingAssertionsSection novelId={novelId} worldSettings={worldApi.data.items} chapters={chapters} />
          </Card>
        )}

        <p className="text-[11px] leading-5 text-ink-3">
          {tr("断言的用处不止「存档」：写每一章时它会随上下文注入，标明「不得与之矛盾」；档案抽取后，角色 / 地点状态还会与它核对一次。")}
        </p>
      </div>
    </AppShell>
  );
}
