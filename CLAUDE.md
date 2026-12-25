# CLAUDE.md

Publii Plus — fork of GetPublii/Publii (Electron 43 + Vue 2.6, GPL-3.0). Read `FORK.md` first: it lists
every change to upstream files and the extension architecture.

## Rules

- New functionality goes into `app/back-end/plus/` and `app/src/plus/` as extensions. Touch upstream files only
  when unavoidable; mark each change with a `PUBLII-PLUS` comment and add it to the table in `FORK.md`.
- To show UI in a new place, add a single `<plus-slot name="..." :context="...">` to the upstream template
  (and list the slot in `FORK.md`). Do not edit upstream components beyond that.
- Main-process IPC for extensions only via `ctx.handle()` (channels `plus:<id>:<method>`).
- Never commit to branch `upstream` (mirror of official Publii, updated by the sync workflow).
- Commit directly to `master` and push (the owner asked for this). Only the sync workflow opens PRs.
- Keep app version = upstream version (`package.json`); the Publii Plus version lives in
  `app/back-end/plus/version.json` (bump it on releases).
- User-facing docs (`FORK.md`) are in Russian; code comments in English.

## Commands

```bash
npm ci && npm ci --prefix app        # ELECTRON_SKIP_BINARY_DOWNLOAD=1 if Electron is not needed
npm test                             # Node 22 (.nvmrc); includes app/back-end/plus and app/src/plus specs
npm run prepare-editor && npm run prod
npx electron-builder install-app-deps   # rebuild native modules before running Electron
```

Run the app headless for checks: `xvfb-run -a` + Playwright `_electron.launch({ args: ['<repo>/app', '--no-sandbox'] })`
(launch the `app/` dir, not `app/main.js`, so `productName` is applied).

AI Assistant: `app/back-end/plus/extensions/ai-assistant/` (providers, tasks, config/secrets) +
`app/src/plus/extensions/ai-assistant/` (AiPanel, AiSettings, editor-adapter). UI styles must use design tokens
(`npm run audit:design-system`): `--space-*`, `--font-size-ui-*`, `--color-*`; root font-size is 10px.

Theme editor: `app/back-end/plus/extensions/theme-editor/` (overrides in `<site>/input/themes/<theme>-override`) +
`app/src/plus/extensions/theme-editor/`. Shared: `app/back-end/plus/lib/unified-diff.js`, `app/src/plus/components/PlusCodeEditor.vue`.

Windows: build full-size tools on `app/src/plus/components/PlusWindow.vue` (`:dirty`, slots `subtitle`/`actions`, `plus-window-*` classes)
and ask with `ask()` / count with `plural()` from `components/ask.js` – never `window.confirm` (loses field focus on Windows). Long runs
live in the main process: `status().running` + `cancel`, the window only follows them.

Extensions manager: `app/back-end/plus/extensions/extensions-manager/` (catalog = publii_modified release `catalog`,
see its tools/catalog.js). Shared secrets: `app/back-end/plus/lib/secret-store.js`.

Specs for Vue components follow the upstream pattern (vue-template-compiler + vm, render vnodes, no DOM).

Plugin workshop: `app/back-end/plus/extensions/plugin-workshop/` (copies with base snapshot in
`config/publii-plus-workshop/`, check in a child process via `check-worker.js`, diff/zip export) +
`app/src/plus/extensions/plugin-workshop/`. Hook log: `app/back-end/plus/hook-logger.js`, enabled by
`PUBLII_PLUS_HOOK_LOG` (render workers inherit the main process env); hook names in `app/back-end/plus/lib/publii-hooks.js`.

