/**
 * 正文里的插图块：一个原子 block，紧跟在被选中的段落后。
 *
 * 为什么不用普通 <img>：
 * - TipTap 默认不认 img，粘贴/重载会被当未知内容丢掉；
 * - 插图需要绑 illustrationId，删除插图时才能反查（后续做清理）。
 */
import { Node } from "@tiptap/core";

export interface IllustrationImageAttrs {
  src: string;
  alt: string;
  illustrationId: string | null;
}

/** 插件自己的插图接口前缀；正文里只允许这一种 src（老数据可能是不带 /xxzztai 的 /api/…）。 */
const LOCAL_IMAGE_SRC = /^\/(?:xxzztai\/)?api\/illustrations\/[^/?#]+\/image(?:\?[^\s#]*)?$/;

/**
 * 正文里的 src 只认本地插图接口。备份恢复 / AI 产出 / 导入的 HTML 可能带任意外部地址，
 * 原样渲染等于「作者一打开这一章，浏览器就向那个地址发请求」。
 * 不合规时按 illustrationId 回落，连 id 都没有就不渲染图片。
 */
export function safeIllustrationSrc(src: unknown, illustrationId: unknown): string {
  const id = typeof illustrationId === "string" && illustrationId ? illustrationId : "";
  const local = id ? `/xxzztai/api/illustrations/${encodeURIComponent(id)}/image` : "";
  if (typeof src !== "string" || !LOCAL_IMAGE_SRC.test(src)) return local;
  return src.startsWith("/xxzztai/") ? src : `/xxzztai${src}`;
}

export const IllustrationImage = Node.create({
  name: "illustrationImage",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: {
        default: null,
        parseHTML: (element) => element.querySelector("img")?.getAttribute("src") ?? element.getAttribute("src"),
      },
      alt: {
        default: "",
        parseHTML: (element) => element.querySelector("img")?.getAttribute("alt") ?? element.getAttribute("alt") ?? "",
      },
      illustrationId: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-illustration-id"),
      },
    };
  },

  parseHTML() {
    return [{ tag: "figure[data-illustration-id]" }, { tag: "img[data-illustration-id]" }];
  },

  renderHTML({ HTMLAttributes }) {
    const id = HTMLAttributes.illustrationId as string | null;
    const src = safeIllustrationSrc(HTMLAttributes.src, id);
    const attrs: Record<string, string> = { alt: (HTMLAttributes.alt as string) || "AI 配图", loading: "lazy" };
    if (src) attrs.src = src;
    return [
      "figure",
      {
        class: "prose-illustration",
        "data-illustration-id": id ?? "",
        contenteditable: "false",
      },
      ["img", attrs],
    ];
  },
});
