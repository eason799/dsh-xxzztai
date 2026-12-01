"use client";

/**
 * 物品账本——谁在第几章拿到 / 丢掉什么。
 *
 * 只登记变化，不登记「他现在有几把剑」：持有量由服务端按章序实时投影，
 * 界面只把投影结果摆出来给作者核对。没有锚定章节的记录按「最早」计入，
 * 因为作者补录的旧事本来就没有章号。
 */
import * as React from "react";
import { Plus, Trash2 } from "lucide-react";
import { Badge, Button, Card, Select, useToast } from "@/components/ui/kit";
import { apiDelete, apiPost, notifyDataChanged, useApi } from "@/lib/client/api";
import { ITEM_LEDGER_ACTION_LABEL, type Character, type ItemLedgerAction, type ItemLedgerEntry } from "@/lib/types";
import { useT } from "@/lib/i18n";
import { stripChapterNumber } from "@/components/outline/form-kit";

interface ItemsResponse {
  items: ItemLedgerEntry[];
  holdings: { itemName: string; holderName: string; quantity: number; lastChapterId: string | null }[];
}

const ACTIONS: ItemLedgerAction[] = ["acquired", "lost", "note"];

export function ItemLedgerSection({
  novelId,
  chapters,
}: {
  novelId: string;
  chapters: { id: string; orderIndex: number; title: string }[];
}) {
  const tr = useT();
  const { toast } = useToast();
  const listApi = useApi<ItemsResponse>(`/api/items?novelId=${novelId}`);
  const characterApi = useApi<{ items: Character[] }>(`/api/characters?novelId=${novelId}`);

  const entries = listApi.data?.items ?? [];
  const holdings = listApi.data?.holdings ?? [];
  const characters = characterApi.data?.items ?? [];
  const chapterOrder = new Map(chapters.map((chapter) => [chapter.id, chapter.orderIndex + 1]));

  const [itemName, setItemName] = React.useState("");
  const [holderName, setHolderName] = React.useState("");
  const [action, setAction] = React.useState<ItemLedgerAction>("acquired");
  const [quantity, setQuantity] = React.useState(1);
  const [chapterId, setChapterId] = React.useState("");
  const [quote, setQuote] = React.useState("");
  const [note, setNote] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const chapterOptions = [
    { value: "", label: tr("不锚定章节（补录，按最早计入）") },
    ...chapters.map((chapter) => ({
      value: chapter.id,
      label: tr("第 {order} 章 · {title}", {
        order: chapter.orderIndex + 1,
        title: stripChapterNumber(chapter.title, tr),
      }),
    })),
  ];

  const add = async () => {
    if (!itemName.trim() || !holderName.trim()) {
      toast({ title: tr("物品名和持有人都要填"), tone: "error" });
      return;
    }
    if (chapterId && !quote.trim()) {
      toast({ title: tr("锚定章节要抄一句正文原文"), tone: "error" });
      return;
    }
    setSaving(true);
    try {
      await apiPost<ItemLedgerEntry>("/api/items", {
        novelId,
        itemName: itemName.trim(),
        holderName: holderName.trim(),
        action,
        quantity: action === "note" ? 0 : quantity,
        chapterId: chapterId || undefined,
        quote: chapterId ? quote.trim() : undefined,
        note: note.trim(),
      });
      toast({
        title: tr("物品记录已写入"),
        description: `${holderName.trim()} · ${ITEM_LEDGER_ACTION_LABEL[action]} ${itemName.trim()}`,
        tone: "success",
      });
      setItemName("");
      setQuote("");
      setNote("");
      await listApi.refresh();
      notifyDataChanged("items");
    } catch (err) {
      // 409（手里没有这么多）走这里：服务端已经把持有量写进 message
      toast({ title: tr("物品记录没有通过校验"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (entry: ItemLedgerEntry) => {
    try {
      await apiDelete(`/api/items/${entry.id}`);
      await listApi.refresh();
      notifyDataChanged("items");
      toast({ title: tr("物品记录已删除"), description: `${entry.holderName} · ${entry.itemName}`, tone: "success" });
    } catch (err) {
      toast({ title: tr("操作失败"), description: err instanceof Error ? err.message : String(err), tone: "error" });
    }
  };

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-serif text-[16px] text-ink">{tr("物品账本")}</h2>
        <p className="text-[11px] text-ink-3">{tr("只记「谁在第几章拿到 / 丢掉什么」，持有量按章序实时累加；写第 N 章时只投影第 N 章之前的部分。")}</p>
      </div>

      <div className="mt-3 rounded-lg border border-line bg-surface-2/40 px-3 py-2.5">
        <p className="text-[11px] font-medium text-ink-2">{tr("此刻的持有（全书最新）")}</p>
        {holdings.length === 0 ? (
          <p className="mt-1 text-[11px] text-ink-3">{tr("还没有任何持有记录。先登记「谁在第几章拿到了什么」，重复获得检查才有账可查。")}</p>
        ) : (
          <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-ink-2">
            {holdings.map((item) => (
              <li key={`${item.holderName}-${item.itemName}`}>
                {item.holderName}：{item.itemName} <span className="text-ink-3">×{item.quantity}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-3 space-y-1.5">
        {entries.map((entry) => {
          const order = entry.chapterId ? chapterOrder.get(entry.chapterId) : undefined;
          const delta = entry.action === "acquired" ? `+${entry.quantity}` : entry.action === "lost" ? `−${entry.quantity}` : "备注";
          return (
            <div key={entry.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2 text-[12px]">
              <Badge tone={entry.action === "acquired" ? "jade" : entry.action === "lost" ? "gold" : "default"}>{delta}</Badge>
              <span className="font-medium text-ink-1">{entry.itemName}</span>
              <span className="text-ink-3">{entry.holderName}</span>
              <span className="text-ink-4">{order ? tr("第 {order} 章", { order }) : tr("未锚定章节")}</span>
              {entry.quote ? (
                <span className="text-ink-4" title={entry.quote}>「{entry.quote.length > 24 ? `${entry.quote.slice(0, 24)}…` : entry.quote}」</span>
              ) : null}
              {entry.note ? <span className="text-ink-4">{entry.note}</span> : null}
              <span className="ml-auto">
                <Button variant="ghost" size="sm" className="text-ink-4 hover:text-danger" icon={<Trash2 className="size-3.5" />} onClick={() => void remove(entry)}>
                  {tr("删除")}
                </Button>
              </span>
            </div>
          );
        })}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3 @min-[560px]:grid-cols-4">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-ink-3">{tr("物品")}</label>
          <input
            value={itemName}
            onChange={(event) => setItemName(event.target.value)}
            placeholder={tr("如：玄铁剑")}
            className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-1 outline-none focus:border-accent"
          />
        </div>
        <div>
          <label className="mb-1 block text-[11px] font-medium text-ink-3">{tr("持有人")}</label>
          <input
            list="item-holders"
            value={holderName}
            onChange={(event) => setHolderName(event.target.value)}
            placeholder={tr("选角色卡或自写")}
            className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-1 outline-none focus:border-accent"
          />
          <datalist id="item-holders">
            {characters.map((character) => <option key={character.id} value={character.name} />)}
          </datalist>
        </div>
        <Select
          label={tr("动作")}
          value={action}
          onChange={(event) => setAction(event.target.value as ItemLedgerAction)}
          options={ACTIONS.map((id) => ({ value: id, label: tr(ITEM_LEDGER_ACTION_LABEL[id]) }))}
        />
        <div>
          <label className="mb-1 block text-[11px] font-medium text-ink-3">{tr("数量")}</label>
          <input
            type="number"
            min={1}
            max={99}
            value={action === "note" ? 0 : quantity}
            disabled={action === "note"}
            onChange={(event) => setQuantity(Math.max(1, Math.min(99, Number(event.target.value) || 1)))}
            className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-1 outline-none focus:border-accent disabled:opacity-50"
          />
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3">
        <Select
          label={tr("发生在哪一章（可选）")}
          value={chapterId}
          onChange={(event) => setChapterId(event.target.value)}
          options={chapterOptions}
          hint={tr("锚定后必须抄一句该章正文：账本要能回到原文核对；补录旧事可以不锚定。")}
        />
        <div>
          <label className="mb-1 block text-[11px] font-medium text-ink-3">{tr("引文（逐字）")}</label>
          <input
            value={quote}
            onChange={(event) => setQuote(event.target.value)}
            disabled={!chapterId}
            placeholder={chapterId ? tr("从这一章正文里原样抄一句") : tr("先选章节")}
            className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-1 outline-none focus:border-accent disabled:opacity-50"
          />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" icon={<Plus className="size-3.5" />} loading={saving} onClick={() => void add()}>
          {tr("记下这笔")}
        </Button>
        <input
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder={tr("备注（可选）")}
          className="h-9 min-w-[160px] flex-1 rounded-lg border border-line bg-surface px-3 text-[12px] text-ink-1 outline-none focus:border-accent"
        />
        <p className="basis-full text-[11px] text-ink-3">{tr("「失去」不会凭空抹账：数量超过此前持有量会被拒（409），先补获得记录。")}</p>
      </div>
    </Card>
  );
}
