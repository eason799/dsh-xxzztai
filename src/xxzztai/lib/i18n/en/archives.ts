import type { TranslateValue } from "../core"

/** Archives copy: chapter archives, manual editor, novel overview and block diff. */
export const archives: Record<string, TranslateValue> = {
  // 档案详情
  "没有关联章节，无法重新提取": "No linked chapter to re-extract",
  "档案已更新，保留了你的手动修改": "Archive updated; your manual edits were kept",
  "有 {count} 处档案与正文不一致，已列入「待确认冲突」。如果你的校订是对的，记得同步修改正文。":
    "{count} archive entries no longer match the manuscript and are listed under \"Conflicts to review\". If your correction is right, update the manuscript to match.",
  "只补充了正文里新增的事实。": "Only new facts from the manuscript were added.",
  "档案已重新提取": "Archive re-extracted",
  "重新提取失败": "Couldn't re-extract the archive",
  "提取档案时发生错误": "Something went wrong while extracting archives",
  "本章档案已删除": "Chapter archive deleted",
  "删除档案失败": "Couldn't delete the archive",
  "已标记：保留档案记录": "Marked: keeping the archive record",
  "已标记：改为以正文为准": "Marked: following the manuscript",
  "档案会保留这条记录。请同步修改正文，让正文与档案一致；之后重新提取也不会覆盖你手动改过的内容。":
    "The archive keeps this entry. Update the manuscript to match it; re-extracting later won't overwrite what you edited by hand.",
  "请点「编辑」改正档案里的这一条。手动改过的档案在重新提取时会被保留，所以只改正文不会自动纠正它。":
    "Click \"Edit\" to fix this entry in the archive. Hand-edited archives survive re-extraction, so changing only the manuscript won't correct it automatically.",
  "第 {n} 章": "Chapter {n}",
  "{words} 正文": "{words} characters",
  "AI 提取": "AI-extracted",
  "手动维护": "Maintained by hand",
  "更新于 {time}": "Updated {time}",
  "重新提取": "Re-extract",
  "你手动校订过这份档案。重新提取会保留你的修改，只补充正文里新增的事实；如果你改的是事实（比如人数、物品、时间），请同步修改正文，否则会被列为「待确认冲突」，后续章节的 AI 也可能读到前后矛盾的信息。":
    "You've edited this archive by hand. Re-extracting keeps your changes and adds only new facts from the manuscript. If you changed a fact (a headcount, an item, a time), update the manuscript too—otherwise it's listed under \"Conflicts to review\", and later chapters' AI may read contradictory details.",
  "本章正文在此档案生成后被修改过，档案可能已过期。建议重新提取，避免后续章节沿用旧事实。":
    "The manuscript changed after this archive was generated, so it may be out of date. Re-extract it so later chapters don't carry stale facts.",
  "待确认冲突 {count} 项": { one: "{count} conflict to review", other: "{count} conflicts to review" },
  "档案与正文表述不一致，需要人来裁决，AI 不自行取舍。":
    "The archive and the manuscript disagree. A person decides; the AI won't choose for you.",
  "查看处理方式": "See how to resolve",
  "未命名冲突": "Untitled conflict",

  // 本章 / 角色 / 设定 / 总账 / 时间线
  "本章档案": "Chapter archive",
  "只记录正文里写过的事，不补推断。": "Only what the manuscript states—no inferences.",
  "本章还没有事实摘要。": "No fact summary for this chapter yet.",
  "角色档案": "Character archive",
  "角色名 · 本章结束时的状态 · 本章发生的变化": "Character · state at chapter end · what changed",
  "本章没有角色状态记录。": "No character states recorded for this chapter.",
  "状态未记录": "State not recorded",
  "不进提示词": "Not sent to the AI",
  "占位（在场/被牵动）或抄自角色卡的全书终态，不会注入提示词。改写成这一章结束时的具体状态，后续章节才会用上它。":
    "Placeholder wording (present / affected) or a copy of the card's book-ending state is never injected into the prompt. Rewrite it as this chapter's concrete end state and later chapters will use it.",
  "变化：{changes}": "Changes: {changes}",
  "设定档案": "Codex archive",
  "设定名 · 本章被推进或改变的部分": "Codex entry · what this chapter advanced or changed",
  "本章没有设定变动记录。": "No setting changes recorded for this chapter.",
  "人物总账": "Character ledger",
  "人情、债务、代价的收支与结余": "Favors, debts, and costs: what came in, went out, and remains",
  "本章没有账目变化。": "No ledger changes for this chapter.",
  "项目": "Item",
  "变化": "Change",
  "结余": "Balance",
  "时间线": "Timeline",
  "故事内时间 · 发生的事": "Story time · what happened",
  "本章没有时间线记录。": "No timeline entries for this chapter.",
  "伏笔状态": "Foreshadowing status",
  "本章涉及的伏笔与推进情况": "Foreshadowing touched in this chapter and how far it moved",

  // 删除 / 冲突处理
  "删除本章档案？": "Delete this chapter's archive?",
  "「{title}」的档案会被删除，正文不会受影响。此操作不可撤销。":
    "The archive for \"{title}\" will be deleted. The manuscript is untouched. This can't be undone.",
  "冲突处理方式": "Handling conflicts",
  "档案与正文冲突时，程序不替你做判断。两种处理方式都只做登记，不会自动改稿：":
    "When the archive and the manuscript disagree, the app doesn't decide for you. Both options only record a choice—neither rewrites anything:",
  "保留档案记录": "Keep the archive record",
  "认定档案是对的：后续按档案事实继续写，回头再决定是否修正正文。":
    "Treat the archive as right: keep writing from its facts and decide later whether to fix the manuscript.",
  "改为以正文为准": "Follow the manuscript instead",
  "认定正文是对的：请手动编辑档案，或改完正文后重新提取，让档案与正文一致。":
    "Treat the manuscript as right: edit the archive by hand, or fix the manuscript and re-extract so the two match.",
  "裁决会写进这份档案；已裁决的条目在重新提取时保留裁决状态，不会被新冲突覆盖。":
    "Rulings are written into this archive; decided items keep their ruling when you re-extract and aren't overwritten by new conflicts.",
  "冲突已全部裁决": "All conflicts ruled on",
  "按档案": "Per archive",
  "按正文": "Per manuscript",
  "已登记：按档案事实继续写，记得回头改正文。":
    "Recorded: keep writing from the archive's facts, and remember to fix the manuscript later.",
  "已登记：以正文为准，请点「编辑」修正档案这一条。":
    "Recorded: the manuscript wins—use Edit to correct this line in the archive.",
  "标记失败": "Couldn't record the ruling",

  // 手动编辑
  "删除这一行": "Delete this row",
  "档案已更新": "Archive updated",
  "重新提取时会保留你的修改。如果改的是事实，记得同步修改正文，让两边保持一致。":
    "Re-extracting keeps your edits. If you changed a fact, update the manuscript too so both stay in sync.",
  "保存档案失败": "Couldn't save the archive",
  "手动编辑本章档案": "Edit this chapter's archive",
  "没有可编辑的档案。": "There's no archive to edit.",
  "手动修正只改档案本身，不会改动正文；保存后该章档案不再标记为过期。":
    "Manual edits change only the archive, never the manuscript. After saving, this chapter's archive is no longer marked as out of date.",
  "本章档案（事实摘要）": "Chapter archive (fact summary)",
  "只记录正文里写过的事实，不要补充推断。":
    "Record only facts stated in the manuscript; don't add inferences.",
  "角色名": "Character",
  "位置/伤势/心态": "Location / injuries / state of mind",
  "本章发生了什么": "What happened in this chapter",
  "添加角色状态": "Add character state",
  "设定名": "Codex entry",
  "本章状态": "Status this chapter",
  "添加设定状态": "Add setting state",
  "项目 · 本章变化 · 结余 · 备注（如渡钱、人情债）":
    "Item · change this chapter · balance · notes (e.g. passage fare, a debt of honor)",
  "添加账目": "Add ledger entry",
  "时间点": "Time",
  "如：入夜后两刻": "e.g. two quarters after nightfall",
  "事件": "Event",
  "添加时间线": "Add timeline entry",
  "伏笔": "Foreshadowing",
  "伏笔 · 本章状态 · 说明": "Foreshadowing · status this chapter · notes",
  "添加伏笔记录": "Add foreshadowing entry",
  "本章没有伏笔记录。": "No foreshadowing recorded for this chapter.",
  "待确认冲突": "Conflicts to review",
  "主题 · 冲突说明；在详情页裁决过的条目会保留「按档案 / 按正文」的裁决状态。":
    "Topic · what disagrees. Items you ruled on in the detail view keep their per-archive / per-manuscript ruling.",
  "冲突主题": "Conflict topic",
  "添加冲突项": "Add conflict",
  "本章没有待确认冲突。": "No conflicts to review for this chapter.",

  // 已删章节的档案（孤儿档案）
  "已删除章节的档案": "Archives of deleted chapters",
  "章节已删除": "Chapter deleted",
  "这份档案原本关联的章节已被删除，档案本身保留在这里；可以查看，也可以直接删除。":
    "The chapter this archive belonged to was deleted. The archive stays here—you can review it or delete it.",

  // 作品概览
  "未分卷": "Unassigned",
  "作品不存在或已被删除": "This work doesn't exist or was deleted",
  "检查一下书架，这本书也许已经被移除了。": "Check your library—the book may have been removed.",
  "最近更新 {time}": "Updated {time}",
  "还没有写简介。点右侧「编辑信息」补上一句话，让书架更有存在感。":
    "No summary yet. Click \"Edit details\" on the right to add a line and give it more presence in your library.",
  "导出全书": "Export whole book",
  "打开编辑器": "Open editor",
  "目录加载失败：{error}": "Couldn't load the table of contents: {error}",
  "写作目标": "Writing goal",
  "调整": "Adjust",
  "{current} / {goal} 字": "{current} / {goal} characters",
  "尚未设置目标字数（在编辑信息里补充）": "No character goal set (add one in Edit details)",
  "开始创作": "Started",
  "平均章长": "Average chapter length",
  "查看": "View",
  "最新档案": "Up to date",
  "待更新": "Needs update",
  "待提取": "Not extracted",
  "写完一章就提取一次档案，角色状态与数值总账不会走丢。":
    "Extract an archive after each chapter so character states and ledger numbers don't get lost.",

  // 块级 diff
  "接受第 {n} 块改动": "Accept change in block {n}",
  "第 {n} 块": "Block {n}",
  "（空段落）": "(empty paragraph)",
  "（无内容）": "(no content)",
  "共 {count} 块改动": { one: "{count} changed block", other: "{count} changed blocks" },
  "新增 {count} 处": "{count} added",
  "删除 {count} 处": "{count} removed",
  "修改 {count} 处": "{count} changed",
  "全不选": "Clear all",
  "没有可审阅的改动": "No changes to review",
  "AI 输出与当前正文一致，无需应用。":
    "The AI output matches the current manuscript, so there's nothing to apply.",
  "当前页面没有可写入的编辑器": "No writable editor on this page",
  "改动预览": "Change preview",
  "已选 {selected} / {total} 块": "{selected} of {total} blocks selected",
  "应用到正文（接受 {count} 项）": "Apply to manuscript ({count} selected)",
  "将应用已勾选的 {count} 项改动，未勾选的保持原样": {
    one: "Applies the {count} selected change; unchecked blocks stay as they are.",
    other: "Applies the {count} selected changes; unchecked blocks stay as they are.",
  },
  "逐块审阅 AI 改动": "Review AI changes block by block",
  "AI 改动了 {count} 块内容，请逐块确认；只有勾选的块会被写入正文。": {
    one: "The AI changed {count} block. Review it and check the blocks you want; only checked blocks are written to the manuscript.",
    other:
      "The AI changed {count} blocks. Review them and check the ones you want; only checked blocks are written to the manuscript.",
  },
  // 档案提取（components/archives/extract.ts）。
  "网络错误，提取失败": "Network error — the extraction failed.",
  "提取失败（HTTP {status}）": "Extraction failed (HTTP {status})",
  "当前浏览器不支持流式响应": "This browser does not support streaming responses.",
  "读取提取结果时中断": "The extraction result stream was interrupted.",
  "没有收到档案结果，连接可能中断了，请重试。": "No archive result arrived. The connection may have dropped; retry.",

  // 记忆体检（F4）：components/archives/MemoryHealthBar + lib/ai/memory-health 的 issue / passed 文案。
  "记忆体检": "Memory health",
  "体检中…": "Running the checkup…",
  "体检报告加载失败": "Couldn't load the health report",
  "体检报告加载失败：{error}": "Couldn't load the health report: {error}",
  "体检通过，没有发现问题（只覆盖事实层与合规）": "Checkup passed: no continuity or compliance issues (facts and compliance only)",
  "重新体检": "Re-run checkup",
  "展开体检详情": "Expand checkup details",
  "阻断 {count}": "{count} blocking",
  "提醒 {count}": "{count} warnings",
  "提示 {count}": "{count} notices",
  // —— issue 消息（lib/ai/memory-health.ts，渲染时 tr(issue.message) 动态取键）
  "第 {n} 章《{title}》还没有档案": "Chapter {n} \"{title}\" has no archive yet",
  "另有 {count} 章写了正文但还没有档案": {
    one: "{count} more chapter with prose has no archive yet",
    other: "{count} more chapters with prose have no archive yet",
  },
  "第 {n} 章《{title}》的档案已过期": "The archive for chapter {n} \"{title}\" is out of date",
  "第 {n} 章《{title}》有 {count} 条状态是占位或抄自全书终态，不进提示词": {
    one: "Chapter {n} \"{title}\" has {count} state row that's a placeholder or a copy of the book's ending state — it isn't sent to the AI",
    other:
      "Chapter {n} \"{title}\" has {count} state rows that are placeholders or copies of the book's ending state — they aren't sent to the AI",
  },
  "另有 {count} 章有占位或抄自全书终态的状态行": {
    one: "{count} more chapter has placeholder or end-state rows",
    other: "{count} more chapters have placeholder or end-state rows",
  },
  "第 {n} 章《{title}》的档案正在自动抽取": "The archive for chapter {n} \"{title}\" is being extracted automatically",
  "第 {n} 章《{title}》的档案已入队，等待自动抽取": "The archive for chapter {n} \"{title}\" is queued for automatic extraction",
  "另有 {count} 章的档案还在抽取队列里": {
    one: "{count} more chapter's archive is still in the extraction queue",
    other: "{count} more chapters' archives are still in the extraction queue",
  },
  "第 {n} 章《{title}》的档案自动抽取失败：{error}": "Automatic archive extraction failed for chapter {n} \"{title}\": {error}",
  "《{title}》有 {count} 条待确认冲突": {
    one: "\"{title}\" has {count} conflict to review",
    other: "\"{title}\" has {count} conflicts to review",
  },
  "伏笔「{title}」已 {age} 章未推进（{label}上限 {limit} 章）":
    "\"{title}\" hasn't advanced for {age} chapters ({label} limit is {limit} chapters)",
  "档案里出现未登记的硬事实：{topic}": "The archive contains an unregistered hard fact: {topic}",
  "L0 硬契约共 {count} 条，超过 {limit} 行的注入上限：写单章时最多进 {limit} 条（关系债与主线伏笔优先），{dropped} 条要靠翻旧账补（关系债 {debts} · 主线伏笔 {promises} · 正典事件 {canon}）":
    "{count} L0 hard contracts exceed the {limit}-line injection limit: a single chapter gets at most {limit} of them (debts and foreshadowing first), and the other {dropped} have to be recovered from the recap (debts {debts} · foreshadowing {promises} · canon events {canon})",
  "档案派生的硬事实占 {percent}%，多数没有结构化登记":
    "Archive-derived hard facts make up {percent}% — most aren't structurally registered",
  "档案锚句与正文不一致：{quote}（《{title}》）":
    "Archive quote anchor doesn't match the manuscript: {quote} (\"{title}\")",
  "第 {dead} 章记录「{name}」已死亡，第 {alive} 章档案却记其「{state}」。没有复活依据时这是把死人说活；确属复活，请在正文写明并把角色卡状态改回来":
    "Chapter {dead} records that \"{name}\" died, yet the chapter {alive} archive has them doing this: \"{state}\". Without a revival premise that's writing the dead back to life; if it really is a revival, say so in the manuscript and update the character's status",
  "活跃伏笔 {count} 条，已超过 {limit} 条的清理阈值：先回收或合并一批，再往下埋":
    "{count} active foreshadowing threads exceed the cleanup threshold of {limit}: pay off or merge a batch before planting more",
  "第 {n} 章《{title}》已定稿，但章纲里没有结尾钩子":
    "Chapter {n} \"{title}\" is finalized but its outline has no closing hook",
  "第 {from}–{to} 章连续 {count} 章都用{label}钩子，读者会疲：这一段至少换一型":
    "Chapters {from}–{to} all use a {label} hook ({count} in a row). Readers tire of the same beat—change the type somewhere in this stretch",
  "第 {n} 章《{title}》有 {count} 处过审风险：{words}":
    "Chapter {n} \"{title}\" has {count} submission-risk spots: {words}",
  "另有 {count} 章命中过审风险词表": {
    one: "{count} more chapter tripped the submission-risk list",
    other: "{count} more chapters tripped the submission-risk list",
  },
  // —— 通过项消息
  "写了正文的章节都有档案": "Every chapter with prose has an archive",
  "没有过期档案": "No out-of-date archives",
  "没有待确认冲突": "No conflicts to review",
  "没有占位或抄自终态的状态行": "No placeholder or ending-state rows",
  "活跃伏笔都在推进时限内": "All active foreshadowing threads are within their advance limits",
  "已死亡角色没有在后续档案里继续行动": "No dead character acts again in a later archive",
  "活跃伏笔数量在清理阈值内": "The number of active foreshadowing threads is within the cleanup threshold",
  "已定稿的章节，章纲里都写了结尾钩子": "Every finalized chapter has a closing hook in its blueprint",
  "章末钩子没有连续同型": "No run of same-type closing hooks",
  "成稿没有命中过审风险词表": "The manuscript trips no word on the submission-risk list",
  "已 {days} 天没有发新章，按「{freq}」该更新了（存稿 {buffer} 章）":
    "No new chapter for {days} days — with \"{freq}\" it's due (buffer: {buffer} chapters)",
  "存稿 {count} 章，按「{freq}」可撑 {days} 天":
    "{count} chapters in the buffer — {days} days of runway at \"{freq}\"",
  "硬事实都已完成结构化登记": "All hard facts are structurally registered",
  "档案锚句与正文一致": "Archive quote anchors all match the manuscript",
  // —— 档案抽取队列条（components/archives/ArchiveJobBar.tsx）
  "档案队列": "Archive queue",
  "抽取中 {count}": { one: "extracting {count}", other: "extracting {count}" },
  "排队 {count}": { one: "{count} queued", other: "{count} queued" },
  "失败 {count}": { one: "{count} failed", other: "{count} failed" },
  "展开失败详情": "Show failures",
  "收起失败详情": "Hide failures",
  "《{title}》": "\"{title}\"",
  "已重新排队": "Queued again",
  "第 {title} 章的档案会重新抽取。": "The archive for \"{title}\" will be extracted again.",
  "档案队列加载失败：{error}": "Couldn't load the archive queue: {error}",
  "正文事实": "Text fact",
  "作者设定": "Author setting",
  "待确认推测": "Unconfirmed guess",
  "计划（尚未发生）": "Plan (not yet happened)",
  "这条状态的依据": "Basis for this state",
  "这条设定的依据": "Basis for this setting",
  "推测与计划不算已成立事实：不进硬契约，注入时带标注。":
    "Guesses and plans are not established facts: they stay out of hard contracts and are labelled when injected.",
  "角色名 · 本章结束时的状态 · 本章发生的变化 · 这条状态的依据":
    "Character · state at chapter end · what changed this chapter · basis for this state",
  "设定名 · 本章被推进或改变的部分 · 这条设定的依据":
    "Setting · part advanced or changed this chapter · basis for this setting",
}
