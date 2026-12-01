/**
 * 章节封存版本数据层。
 *
 * 只提供「写一次、读多次」：没有 update、没有 delete。同一章可以封多份（改稿后再封），
 * 最新一份生效，旧的不删也不改——「不可变」是靠只增不改 + 入库哈希复算这两个事实成立的，
 * 不是靠一句注释。
 */
import { s } from "./shared"
import { all, get, nowIso, run } from "@/lib/db"
import { uid } from "@/lib/ui/cn"
import type { ChapterSeal, ID } from "@/lib/types"

function sealFromRow(r: Record<string, unknown>): ChapterSeal {
  return {
    id: s(r.id),
    novelId: s(r.novel_id),
    chapterId: r.chapter_id ? s(r.chapter_id) : null,
    chapterTitle: s(r.chapter_title),
    content: s(r.content),
    contentHash: s(r.content_hash),
    wordCount: Number(r.word_count ?? 0),
    note: s(r.note),
    sealedAt: s(r.sealed_at),
  };
}

export function listChapterSeals(novelId: ID): ChapterSeal[] {
  return all<Record<string, unknown>>(
    "SELECT * FROM chapter_seals WHERE novel_id = ? ORDER BY sealed_at DESC, id DESC",
    [novelId],
  ).map(sealFromRow);
}

export function getChapterSeal(id: ID): ChapterSeal | undefined {
  const row = get<Record<string, unknown>>("SELECT * FROM chapter_seals WHERE id = ?", [id]);
  return row ? sealFromRow(row) : undefined;
}

/** 某一章最新的封存（改稿后再封，只有最新一份代表「当前生效的定稿」） */
export function latestSealForChapter(chapterId: ID): ChapterSeal | undefined {
  const row = get<Record<string, unknown>>(
    "SELECT * FROM chapter_seals WHERE chapter_id = ? ORDER BY sealed_at DESC, id DESC LIMIT 1",
    [chapterId],
  );
  return row ? sealFromRow(row) : undefined;
}

export function insertChapterSeal(input: {
  novelId: ID;
  chapterId: ID | null;
  chapterTitle: string;
  content: string;
  contentHash: string;
  wordCount: number;
  note: string;
}): ChapterSeal {
  const sealedAt = nowIso();
  const data: ChapterSeal = {
    id: uid("seal"),
    novelId: input.novelId,
    chapterId: input.chapterId,
    chapterTitle: input.chapterTitle,
    content: input.content,
    contentHash: input.contentHash,
    wordCount: input.wordCount,
    note: input.note,
    sealedAt,
  };
  run(
    `INSERT INTO chapter_seals (id,novel_id,chapter_id,chapter_title,content,content_hash,word_count,note,sealed_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [data.id, data.novelId, data.chapterId, data.chapterTitle, data.content, data.contentHash, data.wordCount, data.note, sealedAt],
  );
  return data;
}