AI agent: `app/back-end/plus/extensions/ai-assistant/agent/` (loop with approvals/undo in `index.js`, tools in `tools.js`,
targeted post updates on Publii's models in `publii-data.js`; tool calling = `chat()` in `providers/index.js`) +
`app/src/plus/extensions/ai-agent/` (slot `site-sidebar`). Chat state lives in `chats.js` (per website, outside of the
components; `shared.js` connects it to the store), follows a running request with `agent:poll` (entries changed since a revision);
`agent:resume` goes on after an error. New tools need a label in `format.js` (tested). Publii's sidebar has `user-select: none` –
texts shown in its slots must switch it back on. Data specs use `node:sqlite` with `app/back-end/sql/1.0.0.sql`.
Web tools: `agent/web.js` (checkUrl with DNS/private-address checks, hidden Electron window in session `plus-agent-web`,
`extractInPage` runs in the page, `downloadImage`, `sanitizeSvg`), `agent/post-images.js` (gallery markup); tools `fetch_page`,
`list_post_images`, `set_post_images`. Read tools may return `_images` (data URLs) – the loop sends them as a user message
before the next model call. Shared Publii image upload: `app/back-end/plus/lib/upload-image.js` (postId 'website' → media/website).
Site tools: `agent/site-tools.js` (menus, theme settings, pages hierarchy, site settings whitelist, `_redirects` block; each plan
returns apply/undo); tools `get_menus`/`set_menu`, `get_theme_settings`/`set_theme_settings`, `list_pages`/`read_page`/`create_page`/
`update_page`, `get_site_settings`/`set_site_settings`, `set_redirects`. A write's `apply()` may return `refresh: 'site'` – the chat
then reloads the website into the store (`app-site-reload`). Several plans can be pending at once: `apply()` must read the file
again and change only its own part, `undo()` takes back only that part (never a whole-file snapshot). After `fetch_page` the
session is `sawWeb`: auto-apply is off and only hosts the user named / links already seen may be opened.

Content inbox: `app/back-end/plus/extensions/content-inbox/` (front-matter.js YAML subset, sources.js GitHub trees/blobs +
local folder, importer.js file↔post mapping/conflicts/images via Publii's uploader, publisher.js render+sync with Publii's
workers, index.js service/scheduler; `getService()` is used by the agent's inbox_* / publish_site tools) +
`app/src/plus/extensions/content-inbox/` (slot `site-tools`). Agent tools may be async; `alwaysAsk` ignores auto-apply.

Site check: `app/back-end/plus/extensions/site-check/` (render like Sync via content-inbox `publisher.render`, `scanner.js` parse5,
`checks.js` offline checks, `external.js` link checker with cache, service + `check_site` agent tool) +
`app/src/plus/extensions/site-check/` (slots `site-tools`, `sync-popup`).

AI alt texts: `app/back-end/plus/extensions/ai-assistant/alt-texts/` (images.js walks markdown/HTML/block JSON in document order –
ids `featured`/`c<n>`, describe.js vision request via `generateStructured({ images })`, index.js scan/describe/apply/undo;
IPC `alt:*`, agent tool `write_alt_texts`) + `app/src/plus/extensions/ai-assistant/AltTexts.vue` (opened from Site check).

Translations: `app/back-end/plus/extensions/translations/` (segments.js splits markdown/HTML/block JSON into pieces, translate.js
batches + fields/tags request, links.js maps `#INTERNAL_LINK#` to the target site (marker `plus-src-<id>` until mapped),
engine.js plan/write into other sites' DBs – opened synchronously only for one write via `app.setDbForSite`/`closeDbForSite`,
index.js service/scheduler/state in `config/publii-plus-translations/`) + `app/src/plus/extensions/translations/` (slot `site-tools`).
Uses `require('../ai-assistant').getStore()` for providers. Same slug in every language; source DB is never written.
Memory: `segments.js` `align()` pairs source and translated paragraphs, kept in the state entry (`memory`), so only changed parts
are sent (`segment(text, editor, memory)`); `engine.learn()` fills it for adopted translations; Overwrite ignores it.

WordPress import: `app/back-end/plus/extensions/wp-import/` (dump.js streams .sql/.sql.gz INSERTs of the content tables, model.js
meta/terms/attachments + scan + PHP unserialize, convert.js presets/mapping → items per language (wpautop, ref from title, Google Maps →
[map], gallery markup, _redirects), writer.js posts + images via Publii's uploader, index.js service/state/image cache, `adopt` into
Translations – pairs carry `fresh`; pages picked by `only` via `articleFromPage()`; TranslatePress dictionaries via `translateHtml()`) + `app/src/plus/extensions/wp-import/` (slot `site-tools`); agent tools `wp_import_scan` / `wp_import_run`.

Theme texts: `app/back-end/plus/extensions/theme-texts/` (flatten/unflatten of `<theme>.lang.json`, site override
`input/languages/<theme>.lang.json` with only changed keys, theme `locales/<lang>.json` presets, AI translation of empty keys) +
`app/src/plus/extensions/theme-texts/` (slot `theme-settings`).
