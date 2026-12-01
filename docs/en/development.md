# Development

## 1. Requirements

- Node.js ≥ 22.19 (for building and checks; the runtime comes from Harness).
- A working DeepSeek Harness install (`>=0.2.1-rc.5`), ideally with two profiles:
  - a production one (e.g. `desktop`) with a released build;
  - a development one (e.g. `xxzztai-dev`) linked to this checkout through the DSH CLI.

```bash
npm ci
```

Build dependencies only (esbuild, Tailwind CLI, React types). Published packages ship `dist/`, and installing never runs lifecycle scripts.

## 2. Commands

| Command | What it does |
| --- | --- |
| `npm run build` | generate routes → compile CSS → bundle `dist/host.js`, `dist/client.js`. Any esbuild warning fails the build |
| `npm run check` | manifest checks: name, `cordis.patch.yml`, exports, README install command, artefacts |
| `npm run check:i18n` | localization gate: missing dictionary entries, untranslated server errors, and untranslated client UI strings all fail |
| `npm run smoke` | smoke test: boots the HTTP handler in a temp dir and exercises key endpoints |
| `npm run lint` | Biome static checks (`biome.json` enables only a minimal rule set: `noExplicitAny`, `noDoubleEquals`, `noConsole`, `useConst`) |
| `npm run test:e2e` | Playwright browser smoke: mounts `dist/client.js` into a fake host slot and verifies mount → fetch → render → search. CI uses bundled Chromium; when the local download is unavailable, set `PLAYWRIGHT_CHANNEL=msedge` to use the system browser |
| `npm run test:stats-edge` | statistics/planning/EPUB/CSV edge regression: deletion cascade, backup copy, month-boundary recap, leap years, plan-line math, missing-image placeholder, CSV formula injection |
| `npm run test` | the chain above plus lint, typecheck, demo/mutation/prompt/aspect regressions, and the quality evaluation |
| `npm pack --dry-run` | check that the package contains both `dist/` entry points and `cordis.patch.yml` |
| `npm run reinstall -- <profile>` | replace an existing copied install for debugging. Use the DSH CLI for the first install |

## 3. Build chain

`scripts/build.mjs` does four things:

1. **Routes**: scan `src/xxzztai/app/api/**/route.ts` and emit `src/generated/routes.js` (`{ path: { GET, POST, … } }`). Generated, git-ignored.
2. **Styles**: `client/app.css` imports Tailwind, `@source`s `src/xxzztai`, then imports the the writing desk's `globals.css`; `@tailwindcss/cli --minify` writes `client/styles.generated.css` and the module CSS is appended.
3. **Browser bundle**: esbuild `client/index.tsx` → `dist/client.js` (CJS, `platform=browser`, React external, `.css` as text loader, banner `window.__ModuleLoader__.load(...)`). The build stamp is injected via `define.__XXZZTAI_BUILD__` and shown in Settings → About.
4. **Host bundle**: esbuild `src/host.ts` → `dist/host.js` (ESM, node22).

The alias `@/` points to `src/xxzztai/`. The build resolves `@/package.json` to the root manifest.

## 4. Two traps

**1. Do not drag server modules into the browser bundle.**
When exporting helpers used by client components, check the module's imports. A helper living next to `repo` (`node:sqlite`) makes esbuild fail with `Could not resolve "node:sqlite"`. Keep pure helpers in dependency-free modules (for example `lib/ai/harness-bridge.ts`).

**2. Always write LF from scripts.**
When patching sources with Python, use `io.open(path, "w", encoding="utf-8", newline="\n")`; otherwise the whole file flips to CRLF and the diff explodes.

## 5. The localization gate

`npm run check:i18n` (`scripts/check-i18n.mjs`) does four things:

1. Scans literal arguments of `tr("…")` / `t("…")` and requires an English entry for each;
2. Scans Chinese error strings thrown by the server (`new ApiError` / `bad()` / `notFound()` / `throw new Error`) and requires an English entry for each;
3. **Scans client code in reverse**: every Chinese string literal must either be in the dictionary or be listed in `scripts/i18n-allowlist.mjs` with a reason; Chinese inside JSX text fails outright;
4. Runs the real `translateFor()` over composed errors to confirm the English output contains no Chinese.

