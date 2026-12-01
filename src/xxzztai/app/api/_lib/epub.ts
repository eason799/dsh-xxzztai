/**
 * EPUB 3 导出：把作品 / 卷 / 章渲染成一个阅读器能直接打开的 `.epub`。
 *
 * 包里只有三样东西：`mimetype`（必须是第一个条目、且不压缩）、`META-INF/container.xml`
 * 指向的 OPF 包文档，以及 `OEBPS/` 下的导航、正文与插图。正文写 XHTML5，同时带一份
 * `toc.ncx`，老一点的阅读器也能翻目录（EPUB 3 的 nav 它们不认）。
 *
 * 两条约定：
 * - 章节正文、书名、作者、卷名都是作者内容，逐字原样转成 XHTML，不翻译、不改写；
 *   这里只做 XML 合法化清洗（补自闭合、去危险标签、修裸 `&`）。
 * - 阅读器里会当正文显示的装饰文字（目录标题之类）干脆不写，免得中英混排。
 */
import { resolveCoverStyle } from "@/lib/cover";
import type { Chapter, Novel, Volume } from "@/lib/types";
import { stripHtml } from "@/lib/ui/cn";
import { dateStamp, safeFileName, SCOPE_LABEL, type ExportScope } from "./export";
import { looksLikeHtml, textToHtml } from "./text";
import { buildZip, type ZipEntry } from "./zip";

export interface EpubVolumeGroup {
  volume: Volume;
  chapters: Chapter[];
}

export interface EpubImage {
  bytes: Uint8Array;
  mime: string;
}

export interface EpubInput {
  novel: Novel;
  scope: ExportScope;
  volumes: EpubVolumeGroup[];
  looseChapters: Chapter[];
  /** 按插图 ID 读文件；文件丢了返回 null，正文里那处只留 alt 文字 */
  loadImage: (illustrationId: string) => Promise<EpubImage | null>;
  now?: Date;
}

export interface EpubResult {
  bytes: Uint8Array;
  fileName: string;
  chapterCount: number;
  imageCount: number;
}

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/* ------------------------------ XML 基础 ------------------------------ */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  ldquo: "\u201c",
  rdquo: "\u201d",
  lsquo: "\u2018",
  rsquo: "\u2019",
  middot: "\u00b7",
  bull: "\u2022",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  times: "\u00d7",
  divide: "\u00f7",
  laquo: "\u00ab",
  raquo: "\u00bb",
  deg: "\u00b0",
  plusmn: "\u00b1",
};

function codePointText(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "\ufffd";
  // XML 1.0 不允许控制字符，替换掉而不是让整本书解析失败
  if (code < 0x20 && code !== 0x9 && code !== 0xa && code !== 0xd) return "\ufffd";
  try {
    return String.fromCodePoint(code);
  } catch {
    return "\ufffd";
  }
}

