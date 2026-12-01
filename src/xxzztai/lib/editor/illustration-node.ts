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
    const src = (HTMLAttributes.src as string | null)
      ?? (id ? `/xxzztai/api/illustrations/${encodeURIComponent(id)}/image` : "");
    return [
      "figure",
      {
        class: "prose-illustration",
        "data-illustration-id": id ?? "",
        contenteditable: "false",
      },
      ["img", { src, alt: (HTMLAttributes.alt as string) || "AI 配图", loading: "lazy" }],
    ];
  },
});
