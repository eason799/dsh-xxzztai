<div align="center">

<img src="icon.svg" alt="Xxzztai: a vermilion seal and brushstroke X on a rice-paper page over deep ink" width="88" height="88">

# Xxzztai 小说写作台

**A long-form writing desk inside DeepSeek Harness.**

Manuscript, outline, world notes and an AI assistant on one desk.<br>
Your book stays local, the model is the DeepSeek you already configured, and every AI edit is reviewed by you.

[![DSH version](https://img.shields.io/badge/DSH-%E2%89%A5%200.2.1--rc.5-4f7864?style=flat-square)](#install)
[![Node for builds](https://img.shields.io/badge/Node-%E2%89%A5%2022.19-4f7864?style=flat-square)](https://nodejs.org)
[![Version](https://img.shields.io/github/v/release/eason799/dsh-xxzztai?label=version&style=flat-square)](https://github.com/eason799/dsh-xxzztai/releases/latest)
[![license](https://img.shields.io/badge/license-PolyForm%20Noncommercial-a97f2b?style=flat-square)](LICENSE)

[Install](#install) · [First run](#first-run) · [Features](#features) · [AI and cost](#ai-and-cost) · [Screenshots](#screenshots) · [Data and backup](#data-and-backup) · [Troubleshooting](#troubleshooting) · [Development](#development) · [中文](README.md)

</div>

> [!NOTE]
> Xxzztai is still being polished; UI and behavior will keep changing. Bugs and ideas are welcome in [Issues](https://github.com/eason799/dsh-xxzztai/issues/new/choose) — the Bug report / Feature request forms (with environment and steps) get fixed faster. Pull requests are welcome too.

[![Xxzztai inside DeepSeek Harness: chapters on the left, prose in the middle, AI assistant on the right](docs/screenshots/en-editor.png)](docs/screenshots/en-editor.png)

The three-pane writing desk in DeepSeek Harness — chapter tree, prose, and the AI assistant side by side. All UI labels in these screenshots are English; the manuscripts shown are the bundled Chinese demo books (create a new book to write in English).

<p align="center"><sub>Three-column writing desk · sample manuscript · click for full size</sub></p>

## What this plugin is

Xxzztai is a **DeepSeek Harness plugin**, not a standalone app. After installation a **Xxzztai** entry (「小说写作台」 when the interface is Chinese) appears in the Harness sidebar; opening it gives you a long-form writing desk rendered inside the panel.

- **Writing desk** — novels / volumes / chapters, three columns (outline · prose · AI), autosave, word counts, focus mode, adjustable typography, and two themes (rice-paper light, night-sail dark).
- **Notes at hand** — chapter blueprints, characters, world settings, foreshadowing and story archives live in the left rail, edited in place without leaving the page.
- **AI proposes, you decide** — the assistant reads your notes, works in several steps, and proposes prose and note changes; prose is reviewed paragraph by paragraph (green insertions, red deletions) and only what you keep is written into the manuscript.
- **Emergence simulation**: world axioms act as the constraint base. Each character proposes independently from the six-layer minimum — core obsession, current goal, hidden desire, fear and self-narrative, information boundary, relationship debt — plus a transient emotion layer that decays with every event, publishing only its action while keeping its intent private; in cautious mode it also gets one reaction round to everyone else's public move before an aggregate adjudication. Candidates compare short-, mid-, and long-term consequences; adopted events enter canon and write state, current goal, transient emotion, knowledge, memory, and debts back to characters. Old memories are downweighted and marked "reinterpreted" or "unresolved" instead of merely appended. You can also register **narrative gravity anchors** as soft constraints (e.g. "forgiveness can only come after the truth is known"); they reach the aggregate adjudication and writing context, never a single character's own cards. The canon stream can switch to **tension nodes only** in one click. Characters carry their own cognition (known / suspected / wrongly assumed) and decaying memories, so the simulation runs on information asymmetry — who knows what — instead of the author's omniscient view. The assistant is wired into the system too: register, revise, or delete world axioms through conversation (candidates need your confirmation), and while writing it honors each character's own beliefs, so wrongly assumed entries grow into misunderstandings and reversals instead of being quietly corrected.
- **Craft methodology and discipline** (adapted from Maoying): six coach presets — payoff pacing, foreshadowing stewardship, golden opening, review checklist (P0/P1/P2 grading), suspense & contrast, volume architecture; a per-book, editable style baseline injected into the AI context with immediate effect; foreshadow cards carry a priority and an expected payoff chapter, with an automatic cleanup reminder past 15 active threads.
- **Local first** — manuscript, notes and conversations live in a local SQLite file; the model comes from the DeepSeek service you already configured in Harness, so there is no second API key to manage. The bundled sample books are Chinese demo manuscripts, included to show the workflow; create a new book to write in English.
- **English and Chinese** — the interface follows the Harness language (`Settings → General → Language`): the sidebar entry and every screen switch between 小说写作台 and Xxzztai. Manuscripts are never translated, and the AI replies in the language you write in.

## Install

Requires DeepSeek Harness `>=0.2.1-rc.5`. Choose the command for your profile to install the prebuilt package from [npm](https://www.npmjs.com/package/dsh-xxzztai).

```bash
# Web
dsh plugin --profile web add dsh-xxzztai

# Desktop
dsh plugin --profile desktop add dsh-xxzztai
```

Then **quit Harness completely and start it again** — a page refresh is not enough, because the plugin ships host-side code.

For offline installation, download `dsh-xxzztai.tgz` from [GitHub Releases](https://github.com/eason799/dsh-xxzztai/releases/latest) and run `dsh plugin --profile <profile> add "<local archive path>"`.

How to confirm it worked:

1. a **Xxzztai** entry appears in the left sidebar;
2. Check the version and build time in `Xxzztai → Settings → About`. The build time comes from the bundle.

To update, run `dsh plugin --profile <profile> add dsh-xxzztai@latest` in the same profile and restart Harness. To roll back, replace `@latest` with the desired version, such as `@0.1.1`. This also switches an existing GitHub install to npm.

## First run

1. Open **Xxzztai** from the sidebar and click **New book** on the shelf (title, genre, cover color, one-line pitch).
2. Open the novel and click **Write** to enter the three-column desk.
3. Type into the AI box on the right, e.g. "make the first paragraph more vivid, only the first paragraph", "draft a blueprint for the next chapter", "create a character card for Shen Yan".
4. Prose edits open in a review view: keep or revert each paragraph, then press **Confirm review** — only kept paragraphs are written. Note changes are confirmed item by item in the task card.

Where the model comes from (`Settings → Model services`):

| Route | What you need | Notes |
| --- | --- | --- |
| DSH account sign-in | Signed in to DeepSeek inside Harness | Recommended, zero setup, balance readable |
| Official API key | `DEEPSEEK_API_KEY` | Pay per token; can also be stored on Harness' model page |
| Custom DSH model | Configure the API under Settings → Models in DSH | Connects to LM Studio, vLLM, or llama.cpp |
| Offline demo | Nothing | Template text only, for trying the UI; cannot really edit |

Pick a model in Xxzztai's Model services or in the writing assistant. Models are grouped by DSH route.

## Features

![Shelf](docs/screenshots/en-library.png)

**Writing**

- Novel / volume / chapter tree with word counts and status; create, reorder, navigate
- Autosave with an adjustable delay, manual save, and live word, paragraph, and reading-time stats
- Chapter version history with snapshots, previews, and an automatic snapshot before restoring earlier text
- Typography controls: serif or sans, size, weight, line height, letter spacing, paragraph spacing, margins, max line width
- Focus mode, typewriter mode, writing goal and daily target
- `Alt + 1` collapse the outline, `Alt + J` focus the AI box, `Ctrl / ⌘ + K` quick jump, `Ctrl / ⌘ + F` find in chapter

**Notes**

- Three-level outline: book / volume / chapter blueprints (goal, conflict, scene beats, hooks)
- Character cards, world settings, foreshadowing, story archive (chapter summary, character states, setting changes, timeline, unresolved conflicts)
- Settings stay hidden from the AI until their reveal chapter; turning off "AI visibility" hides them even from explicit `@` references
- TXT import (chapter titles detected, preview before writing), Markdown / TXT export
- Style profile: the overview page's **Style profile** card extracts executable style rules (600 characters max) from a finished chapter; when a profile already exists, the result is merged with it before it is written back. Prose is never touched
- Outline sync: **Sync to prose** in the chapter blueprint panel recomputes this chapter's summary, outline goal and target length from what is actually written — titles and prose stay untouched
- Timeline: place chapters on story days (start day plus span); **Place in order** gives each chapter one grid cell, and the **Timeline · World snapshots** dialog on the overview page sets the snapshot interval and story day 0
- Grid world snapshots: filled grid point by grid point (30 days by default) up to the end of the story, each recording the world, characters, factions, relations, items and events at that moment. A cell with no written chapters carries the previous snapshot over. Drafting automatically uses the snapshot in effect before the chapter, and **World snapshot** can be switched off in Settings

**AI assistant**

- One conversation handles continuation, rewriting, card creation, note edits and blueprint drafting, with skill presets, style presets and a customizable persona
- `@` to reference chapters, characters, settings, foreshadowing and archives; context budget and per-section preview
- Progress steps keep their order, the current step updates in place, and autoscroll pauses while you read back
- Prose changes are reviewed inline (green insertions, red deletions); note changes are compared field by field
- The assistant finds and reads material as needed, then prepares changes for review. You can review successful changes in a batch and check any failures in the execution log. Ask for notes alongside new prose to get note proposals with source quotes you can verify
- Save frequently used instructions as prompt presets. The toolbar's continuation, expansion, polishing, and AI-tone cleanup shortcuts use the corresponding presets
- Parallel read-only research: the assistant can fan out independent setting, plot, character, prose and review checks to focused subagents. Each receives only the named source slices; findings are evidence and never bypass item-by-item review
- Recall ledger: context lists familiarity / accessibility / fidelity for character memories, foreshadowing and canon events, and caps how precisely an old event may be written. Without a verbatim quote, a faded memory is not treated as quotable detail
- Three-color review: candidates can be marked pass / warning / blocking. Blocking is a one-vote veto, and three consecutive rejections of the same target prompt a settings recalibration
- Version receipts: every apply or undo writes a SQLite audit entry (monotonic revision plus a verifiable artifact). A read-only API can query by book, revision or artifact
- Budget briefs: hard contracts (book info, author instructions, canon events, and similar) survive trimming while lower-priority material drops first. `npm run quality:eval` regression-tests those decisions against annotated cases

**Emergence simulation**

- World axioms (hard axioms / social laws / world gravity; core / peripheral precision) act as the constraint base and are injected into the AI context
- Five views — **Simulate / Canon / Nodes / Cast / Axioms**: simulate produces candidates, Canon holds established facts, Nodes shows where to write next, Cast shows who knows what, Axioms sets the constraints
- Three intervention levels: **Cautious** (up to 4 characters each propose, then one reaction round to everyone else's public move, candidates judged one by one), **Balanced** (up to 3 characters propose, then results are merged and compared side by side), **Autonomous** (one shot, skipping per-character calls). Change it in Settings or in the simulation panel
- Characters as agents: every character carries six-layer cards — core obsession, current goal, hidden desire, fear and self-narrative, information boundary (knowledge), relationship debt — plus a decaying transient emotion. Each gets only its own card: relationships and debts from that character's point of view, knowledge, memory, and the action plus driver it proposed last round, then proposes independently from its own incomplete information. A proposal first names its driver (obsession / goal / desire / fear / debt), then separates the **public action** from the **private intent**: rivals and the aggregator see what was done, while intent, cost, blind spot, and read of the situation stay with the character and the adjudicator. In the cautious reaction round a character sees only other characters' public actions and may hold, adjust, escalate, or withdraw
- Simulation panel: write a catalyst prompt (it can be left blank), and the AI produces 2–4 candidate events from the axioms and established facts; side-by-side cards compare short-, mid-, and long-term consequences
- Choose who takes the stage: name the characters to run, or simulate a single character to see what that one person would do in the current situation. Leave it empty and the cast takes the stage in protagonist / antagonist / supporting order, up to 4. Every character sheet also has **Stage only them**
- You adjudicate each candidate: accepted ones enter the canon event stream, rejected ones are only marked; the AI never decides for you
- Canon events carry a chapter anchor and a parent event; the stream groups by chapter, traces the causal chain, has a **Tension nodes only** toggle to jump straight to events worth expanding, and can re-run from any node
- After adopting an event you can **Apply to characters**: state, current goal, transient emotion, knowledge, memory, and relationship debt are written into character sheets by name or alias. Memory digests instead of only appending — older memories of the same layer drop one weight point (minimum 1) and are marked "reinterpreted"; explicitly suspended ones stay "unresolved". Debts are keyed by target + kind (promise / debt owed / shared secret / humiliation / gratitude / trust / resentment), weight 1–5, status open / settled / broken. Re-applying is idempotent, and unknown names are skipped with a notice
- Canon events feed later simulations and enter the writing context as facts that already happened and can't be changed
- The **Nodes** view is a rule-based sift: it ranks by causal weight, punctured knowledge, rewritten current goals, debts touched, foreshadowing in arrears, and stalled tension, then lists directions to develop. The score only sorts; you still decide what to adopt
- Character cognition and memory (information asymmetry): each character has three levels of certainty — known / suspected / wrongly assumed — and memories that decay by weight, carrying a status of active / reinterpreted / unresolved. The six-layer structure (core obsession / current goal / hidden desire / fear and self-narrative / information boundary / relationship debt) shapes choices under pressure, and transient emotion is the shortest layer — one step down per canon event. The core obsession is a hard constraint that can only be broken at a price, and events can rewrite the current goal. Both simulation and writing context are injected by "who knows what": wrongly assumed entries become the fuel for misunderstandings, betrayals and reversals. Characters act on their own cognition, not the author's omniscient view
- The **Axioms** view also holds narrative gravity anchors: your soft constraints on where the story goes, not fixed endings (e.g. "forgiveness can only come after the truth is known"). Anchors reach the aggregate adjudication and the writing context, never a single character's own cards; characters may detour and pay a price but cannot silently skip them. Pause an anchor without deleting it
- The **Cast** view is a character dashboard: current goal, core obsession, hidden desire, transient emotion with steps left, self-narrative / fear / bias, relationships and debts from the character's own point of view, the three certainty levels, and memory weights with status. It marks who is agent-ready and who is hidden from the AI, and shows each character's last proposal — what it wanted, what it planned, and which layer drove it — plus manual knowledge injection

## AI and cost

- **Models** — models from all available DSH routes appear in both `Settings → Model services` and the writing assistant. See [AI and cost](docs/en/ai-and-cost.md) for LM Studio, vLLM, and llama.cpp setup.
- **Catalog** — `deepseek-flash` (DeepSeek-V4.1-Flash, text and images) and `deepseek-v4-pro` (DeepSeek-V4-Pro, text only), roughly 1M tokens of context each; new models registered in Harness are synced automatically.
- **Balance** — the **Balance** button under the composer queries the signed-in DSH account, no key needed.
- **Cost** — the footer shows *today's* cumulative estimate, not a single task. Unit prices come from a built-in DeepSeek price table and switch between peak and off-peak by Beijing time (peak: weekdays 09:00–12:00 and 14:00–18:00; everything else, including weekends and public holidays, is off-peak at half price). **Estimates only — the DeepSeek bill is authoritative.**
- **Usage controls** — a short model call determines the scope of each request. Routine decisions skip deep thinking, short polishes use a lower thinking level, and long tool results are paginated.

## Screenshots

| Bookshelf (English UI) | Writing desk (English UI) |
| --- | --- |
| [![Shelf: book cards with cover colors](docs/screenshots/en-library.png)](docs/screenshots/en-library.png) | [![Three-column writing desk with the AI panel](docs/screenshots/en-editor.png)](docs/screenshots/en-editor.png) |

More: [model services](docs/screenshots/en-settings.png) · [Chinese screenshots](docs/screenshots/library.png) · [screenshot notes](docs/screenshots/README.md)

## Data and backup

- Manuscripts live in `$DSH_HOME/xxzztai/xxzztai.db` (plus `-wal` / `-shm`). `Settings → Data` shows the real path and can open the folder.
- Set `XXZZTAI_DB_PATH` to select a database file. If the profile's `cordis.patch.yml` sets the plugin's `dataDir`, its `xxzztai.db` takes precedence.
- In **Settings → Data → Export backup**, download a `.xxzztai` file. Select books to back up their manuscripts, story notes, and AI history. A full backup also includes global settings, presets, model service configuration, and statistics.
- Use **Import backup** to preview the file and import copies. With a full backup, you can also **Restore full library**. Xxzztai creates a `xxzztai-before-restore-*.db` snapshot in the data folder first. To roll back, quit Harness, replace the current database with that snapshot, and move the current database’s matching `-wal` and `-shm` files out of the folder.
- Full exports omit model service API keys by default. Select **Encrypt the backup and include model service API keys** to transfer keys stored in Xxzztai. Set up Harness-managed accounts and credentials separately on the destination.
- Before upgrading the database schema, Xxzztai creates a full snapshot in the same folder. If the backup fails, the upgrade stops. After a successful upgrade, Xxzztai keeps the three most recent automatic upgrade backups.
- Removing the plugin does not delete your manuscript; the database stays where it is.

## Troubleshooting

<details>
<summary>No **Xxzztai** entry in the sidebar</summary>

Make sure you fully quit and restarted Harness (a page refresh is not enough), then check `Settings → Plugins` that `dsh-xxzztai` is enabled and at the version you just installed.
</details>

<details>
<summary>"no API key" / model unavailable</summary>

The selected model uses the official API key route, which needs a credential. Pick a model in the DeepSeek account group in Xxzztai or enter the API key under Settings → Models in DSH.
</details>

<details>
<summary>Balance shows a dash or says not signed in</summary>

Balance comes from the DeepSeek account signed in to Harness. Sign in there first, then press **Balance** again.
</details>

<details>
<summary>Cost always says unknown</summary>

That request returned no usage (for example it was interrupted), or the model is not in the built-in price table and no unit price is configured in `Settings → AI & context`. Fill in the three prices to get an estimate.
</details>

<details>
<summary>Where is my manuscript / how do I move it</summary>

See “Data and backup” above. Export a full backup and restore it on the new machine.
</details>

<details>
<summary>Uninstall</summary>

```bash
dsh plugin --profile desktop remove dsh-xxzztai
```

Then restart Harness. Your manuscript is not deleted.
</details>

## Development

Requires Node.js ≥ 22.19 (build and checks only; the runtime comes from Harness).

```bash
npm ci      # install build dependencies from package-lock.json
npm test    # build dist/, check the manifest and run smoke tests
```

```bash
client/     plugin half: Shadow DOM mount, slot registration, style entry
src/host.ts host half: REST/SSE routes under /xxzztai, model and account bridge
src/xxzztai/  the desk itself (React components, domain logic, SQLite access)
scripts/    build, check, smoke, reinstall, website build
site/       source of the website (xxzztai.com)
docs/       features, AI and cost, architecture, development, FAQ
```

See [development](docs/en/development.md) for the build chain and local testing, [architecture](docs/en/architecture.md) for the data model, [features](docs/en/features.md) for the full list, [AI and cost](docs/en/ai-and-cost.md) for model details, and [FAQ](docs/en/faq.md) for troubleshooting.

The website ([xxzztai.com](https://xxzztai.com)) is a static site in `site/`: `npm run build:site` builds it, `npm run check:site` checks it, `npm run preview:site` previews it locally, and GitHub Pages deploys it from `main`. See [website](docs/en/website.md) for details and the domain cutover steps.

Chinese docs: [README.md](README.md) · [docs/](docs/features.md)

## Roadmap

- **v0.6.0 (current)**: `ai_logs` gains a **stage** (planning / drafting / polishing / review / memory / entity sync / illustrations / chat), and Settings › Usage adds a Spend by stage breakdown, so you can see which step the money went to; if a usage row fails to log, the ledger says it may be undercounting instead of pretending to be complete. Character and setting states in the story archive each get a **basis** dropdown (text fact / author setting / unconfirmed guess / plan): guesses and plans no longer feed L0 hard contracts and are labelled "(guess, unverified)" or "(plan, not yet happened)" when injected;
- **v0.5.3**: the Style chip in the composer no longer means "nothing set if nothing chosen" — the first dropdown item is **Follow the book (default)**; with no override the chip reads "Style · follows the book", meaning the style profile in the book details is used with no extra instruction; choosing one of the five common styles overrides it for subsequent messages only;
- **v0.5.2**: new built-in preset "Director's-eye review" — checks a chapter as a scene, on four axes (shot ownership / beat placement / shootability / props and bodies); diagnose only, never rewrites; comedy structure turns on only when a comic register is set and never quotes a specific director's lines or set pieces;
- **v0.5.1**: L0 hard contracts are now injected by **per-kind quota** (6 canon events / 4 open relationship debts / 2 high-priority foreshadows, unused quota redistributed), instead of truncating the first 12 in collection order — which used to push out exactly the open debts and foreshadowing the scene must not violate; dropped entries are named in the prompt, and the memory-health warning now says a single chapter gets at most 12 and the rest need the recap, lists what was dropped, and links to the chapter where it was established;
- **v0.5.0**: illustrations now support square / landscape / wide, with the size and a matching composition line following the choice; style moved down to the book — the one in Settings is now the default inherited by new books, and each book can set its own illustration style under Edit book details; every illustration request, successful or failed, is written to `ai_logs`, and the usage panel shows "Illustrations: x today · y total" (amounts still not wired in); new `novels.illustration_style` column (v21 migration, existing databases are patched automatically);
- **v0.4.1**: the four chapter panels in the right rail now form an accordion (one open at a time, capped at 30% of the viewport) and the AI panel keeps a minimum height; the backup dialog states that images are excluded and offers Export with illustrations (ZIP) directly; illustrations are no longer auto-inserted by default; without an image key the panel only offers Set up image generation; feature docs now cover illustrations on demand;
- **v0.4.0**: on-demand illustrations with auto-insert after the selected passage, deleting an illustration cleans up both the text and files, and ZIP export with illustrations; six text metrics, language-gene backfill, foreshadowing-to-outline binding, and cognition/memory update candidates;
- **v0.3.0**: search chapter titles in the contents pane (no more scrolling through long books), export failures now say why, an optional book word goal when creating a book, and volume word counts that add up to the book total; one action now has only one English label;
- **v0.2.1**: writing desk, notes system, chapter version history, AI review, and cost visibility; built-in agent personas, prefilled settings fields, and default extra requirements wired into the prompt;
- **Next**: EPUB export and more detailed writing statistics;
- **Later**: knowledge-graph view, model comparison, collaborative review.

## Credits

The interface and domain logic come from [Yanfield](https://github.com/ZzimaR/dsh-yanfield). Xxzztai is a derivative work of that project, packaged as a DeepSeek Harness plugin and reusing the model services and light or dark theme configured in Harness.

## License

[PolyForm Noncommercial 1.0.0](LICENSE): use, study, modify and share freely; no commercial use. Novels written with it belong to their author.