/** 把 HTML 实体落成真字符：XHTML 里只认那五个预定义实体，`&nbsp;` 这类会被判非法。 */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) return codePointText(Number.parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return codePointText(Number.parseInt(body.slice(1), 10));
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function xmlText(value: string): string {
  return decodeEntities(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function xmlAttr(value: string): string {
  return xmlText(value).replace(/"/g, "&quot;");
}

/* --------------------------- 正文 HTML → XHTML --------------------------- */

interface TagToken {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: Record<string, string>;
}

const VOID_TAGS = new Set(["br", "hr", "img", "wbr"]);
const KEEP_TAGS = new Set([
  "p", "br", "hr", "strong", "b", "em", "i", "u", "s", "del", "mark", "sub", "sup",
  "h1", "h2", "h3", "h4", "blockquote", "pre", "code", "ul", "ol", "li", "a", "img",
]);
/** 只保留内容的容器：Tiptap 偶尔会包一层 div/span，XHTML 里没必要留着 */
const UNWRAP_TAGS = new Set(["div", "span", "section", "article", "font", "small", "big"]);
const BLOCK_TAGS = new Set(["p", "ul", "ol", "li", "blockquote", "pre", "hr", "h1", "h2", "h3", "h4"]);

function parseTag(raw: string): TagToken | null {
  const end = raw.endsWith("/>") ? raw.length - 2 : raw.length - 1;
  const inner = raw.slice(1, end).trim();
  if (!inner || inner.startsWith("!") || inner.startsWith("?")) return null;
  const closing = inner.startsWith("/");
  const body = closing ? inner.slice(1).trim() : inner;
  const nameMatch = /^([a-zA-Z][\w:-]*)/.exec(body);
  if (!nameMatch) return null;
  const attrs: Record<string, string> = {};
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  const rest = body.slice(nameMatch[0].length);
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(rest))) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
  }
  return { name: nameMatch[1].toLowerCase(), closing, selfClosing: raw.endsWith("/>"), attrs };
}

function safeHref(href: string): string | null {
  const value = decodeEntities(href).trim();
  if (!value) return null;
  if (/^(https?:|mailto:)/i.test(value)) return value;
  return null;
}

/**
 * 把一章正文转成 XHTML 片段。
 *
 * `imageHref` 返回插图在 EPUB 内的相对路径；返回 null 表示这张图没取到文件，
 * 只在有 alt 时留一行文字占位，绝不留下打不开的链接。
 */
function toXhtmlBody(html: string, imageHref: (id: string) => string | null): string {
  const source = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\s*(script|style|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "");

  let out = "";
  const stack: string[] = [];
  let cursor = 0;
  const tagRe = /<[^>]*>/g;
  let match: RegExpExecArray | null;

  const closeTo = (index: number): void => {
    while (stack.length > index) {
      const name = stack.pop();
      if (name && !VOID_TAGS.has(name)) out += `</${name}>`;
    }
  };

  while ((match = tagRe.exec(source))) {
    const text = source.slice(cursor, match.index);
    if (text) out += xmlText(text);
    cursor = match.index + match[0].length;
    if (match[0].startsWith("<!")) continue;

    const tag = parseTag(match[0]);
    if (!tag) continue;

    if (tag.closing) {
      if (VOID_TAGS.has(tag.name)) continue;
      const at = stack.lastIndexOf(tag.name);
      if (at >= 0) closeTo(at);
      continue;
    }

    if (UNWRAP_TAGS.has(tag.name)) continue;
    if (!KEEP_TAGS.has(tag.name)) continue;

    // 段落里再开块级元素会把 XHTML 结构搞坏，先把当前段落收掉
    if (BLOCK_TAGS.has(tag.name) && !VOID_TAGS.has(tag.name)) {
      while (stack[stack.length - 1] === "p") closeTo(stack.length - 1);
    }

    if (tag.name === "img") {
      const id = /\/api\/illustrations\/([^/?#)"']+)\/image/.exec(tag.attrs.src ?? "")?.[1];
      const alt = tag.attrs.alt ?? "";
      const href = id ? imageHref(id) : null;
      if (href) {
        out += `<img src="${xmlAttr(href)}" alt="${xmlAttr(alt)}"/>`;
      } else if (alt.trim()) {
        // 用行内占位而不是 <p>：这张图常常就嵌在一个段落里，再套一层 <p> 会破坏结构
        out += `<span class="missing-illustration">${xmlText(alt)}</span>`;
      }
      continue;
    }

    if (VOID_TAGS.has(tag.name)) {
      out += `<${tag.name}/>`;
      continue;
    }

    if (tag.name === "a") {
      const href = safeHref(tag.attrs.href ?? "");
      // 非 http(s)/mailto 的链接（javascript: 之类）直接拆掉外壳，只留文字
      if (!href) continue;
      out += `<a href="${xmlAttr(href)}">`;
    } else {
      out += `<${tag.name}>`;
    }
    stack.push(tag.name);
    if (tag.selfClosing) closeTo(stack.length - 1);
  }

  const tail = source.slice(cursor);
  if (tail) out += xmlText(tail);
  closeTo(0);
  return out.trim();
}

/* ------------------------------ 文档模板 ------------------------------ */

function pad3(value: number): string {
  return String(value).padStart(3, "0");
}

function xhtmlDoc(options: {
  title: string;
  lang: string;
  bodyClass?: string;
  bodyStyle?: string;
  body: string;
  heading?: string;
  headingTag?: "h1" | "h2";
  headingClass?: string;
  epubType?: string;
}): string {
  const { title, lang, bodyClass, bodyStyle, body, heading, epubType } = options;
  const headingTag = options.headingTag ?? "h2";
  const headingClass = options.headingClass ?? "chapter-title";
  const bodyAttrs = [
    bodyClass ? ` class="${xmlAttr(bodyClass)}"` : "",
    bodyStyle ? ` style="${xmlAttr(bodyStyle)}"` : "",
  ].join("");
  const sectionAttrs = epubType ? ` epub:type="${xmlAttr(epubType)}"` : "";
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<!DOCTYPE html>",
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${xmlAttr(lang)}" lang="${xmlAttr(lang)}">`,
    "<head>",
    '<meta charset="utf-8"/>',
    `<title>${xmlText(title)}</title>`,
    '<link rel="stylesheet" type="text/css" href="../style.css"/>',
    "</head>",
    `<body${bodyAttrs}>`,
    `<section${sectionAttrs}>`,
    heading ? `<${headingTag} class="${xmlAttr(headingClass)}">${xmlText(heading)}</${headingTag}>` : "",
    body,
    "</section>",
    "</body>",
    "</html>",
  ].filter((line) => line !== "").join("\n");
}

function coverDoc(novel: Novel, lang: string): string {
  const cover = resolveCoverStyle(novel.coverKey);
  const style = `background-color:${cover.from};background-image:linear-gradient(160deg,${cover.from},${cover.to});color:${cover.ink};`;
  const meta = [novel.genre, novel.author].filter((part) => part.trim()).map((part) => xmlText(part));
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<!DOCTYPE html>",
    `<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${xmlAttr(lang)}" lang="${xmlAttr(lang)}">`,
    "<head>",
    '<meta charset="utf-8"/>',
    `<title>${xmlText(novel.title)}</title>`,
    '<link rel="stylesheet" type="text/css" href="style.css"/>',
    "</head>",
    `<body class="cover" style="${xmlAttr(style)}">`,
    '<div class="cover-inner">',
    `<h1 class="cover-title">${xmlText(novel.title)}</h1>`,
    novel.subtitle.trim() ? `<p class="cover-subtitle">${xmlText(novel.subtitle.trim())}</p>` : "",
    meta.length > 0 ? `<p class="cover-meta">${meta.join(" · ")}</p>` : "",
    "</div>",
    "</body>",
    "</html>",
  ].filter((line) => line !== "").join("\n");
}

function plainText(value: string): string {
  return decodeEntities(stripHtml(value)).replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function paragraphs(text: string, className?: string): string {
  if (!text) return "";
  const cls = className ? ` class="${className}"` : "";
  return text
    .split(/\n{2,}/)
    .map((block) => `<p${cls}>${xmlText(block).replace(/\n/g, "<br/>")}</p>`)
    .join("");
}

function titlePageDoc(novel: Novel, lang: string): string {
  const meta = [
    novel.author.trim() ? xmlText(novel.author.trim()) : "",
    novel.genre.trim() ? xmlText(novel.genre.trim()) : "",
  ].filter(Boolean);
  const body = [
    `<h1 class="book-title">${xmlText(novel.title)}</h1>`,
    novel.subtitle.trim() ? `<p class="book-subtitle">${xmlText(novel.subtitle.trim())}</p>` : "",
    meta.length > 0 ? `<p class="book-meta">${meta.join(" · ")}</p>` : "",
    paragraphs(plainText(novel.synopsis), "synopsis"),
  ].filter(Boolean).join("\n");
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<!DOCTYPE html>",
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${xmlAttr(lang)}" lang="${xmlAttr(lang)}">`,
    "<head>",
    '<meta charset="utf-8"/>',
    `<title>${xmlText(novel.title)}</title>`,
    '<link rel="stylesheet" type="text/css" href="../style.css"/>',
    "</head>",
    '<body class="titlepage">',
    '<section epub:type="frontmatter">',
    body,
    "</section>",
    "</body>",
    "</html>",
  ].join("\n");
}

function volumeDoc(volume: Volume, lang: string): string {
  return xhtmlDoc({
    title: volume.title,
    lang,
    epubType: "part",
    heading: volume.title,
    headingTag: "h1",
    headingClass: "volume-title",
    body: paragraphs(plainText(volume.summary), "volume-summary"),
  });
}

const STYLE = `html { font-size: 100%; }
body {
  margin: 0;
  padding: 0 1.1em;
  font-family: "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", serif;
  line-height: 1.75;
  text-align: justify;
}
p { margin: 0 0 0.75em; text-indent: 2em; }
h1, h2, h3, h4 { font-weight: 600; line-height: 1.35; text-indent: 0; }
.chapter-title { margin: 1.2em 0 1em; font-size: 1.25em; }
.volume-title { margin: 1.6em 0 1em; font-size: 1.5em; }
blockquote { margin: 1em 1.2em; padding-left: 0.8em; border-left: 3px solid currentColor; opacity: 0.85; }
blockquote p { text-indent: 0; }
pre { white-space: pre-wrap; background: rgba(0, 0, 0, 0.05); padding: 0.7em; border-radius: 4px; }
code { font-family: "Cascadia Mono", "SF Mono", Menlo, monospace; font-size: 0.92em; }
ul, ol { margin: 0 0 0.9em 1.2em; padding: 0; }
li { text-indent: 0; }
img { display: block; max-width: 100%; height: auto; margin: 1em auto; }
hr { border: 0; border-top: 1px solid currentColor; opacity: 0.35; margin: 1.4em 0; }
.missing-illustration { text-indent: 0; font-size: 0.9em; opacity: 0.7; }
.volume-summary { text-indent: 0; opacity: 0.85; }
.cover { margin: 0; padding: 0; text-align: center; }
.cover-inner { min-height: 92vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.8em; padding: 2em 1.4em; }
.cover-title { margin: 0; font-size: 2em; letter-spacing: 0.08em; }
.cover-subtitle { margin: 0; font-size: 1em; opacity: 0.85; text-indent: 0; }
.cover-meta { margin-top: 1.4em; font-size: 0.9em; letter-spacing: 0.12em; opacity: 0.8; text-indent: 0; }
.titlepage { text-align: left; }
.book-title { margin: 1.6em 0 0.4em; font-size: 1.9em; }
.book-subtitle { margin: 0 0 0.6em; font-size: 1.05em; opacity: 0.85; text-indent: 0; }
.book-meta { margin: 0 0 1.6em; font-size: 0.9em; letter-spacing: 0.1em; opacity: 0.8; text-indent: 0; }
.synopsis { text-indent: 0; opacity: 0.9; }
`;

/* ------------------------------- 打包 ------------------------------- */

interface TocEntry {
  title: string;
  href: string;
  children: TocEntry[];
}

function navDoc(entries: TocEntry[], novel: Novel, lang: string): string {
  const list = (items: TocEntry[]): string =>
    `<ol>${items
      .map((item) =>
        `<li><a href="${xmlAttr(item.href)}">${xmlText(item.title)}</a>${item.children.length > 0 ? list(item.children) : ""}</li>`,
      )
      .join("")}</ol>`;
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    "<!DOCTYPE html>",
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${xmlAttr(lang)}" lang="${xmlAttr(lang)}">`,
    "<head>",
    '<meta charset="utf-8"/>',
    `<title>${xmlText(novel.title)}</title>`,
    '<link rel="stylesheet" type="text/css" href="style.css"/>',
    "</head>",
    "<body>",
    '<nav epub:type="toc" id="toc">',
    list(entries),
    "</nav>",
    "</body>",
    "</html>",
  ].join("\n");
}

