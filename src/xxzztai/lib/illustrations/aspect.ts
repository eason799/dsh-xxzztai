import type { IllustrationAspect } from "@/lib/types";

/**
 * 插图比例 → 请求尺寸 + 构图描述。
 *
 * 只放四档常见尺寸：供应商能识别的方形 / 竖幅 / 横幅 / 宽幅。
 * 具体服务不支持某一档时，错误原话会回到面板里，不在这里静默降级——
 * 悄悄换尺寸比报错更糟：作者会以为选了 16:9，拿到的却是方图。
 */
export interface IllustrationSize {
  width: number;
  height: number;
  /** 传给 /images/generations 的 size 字段 */
  request: string;
  /** 拼进提示词的构图句 */
  composition: string;
}

/** 允许的比例；设置 PATCH 与读取都按这一份白名单校验，非法值不该被静默吞掉。 */
export const ILLUSTRATION_ASPECTS: IllustrationAspect[] = ["1:1", "2:3", "3:2", "16:9"];

export const ILLUSTRATION_SIZES: Record<IllustrationAspect, IllustrationSize> = {
  "1:1": {
    width: 1024,
    height: 1024,
    request: "1024x1024",
    composition: "方形构图，主体占画面中部",
  },
  "2:3": {
    width: 1024,
    height: 1536,
    request: "1024x1536",
    composition: "竖幅构图（纵向约 2:3），主体立在中景、头顶与脚下都留出环境，适合人物立像与高耸的物件",
  },
  "3:2": {
    width: 1536,
    height: 1024,
    request: "1536x1024",
    composition: "横幅构图（横向约 3:2），主体与环境的横向关系清楚，背景留出空间",
  },
  "16:9": {
    width: 1792,
    height: 1024,
    request: "1792x1024",
    composition: "宽幅横幅（约 16:9），像一帧电影镜头，横向交代清楚主体与环境的关系",
  },
};

export const DEFAULT_ILLUSTRATION_ASPECT: IllustrationAspect = "1:1";

export function aspectOf(value: unknown): IllustrationAspect {
  return typeof value === "string" && ILLUSTRATION_ASPECTS.includes(value as IllustrationAspect)
    ? (value as IllustrationAspect)
    : DEFAULT_ILLUSTRATION_ASPECT;
}

export function illustrationSize(value: unknown): IllustrationSize {
  return ILLUSTRATION_SIZES[aspectOf(value)];
}
