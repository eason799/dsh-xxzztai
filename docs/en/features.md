# Features

Everything the Xxzztai plugin can do, by area. The interface follows the Harness language (English or Chinese); this guide uses the English labels.

## 1. Shelf

- Novel cards: cover color (eight presets), status (draft / serializing / finished), genre, volume and chapter counts, word count, last updated.
- New book: title, genre, one-line pitch, cover color, synopsis, optional word goal, optional first volume.
- Search (title / synopsis), filter by genre, sort by recent update or word count.
- "Sample book" creates the full "雾港无灯" manuscript (4 volumes, 57 chapters, about 50k Chinese characters) for trying the UI.
- Card menu: rename, change status, copy synopsis, delete (with confirmation).

## 2. Novel overview

- Header with title, genre, status and a shortcut into the writing desk.
- Stats: total words, volumes, chapters, today's words, archive coverage.
- "Continue writing" jumps back to the most recently edited chapter.
- Volume progress and recent chapters.
- Writing goal: target words, daily target, completion.
- Story archive summary: latest archive, stale, pending extraction.
- Timeline summary: how many chapters are placed, the snapshot interval, how far the story has reached and the latest snapshot day. **Open** opens the timeline dialog.

## 3. Writing desk

Three columns:

- **Left rail**: outline (volume / chapter tree), chapter blueprints, notes (characters / places / world / foreshadowing), archives. The contents pane searches chapter titles; while a search is active, dragging and move up/down are disabled because the filtered row numbers are not the real order. On narrow panels, the left rail opens as a drawer. Floating blueprint, note, and archive windows stay available when switching left-rail tabs, so you can reference them as you write. Drag the title bar to move the window or its lower-right corner to resize it. You can also enlarge, restore, or minimize it. Long text expands in place for reading and editing.
- **Card order**: drag the handle on the right, or focus the handle and press Up or Down. Each book saves the order of cards with the same group and parent. Children move with their parent. Clear the search to reorder cards.
- **Middle**: prose editor (Tiptap). Toolbar has undo/redo, heading levels, bold / italic / underline / strike, quote, lists, divider, a formatting toolbar and an AI menu.
- **Right**: four collapsible chapter panels — chapter ledger, cognition/memory candidates, chapter rhythm, chapter illustrations — with the AI assistant panel below (section 6). The four chapter panels share one accordion: only one is open at a time, and the open area is capped at about 30% of the viewport height so the AI panel keeps its room.

Writing features:

- Autosave with an adjustable delay (1.2 seconds by default) and manual save. The header shows the save status. If the chapter changes in another window, the writing desk keeps your draft and pauses saving. Copy the text you want to keep, then choose **Use saved version** and merge your edits.
- In the editor, open **More actions → Chapter version history** to save a snapshot, preview earlier text, or restore it. Xxzztai saves the current text first so you can return to it. Restoring replaces the manuscript text and preserves the chapter title, summary, and status. Backups include snapshots. Deleting a chapter manually removes its history. The assistant cannot delete a chapter with snapshots or consume it as the second chapter in a merge.
- Word / paragraph / reading-time stats; chapter status (draft, final, …).
- Focus mode (hide side rails), typewriter mode (caret stays vertically centered).
- Typography: serif or sans, size, weight, line height, letter spacing, paragraph spacing, margins, max line width, with a live preview.
- Find and replace in the chapter. Press `Ctrl / ⌘ + F` to open the panel in the lower-right corner of the editor while the formatting toolbar stays in place. Typing highlights matches in place. Use Previous or Next to jump. Press `Ctrl / ⌘ + Z` to undo a replacement and return to the edited passage.
- The formatting toolbar stays at the top while you scroll the manuscript. `Alt + 1` toggles the outline and `Alt + J` focuses the AI composer.
- In windowed mode on macOS, drag the empty area at the top of the bookshelf or in the writing desk header to move the Harness window.
- Menus, dialogs, and narrow-window drawers use brief opening and closing transitions. Turn off interface motion in the editor settings or reduce motion in your system settings.
- Returning to a chapter in the workbench restores its caret and scroll position. Switching chapters starts a fresh undo history.

### Illustrations on demand