function ncxDoc(entries: TocEntry[], novel: Novel, lang: string): string {
  let order = 0;
  const points = (items: TocEntry[]): string =>
    items
      .map((item) => {
        order += 1;
        const playOrder = order;
        const children = item.children.length > 0 ? points(item.children) : "";
        return [
          `<navPoint id="navPoint-${playOrder}" playOrder="${playOrder}">`,
          `<navLabel><text>${xmlText(item.title)}</text></navLabel>`,
          `<content src="${xmlAttr(item.href)}"/>`,
          children,
          "</navPoint>",
        ].join("");
      })
      .join("");
  const pointsXml = points(entries);
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="' + xmlAttr(lang) + '">',
    "<head>",
    `<meta name="dtb:uid" content="urn:xxzztai:novel:${xmlAttr(novel.id)}"/>`,
    '<meta name="dtb:depth" content="2"/>',
    '<meta name="dtb:totalPageCount" content="0"/>',
    '<meta name="dtb:maxPageNumber" content="0"/>',
    "</head>",
    `<docTitle><text>${xmlText(novel.title)}</text></docTitle>`,
    `<navMap>${pointsXml}</navMap>`,
    "</ncx>",
  ].join("\n");
}

interface ManifestItem {
  id: string;
  href: string;
  mediaType: string;
  properties?: string;
  inSpine: boolean;
}

