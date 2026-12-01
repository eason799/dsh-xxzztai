import type { TranslateValue } from "../core"

/** Emergence workbench copy: axiom codex, candidate simulation, canon event stream. */
export const emergence: Record<string, TranslateValue> = {
  // 页签与标签
  "推演": "Simulate",
  "事件流": "Canon",
  "公理": "Axioms",
  "硬公理": "Law",
  "社会法则": "Custom",
  "世界引力": "Gravity",
  "核心": "Core",
  "边缘": "Edge",
  "公理类型": "Axiom type",
  "公理精度": "Axiom precision",
  "公理精度·{level}": "Precision: {level}",
  "待裁决": "Undecided",
  "已裁决": "Settled",
  "推演采纳": "Adopted",
  "作者登记": "Logged by you",
  "已采纳": "Adopted",
  "已弃用": "Discarded",
  "世界公理": "World axioms",
  "涌现推演": "Emergence simulation",
  "涌现推演的约束基座": "The constraint base for emergence simulation",

  // 候选卡
  "触发": "Trigger",
  "因果": "Causality",
  "世界变化": "World change",
  "后果": "Consequence",
  "涉及": "Involved",
  "故事时间": "Story time",
  "承接事件流的时序": "Continuing the canon chronology",
  "如：第三日 黄昏": "e.g. Day 3, dusk",
  "催化": "Catalyst",
  "采纳为正典": "Adopt into canon",
  "弃用": "Discard",
  "剩 {count} 条未裁决": { one: "{count} candidate undecided", other: "{count} candidates undecided" },
  "本轮没有产出有效候选。": "This run produced no valid candidates.",
  "标记已裁决": "Mark as settled",
  "重新打开": "Reopen",
  "删除本轮推演": "Delete this run",
  "离线演示": "Offline demo",

  // 推演视图
  "催化指令（可选）": "Catalyst (optional)",
  "想往哪个方向引？如：让何九爷的账和父亲的日志撞上。留空则完全放开。":
    "Which direction to nudge? e.g. \"let Mr. He's ledger collide with the father's logbook.\" Leave empty to let the world run free.",
  "AI 只产出候选；是否纳入正典由你逐条裁决。": "The AI only produces candidates; you decide, one by one, what becomes canon.",
  "开始推演": "Run simulation",
  "已产出 {count} 条候选推演": { one: "{count} candidate produced", other: "{count} candidates produced" },
  "逐条裁决：采纳的会写入正典事件流。": "Adjudicate one by one: adopted candidates enter the canon event stream.",
  "推演失败": "Simulation failed",
  "推演数据加载失败，请重试。": "Couldn't load simulation data. Try again.",
  "角色 / 章节资料加载失败，部分视图可能不完整。": "Couldn't load character or chapter data; some views may be incomplete.",
  "裁决失败": "Couldn't record the decision",
  "排序失败": "Couldn't reorder",
  "还没有世界公理。先在「公理」页签登记几条，推演才有约束基座；没有公理时推演请求会被拒绝。":
    "No world axioms yet. Register a few under \"Axioms\" first — simulation needs a constraint base; without axioms the request is refused.",
  "还没有推演记录": "No simulation runs yet",
  "写一句催化指令（或留空），让世界自己长出下一步。":
    "Write one line of catalyst (or leave it empty) and let the world grow its next step.",
  "已纳入正典事件流": "Added to the canon event stream",
  "已弃用这条候选": "Candidate discarded",

  // 事件流视图
  "登记事件": "Log event",
  "登记正典事件": "Log a canon event",
  "编辑正典事件": "Edit canon event",
  "正典事件流还是空的": "The canon event stream is empty",
  "采纳候选推演，或手动登记已发生的关键事件；它们会约束后续的推演与上下文。":
    "Adopt simulated candidates or log key events yourself; they constrain later simulations and context.",
  "正典事件会进入后续推演的「正典事件流」，也会作为已成立事实影响上下文。":
    "Canon events feed later simulations and act as established facts in context.",
  "事件标题": "Event title",
  "涉及角色": "Characters involved",
  "用顿号或换行分隔，可留空": "Separate with 、 or new lines; optional",
  "事件经过": "What happened",
  "因果链": "Causal chain",
  "因为什么已成立的事实 → 导致什么": "Because of which established fact → leading to what",
  "改变了什么资源、关系、认知、势力格局": "What resources, relationships, knowledge, or power balances changed",
  "连锁后果": "Chain consequences",
  "每行一条，可留空": "One per line; optional",
  "如：灯塔里出现第二只铃": "e.g. a second bell appears in the lighthouse",
  "沈砚、阿绫": "Shen Yan, A Ling",
  "已登记正典事件": "Canon event logged",
  "事件已更新": "Event updated",
  "正典事件已删除": "Canon event deleted",
  "删除正典事件？": "Delete this canon event?",
  "「{title}」会从事件流中移除，后续推演不再把它当作已成立事实。此操作不可撤销。":
    "\"{title}\" will be removed from the stream; later simulations will no longer treat it as established. This can't be undone.",

  // 公理视图
  "登记公理": "Register axiom",
  "登记世界公理": "Register a world axiom",
  "编辑世界公理": "Edit world axiom",
  "还没有世界公理": "No world axioms yet",
  "硬公理是世界的物理定律，社会法则约束人群，世界引力是驱动故事的张力。先写 1-3 条核心公理，再开始推演。":
    "Laws are the world's physics; customs bind its people; gravity is the tension that pulls the story. Write 1–3 core axioms before simulating.",
  "公理是推演的约束基座：硬公理不可违背；社会法则约束人群行为；世界引力是驱动故事的张力源。边缘公理可被打破，打破本身即剧情事件。":
    "Axioms are the constraint base for simulation: laws cannot be broken; customs bind people; gravity is the tension that drives the story. Edge axioms may be broken — the break itself becomes a story event.",
  "类别": "Category",
  "精度": "Precision",
  "公理标题": "Axiom title",
  "公理内容": "Axiom body",
  "违反它会怎样？谁在维护它？边界在哪里？": "What happens if it's broken? Who upholds it? Where are its edges?",
  "如：九号那夜的灯是被人熄的": "e.g. the light on boat nine was put out on purpose",
  "已登记公理": "Axiom registered",
  "公理已更新": "Axiom updated",
  "公理已删除": "Axiom deleted",
  "登记失败": "Couldn't register",
  "删除世界公理？": "Delete this world axiom?",
  "「{title}」会从约束基座中移除，之后的推演不再受它约束。此操作不可撤销。":
    "\"{title}\" will leave the constraint base; later simulations are no longer bound by it. This can't be undone.",
  "删除本轮推演？": "Delete this simulation run?",
  "本轮的候选列表会被删除；已采纳进正典的事件不受影响。此操作不可撤销。":
    "This run's candidate list will be deleted; events already adopted into canon are unaffected. This can't be undone.",
  "本轮推演已删除": "Simulation run deleted",

  // 服务端报错（ApiError / SSE error message）
  "公理不存在": "Axiom not found",
  "公理标题不能为空": "Axiom title cannot be empty",
  "公理已有新修改，请重新打开并核对后保存": "The axiom changed elsewhere. Reopen and review before saving",
  "推演不存在": "Simulation run not found",
  "推演已有新修改，请刷新后重试": "The run changed elsewhere. Refresh and try again",
  "缺少候选 id": "Missing candidate id",
  "候选不存在": "Candidate not found",
  "这条候选已经裁决过了": "This candidate has already been decided",
  "采纳失败": "Could not adopt",
  "角色提议被截断，本轮已跳过这个角色，用其余角色的提议继续聚合。可以提高「单次输出上限」后重试。":
    "A character's proposal was truncated. This round skipped that character and continued with the others. Raise the \"max output\" setting and retry.",
  "候选数据不合法：每条候选需要 title 与 description": "Invalid candidates: each one needs a title and a description",
  "回写清单格式不正确：每项需要角色名，以及状态 / 认知 / 记忆中的至少一项":
    "Invalid write-back list: every entry needs a character name and at least one of state, knowledge, or memory.",
  "父事件不存在或不属于该作品": "The parent event doesn't exist or belongs to another book",
  "父事件不存在、不属于该作品，或指向了自己": "The parent event doesn't exist, belongs to another book, or points at itself",
  "章节不存在或不属于该作品": "Chapter not found in this book",
  "推演不存在或不属于该作品": "The simulation doesn't exist or belongs to another book",
  "事件不存在": "Event not found",
  "事件标题不能为空": "Event title cannot be empty",
  "事件已有新修改，请重新打开并核对后保存": "The event changed elsewhere. Reopen and review before saving",
  "还没有世界公理：请先在「推演 → 公理」里登记至少一条核心公理，推演才有约束基座。":
    "No world axioms yet: register at least one core axiom under \"Simulate → Axioms\" first; simulation needs a constraint base.",
  "候选推演内容太多，模型输出被截断（已自动精简重试一次）。可以提高设置里的「单次输出上限」、换用输出额度更大的模型，或把催化指令收窄一点再推演。":
    "The candidate output was truncated (one compact retry was made). Raise the \"max output\" setting, switch to a model with a larger output budget, or narrow the catalyst and simulate again.",
  "推演解析失败：模型连续两次没有返回完整 JSON。请重试或换用更稳定的模型。":
    "Simulation parsing failed: the model returned incomplete JSON twice in a row. Retry or switch to a steadier model.",
  "模型没有给出有效的候选推演（缺标题或事件经过）。请补充催化指令或公理内容后重试。":
    "The model produced no valid candidates (missing a title or the event body). Add to the catalyst or axiom text and retry.",
  // 推演（components/emergence/run.ts）。
  "网络错误，推演失败": "Network error — the simulation failed.",
  "推演失败（HTTP {status}）": "Simulation failed (HTTP {status})",
  "读取推演结果时中断": "The simulation result stream was interrupted.",
  "没有收到推演结果，连接可能中断了，请重试。": "No simulation result arrived. The connection may have dropped; retry.",

  // 干预档位与逐角色提议
  "谨慎": "Cautious",
  "均衡": "Balanced",
  "放开": "Autonomous",
  "节点": "Nodes",
  // 推演进度（lib/ai/engine.ts 的 runEmergenceStream 发出）。
  "角色提议：{name}": "Character proposal: {name}",
  "已跳过 {name} 的提议": "Skipped {name}'s proposal",
  "角色提议全部失败，退回单次推演": "Every character proposal failed; falling back to a single simulation",
  "反应回合：{name}": "Reaction round: {name}",
  "已跳过 {name} 的反应": "Skipped {name}'s reaction",
  "聚合裁决：让提议互相碰撞": "Aggregate ruling: let the proposals collide",
  // 角色提议的反应档位（EMERGENCE_REACTION_LABEL）。
  "按原计划": "Hold",
  "调整做法": "Adjust",
  "加码": "Escalate",
  "收手": "Withdraw",
  // 记忆状态（MEMORY_STATUS_LABEL）。
  "已被重解释": "Reinterpreted",
  "悬而未决": "Unresolved",
  "仍在生效": "Active",
  "逐角色提议（最多 4 人）+ 逐条裁决": "Each character proposes (up to 4), then you judge one by one",
  "逐角色提议（最多 3 人）+ 并排对比": "Each character proposes (up to 3), candidates side by side",
  "单次推演 + 快捷采纳，省掉逐角色调用": "One shot with quick adopt, no per-character calls",
  "强度 {value}": "Weight {value}",
  "短期": "Short term",
  "中期": "Mid term",
  "长期": "Long term",
  "采纳后回写": "Adoption writes back",
  "本轮 {count} 个角色独立提议": {
    one: "{count} character proposed independently this run",
    other: "{count} characters proposed independently this run",
  },
  "{count} 个角色各自提议后聚合；采纳的会写入正典并回写角色。": {
    one: "{count} character proposes, then results are merged; adopted ones enter canon and write back.",
    other: "{count} characters propose, then results are merged; adopted ones enter canon and write back.",
  },
  "逐条裁决：采纳的会写入正典事件流并回写角色。": "Judge one by one: adopted candidates enter the canon stream and write back to characters.",
  "采纳为正典事件？": "Adopt as a canon event?",
  "这条候选会写进正典事件流，并按回写清单改角色卡（状态 / 目标 / 认知 / 记忆 / 关系债）。回写不会自动回滚。":
    "This candidate enters the canon event stream and updates character cards from its write-back list (state / goal / knowledge / memory / relationship debt). Write-backs do not roll back automatically.",
  "正在组织推演…": "Orchestrating the simulation…",
  "档位保存失败": "Couldn't save the intervention level",
  "干预档位": "Intervention level",
  "绑定章节（可选）": "Bind to chapter (optional)",
  "全书级": "Whole book",
  "并排中": "Side by side",
  "并排对比": "Compare side by side",
  "从这个节点重推": "Re-run from this node",
  "从「{title}」之后继续推：世界会怎么走？": "Continue after \"{title}\": where does the world go?",
  "从此节点重推": "Re-run from this node",

  // 回写
  "回写": "Write-back",
  "待回写": "Not applied",
  "已写入角色卡": "Applied to character sheets",
  "回写到角色": "Apply to characters",
  "已回写角色": "Characters updated",
  "没有需要回写的角色": "Nothing to write back",
  "已更新：{names}": "Updated: {names}",
  "找不到这些角色：{names}": "Characters not found: {names}",
  "已回写 {count} 个角色的状态 / 认知 / 记忆。": {
    one: "Wrote state / knowledge / memory back to {count} character.",
    other: "Wrote state / knowledge / memory back to {count} characters.",
  },
  "回写清单里的角色在本作品里找不到，事件已登记但未改角色卡。":
    "None of the characters in the write-back list exist in this book. The event was logged, but character sheets were left unchanged.",
  "回写失败": "Write-back failed",
  "回写清单": "Write-back list",
  "已回写到角色卡": "Applied to character sheets",
  "尚未回写": "Not applied yet",
  "回写清单里的角色名要和角色卡一致，状态/认知/记忆至少写一项。":
    "Character names must match the character sheets; fill in at least one of state, knowledge, or memory.",

  // 事件锚点与因果
  "发生在哪一章": "Which chapter",
  "不绑定章节": "No chapter",
  "由哪条事件引出": "Caused by which event",
  "没有父事件": "No parent event",
  "起因": "Cause",
  "（父事件已删除）": "(parent event deleted)",
  "{count} 条正典事件": { one: "{count} canon event", other: "{count} canon events" },
  "正典事件会进入后续推演与写作上下文，是「已经发生过、不能再改」的事实。":
    "Canon events feed later simulations and the writing context — facts that already happened and can't be changed.",
  "正典事件（已成立的事实）": "Canon events (established facts)",
  "未绑定章节": "No chapter bound",
  "「{title}」会从事件流中移除，后续推演与上下文不再把它当作已成立事实。已回写的角色卡不会自动回滚。此操作不可撤销。":
    "\"{title}\" will leave the stream; later simulations and context will no longer treat it as established. Character sheets already written back are not rolled back. This can't be undone.",

  // 角色仪表盘与认知注入
  "还没有角色卡": "No character sheets yet",
  "先建角色，登记显性目标与隐性层（自我叙事 / 恐惧 / 执念 / 偏差），逐角色提议才有依据。":
    "Create characters first and record their explicit goals and hidden layer (self-narrative / fear / obsession / bias); per-character proposals need that ground.",
  "关注": "Focus",
  "处境": "Situation",
  "偏差": "Bias",
  "还没有登记任何认知": "No knowledge recorded yet",
  "记忆": "Memory",
  "注入一条认知": "Inject a piece of knowledge",
  "覆盖同主题认知？": "Overwrite knowledge on this topic?",
  "同主题已有一条认知，覆盖会丢掉它原有的章号窗与内容。确定继续？":
    "There is already a knowledge entry on this topic. Overwriting will discard its chapter window and content. Continue?",
  // 自第几章 / 至第几章 / 一直知道 / 至今成立 / 两条 aria-label 均在 cards.ts 归属。
  "不填章号 = 角色从第 1 章起就知道；填了才按章号窗生效，不会打破信息不对称。":
    "No chapter number means the character has known it since chapter 1. Set the window to keep information asymmetry.",
  "如：税关的来意": "e.g. why the tax office came",
  "他以为的内容": "What they believe",
  "确信度": "Certainty",
  "写入认知": "Write knowledge",
  "作者在推演面板手动注入": "Injected by the author from the simulation panel",
  "已注入一条认知": "Knowledge injected",
  "注入失败": "Injection failed",

  // 筛选器
  "规则版筛选：看因果显著性、认知是否被戳破、伏笔是否欠账、张力是否停滞。分数只用来排序，采不采纳仍由你判断。":
    "Rule-based sift: causal weight, knowledge punctured, foreshadowing in arrears, tension stalled. The score only sorts; you still decide what to adopt.",
  "最近 3 条事件都没有改变任何角色，也没有留下后果——可能是在原地打转。试着加一条催化指令，或换一批角色上场。":
    "The last 3 events changed no character and left no consequence — the world may be spinning in place. Add a catalyst or bring a different cast on stage.",
  "欠账的伏笔": "Foreshadowing in arrears",
  "：{priority}，已过 {gap} 章（阈值 {limit}）": ": {priority}, {gap} chapters overdue (threshold {limit})",
  "还没有够分量的节点": "No node with enough weight yet",
  "采纳几条事件、或给事件补上世界变化与角色回写后，这里会标出值得展开的节点。":
    "Adopt a few events, or add world change and character write-back to them, and this view will flag the nodes worth developing.",
  "分数 {score}": "Score {score}",
  "可展开方向": "Directions to develop",
  "世界变化写出了具体后果": "The world change states a concrete consequence",
  "事件回写了角色的状态 / 认知 / 记忆": "The event wrote state / knowledge / memory back to characters",
  "多个角色被卷入": "Several characters are involved",
  "留下两条以上待兑现的后果": "Two or more consequences are still pending",
  "有角色的误信 / 存疑被确认或戳破": "A character's false belief or doubt was confirmed or punctured",
  "有角色的当前目标被事件改写": "An event rewrote a character's current goal",
  "接在一条正典事件之后，因果链可追溯": "Follows a canon event, so the causal chain is traceable",

  // 通用占位
  "未说明": "Not stated",
  "{name}：状态 → {state}": "{name}: state → {state}",
  "{name}：当前目标 → {goal}": "{name}: current goal → {goal}",
  "{name}：关系债〔{kind} · {status} w{weight}〕对 {target}——{content}":
    "{name}: debt [{kind} · {status} w{weight}] to {target} — {content}",
  "已回写 {count} 个角色的状态 / 目标 / 认知 / 记忆 / 关系债；代谢掉 {digested} 条旧记忆。": {
    one: "Wrote state / goal / knowledge / memory / debts back to {count} character; digested {digested} older memory.",
    other: "Wrote state / goal / knowledge / memory / debts back to {count} characters; digested {digested} older memories.",
  },
  "已更新：{names}；代谢掉 {digested} 条旧记忆。": "Updated {names}; digested {digested} older memories.",
  "关系债被触碰": "A relationship debt was touched",
  "对 {target} {kind} w{weight}（{status}）{content}": "to {target} {kind} w{weight} ({status}) {content}",
  "重债被兑现或被加码": "A heavy debt was paid or raised",
  "{name}：认知〔{certainty}〕{topic}——{content}": "{name}: knowledge [{certainty}] {topic} — {content}",
  "{name}：记忆〔{kind}{status} w{weight}〕{content}": "{name}: memory [{kind}{status} w{weight}] {content}",
  "{name}：临时情绪 → {emotion}（{weight} 格）": "{name}: transient emotion → {emotion} ({weight})",
  "{name}：想 {intent}；打算 {action}；愿付出 {cost}；盲点 {blindSpot}":
    "{name}: wants {intent}; plans {action}; will pay {cost}; blind spot {blindSpot}",

  // 角色智能体回合
  "逐角色提议（最多 4 人）+ 反应回合 + 逐条裁决": "Per-character proposals (up to 4) + reaction round + judge one by one",
  "反应：{reaction}": "Reaction: {reaction}",
  "局面判断：{stance}": "Reads the room: {stance}",
  "想 {intent}；打算 {action}；愿付出 {cost}；盲点 {blindSpot}":
    "Wants {intent}; plans {action}; will pay {cost}; blind spot {blindSpot}",
  "为什么改：{revision}": "Why the change: {revision}",
  "驱动：{driver}": "Driven by: {driver}",
  "被牵动的关系债：{debt}": "Debt in play: {debt}",
  "上场角色（可选）": "Characters on stage (optional)",
  "已选 {count} 人": { one: "{count} selected", other: "{count} selected" },
  "自动挑选": "Auto-picked",
  "不选则按主角 / 反派 / 配角顺序自动上场；最多 4 人。":
    "Leave it empty to pick protagonist, antagonist, then supporting roles, up to 4.",
  "对 AI 隐藏": "Hidden from AI",
  "该角色对 AI 隐藏，不能上场": "This character is hidden from AI and cannot take the stage",
  "想要": "Wants",
  "上次提议": "Last proposal",
  "想 {intent}；打算 {action}": "Wants {intent}; plans {action}",
  "只让他上场": "Put only them on stage",
  "上场角色清单格式不正确": "Invalid on-stage character list",
  "上场角色不存在、对 AI 不可见，或不属于该作品":
    "An on-stage character doesn't exist, is hidden from AI, or belongs to another book",

  "起点事件不存在或不属于该作品": "The starting event doesn't exist or belongs to another book",

  // 临时情绪与记忆消化
  "临时情绪": "Transient emotion",
  "（还剩 {count} 格）": "({count} left)",
  "备注：被谁、因为什么重解释或悬置": "Note: who reinterpreted or suspended it, and why",

  // 叙事重力锚点
  "登记锚点": "Add anchor",
  "叙事重力锚点": "Narrative gravity anchors",
  "作者对走向的软约束，不是硬结局：角色可以绕路、付代价，但不能无声跳过。只进入聚合裁决与写作上下文，不进入单个角色的底牌。":
    "Your soft constraints on where the story goes — not fixed endings. Characters can detour and pay a price, but cannot silently skip them. They reach the aggregate adjudication and writing context, never a single character's own cards.",
  "{count} 条生效": { one: "{count} active", other: "{count} active" },
  "还没有叙事锚点。想让某个转折「必须发生在某件事之后」，就登记一条，例如「原谅必须发生在知道真相之后」。":
    "No narrative anchors yet. If a turn must happen only after something else, add one — e.g. \"forgiveness can only come after the truth is known.\"",
  "生效": "Active",
  "停用": "Pause",
  "已登记叙事锚点": "Anchor added",
  "叙事锚点已更新": "Anchor updated",
  "登记叙事重力锚点": "Add a narrative gravity anchor",
  "编辑叙事重力锚点": "Edit narrative gravity anchor",
  "锚点是作者对走向的软约束，不是硬结局。例：原谅必须发生在知道真相之后。角色可以绕路、付代价，但不能当它不存在。":
    "An anchor is your soft constraint on where the story goes, not a fixed ending. Example: forgiveness can only come after the truth is known. Characters can detour and pay a price, but cannot pretend it doesn't exist.",
  "锚点标题": "Anchor title",
  "如：真相先于原谅": "e.g. Truth before forgiveness",
  "软约束": "Soft constraint",
  "什么必须先发生 / 什么不能无声跳过？写成可检验的条件，而不是结局。":
    "What must happen first, or what can never be silently skipped? Write a checkable condition, not an ending.",
  "停用后仍保留在列表里，但不再进入推演与写作上下文。":
    "Paused anchors stay in the list but no longer reach simulation or the writing context.",
  "叙事锚点已删除": "Anchor deleted",
  "删除叙事锚点？": "Delete this anchor?",
  "「{title}」会从推演与写作上下文中移除。此操作不可撤销。":
    "\"{title}\" will be removed from simulation and the writing context. This cannot be undone.",

  // 张力节点快进
  "张力节点 {shown} / {count}": "Tension nodes {shown} / {count}",
  "看全部事件": "Show all events",
  "只看张力节点": "Tension nodes only",
  "还没有够分量的张力节点": "No tension nodes worth showing yet",
  "给事件补上世界变化、连锁后果或角色回写，分数够了才会出现在这里。":
    "Add a concrete world change, chain consequences, or character write-back; the event shows up here once its score is high enough.",
}