- **Entry**: **Chapter illustrations** in the right rail. Select a passage in the prose (at least 12 characters), then click **Generate for the selection**. It never batch-illustrates a chapter, and one chapter can hold several images.
- **One image per request**, taking 10–30 seconds. On failure the panel shows the provider's own message.
- **Nothing is written into the text by default**: results stay in the list until you click **Insert into text** under a thumbnail. Turn on **Insert after the selected passage automatically** in Settings → Image generation to insert on success (`Ctrl+Z` undoes it in the text).
- **Aspect ratio**: Settings → Image generation offers square (1024×1024), landscape (1536×1024) and wide (1792×1024). The ratio also adds a composition line to the prompt. If the provider rejects a size, its own message comes back to the panel instead of a silent square fallback.
- **Style**: the **default style** in Settings → Image generation is a prompt suffix appended to every image request. To give one book its own look, fill in **Illustration style for this book** under **Edit book details**; leave it blank to inherit the default.
- **No API key**: the panel shows **Set up image generation** instead of a button bound to fail.
- **Logged calls**: successes, provider errors and save failures all go into the call log (failures are there for diagnosis); "Illustrations: x today · y total" in Settings → Context & usage counts **successful images** only. Billing is still per image and not part of the spend estimate.
- **Backups exclude images**: JSON backups contain text, notes and settings only; use **Export with illustrations (ZIP)** (section 5) to take the picture files along.

## 4. Notes