function opfDoc(options: {
  novel: Novel;
  lang: string;
  modified: string;
  manifest: ManifestItem[];
}): string {
  const { novel, lang, modified, manifest } = options;
  const metadata = [
    `<dc:identifier id="book-id">urn:xxzztai:novel:${xmlText(novel.id)}</dc:identifier>`,
    `<dc:title>${xmlText(novel.title)}</dc:title>`,
    `<dc:language>${xmlText(lang)}</dc:language>`,
    novel.author.trim() ? `<dc:creator>${xmlText(novel.author.trim())}</dc:creator>` : "",
    novel.genre.trim() ? `<dc:subject>${xmlText(novel.genre.trim())}</dc:subject>` : "",
    plainText(novel.synopsis) ? `<dc:description>${xmlText(plainText(novel.synopsis))}</dc:description>` : "",
    `<dc:date>${xmlText(modified.slice(0, 10))}</dc:date>`,
    `<meta property="dcterms:modified">${xmlText(modified)}</meta>`,
  ].filter(Boolean).join("\n    ");

  const items = manifest
    .map((item) => {
      const properties = item.properties ? ` properties="${xmlAttr(item.properties)}"` : "";
      return `<item id="${xmlAttr(item.id)}" href="${xmlAttr(item.href)}" media-type="${xmlAttr(item.mediaType)}"${properties}/>`;
    })
    .join("\n    ");
  const spine = manifest
    .filter((item) => item.inSpine)
    .map((item) => `<itemref idref="${xmlAttr(item.id)}"/>`)
    .join("\n    ");

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${xmlAttr(lang)}">`,
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    `    ${metadata}`,
    "</metadata>",
    "<manifest>",
    `    ${items}`,
    "</manifest>",
    '<spine toc="ncx">',
    `    ${spine}`,
    "</spine>",
    "</package>",
  ].join("\n");
}

