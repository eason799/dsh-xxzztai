# Public website

The marketing site for <https://xxzztai.com> lives in [`site/`](../../site) and is a plain static site: no framework and no runtime dependencies. It is built into `site-dist/` (git-ignored) by `scripts/build-site.mjs` and deployed to GitHub Pages by [`.github/workflows/pages.yml`](../../.github/workflows/pages.yml). It does not touch the plugin bundle.

## Layout

| Path | Role |
| --- | --- |
| `site/content.mjs` | All copy, in Simplified Chinese (`zh`) and English (`en`). Both languages must have the same shape; `check:site` enforces it. Manuscript demo text stays untranslated. |
| `site/template.mjs` | HTML for the two pages and `404.html` |
| `site/site.css` | Styles. Color tokens are copied from `src/xxzztai/app/globals.css` at build time, so the site never defines its own palette. |
| `site/site.js` | Theme, menu, tabs, review demo, copy button. The page is fully readable without it. |
| `site/shots.mjs` | Which screenshots appear in the gallery |

The Chinese page is `/` and the English page is `/en/`; the language switch is a normal link that also remembers your choice. All links between pages and assets are relative, so the build works on a custom domain and on a project path such as `https://zzimar.github.io/dsh-xxzztai/`.

## Commands

```bash
npm run build:site     # writes site-dist/
npm run check:site     # structure, bilingual parity, links, metadata, token and motion rules
npm run preview:site   # serves site-dist at http://127.0.0.1:4173/ (PORT to change)
```

`SITE_URL` sets the public address used for canonical links, the sitemap and social cards. It defaults to `https://xxzztai.com/`. Any other value produces a **noindex preview** (`robots.txt` disallows crawling), which keeps a staging copy from competing with the real site.

```bash
SITE_URL=https://zzimar.github.io/dsh-xxzztai/ npm run build:site
```

## Screenshots

The gallery uses real captures from `docs/screenshots/`, listed in `site/shots.mjs` (Chinese UI: `workspace.png`, `workspace-dark.png`, `library.png`; English UI: `en-editor.png`, `en-editor-dark.png`, `en-library.png`). Replace a file with a fresh 1440×900 capture of the current build and rebuild. Every listed file is required: the build fails if one is missing or is not a PNG. The hero is an HTML illustration, labeled as such, not a screenshot.

## Deploying to GitHub Pages

The workflow runs on pushes to `main` that touch the site files, and on manual dispatch. It builds, runs `check:site`, uploads `site-dist/`, and deploys with `contents: read` plus `pages: write` / `id-token: write` on the deploy job only.

One-time setup (repository owner): **Settings → Pages → Build and deployment → Source: GitHub Actions**. Until Pages is enabled, the workflow stops at the *configure-pages* step. The build address comes from the Pages configuration, so the first deploys appear as a noindex preview at the project URL.

## Custom domain (optional)

The workflow never writes a `CNAME` file; with the Actions source, the domain is configured in settings only. To attach a domain later: open **Settings → Pages** in this repository, set **Custom domain**, wait for the DNS check to pass, then enable **Enforce HTTPS**, and run the **Pages** workflow again. With a domain configured, the build address becomes that domain, so the site is built indexable with a sitemap; remove the domain to roll back.