- **Outline**: book outline, volume outlines, chapter blueprints (goal, conflict, emotional arc, scene beats, plot points, hooks, target words, suspense level, and twist level).
- The blueprint list shows the saved suspense level, twist level, and summary. AI proposals are marked **Pending review**. Applying or undoing a proposal updates the list and the count of filled blueprints.
- **Characters**: name, aliases, role, age, personality, current goal, core obsession, hidden desire, transient emotion, relationships, relationship debts, appearance, secrets, appearance chapter, AI visibility. The six-layer minimum — core obsession / current goal / hidden desire / fear and self-narrative / information boundary / relationship debt — describes how they act under pressure, with one extra short-cycle emotion layer. A core obsession is a hard constraint: it can only be broken at a price, and events can rewrite the current goal. Transient emotion is a 1–5 step layer: it drops one step per canon event and clears at zero. Debts record who owes what, at which kind (promise / debt owed / shared secret / humiliation / gratitude / trust / resentment), weight 1–5, and status open / settled / broken. Knowledge uses three certainty levels; memories carry a status (active / reinterpreted / unresolved) plus a note and decay by weight instead of being deleted.
- **Place cards**: name, aliases, type, parent place, sensory details, and layout. Browse by hierarchy and set AI visibility and reveal chapters.
- **World settings**: name, category, importance, description, related characters, reveal chapter, AI visibility.
- **Foreshadowing**: content, planted chapter, payoff chapter, status, importance.
- **Story archive**: chapter summary, character states, setting changes, ledger, timeline, unresolved conflicts; character states and setting changes each carry a **basis** (text fact / author setting / unconfirmed guess / plan). Guesses and plans stay out of L0 hard contracts and are injected with "(guess, unverified)" or "(plan, not yet happened)", so they are never read as things that already happened. Marked stale after prose edits, manual corrections are kept on re-extraction.
- **Timeline and grid world snapshots**: place chapters on story days (start day plus span); **Place in order** packs them from day 0, one chapter per snapshot interval, keeping spans you set. The dialog also sets the interval and story day 0. Snapshots fill grid point by grid point up to the end of the story, each recording the world, characters, factions, relations, items and events; a cell with no written chapters carries the previous snapshot over (marked "Carried over") instead of inventing one, and chapter boundaries are added as events even when the model omits them. Drafting uses the snapshot in effect before the chapter; **World snapshot** can be switched off in Settings. Deleting one day or clearing all snapshots is available.
- **Visibility rules**: notes stay hidden from the AI before their reveal chapter; turning off "AI visibility" hides them even from explicit `@` references.
- **Emergence simulation**: the sidebar's **Simulate** tab has five views — Simulate / Canon / Nodes / Cast / Axioms.
  - **Axioms**: hard axioms (physics and power-system laws), social laws (factions and customs), and world gravity (the tension that drives the story), each at core or peripheral precision (peripheral axioms may be broken, and the break itself becomes an event). Axioms are injected as the "World axioms" context section and can be toggled in Settings. Below the axiom list you can register **narrative gravity anchors**: soft constraints on where the story goes, not fixed endings (e.g. "forgiveness can only come after the truth is known"). Anchors reach the aggregate adjudication and the writing context, never a single character's own cards; characters may detour and pay a price, but cannot silently skip them. An anchor can be paused without deleting it — paused anchors stay in the list but are no longer injected.
  - **Intervention levels**: **Cautious** lets up to 4 characters propose, gives each one reaction round to everyone else's public move, and you judge every candidate; **Balanced** (the default) lets up to 3 characters propose, merges the results, and compares candidates side by side; **Autonomous** runs one shot and skips per-character calls. Switch it in Settings under Emergence simulation or in the panel; the level is stored in global settings.
  - **Characters as agents**: every character takes the stage with their six-layer cards — core obsession, current goal, hidden desire, fear and self-narrative, information boundary (three certainty levels), relationship debt — plus a decaying transient emotion. The card belongs to that character alone (relationships and debts from their own point of view, heavy memories, and the action plus driver they proposed last round). A proposal first names its driver (obsession / goal / desire / fear / debt), then separates the **public action** from the **private intent**: others see only the action, while intent, cost, blind spot, and read of the situation stay with the character and the adjudicator. The cautious reaction round puts only other characters' public actions on the table; a character may hold, adjust, escalate, or withdraw and say why. The aggregator sees both the public action and the private intent, so it can tell whether the collision actually changed the situation. When a core obsession is forced into violation the event must state the price; when a debt is triggered it is either paid or raised; when a narrative anchor is stepped on, the event may detour or delay but cannot pretend the anchor isn't there.
  - **Stage selection**: the panel's **Characters on stage (optional)** picker lets you name who takes part, or simulate a single character to see what that one person would do. Leave it empty and the cast takes the stage in protagonist / antagonist / supporting order, up to 4. Each character sheet also offers **Stage only them** to run a solo simulation in one click.
  - **Simulation**: write a catalyst prompt (it can be left blank) and the AI produces 2–4 candidate events from axioms, outline, archives, and canon events; without axioms the request is refused. Cautious and Balanced first give each character only their own cards to propose intent, action, cost, blind spot, and read of the situation, then one aggregate call lets the proposals collide. A failed character is skipped; if all fail, the run falls back to a single call, and the stages are visible as progress steps. Input also includes "each character's knowledge (who knows what)": characters act only on what they know — confirmed facts can be cited, doubts can only be tested, false beliefs are acted on as true. Candidates prefer misunderstandings and betrayals born from false beliefs over characters suddenly becoming omniscient.
  - **Side by side**: with **Compare side by side** on, candidate cards line up horizontally with short-, mid-, and long-term consequences, plus involved characters, causal weight, and the write-back list.
  - **Adjudication**: adopt or discard each candidate. Adopted ones enter the **canon event stream** (marked as adopted or logged by you), and can also be logged and edited by hand with a chapter anchor (which chapter it happens in) and a parent event (which event caused it). Canon events feed later simulations and enter the **writing context** as established facts. The AI only proposes; you decide.
  - **Write-back**: an event can carry a write-back list that sets state, current goal, transient emotion, knowledge (overwritten by topic), memory (deduplicated, appended, and digested — older memories of the same layer drop one weight point, minimum 1, and are marked "reinterpreted"; explicitly suspended ones stay "unresolved"), and relationship debt (keyed by target + kind, overwritten or added) by character name or alias. After adopting, choose **Apply to characters**, or do it later from the event stream. Re-applying is idempotent; unknown names are skipped with a notice, and the toast reports how many older memories were digested. An emotion written by the event is not decayed by that same write-back; every later canon event drops it one step.
  - **Canon view**: a timeline grouped by chapter, showing parent events and write-back status, with a **Tension nodes only** toggle that filters the stream by the sifter score so you can jump straight to events worth expanding. **Re-run from this node** continues from a given event using only that event and earlier canon.
  - **Nodes**: a rule-based sift that ranks by causal weight (concrete world change, character write-back, number of actors, pending consequences, punctured knowledge, a rewritten current goal, a debt touched or raised), causal chains, foreshadowing in arrears (main 10 chapters / side 15 / atmosphere 30), and whether the last 3 events stalled. It flags nodes worth developing and directions to take. The score only sorts; you still decide what to adopt.
  - **Cast**: a character dashboard with current goal, core obsession, hidden desire, transient emotion and steps left, self-narrative / fear / bias, relationships and debts from the character's own point of view, the three certainty levels, and memory weights including reinterpreted / unresolved status, plus manual knowledge injection (known / suspected / wrongly assumed). It also shows what each character wanted, planned, and which layer drove the last proposal.
  - **How information asymmetry reaches the prose**: character lines in the writing context carry knowledge by context level — standard and above include current goal, core obsession, hidden desire, transient emotion, and fear; full adds self-narrative, cognitive bias, unresolved relationship debts, the known / suspected / wrongly assumed lines, and heavy memories (weight ≥ 4, with a status marker when not active). Narrative gravity anchors ride in the "World axioms" section so the assistant knows it may detour and pay a price but never silently skip them. Characters act on what they believe to be true, not the author's omniscient view. Changing knowledge changes the camera; the assistant can propose knowledge and memory changes, but you review and apply them.