const CONTAINER_XML = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`;

function detectLanguage(novel: Novel, chapters: Chapter[]): string {
  const sample = [novel.title, novel.subtitle, novel.synopsis, ...chapters.slice(0, 3).map((chapter) => chapter.content)].join(" ");
  return /[\u3400-\u9fff]/.test(sample) ? "zh" : "en";
}

/**
 * 生成一本 EPUB。
 * 所选范围里一章正文都没有时返回 null —— 空书对阅读器没有意义。
 */
export async function buildEpub(input: EpubInput): Promise<EpubResult | null> {
  const { novel, scope, volumes, looseChapters, loadImage } = input;
  const now = input.now ?? new Date();

  const orderedVolumes = volumes.filter((group) => group.volume);
  const allChapters = [
    ...orderedVolumes.flatMap((group) => group.chapters),
    ...looseChapters,
  ];
  if (allChapters.length === 0) return null;

  const lang = detectLanguage(novel, allChapters);

  // 先把正文里引用到的插图一次性取出来：同一个 ID 只读一次，路径在 EPUB 内固定
  const imageHref = new Map<string, string>();
  const imageEntries: ZipEntry[] = [];
  const imageItems: ManifestItem[] = [];
  for (const chapter of allChapters) {
    const ids = chapter.content.match(/\/api\/illustrations\/([^/?#)"']+)\/image/g) ?? [];
    for (const token of ids) {
      const id = /\/api\/illustrations\/([^/?#)"']+)\/image/.exec(token)?.[1];
      if (!id || imageHref.has(id)) continue;
      const image = await loadImage(id);
      if (!image) continue;
      const ext = MIME_EXT[image.mime] ?? "png";
      const index = imageHref.size + 1;
      const name = `images/img-${pad3(index)}.${ext}`;
      imageHref.set(id, `../${name}`);
      imageEntries.push({ name: `OEBPS/${name}`, data: image.bytes });
      imageItems.push({
        id: `img-${pad3(index)}`,
        href: name,
        mediaType: image.mime in MIME_EXT ? image.mime : "image/png",
        inSpine: false,
      });
    }
  }

  const manifest: ManifestItem[] = [
    { id: "cover", href: "cover.xhtml", mediaType: "application/xhtml+xml", inSpine: true },
    { id: "titlepage", href: "text/titlepage.xhtml", mediaType: "application/xhtml+xml", inSpine: true },
    { id: "nav", href: "nav.xhtml", mediaType: "application/xhtml+xml", properties: "nav", inSpine: true },
    { id: "ncx", href: "toc.ncx", mediaType: "application/x-dtbncx+xml", inSpine: false },
    { id: "css", href: "style.css", mediaType: "text/css", inSpine: false },
  ];
  const documents: ZipEntry[] = [];
  const toc: TocEntry[] = [];

  const pushDoc = (item: ManifestItem, body: string): void => {
    manifest.push(item);
    documents.push({ name: `OEBPS/${item.href}`, data: new TextEncoder().encode(body) });
  };

  let chapterIndex = 0;
  const pushChapter = (chapter: Chapter, parent: TocEntry[]): void => {
    chapterIndex += 1;
    const id = `chapter-${pad3(chapterIndex)}`;
    const href = `text/${id}.xhtml`;
    const content = looksLikeHtml(chapter.content) ? chapter.content : textToHtml(chapter.content);
    const body = toXhtmlBody(content, (imageId) => imageHref.get(imageId) ?? null);
    pushDoc(
      { id, href, mediaType: "application/xhtml+xml", inSpine: true },
      xhtmlDoc({
        title: chapter.title,
        lang,
        epubType: "chapter",
        heading: chapter.title,
        body: body || "<p/>",
      }),
    );
    parent.push({ title: chapter.title, href, children: [] });
  };

  for (const [index, group] of orderedVolumes.entries()) {
    const id = `volume-${pad3(index + 1)}`;
    const href = `text/${id}.xhtml`;
    const entry: TocEntry = { title: group.volume.title, href, children: [] };
    pushDoc(
      { id, href, mediaType: "application/xhtml+xml", inSpine: true },
      volumeDoc(group.volume, lang),
    );
    for (const chapter of group.chapters) pushChapter(chapter, entry.children);
    toc.push(entry);
  }
  for (const chapter of looseChapters) pushChapter(chapter, toc);

  // 章节正文里的插图要在 manifest 里排在正文之后也无所谓，这里统一追加
  manifest.push(...imageItems);

  const epubFiles: ZipEntry[] = [
    { name: "mimetype", data: new TextEncoder().encode("application/epub+zip") },
    { name: "META-INF/container.xml", data: new TextEncoder().encode(CONTAINER_XML) },
    { name: "OEBPS/content.opf", data: new TextEncoder().encode(opfDoc({ novel, lang, modified: modifiedStamp(now), manifest })) },
    { name: "OEBPS/nav.xhtml", data: new TextEncoder().encode(navDoc(toc, novel, lang)) },
    { name: "OEBPS/toc.ncx", data: new TextEncoder().encode(ncxDoc(toc, novel, lang)) },
    { name: "OEBPS/style.css", data: new TextEncoder().encode(STYLE) },
    { name: "OEBPS/cover.xhtml", data: new TextEncoder().encode(coverDoc(novel, lang)) },
    { name: "OEBPS/text/titlepage.xhtml", data: new TextEncoder().encode(titlePageDoc(novel, lang)) },
    ...documents,
    ...imageEntries,
  ];

  return {
    bytes: buildZip(epubFiles, now),
    fileName: `${safeFileName(novel.title)}-${SCOPE_LABEL[scope]}-${dateStamp(now)}.epub`,
    chapterCount: allChapters.length,
    imageCount: imageHref.size,
  };
}

/** EPUB 3 要求 `dcterms:modified` 是 `CCYY-MM-DDThh:mm:ssZ`，不能带毫秒 */
function modifiedStamp(now: Date): string {
  return now.toISOString().replace(/\.\d{3}Z$/, "Z");
}
