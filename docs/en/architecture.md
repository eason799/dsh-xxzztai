# Architecture

## 1. Shape

Xxzztai is one package that ships two halves:

```
dsh-xxzztai
├── dist/host.js     host half (Node / ESM): HTTP routes under /xxzztai, bridge to Harness models and account
├── dist/client.js   browser half (CJS bundle): sidebar entry, main panel, right-hand tabs, panel rendering
├── cordis.patch.yml inserts the plugin into the Harness composition with id=xxzztai
└── src/xxzztai/ the desk itself (React + domain logic + SQLite access)
```

Host entry `src/host.ts` exports `{ name, apply }`:

- `apply(ctx, config)` creates the bridge (`createBridge`) and mounts the HTTP handler on the `webServer` under `/xxzztai`;
- requires `connection` and `webServer`; `llm` is obtained lazily via `ctx.inject(["llm"], …)`;
- `deepseekAccount` is deliberately *not* in `inject` — it is probed with `ctx.get("deepseekAccount")` so profiles without the account service still boot.

Browser entry `client/index.tsx` attaches an open shadow root to the host element Harness provides, injects the compiled CSS into it, mounts the React app plus a portal container, and registers four slots:

| Slot | Content |
| --- | --- |
| `main` | the Xxzztai panel (key `xxzztai`) |
| `sidebar.panellist` | the **Xxzztai** sidebar entry |
| `sidebarRightTabs` / `sidebar.right.pane.tab` | right-hand tab |

## 2. Why Shadow DOM

Harness is itself a Tailwind app with global resets and `@property` rules. Xxzztai keeps its whole tree inside a shadow root so the two style worlds do not collide, and so the theme becomes one controllable layer:

1. every design token is defined on `:host, .xz-app, .xz-portal`;
2. theming writes `data-theme` onto each root via `setThemeRoots([host, mount, portal])` + `applyTheme`;
3. a `MutationObserver` watches `document.body[data-ds-dark-theme]` and mirrors Harness' light/dark changes in real time.

**Browser quirk worth knowing**: Chrome does not register `@property` rules declared inside a shadow root. Tailwind v4 utilities such as `border-*`, `shadow-*` and `ring-*` compile to `var(--tw-*)` with no fallback, so the plugin copies every `@property` block from the CSS into `document.head` once (`registerAtProperties`). Without that, all borders and shadows disappear.

Menus, dialogs and toasts render into `.xz-portal` (a fixed container inside the shadow root). Because it is not a direct child of the document, positioning and overlay bounds are computed from the panel host element's `getBoundingClientRect()` (`xxzztaiPanelBounds()`); otherwise fixed overlays would cover the whole Harness window.

Shadow DOM also retargets `event.target` for document-level listeners, so "click outside to close" would treat clicks inside an overlay as outside. Those components use `event.composedPath()` instead (`isInsideComposedPath`).

## 3. Routes and build

`src/xxzztai/app/api/**/route.ts` are Next.js-style route files exporting `GET` / `POST` / `PATCH` / `DELETE`. `scripts/build.mjs`:

1. scans them and generates `src/generated/routes.js` (a `path → handlers` table);
2. compiles `client/app.css` (Tailwind + the writing desk's `globals.css`) with `@tailwindcss/cli` into `client/styles.generated.css` and appends a small module CSS file;
3. bundles with esbuild: `dist/client.js` (CJS, browser, CSS as text, `__XXZZTAI_BUILD__` build stamp) and `dist/host.js` (ESM, node22);
4. aliases `@/` to `src/xxzztai/`, for imports from the writing desk and plugin entry points.

The host half maps `/xxzztai/api/*` onto that table, reusing Harness' session auth, error wrapping and SSE streaming.

## 4. Data

SQLite, default `$DSH_HOME/xxzztai/xxzztai.db`; override with `XXZZTAI_DB_PATH` or the plugin's `dataDir` config.

| Table | Contents |
| --- | --- |
| `novels` / `volumes` / `chapters` | novels, volumes, chapters (prose as HTML) |
| `novel_outlines` / `volume_outlines` / `chapter_blueprints` | three-level outline and blueprints |
| `characters` / `world_settings` / `foreshadows` | notes |
| `story_archives` | summaries, states, changes, timeline, conflicts |
| `story_timelines` / `world_snapshots` | story timeline (snapshot interval, story day 0) and grid world snapshots (world state per day) |
| `chat_sessions` / `chat_messages` | AI conversations |
| `agent_runs` (with change payloads) | multi-step runs, candidate changes, state, review verdicts and consecutive rejection rounds |
| `memory_revisions` / `memory_artifacts` | apply/undo receipts, hashes and per-change artifacts for read-only audit |
| `providers` / `app_settings` / `prompt_presets` | model services, settings, presets |
| `ai_logs` / `word_snapshots` | usage log, library-wide word ledger (per local day) |
| `novel_word_snapshots` | per-book word ledger keyed by (date, novel_id), since 0.9.0 |

The database is the single source of truth; the UI keeps no draft copy (review state is restored from the run record on the server).

## 5. One AI edit, end to end

```
user message
  → POST /xxzztai/api/ai/agent (SSE)
  → runAgent decision loop (max 20 rounds)
      ├─ read notes (read-only, on demand)
      ├─ delegate (read-only parallel research; subagents get source slices only, findings are evidence only)
      ├─ propose_changes (prose diff / note patches → pending candidates)
      └─ round, budget and repeated-failure guards
  → UI streams progress and candidates, with a recall ledger section carrying writing permissions
  → inline review: keep / revert per paragraph, and mark pass / warning / blocking
  → confirm → POST /xxzztai/api/ai/agent/:id/apply (version check + transaction + revision receipt)
  → optional undo (op:"undo", also recorded as a revision)
  → GET /xxzztai/api/ai/brief for a budget brief; GET /xxzztai/api/memory/revisions to audit
```

Prose requests are serialized with stable notes first, current prose and task last, deduplicating repeated prose to improve prefix-cache hits.

The recall ledger maps familiarity / accessibility / fidelity to writing permission: without a verbatim quote, a faded memory may only be written as a gist or feeling, never as quotable detail. A blocking verdict rejects the candidate and prevents apply; three consecutive rejections of the same target set `needsRecalibration` and ask for a settings reset first. Budget briefs reuse the same context sections but protect hard contracts from trimming; `scripts/quality-eval.mjs` regression-tests those decisions against annotated cases.

## 6. Boundaries

- All model calls go through the host bridge (`HarnessBridge`); the browser never sees credentials and never talks to DeepSeek directly.
- No telemetry, no upload of manuscripts. Context is only sent when you actually send an AI request, to the DeepSeek service you selected.
- Chat models use the DeepSeek official endpoint, the account route, and the Harness channel. A custom Base URL (any OpenAI-compatible endpoint) is also supported, but https is required — only local and private-network addresses (for example a self-hosted Ollama) may use http; non-HTTP schemes such as `file://` and link-local addresses (such as the cloud metadata endpoint `169.254.169.254`) are rejected. Image generation accepts any OpenAI-compatible service under the same address policy; an image URL returned by the service (`data[0].url`) must also pass that policy and share the Base URL's origin (since v0.14.6). Outbound requests never follow redirects (`redirect: "error"`), so a 302 from an allowed address cannot send the request somewhere else.
- Provider and image keys are stored as plain text in SQLite; the API only ever returns masks. That is the local-first trade-off — encrypt the data directory yourself if you put it on a shared location. Whether a backup carries keys is decided by the export options.
- `/api/novels/:id` covers the book itself (CRUD, export); `/api/novel/:novelId/*` covers resources attached to a book (directory tree, chapters, illustrations, emergence). Both live under the `/xxzztai` prefix.
- Host-side changes require restarting Harness; browser-side changes only need a refresh (asset URLs carry a content hash `rev`).
