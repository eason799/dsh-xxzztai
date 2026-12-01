/**
 * English dictionary — fact layer (setting assertions, item ledger, chapter seals)
 * and their standalone entries.
 */
import type { TranslateValue } from "../core"

export const ledger: Record<string, TranslateValue> = {
  // 入口与页面
  "设定断言": "Setting assertions",
  "作者钦定": "Author-signed",
  "作者钦定，不得矛盾": "Author-signed, must not contradict",
  "资料账本": "Fact ledger",
  "物品持有与章节封存": "Item holdings and chapter seals",
  "断言": "Assertions",
  "设定断言（作者钦定）": "Setting assertions (author-signed)",
  "作者亲手签的「某主体在某属性上是什么」。同主体同谓词、值不同的两条断言互斥，保存会被拒；自由文本设定之间仍不比对。":
    "Facts you sign yourself — \"this subject has this value on this attribute\". Two assertions on the same subject and predicate with different values are mutually exclusive, so the second save is refused; free-text settings are still not compared.",
  "断言的用处不止「存档」：写每一章时它会随上下文注入，标明「不得与之矛盾」；档案抽取后，角色 / 地点状态还会与它核对一次。":
    "Assertions are more than an archive: every chapter's context carries them marked \"must not contradict\", and after archive extraction the chapter's character and place states are reconciled against them.",
  "写这一章时它们会随上下文注入，标着「不得与之矛盾」。同主体同谓词、值不同的两条互斥，保存会被拒。":
    "They ride along with every chapter's context, marked \"must not contradict\". Two assertions on the same subject and predicate with different values exclude each other, and the second save is refused.",

  // 物品账本
  "物品账本": "Item ledger",
  "只记「谁在第几章拿到 / 丢掉什么」，持有量按章序实时累加；写第 N 章时只投影第 N 章之前的部分。":
    "It records who gained or lost what, in which chapter; holdings are summed by chapter order and only projected up to the chapter being written.",
  "物品账本记「谁在第几章拿到 / 丢掉什么」，封存记「定稿那一刻的正文长什么样」。两样都只增不改，都能回到原文核对。":
    "The item ledger records who gained or lost what and where; seals record what the text looked like when it was finalized. Both are append-only and both trace back to the prose.",
  "此刻的持有（全书最新）": "Held right now (latest in the book)",
  "还没有任何持有记录。先登记「谁在第几章拿到了什么」，重复获得检查才有账可查。":
    "No holdings yet. Record who gained what in which chapter first, otherwise the re-acquisition check has nothing to compare against.",
  "如：玄铁剑": "e.g. black iron sword",
  "持有人": "Holder",
  "选角色卡或自写": "Pick a character card or type a name",
  "动作": "Action",
  "数量": "Quantity",
  "获得": "Gain",
  "失去": "Lose",
  "记下这笔": "Record this entry",
  "备注（可选）": "Note (optional)",
  "「失去」不会凭空抹账：数量超过此前持有量会被拒（409），先补获得记录。":
    "Losing more than the ledger says the holder has is refused (409); add a gain entry first — the ledger will not absorb a negative balance.",
  "发生在哪一章（可选）": "Chapter (optional)",
  "不锚定章节（补录，按最早计入）": "No chapter (backfill, counted from the start)",
  "锚定后必须抄一句该章正文：账本要能回到原文核对；补录旧事可以不锚定。":
    "With a chapter you must quote a line from it, so the entry can be traced back; old backfilled events may skip the anchor.",
  "未锚定章节": "No chapter",
  "物品名和持有人都要填": "Item name and holder are both required",
  "锚定章节要抄一句正文原文": "An anchored chapter needs a verbatim quote",
  "物品记录已写入": "Item entry saved",
  "物品记录没有通过校验": "Item entry rejected",
  "物品记录已删除": "Item entry deleted",

  // 章节封存
  "章节封存版本": "Chapter seals",
  "封存是定稿那一刻的正文快照：入库即算 sha256，之后不能改、不能删；改稿后再封一次，旧的那一份留着当证据。":
    "A seal is a snapshot of the text at the moment it was finalized: hashed with sha256 on write, never edited or deleted; re-seal after a rewrite and the old one stays as evidence.",
  "还没有封存。挑一章已定稿的正文封一份，之后正文再改，也能证明当时那一版长什么样。":
    "Nothing sealed yet. Seal a finalized chapter, and even after later rewrites you can still show what that version looked like.",
  "（章节已删除）": "(chapter deleted)",
  "哈希一致": "Hash matches",
  "内容被改过": "Content altered",
  "查看与校验": "Open and verify",
  "复算哈希一致：封存没被改过": "Recomputed hash matches: the seal is untouched",
  "复算哈希不一致：封存被改过": "Recomputed hash differs: the seal was altered",
  "就是当前正文": "Same as current text",
  "正文此后改过": "Text changed since",
  "章节已不存在": "Chapter no longer exists",
  "正文最近更新 {time}": "Text last updated {time}",
  "封存哪一章": "Which chapter to seal",
  "内容与上一份完全相同会被拒（409）：封存用来标记「这一版定稿」，不是打卡。":
    "Identical content is refused (409): a seal marks a finalized version, it is not a check-in.",
  "如：三审后定稿": "e.g. finalized after third review",
  "封存这一版": "Seal this version",
  "先选一章": "Pick a chapter first",
  "已封存这一版": "Version sealed",
  "没有封存": "Nothing sealed",
  "读取封存失败": "Could not read the seal",
}
