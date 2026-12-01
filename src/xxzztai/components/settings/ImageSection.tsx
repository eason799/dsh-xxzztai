"use client";

import * as React from "react";
import { Image as ImageIcon, KeyRound } from "lucide-react";
import { Button, Card, Input, Switch, Textarea, useToast } from "@/components/ui/kit";
import { apiPatch, notifyDataChanged } from "@/lib/client/api";
import { useT } from "@/lib/i18n";
import { ILLUSTRATION_SIZES } from "@/lib/illustrations/aspect";
import type { AppSettings, IllustrationAspect } from "@/lib/types";

export interface ImageSectionProps {
  settings: AppSettings | undefined;
  update: (patch: Partial<AppSettings>) => void;
}

const ASPECTS: IllustrationAspect[] = ["1:1", "2:3", "3:2", "16:9"];
const ASPECT_LABEL: Record<IllustrationAspect, string> = {
  "1:1": "方形",
  "2:3": "竖幅",
  "3:2": "横幅",
  "16:9": "宽幅",
};

/**
 * 图像生成通道：与文本模型分开配，不混进 models。
 * Key 在服务端只回掩码；这里留空 = 不修改，输入完整新值才覆盖。
 */
export function ImageSection({ settings, update }: ImageSectionProps) {
  const tr = useT();
  const { toast } = useToast();
  const image = settings?.image;
  const [keyDraft, setKeyDraft] = React.useState("");
  const [baseDraft, setBaseDraft] = React.useState("");
  const [modelDraft, setModelDraft] = React.useState("");
  const [styleDraft, setStyleDraft] = React.useState("");
  const [savingKey, setSavingKey] = React.useState(false);

  React.useEffect(() => {
    if (!image) return;
    setBaseDraft(image.baseUrl);
    setModelDraft(image.model);
    setStyleDraft(image.style);
  }, [image?.baseUrl, image?.model, image?.style]);

  if (!image) {
    return <Card className="p-4 text-sm text-muted">{tr("设置加载中…")}</Card>;
  }

  const patchImage = (patch: Partial<AppSettings["image"]>) => {
    update({ image: { ...image, ...patch } });
  };

  /** 失焦才提交，避免每敲一个字符都触发一次 PATCH 校验失败。 */
  const commitBaseUrl = () => {
    const value = baseDraft.trim().replace(/\/+$/, "");
    if (!/^https?:\/\/\S+$/i.test(value)) {
      toast({ title: tr("Base URL 需要 http(s) 地址"), tone: "error" });
      setBaseDraft(image.baseUrl);
      return;
    }
    if (value !== image.baseUrl) patchImage({ baseUrl: value });
  };
  const commitModel = () => {
    const value = modelDraft.trim();
    if (!value) {
      toast({ title: tr("图像模型不能为空"), tone: "error" });
      setModelDraft(image.model);
      return;
    }
    if (value !== image.model) patchImage({ model: value });
  };
  const commitStyle = () => {
    if (styleDraft.trim() !== image.style) patchImage({ style: styleDraft.trim() });
  };

  const saveKey = async () => {
    const value = keyDraft.trim();
    if (!value) {
      toast({ title: tr("请先填入新的 API Key"), tone: "error" });
      return;
    }
    setSavingKey(true);
    try {
      const updated = await apiPatch<AppSettings>("/api/settings", { image: { apiKey: value } });
      update({ image: updated.image });
      notifyDataChanged("settings");
      setKeyDraft("");
      toast({ title: tr("图像 API Key 已保存"), tone: "success" });
    } catch (error) {
      toast({ title: tr("保存失败"), description: error instanceof Error ? error.message : tr("保存失败"), tone: "error" });
    } finally {
      setSavingKey(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="space-y-4 p-4">
        <div className="flex items-start gap-2">
          <ImageIcon className="mt-0.5 size-4 text-muted" aria-hidden />
          <div>
            <h3 className="text-sm font-semibold text-ink">{tr("图像生成通道")}</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted">
              {tr("只用于正文按需配图，和对话/正文模型分开。需兼容 OpenAI 的 POST /images/generations。")}
            </p>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            label={tr("Base URL")}
            value={baseDraft}
            onChange={(event) => setBaseDraft(event.target.value)}
            onBlur={commitBaseUrl}
            placeholder="https://apihub.agnes-ai.com/v1"
            hint={tr("填到 /v1 为止，程序会自己拼 /images/generations")}
          />
          <Input
            label={tr("模型")}
            value={modelDraft}
            onChange={(event) => setModelDraft(event.target.value)}
            onBlur={commitModel}
            placeholder="agnes-image-2.5-flash"
            hint={tr("默认 Agnes 免费 flash；换模型只改这里")}
          />
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Input
            className="flex-1"
            label={tr("API Key")}
            type="password"
            value={keyDraft}
            onChange={(event) => setKeyDraft(event.target.value)}
            placeholder={image.apiKey ? tr("已保存：{masked}", { masked: image.apiKey }) : tr("粘贴你的图像 API Key")}
            hint={tr("留空不修改；输入完整新 Key 后点右侧保存")}
          />
          <Button variant="secondary" icon={<KeyRound className="size-3.5" />} loading={savingKey} onClick={() => void saveKey()}>
            {tr("保存 Key")}
          </Button>
        </div>
      </Card>

      <Card className="p-4">
        <p className="text-sm font-medium text-ink">{tr("画幅比例")}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
          {tr("按这一档请求尺寸；服务不支持的尺寸会把原话报在面板里，不会悄悄换成方图。")}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {ASPECTS.map((aspect) => {
            const size = ILLUSTRATION_SIZES[aspect];
            const active = image.aspect === aspect;
            return (
              <button
                key={aspect}
                type="button"
                aria-pressed={active}
                onClick={() => patchImage({ aspect })}
                className={`rounded-md border px-2.5 py-1.5 text-left text-[12px] leading-4 transition ${
                  active ? "border-accent bg-accent-soft text-accent" : "border-line text-ink-3 hover:text-ink"
                }`}
              >
                <span className="block font-medium">{tr(ASPECT_LABEL[aspect])}</span>
                <span className="block text-[10.5px] tabular-nums text-ink-4">{size.width}×{size.height}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card className="p-4">
        <Textarea
          label={tr("默认画风（新书继承）")}
          rows={4}
          maxLength={2000}
          value={styleDraft}
          onChange={(event) => setStyleDraft(event.target.value)}
          onBlur={commitStyle}
          placeholder={tr("例如：电影感叙事插画，冷灰蓝调，湿润材质，低饱和，胶片颗粒")}
          hint={tr("每次生成都会拼在提示词末尾；想给某一本书单独一套，在「编辑作品信息」里填「本书插画画风」。")}
        />
      </Card>

      <Card className="p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">{tr("生成后自动插入选中段落之后")}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-3">
              {tr("默认关闭：生成成功只留在「本章插图」，看中了再点「插入正文」。打开后生成即写进正文，可在正文里 Ctrl+Z 撤回。")}
            </p>
          </div>
          <Switch checked={image.autoInsert} onChange={(checked) => patchImage({ autoInsert: checked })} aria-label={tr("自动插入插图")} />
        </div>
      </Card>

      <Card className="p-4">
        <h3 className="text-sm font-semibold text-ink">{tr("怎么用")}</h3>
        <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-muted">
          <li>{tr("1. 在正文里选中一段（至少 12 个字），打开右栏「本章插图」。")}</li>
          <li>{tr("2. 点「为选中段落生成」，等 10–30 秒出图；失败会显示服务原话。")}</li>
          <li>{tr("3. 默认只留在「本章插图」；看中了点缩略图下面的「插入正文」，或打开上面的开关让它自动插。")}</li>
          <li>{tr("4. 想统一风格，先改上面的「默认画风」；某一本要单独一套，在「编辑作品信息」里填「本书插画画风」。")}</li>
        </ul>
      </Card>
    </div>
  );
}
