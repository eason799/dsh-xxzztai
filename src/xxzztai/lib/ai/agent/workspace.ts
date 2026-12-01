import * as repo from "@/lib/repo"
import { flattenChapters, isAiVisibleAtChapter } from "@/lib/ai/context"
import { candidateContext } from "./context"
import { chapterRecall } from "./recall"
import { chapterReadPage, TOOL_RECEIPT_LIMIT } from "./read-page"
import { patchSchemas } from "./schema"
import { cardKinds } from "./tools"
import { visibleEntity } from "./store"
import { ENTITY_LABEL, isChapterOperation, type AgentRequest, type AgentRun, type EntityKind, type Fields } from "./types"
import type { ContextConfig, Novel } from "@/lib/types"
import type { z } from "zod"
import type { readSchema, searchSchema } from "./tools"

export function openWorkspace(novel: Novel, request: AgentRequest, config: ContextConfig, run: AgentRun, prior?: AgentRun) {
  const chapters = flattenChapters(novel.id, false)
  const chapterIndex = chapters.find(entry => entry.chapter.id === run.chapterId)?.index ?? null
  const observed = new Map<string, Fields | null>()
  const materials = new Map<string, unknown>()
  const chapterPages = new Map<string, number>()
  const readBodies = new Map<string, { content: string; ranges: [number, number][] }>()
  /**
   * 写手侧的精简提醒（L0 硬契约 / 正典事件 / 前情摘要）。
   * 只在真的要写正文时才建，按章号缓存一次：不写章的运行不该为它扫一遍库。
   */
  const recallCache = new Map<string, string>()
  function recall(chapterId: string): string {
    const cached = recallCache.get(chapterId)
    if (cached !== undefined) return cached
    const text = chapterRecall({ novelId: novel.id, chapterId, config })
    recallCache.set(chapterId, text)
    return text
  }
  const visibleKinds: Partial<Record<EntityKind, boolean>> = {
    character: config.includeCharacters, world: config.includeWorld, location: config.includeWorld,
    foreshadow: config.includeForeshadows, axiom: config.includeAxioms, outline: config.includeNovelOutline,
    "volume-outline": config.includeVolumeOutline, blueprint: config.includeChapterBlueprint,
  }
  const mentioned = (kind: string, id: string) => request.mentions?.some(mention => mention.type === kind && mention.id === id) ?? false
  function permitted(kind: EntityKind, id?: string) {
    if (visibleKinds[kind] === false && !(id && mentioned(kind, id))) {
      throw new Error("该类资料已在上下文设置中关闭，请开启或明确引用后再读")
    }
  }
  function candidate(kind: EntityKind, id: string) {
    return run.changes.find(change => change.id === id && change.kind === kind && change.state === "pending" && !isChapterOperation(change))
      ?? prior?.changes.find(change => change.id === id && change.kind === kind && change.state === "pending" && !isChapterOperation(change))
  }
  /**
   * 某章当前待审的正文候选（按章节 id 找，不是按候选 id）。
   * 同一章再改一次时必须接在这份候选之后；接在已保存正文上会把上一稿悄悄抹掉。
   */
  function chapterCandidate(id: string) {
    const match = (change: (typeof run.changes)[number]) =>
      change.kind === "chapter" && change.targetId === id && change.state === "pending"
      && !isChapterOperation(change) && !change.op && typeof change.after.content === "string"
    return run.changes.find(match) ?? prior?.changes.find(match)
  }
  function chapterDraft(id: string): Fields | undefined {
    const batchEntry = run.changes.find(change => change.state === "pending" &&
      change.chapterBatch?.entries.some(entry => entry.before.id === id))
      ?.chapterBatch?.entries.find(entry => entry.before.id === id)
    const prose = run.changes.find(change => change.kind === "chapter" && change.targetId === id &&
      change.state === "pending" && !isChapterOperation(change) && !change.op && typeof change.after.content === "string")
    return batchEntry ? { ...batchEntry.after, pendingBatch: true } : prose ? { ...prose.after, pendingProse: true } : undefined
  }
  function reviewedChapterBody(id: string) {
    const current = String(chapterDraft(id)?.content ?? observed.get(`chapter:${id}`)?.content ?? "")
    const read = readBodies.get(id)
    return read?.content === current && (chapterPages.get(id) ?? -1) >= current.length ? current : undefined
  }
  function read(kind: EntityKind, id: string): Fields | null {
    permitted(kind, id)
    const draft = candidate(kind, id)
    if (draft) {
      const row = { ...candidateContext(draft), id, targetId: draft.targetId, pendingDelete: Boolean(draft.op) }
      observed.set(`${kind}:${id}`, row)
      return row
    }
    if (kind === "blueprint" && run.changes.some(change =>
      change.id === id && change.kind === "chapter" && !change.targetId && change.state === "pending")) {
      observed.set(`blueprint:${id}`, null)
      return null
    }
    const explicit = mentioned(kind, id)
    const saved = visibleEntity(kind, id, novel.id, chapterIndex, explicit)
    observed.set(`${kind}:${id}`, saved)
    if (!saved) return null
    const snapshot = request.snapshot
    const pending = kind === "chapter" ? chapterDraft(id) : undefined
    const row = pending ? { ...saved, ...pending }
      : snapshot?.id === id && snapshot.kind === kind
      ? { ...saved, ...Object.fromEntries(Object.entries(snapshot.fields).filter(([key]) => Object.hasOwn(patchSchemas[kind].shape, key))) }
      : saved
    if (!run.references.some(reference => reference.kind === kind && reference.id === id)) {
      run.references.push({ kind, id, title: String(row.title || row.name || ENTITY_LABEL[kind]) })
    }
    materials.set(`${kind}:${id}`, row)
    return row
  }

  function cards(kind: (typeof cardKinds)[number]) {
    const rows = kind === "character" ? repo.listCharacters(novel.id) : kind === "location" ? repo.listLocations(novel.id)
      : kind === "world" ? repo.listWorld(novel.id) : kind === "axiom" ? repo.listAxioms(novel.id) : repo.listForeshadows(novel.id)
    return rows.filter(row => (visibleKinds[kind] || mentioned(kind, row.id)) &&
      (!("aiVisible" in row) || isAiVisibleAtChapter(row, chapterIndex, mentioned(kind, row.id))))
  }

  function search({ kind, query, offset, limit }: z.infer<typeof searchSchema>) {
    if (!kind) {
      const volumes = repo.listVolumes(novel.id)
      const current = chapters.find(entry => entry.chapter.id === run.chapterId)
      const next = current && chapters.find(entry => entry.index === current.index + 1)
      return {
        book: { id: novel.id, title: novel.title, synopsis: novel.synopsis.slice(0, 500), pov: novel.pov },
        volumes: volumes.slice(offset, offset + limit).map(({ id, title }) => ({ id, title })),
        nextOffset: offset + limit < volumes.length ? offset + limit : null,
        chapterCount: chapters.length, currentChapter: current && { id: current.chapter.id, title: current.chapter.title, volumeId: current.chapter.volumeId },
        nextChapter: next && { id: next.chapter.id, title: next.chapter.title, volumeId: next.chapter.volumeId },
      }
    }
    const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase()
    const term = normalize(query ?? "")
    const rows = kind === "chapter" ? chapters.map(({ chapter }) => chapter) : cards(kind)
    const chapterIndexOf = (id: string) => chapters.find(entry => entry.chapter.id === id)?.index
    /** 当前章节之后的章节只在目录里标出来，不当作本章已知的资料。 */
    const isAfterCurrent = (id: string) => {
      if (kind !== "chapter" || chapterIndex === null) return false
      const at = chapterIndexOf(id)
      return at !== undefined && at > chapterIndex
    }
    const matches = rows.flatMap(row => {
      const title = "name" in row ? row.name : row.title
      const aliases = "aliases" in row ? row.aliases : []
      if (term && ![title, ...aliases].some(value => normalize(value).includes(term))) return []
      return [{
        id: row.id, title, aliases: aliases.slice(0, 5),
        ...("volumeId" in row ? { volumeId: row.volumeId, orderIndex: row.orderIndex, words: row.wordCount } : {}),
        ...(isAfterCurrent(row.id) ? { afterCurrent: true } : {}),
        ...("identity" in row ? { summary: row.identity.slice(0, 150) }
          : "summary" in row ? { summary: row.summary.slice(0, 150) } : {}),
      }]
    })
    const later = matches.filter(match => "afterCurrent" in match).length
    return {
      items: matches.slice(offset, offset + limit), total: matches.length,
      ...(later ? { afterCurrentCount: later, note: "标了 afterCurrent 的是当前章节之后的正文，只能当作后文参考，不要当成这一章已经发生或角色已知的事。" } : {}),
      nextOffset: offset + limit < matches.length ? offset + limit : null,
    }
  }

  function readPage({ kind, id, offset, limit, field }: z.infer<typeof readSchema>): Fields {
    let row: Fields | null
    if (kind === "archive") {
      const chapterId = repo.getArchive(id)?.chapterId ?? id
      const chapter = chapters.find(entry => entry.chapter.id === chapterId)
      const archive = chapter && repo.getArchiveByChapter(chapter.chapter.id)
      const explicit = mentioned("archive", id) || Boolean(archive && mentioned("archive", archive.id))
      if (!config.includeArchives && !explicit) throw new Error("故事档案已在上下文设置中关闭")
      if (!chapter) throw new Error("章节不属于该作品")
      if ((chapterIndex === null || chapter.index >= chapterIndex) && !explicit) throw new Error("不能读取当前章节之后的故事档案")
      row = archive ? { ...archive, title: chapter.chapter.title } : null
      if (row) materials.set(`archive:${id}`, row)
    } else {
      row = read(kind, id)
    }
    /**
     * 章节正文不设读取上界：作者要核对全书走向时确实需要翻后文。
     * 但后文必须是「带标注的后文」——读到当前章节之后的章节时显式标出来，
     * 免得模型把结局当成这一章的事实写进续写与人物认知。
     */
    let afterCurrent = false
    if (row && kind === "chapter") {
      const at = chapters.find(entry => entry.chapter.id === id)?.index
      afterCurrent = at !== undefined && chapterIndex !== null && at > chapterIndex && !mentioned("chapter", id)
    }
    if (!row) return { kind, id, missing: true,
      ...(["blueprint", "outline", "volume-outline"].includes(kind) ? { canWrite: true } : {}) }
    if (field && !Object.hasOwn(row, field)) throw new Error("此资料没有指定字段")
    if (!field && kind !== "chapter" && JSON.stringify(row).length <= TOOL_RECEIPT_LIMIT) return { ...row, id }

    const key = field ?? (kind === "archive" ? "chapterSummary" : "content")
    if (!Object.hasOwn(row, key)) {
      return { id, title: row.title ?? row.name, fields: Object.keys(row), nextOffset: null }
    }
    const content = typeof row[key] === "string" ? row[key] : JSON.stringify(row[key])
    const { content: _content, ...metadata } = row
    const page = chapterReadPage({ id, title: row.title ?? row.name, wordCount: row.wordCount,
      ...(kind === "chapter" && !field ? metadata : { field: key, fields: Object.keys(row) }), content }, offset, limit)
    if (kind === "chapter" && (!field || field === "content")) {
      const previous = readBodies.get(id)
      const ranges = previous?.content === content && chapterPages.has(id) ? previous.ranges : []
      const start = Number(page.contentOffset)
      const ordered = [...ranges, [start, start + String(page.content).length] as [number, number]].sort((a, b) => a[0] - b[0])
      const joined: [number, number][] = []
      for (const [from, to] of ordered) {
        const last = joined.at(-1)
        if (last && from <= last[1]) last[1] = Math.max(last[1], to)
        else joined.push([from, to])
      }
      const readThrough = joined[0]?.[0] === 0 ? joined[0][1] : 0
      readBodies.set(id, { content, ranges: joined })
      chapterPages.set(id, readThrough)
      if (readThrough < content.length) { page.nextOffset = readThrough; page.truncated = true }
      else { page.nextOffset = null; page.truncated = false }
    }
    return afterCurrent
      ? { ...page, afterCurrent: true, notice: "这是当前章节之后的正文。可以用于核对后文走向，但不要把它当作这一章已经发生、或角色此刻已知的事；回答里引用时说明是后文。" }
      : page
  }

  function outlineTitle(kind: EntityKind, id: string) {
    if (kind === "blueprint") return chapters.find(({ chapter }) => chapter.id === id)?.chapter.title ?? candidate("chapter", id)?.title ?? ""
    if (kind === "volume-outline") return repo.getVolume(id)?.title ?? ""
    return kind === "outline" ? novel.title : ""
  }

  return { outlineTitle, chapterIndex, chapters, candidate, chapterCandidate, observed, materials, chapterPages, reviewedChapterBody, permitted, mentioned, read, readPage, search, cards, recall }
}

export type Workspace = ReturnType<typeof openWorkspace>
