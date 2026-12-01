/**
 * 插图提示词：把「选中的正文段落」变成可复现的画面描述。
 * 一致性靠三样东西：全书统一画风 + 角色外貌锚点 + 章信息；不额外调用文本模型。
 */
import type { Character, IllustrationAspect } from "@/lib/types";
import { illustrationSize } from "@/lib/illustrations/aspect";

const MAX_SOURCE = 1600;

function compact(value: string | undefined | null, limit = 400): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

/** 段落里实际点名的角色才进提示词，避免把无关角色画进去。 */
export function charactersInText(characters: Character[], text: string): Character[] {
  if (!text) return [];
  return characters.filter((character) => {
    const names = [character.name, ...(character.aliases ?? [])].filter(Boolean);
    return names.some((name) => name.length >= 2 && text.includes(name));
  });
}

export function characterAnchor(character: Character): string {
  const bits = [
    character.name,
    compact(character.identity, 120),
    compact(character.appearance, 260),
  ].filter(Boolean);
  return bits.join("；");
}

export function buildIllustrationPrompt(input: {
  sourceText: string;
  chapterTitle: string;
  chapterNo: number;
  characters: Character[];
  style: string;
  /** 画幅比例；缺省按方形 */
  aspect?: IllustrationAspect;
}): { prompt: string; negativePrompt: string; usedCharacters: Character[] } {
  const source = compact(input.sourceText, MAX_SOURCE);
  const named = charactersInText(input.characters, source);
  const anchors = named.map(characterAnchor).filter(Boolean);
  const size = illustrationSize(input.aspect);
  const parts: string[] = [];
  parts.push("一幅用于中文小说的叙事插画，只表现下面这段文字里已经发生的一个瞬间。");
  parts.push(`正文片段：${source}`);
  if (input.chapterTitle.trim()) {
    parts.push(`所在章节：第 ${input.chapterNo} 章 · ${input.chapterTitle.trim()}`);
  }
  if (anchors.length) {
    parts.push(`角色外貌锚点（必须与文字一致，不要换脸、不要加人）：\n- ${anchors.join("\n- ")}`);
  }
  parts.push(`构图要求：单幅完整画面，${size.composition}；光影方向一致，层次分明；不出现分格、拼贴、边框。`);
  parts.push(
    "禁止：画面内任何文字、字幕、水印、签名、logo；不要添加正文里没有的物件（例如现代手机、汽车），正文写到的必须画出来。",
  );
  parts.push(`画风：${input.style.trim() || "电影感叙事插画，主体清晰，环境光影统一"}`);
  return {
    prompt: parts.join("\n"),
    negativePrompt: "文字，字幕，水印，签名，logo，边框，拼贴，分格，多余人物，换脸，现代服饰，低清晰度",
    usedCharacters: named,
  };
}