## 5. Import and export

- **Import TXT**: detects headings such as "Chapter 12", "Chapter Twelve", "Chapter IV", "Volume Two: The Sea", "Prologue" and "Epilogue" (Chinese 第X章 / 卷 and `1、` numbering also work), previews the chapters, then writes them; about 2000 chapters per import.
- **Export**: whole novel or a single chapter as Markdown / TXT; "Export ZIP with illustrations" packs the Markdown and an `images/` folder with relative image links, so the pictures still open on another device.
- **Export backup**: in Settings → Data, export one, several, or all books. Book backups include outlines, story notes and their order, archives, conversations, and pending changes. A full backup also includes global settings, presets, model service configuration, and writing statistics. Set a password to transfer API keys stored in Xxzztai. **Backups do not include image files** (illustrations live in the `illustrations/` folder next to the database); to take them along, click **Export with illustrations (ZIP)** in the same backup dialog.
- **Import backup**: preview the file and select books to import as copies. A full backup can also replace your current library and settings. Xxzztai saves a database snapshot in the data folder before replacing them.

## 6. AI assistant

Panel layout:

- Top: conversation title (auto-named from the first prompt), history, new conversation.
- When you ask for an opinion about the book, the assistant can read relevant material and give a direct answer. Expand the activity or references to see what it read.
- Progress messages stay visible as the assistant displays each piece of the answer it receives. Proposals for review appear after the answer is complete.
- Each assistant message has one **Reasoning** section. During generation, the collapsed section shows only the status. Expand it to read the latest three lines, or view the full reasoning after the reply ends.
- Applying a change in the manuscript review updates its status in chat. Open **Activity log** to see individual tool results and the materials read.
- In manuscript review, use **Previous change** and **Next change** to navigate across chapters changed in the same turn. You can preview a grouped proposal one change at a time and apply it as a whole.
- The active conversation stays open when switching chapters within a book. New messages use the current chapter as context, and tasks in progress keep the chapter specified when they were sent.
- The assistant uses your latest request to choose whether to search, read, prepare note or prose edits, or prepare a deletion. Manuscript passages can serve as sources for new cards. Ask for multiple types of changes together when you need them. Use **Keep editing** on the proposal you want to revise.
- The continuation, expansion, polishing, and AI-tone cleanup shortcuts in the manuscript toolbar use their corresponding enabled presets during prose generation. Presets guide the writing, and the current request determines what can change.
- The assistant submits batches of note additions or edits together. Each item is validated independently. The activity log shows any failed items, and successful proposals stay available for review below the reply.
- Retrying a task from conversation history uses its original chapter. Tasks created with this version also retain the selection, references, and context settings.
- When you click the AI input, the quoted passage stays softly highlighted in the manuscript. Place the cursor back in the manuscript to clear the selection, or select a new passage to update the reference.
- Messages sent with selected prose show the chapter and line range. Expand the reference to see the original text sent with the message. Line numbers follow paragraphs and manual line breaks.
- Short writing requests can use the current context. For example, `这里顺一点` polishes the selected passage, `接着写` continues the current chapter, and `根据正文改章纲` reads the full chapter before proposing an updated blueprint.
- Middle: message stream. Task steps keep their order and the current step updates in place. Scroll up to read earlier messages while the assistant is working. Return to the bottom or click **New updates · Back to bottom** to resume following.
- Ask the assistant to split at a paragraph, move a chapter, or rename it. A split shortens the original chapter and inserts the second half as one change that you can review, apply, or undo. It can reuse a chapter that already contains the entire second half. Chapter deletion requires an explicit request and confirmation. Resolve any linked blueprint, archive, foreshadowing, or conversation before deleting. A move can also include a new title when requested.
- Choose a chapter operation from **Skills** in the message composer. Keep the inserted prefix and fill in the details. The assistant can search and read material and can only prepare the selected type of change for that request.
- **Merge chapters** joins two consecutive chapters in one volume, keeping the earlier chapter and removing the later one after any links to it are resolved. **Move paragraphs between chapters** selects a continuous range using quoted paragraph openings or a count from either end. Insert it at the beginning or end of another chapter, or next to a quoted paragraph. Both tools let you review, apply, and undo the changes together.
- **Organize chapters** groups moves, renames, summaries, inline edits, opening or closing transitions, and repairs to partial splits within one volume. Pending prose edits from the same turn can join the proposal when no notes depend on them. Name the chapter that already contains the duplicated ending so the assistant can verify and trim it from the source. Expand the proposal to compare the chapter order and review text changes.
- Bottom: skills (quick prompts), persona / style / archive pickers, input box, model and reasoning level, `@` references, send.
- Status line: today's usage, estimated cost, balance.

