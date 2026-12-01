/**
 * 改稿影响面（纯函数，禁止 node:sqlite / server 依赖）
 *
 * 为什么要有它：改了第 3 章一句「他死在北境」，第 4–60 章的档案全会被标过期，
 * 作者能看到的只有左栏一个「已过期 57」的计数——他既不知道这 57 章里有多少已经发布，
 * 也不知道本章自己的档案、埋在这一章的伏笔、挂在这一章的正典事件都还压在旧正文上。
 * 于是「改稿」变成一次赌博：要么全量重抽（几十次模型调用），要么装作没改。
 *
 * 这里只回答一件事：**改这一章，谁还停在旧正文上**。只读投影，不写库、不改正文、不调模型。
 * 处置权留给作者：重抽哪些章、哪条伏笔要重接，都从这份清单上点。
 */
import type { Chapter, EmergenceEvent, Foreshadow, ID, StoryArchive } from "@/lib/types";

/** 一条待复核的「旧正文残留」：数字与列表都直接给 UI，不在这里拼中文句子。 */
export interface EditImpact {
  chapterId: ID;
  /** 全书 1-based 序号 */
  index: number;
  /** 本章自己的档案（改稿后会被标过期；没有档案时为 null） */
  ownArchive: {
    status: StoryArchive["status"];
    openConflicts: number;
    /** 本章档案里记下的硬事实条数——它们全部来自旧正文 */
    facts: {
      characterStates: number;
      settingStates: number;
      ledger: number;
      timeline: number;
      knowledge: number;
      knowledgeUse: number;
    };
  } | null;
  downstream: {
    /** 后续章节总数（按全书序号） */
    chapters: number;
    /** 其中已定稿 */
    done: number;
    /** 其中已标记发布（已经给读者看过，改动最容易穿帮） */
    published: number;
    /** 其中已有档案 */
    archived: number;
    /** 其中档案已过期（正文改过、还没重抽） */
    staleArchives: number;
    /** 其中档案仍是最新（本条不该出现，出现说明过期标记没传播下去） */
    freshArchives: number;
    /** 后续档案里待确认冲突总数（旧冲突可能因改稿自愈，也可能变成冤案） */
    openConflicts: number;
  };
  /** 埋设或回收在本章的伏笔（改稿可能让依据消失） */
  foreshadows: { planted: string[]; paid: string[] };
  /** 挂在本章的已登记正典事件条数 */
  canonEvents: number;
  /** 需要重抽的章（本章 + 后续过期档案），按全书序号；只收有正文的章 */
  staleChapterIds: ID[];
}

interface ImpactInput {
  chapterId: ID;
  chapters: Chapter[];
  archives: StoryArchive[];
  foreshadows: Foreshadow[];
  events: EmergenceEvent[];
  chapterIndexById: Map<ID, number>;
}

/** 只按字数判断「有没有正文」：影响面接口不拉整本正文，重抽到空章只会白烧一次模型 */
const hasProse = (chapter: Chapter): boolean => chapter.wordCount > 0;

const openConflictsOf = (archive: StoryArchive): number =>
  archive.conflicts.filter((item) => (item.resolution ?? "pending") === "pending").length;

export function computeEditImpact({
  chapterId,
  chapters,
  archives,
  foreshadows,
  events,
  chapterIndexById,
}: ImpactInput): EditImpact {
  const index = chapterIndexById.get(chapterId) ?? 0;
  const byChapter = new Map<ID, StoryArchive>();
  for (const archive of archives) {
    if (archive.chapterId) byChapter.set(archive.chapterId, archive);
  }
  const own = byChapter.get(chapterId) ?? null;

  // 后续章一律按全书序号排：档案里的 order_index 是写入时的快照，插章 / 拆卷之后不可信
  const later = chapters
    .flatMap((chapter) => {
      const position = chapterIndexById.get(chapter.id);
      if (position === undefined || position <= index) return [];
      return [{ chapter, position }];
    })
    .sort((left, right) => left.position - right.position);

  const downstream = {
    chapters: later.length,
    done: 0,
    published: 0,
    archived: 0,
    staleArchives: 0,
    freshArchives: 0,
    openConflicts: 0,
  };
  const staleChapterIds: ID[] = [];
  // 本章自己的档案：正文一改就会被标过期，这里先算进来，重抽时连它一起排
  const self = chapters.find((chapter) => chapter.id === chapterId);
  if (own?.status === "stale" && self && hasProse(self)) staleChapterIds.push(chapterId);
  for (const { chapter } of later) {
    if (chapter.status === "done") downstream.done += 1;
    if ((chapter.publishedAt ?? "").trim() !== "") downstream.published += 1;
    const archive = byChapter.get(chapter.id);
    if (!archive) continue;
    downstream.archived += 1;
    if (archive.status === "stale") {
      downstream.staleArchives += 1;
      if (hasProse(chapter)) staleChapterIds.push(chapter.id);
    } else {
      downstream.freshArchives += 1;
    }
    downstream.openConflicts += openConflictsOf(archive);
  }

  const planted: string[] = [];
  const paid: string[] = [];
  for (const foreshadow of foreshadows) {
    if (foreshadow.plantedChapterId === chapterId) planted.push(foreshadow.title);
    if (foreshadow.payoffChapterId === chapterId) paid.push(foreshadow.title);
  }

  return {
    chapterId,
    index,
    ownArchive: own
      ? {
          status: own.status,
          openConflicts: openConflictsOf(own),
          facts: {
            characterStates: own.characterStates.length,
            settingStates: own.settingStates.length,
            ledger: own.ledger.length,
            timeline: own.timeline.length,
            knowledge: (own.knowledge ?? []).length,
            knowledgeUse: (own.knowledgeUse ?? []).length,
          },
        }
      : null,
    downstream,
    foreshadows: { planted, paid },
    canonEvents: events.filter((event) => event.chapterId === chapterId).length,
    staleChapterIds,
  };
}

/** 有内容要复核吗：全零时 UI 不必显示这张卡。 */
export function editImpactIsEmpty(impact: EditImpact): boolean {
  return impact.ownArchive === null
    && impact.downstream.chapters === 0
    && impact.foreshadows.planted.length === 0
    && impact.foreshadows.paid.length === 0
    && impact.canonEvents === 0;
}