Step 3 is the important one. Scanning only `tr("literal")` cannot see the pattern where copy lives in an array and is translated at render time with `tr(item.q)` — that is how the home page FAQ leaked a whole Chinese block into the English UI.

The allowlist `scripts/i18n-allowlist.mjs` accepts three kinds of entries only: field names and prompts sent to the model, aliases used for matching but never rendered, and demo or author content. Before adding an entry, confirm the string really cannot appear in the English UI.

## 6. Local development instance

Run a separate instance so you never touch the profile you actually use.

1. Build from the repository root, create a profile from the Web template and link the checkout:

   ```bash
   npm test
   dsh --profile xxzztai-dev --from-default-profile web --dump-config
   dsh plugin --profile xxzztai-dev add .
   ```

   `--from-default-profile` recreates the named profile. Run that line only when creating it.

2. Give that profile an isolated database in `~/.dsh/profiles/xxzztai-dev/cordis.patch.yml`:

   ```yaml
   - id: xxzztai
     config:
       dataDir: D:/dsh-xxzztai/.tmp-test/dataA
   ```

   The `id` is the plugin id inside the package (`xxzztai`), not the package name.

3. Start it:

   ```bash
   dsh --profile xxzztai-dev --port 4761 --no-open
   ```

   The log prints a URL with a token; open it in a headless browser for automation.

4. Run `npm run build` and restart the dev instance after changing runtime code. The profile remains linked to the checkout.

## 7. Visual verification (optional)

The repo does not depend on browser automation, but a headless Chrome screenshot is handy:

```bash
chrome --headless=new --no-sandbox --disable-gpu --disable-crash-reporter \
  --user-data-dir=.tmp-test/profile --hide-scrollbars \
  --window-size=1400,950 --screenshot=out.png "http://127.0.0.1:4761/?token=<token>"
```

For interaction (clicks, waiting on streaming output) drive CDP directly: connect to the `webSocketDebuggerUrl` from `/json/version` and send `Runtime.evaluate` / `Input.dispatchMouseEvent`.

## 8. Release checklist

Branch pushes and PRs run CI. Bump the version in the PR itself (never on `main` after the fact):

```bash
npm version patch --no-git-tag-version   # updates package.json and the lockfile only
```

Merge the PR first, then tag the merged commit:

```bash
git checkout main
git pull origin main
git tag vX.Y.Z
git push origin vX.Y.Z
```

Pushing the tag is what triggers the [release workflow](../../.github/workflows/release.yml): it checks that the tag matches the package version, then builds, tests, and packs once. **A PR merge alone does not publish.** GitHub Releases and npm receive the same `dsh-xxzztai.tgz`. Stable npm versions use `latest`, and prereleases use `next`.

The npm Trusted Publisher binds `release.yml` in `eason799/dsh-xxzztai` and permits `npm publish`. The workflow authenticates with OIDC. Test the package in an isolated profile by creating a novel, connecting a model, and reviewing an AI edit.

Builds generate `dist/` and ship it in the archive. Developers link the checkout. The catalog entry uses [market-entry.yml](../market-entry.yml), while [screenshots.json](../../screenshots.json) provides gallery images. The market links npm using the manifest's `repository` field.

## 9. Layout

```
client/            plugin half: shadow DOM mount, slot registration, styles
src/host.ts        host half: /xxzztai routes, model and account bridge
scripts/           build / check / check-i18n / smoke / reinstall (the check-i18n allowlist lives in i18n-allowlist.mjs)
src/xxzztai/
  app/             pages and API routes (Next-style, reused inside the plugin)
  components/      UI: editor / ai / library / settings / ui(kit)
  lib/             domain types, SQLite, repo, AI provider / agent / diff
docs/              features, AI and cost, architecture, development, FAQ, screenshots
```