Capabilities:

- Continue, expand, polish, remove AI flavour, diagnose a chapter, draft blueprints, create character / world cards, extract story archives.
- Edit prose (paragraph-by-paragraph review), edit notes (field-level comparison), create notes, tidy blueprints, record foreshadowing.
- `@` reference chapters, characters, places, settings, foreshadowing, archives; context budget (unlimited by default; 96k / 128k / 256k / 512k presets) with per-section preview.
- Writing shortcuts and editor panels come with default prompts that you can customize in settings.
- Persona: name, role, description, greeting, extra requirements. Built-in agents ship with complete personas prefilled in the fields and can be edited directly; clearing a field falls back to the built-in default, and **Restore defaults** resets all of them.

Review flow:

1. Prose proposals show a word delta such as `319 → 338 words (+19)`. Note proposals start as clickable names. Open one to see field differences and source passages, or to apply or discard that item. Linked fields such as **Parent place** show the linked item's name. Use the checkboxes next to the names to select notes to apply together. Open **Activity log** to see tools and materials read.
2. The prose area opens the review at the first change. Deletions appear crossed out in red, and insertions are highlighted in green. Use **Go to change** for a single change, or **Previous change** and **Next change** to move between changes.
3. **Keep all** saves the entire revision immediately. **Revert all** discards it.
4. To review paragraph by paragraph, select **Keep** or **Revert**, then click **Confirm review**. Undecided paragraphs keep their original text. After closing a pending review, you can reopen it from the proposal card in the conversation.
5. After applying you can **Undo this round** or open the **change history**.

When prose is selected, a revision replaces only the selected text in the current chapter. You can also quote a unique passage to request a local edit and keep the surrounding text and formatting. Automatically suggested note changes start unchecked, with a quotation for each suggested field. If the quotation is already in the saved chapter, you can apply the note on its own. If the quotation appears only in the draft, keep the cited passage first or apply the prose and note together. You can request separate edits to personality, speech style, and long-term goals.

## 7. Settings

- **Model services** syncs the DSH model catalog, groups default-model options by route, and lets you check your DeepSeek balance. LM Studio, vLLM, and llama.cpp connect through a [custom DSH model route](ai-and-cost.md).
- **Prompt presets**: opens to custom presets. View or duplicate built-in templates and manage your own prompts for specific shortcuts and editor panels.
- **Persona**: assistant identity and limits.
- **AI & context**: context section toggles, context budget, max output, usage and cost (three unit prices, one-click official prices, daily and total stats, **spend by stage**: planning / drafting / polishing / review / memory / entity sync / illustrations / chat, with tokens and cost per stage; if a usage row fails to log, the panel says the ledger may be undercounting), custom instructions.
- **Editor**: font, size, line height, letter spacing, paragraph spacing, margins, max line width, live preview.
- **Appearance**: theme (rice paper / night sail / follow system), autosave, typewriter mode, focus mode, autosave delay, daily word target.
- **Data**: database path, open folder, copy path, export everything, import TXT, danger zone (regenerate sample novel).
- **About**: version, repository, docs, issues, build time, license, stack, credits.

## 8. Shortcuts

| Shortcut | Action |
| --- | --- |
| `Alt + 1` | Collapse / expand outline |
| `Alt + J` | Focus the AI input |
| `Ctrl / ⌘ + K` | Quick jump (chapters / characters / settings / archives / tabs) |
| `Ctrl / ⌘ + F` | Find in chapter |
| `Enter` | Send AI message |
| `Shift + Enter` | Newline in the AI input |
| `Esc` | Close overlay / leave immersive mode |

## 9. Known limits

- Text models support the DeepSeek official API and the DeepSeek service configured in Harness; illustrations use a separate OpenAI-compatible image endpoint (Settings → Image generation, Agnes by default).
- The offline demo model only produces template text and cannot really perform multi-step edits.
- One AI task is capped at 12 decision rounds; very large multi-chapter tasks may need several runs.
- Cost figures are estimates and may differ from the actual bill (cache hits, missing usage reports).
- **Illustrations**: only square / landscape / wide, with no portrait or free ratio; prompt-only, with no character reference image, so the same character can look different across chapters.
- **Image cost is not part of the Usage / cost amount**: that panel sums text tokens and counts images only; per-image billing is not estimated yet.
- **Illustrations are not in JSON backups**: the files live in `illustrations/` next to the database — copy that folder or use **Export with illustrations (ZIP)**.
