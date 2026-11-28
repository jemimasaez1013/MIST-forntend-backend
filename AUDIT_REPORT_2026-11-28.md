# MIST Audit Check — 2026-11-28

Scope: everything in this folder except `node_modules/` (37 files, ~18.7k lines). I ran the project's checks and read the security-relevant code paths.

## Automated checks

| Check | Result |
| :--- | :--- |
| `npm run lint` | ✅ Pass. **Correction:** the original script ran `node --check a b c …`, which only checks the *first* file, so only `server.js` was ever checked. It now checks all 37 source files one by one. |
| `npm test` (`verify_mist.mjs` 8 suites + new `verify_server.mjs` 9 suites) | ✅ All 17 pass |
| `npm audit --omit=dev` (what ships in the app) | ✅ 0 vulnerabilities |
| `npm audit` (incl. build tools) | ⚠️ 6 moderate, all from `minimatch` ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)) inside `electron-builder`. Build-time only, not in the app; npm's "fix" is a downgrade, so it's left as is. |
| `npm audit` | ❌ **1 critical**: `maplibre-gl` ≤ 6.4.0, XSS sanitizer bypass ([GHSA-jrc7-96c5-q579](https://github.com/advisories/GHSA-jrc7-96c5-q579)). Installed version was 4.7.1. **Now 6.20.0: 0 vulnerabilities.** |
| `npm outdated` | `maplibre-gl` 4.7.1 → 6.20.0 (major), `@turf/turf` 7.1.0 → 7.4.0, `maplibre-contour` 0.1.0 → 0.2.0 |

## Findings, most serious first

### 1. ✅ FIXED (HIGH): A submitted score can be rewritten after the route is locked
> **Fixed 2026-11-28.** `isChartLocked()` / `ensureChartEditable()` (`js/state.js`) now block chart import and base-chart restore while a timed scenario is in progress or after submission. The two buttons are also disabled on lock. Each submission records a `chartFingerprint`. `applyRubric()` / `unloadRubric()` refuse to re-score a locked attempt if the current chart doesn't match it (`CHART_CHANGED_SINCE_SUBMISSION`). Instructor re-scoring on the original chart still works. Regression test: suite 8 in `tests/verify_mist.mjs`.

The route editor tools lock after submission, but these controls don't:
- **Chart import / restore base chart** (`scenImportChartBtn`, `scenClearChartBtn`): `handleGeoJsonChartFile()` and `restoreDefaultBaseChart()` in `js/scenarioManager.js` (~lines 1130–1182) never call `isRouteLocked()`.
- **Apply / unload rubric**: `applyRubric…` / `unloadRubric()` in `js/assessmentManager.js` (~lines 380–445) re-run the evaluation against the *current* `State.chartData`. When the route is locked, they then **overwrite** the finalized `assessmentResult` through `updateFinalizedMetadata()`.

**How it plays out:** a trainee submits → imports a GeoJSON chart with no hazards (or swaps the rubric) → re-applies the rubric → the stored "immutable" result now shows a clean pass. The same swap also works *during* a timed exam, because chart import isn't blocked while `session.status === 'in_progress'`.

**Fix:** block chart import/restore while an exam is in progress or locked. Once locked, re-evaluate only against a chart snapshot captured at submission, or keep the original result and store any rubric re-score as a separate, labelled record. Add `scenImportChartBtn` and `scenClearChartBtn` to `LOCKED_EDITOR_CONTROL_IDS` (`js/ui/assessmentUI.js:18`), but enforce the rule in core logic too, not only by disabling buttons.

### 2. ✅ FIXED (MEDIUM): Vulnerable `maplibre-gl` (critical advisory)
> **Fixed 2026-11-28.** Upgraded `maplibre-gl` from 4.7.1 to 6.20.0, and `npm audit` now reports 0 vulnerabilities. v6 ships only as an ES module, so the new `js/maplibreGlobal.js` loads `maplibre-gl.mjs` and exposes it as `window.maplibregl`. No other app code needed changes: none of the APIs that broke in 5.x/6.x are used. In headless Edge, v4 and v6 rendered the same map: 58 layers, all sources loaded, and 102 rendered features across the same layers, with no CSP or script errors. Only label-collision choices differ slightly. WebGL 2 is now required. The stale `bun.lock` (which pinned 4.7.1) has been removed.
The app escapes its own popup content well (see finding 7), which limits real-world exposure. It still ships a library with a known XSS bypass and loads untrusted GeoJSON. Upgrading means a major version jump (4 → 6). Test the map layers, popups and `maplibre-contour` compatibility before you switch.

### 3. ✅ FIXED (MEDIUM): Server listens on every network interface
> **Fixed 2026-11-28.** `server.js` now binds to `127.0.0.1` by default, with an opt-in `HOST=0.0.0.0` override. Every response sends a Content-Security-Policy (`script-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `connect-src` limited to the two map tile hosts, workers allowed from `blob:`), plus `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy: no-referrer`. `X-Powered-By` is off. `style-src` still allows `'unsafe-inline'` because the UI relies on inline style attributes.

`server.js` binds `HOST = "0.0.0.0"`, so anyone on the same Wi-Fi or LAN can open the app. For a single-machine training tool, default to `127.0.0.1` and allow an override with `HOST=0.0.0.0`. The server also sends no security headers and the page has no Content-Security-Policy. A CSP limiting scripts to `'self'` would be a cheap layer of defence against XSS.

### 4. MEDIUM (partly mitigated): Exam integrity rests mainly on the client
> **2026-11-28:** Every session is now also saved to the server's SQLite backup (`data/mist.db`). The server re-checks each record, refuses any change to a submitted route or submission time (`FINALIZED_RECORD_IMMUTABLE`), and logs every save attempt, accepted or rejected, in an append-only `session_history` table. If MIST runs as a classroom server (`HOST=0.0.0.0`) on the instructor's machine, trainees can't reach that file. On a single shared machine, someone with file access could still edit `mist.db`, so it isn't tamper-proof there.

The FNV-1a checksums in `persistenceManager.js` catch corruption, not tampering: anyone with DevTools can edit `localStorage` and recompute them. `MIST_SYSTEM_MODULE_AUDIT.md` already states the clock limitation. Make sure instructors know results from an unsupervised machine aren't tamper-proof. For high-stakes use, the real fix is a signing step or submitting results to a server.

### 5. ✅ FIXED (LOW): Robustness of uploads
> **Fixed 2026-11-28.** All JSON/GeoJSON uploads (file pickers and the JSON Library) are capped at 15 MB. The chart loader has a `reader.onerror` handler. Sessions and charts now live in IndexedDB, not the ~5 MB `localStorage`, and a failed save shows a warning instead of failing silently. Numeric waypoint fields are passed through `Number()` before reaching HTML (12 places in `selectPanTool.js` and `scheduleManager.js`).

- No size limit on JSON/GeoJSON uploads. A large chart can freeze the tab or exceed the ~5 MB `localStorage` quota, which would make autosave fail quietly.
- `handleGeoJsonChartFile()` has no `reader.onerror` handler (the scenario loader does have one).
- Numeric waypoint fields (`wp.speed`, `wp.xtePort`, `wp.xteStbd`) go into HTML without escaping (`selectPanTool.js:148,154`, `scheduleManager.js:413`). They're safe only if every import and restore path converts them to numbers. Wrap them in `Number()`, or escape them.

### 6. LOW: Project hygiene
- ~~**README is stale.**~~ **Fixed 2026-11-28:** the README is rewritten, and the Electron build it described now exists (`electron/main.cjs`, `npm run desktop`, `npm run dist`).
- ~~**Two lockfiles** (`bun.lock` and `package-lock.json`) can drift apart.~~ **Fixed 2026-11-28:** `bun.lock` removed; `package-lock.json` (npm) is the single lockfile.
- ~~**Not under version control.**~~ **Fixed 2026-11-28:** git repository created and pushed to GitHub.
- `lint` now checks every file, but it's still only a syntax check (`node --check`). A real linter such as ESLint would catch more. The old `build` script was removed; `npm run dist` builds the installer.
- **WSL environment:** Node isn't installed inside WSL. `npm` resolves to the Windows install, so a plain `node` command fails in this shell and only `node.exe` works.

### 7. ✅ What's in good shape
- HTML escaping is applied consistently: around 95 `escapeHtml()` calls cover every user- or file-controlled string I traced (waypoint, marker, no-go and PI names, S-57 `OBJNAM`, alert text, inspector rows).
- No `eval`, `new Function`, `document.write`, or leftover `debugger`/`console.log`/TODO.
- Clean module layering, and the headless tests pass.
- `express.static` is scoped to specific folders, so the server doesn't expose `package.json` or other project files.
- Storage writes are wrapped in try/catch, with staging and backup recovery.

## Suggested order
1. ~~Fix finding 1 (score rewrite) and add a regression test.~~ Done.
2. ~~Bind the server to `127.0.0.1` and add a CSP.~~ Done.
3. ~~Plan the `maplibre-gl` upgrade.~~ Done (6.20.0).
4. ~~Clean up the README and lockfiles, then `git init`.~~ Done.
5. Still open: code-sign the Windows installer, add ESLint, and consider an instructor login before relying on classroom-server mode for high-stakes exams.

## Added on 2026-11-28 (after the audit)
- **JSON Library** (`server/libraryStore.js`, `js/ui/libraryUI.js`): scenarios, rubrics and charts as plain JSON files in `data/library/`. You can upload, load, update (the old version is kept) and delete (to trash, restorable) them. The server picks all file names, so paths can't be manipulated; content is validated, writes are atomic, and changes are only allowed from the host computer. The API rejects cross-origin requests and foreign `Host` headers (DNS rebinding).
- **IndexedDB as the main store** (`js/storage/cachedStorage.js`, `persistenceBootstrap.js`). All writes in one save land in one IndexedDB transaction. Old `localStorage` data is migrated automatically. The active custom chart now survives reloads.
- **`localStorage` for settings only** (`js/storage/settingsStore.js`): palette, display category and a last-session pointer.
- **JSON export/import of all sessions** (Library → Backups). Import never overwrites a submitted attempt.
- **Server SQLite backup** (`server/backupStore.js`, `js/storage/serverBackupBridge.js`), using Node's built-in `node:sqlite`. If browser data is cleared, sessions are restored on the next start.
- **Electron desktop app** (`electron/main.cjs`): Electron 45; sandboxed renderer with no Node integration; permissions denied; navigation and pop-ups blocked; NSIS installer via `npm run dist`.
- **UI font: Montserrat** (`@fontsource/montserrat`, bundled locally) replaces Space Grotesk. JetBrains Mono stays for coordinates and numbers.
- **Charts:**
  - The hand-traced land (including the boxed "Isla de Tarifa") and the straight-edged shallow shelves in both built-in charts were replaced with the real OpenStreetMap coastline and coast-following shelves. Grounding checks now use the real coast.
  - Paper-chart styling for the Day palette.
  - The view is clamped to the chart's coverage, so no cut-off edges show.
  - Regression test: `tests/verify_mist.mjs` suite 9.
- **Assessment tab redesign:**
  - Trainee → Scenario → Start stepper.
  - Required trainee details, with inline validation before a timed start.
  - Compact upload area once a scenario is loaded; JSON Library shortcuts; a labelled template download.
  - Confirmation before clearing work in progress.
  - Removed the redundant per-tab title banners.
- **Schedule tab redesign:**
  - Waypoint count added to the summary; Add waypoint and Reverse moved above the table.
  - An 8-column table that fits the drawer with no horizontal scroll, with visibly editable cells and colour-coded port/starboard XTE.
  - Actionable empty state; the waypoint/leg detail card moved below the table.
- **Map cursor:** the thin system crosshair is replaced by a high-contrast SVG cursor (dark cross, white halo, red centre dot). Insert and delete modes get a badge.
- **Duplicate and unused code removed:**
  - The `maplibre-contour` library (loaded but never used).
  - Two copies of the FNV-1a hash, merged into `fnv1aHex()` in `js/state.js`. The checksum format is unchanged, so saved sessions still verify.
  - Three GeoJSON FeatureCollection checks, merged into `isValidFeatureCollection()`.
  - A second file-download routine and the `computeScheduleMetrics` alias.
  - Unused sidebar wrappers in `app.js`, and the old zoom-button wiring. Keyboard +/- now uses the same zoom actions as the map control.
  - 18 CSS rules for removed layouts.
- **Repo fix:** the `.gitignore` rule `data/` also matched `js/data/`, so `js/data/staticChartData.js` was missing from the first push. The rule is now `/data/`.
- **Verified:** in headless Edge (library load, chart lock, IndexedDB reload, migration, server restore after wiping browser storage), and in both the dev and packaged Electron app (no console errors).
