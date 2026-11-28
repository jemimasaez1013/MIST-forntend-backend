# MIST System Module Audit & Detailed Module Reference

**Project:** MIST — Maritime Interactive Simulation Training (`mist@1.0.0`)  
**Author:** Jemima Saez  
**Updated:** 2026-11-27  
**Scope:** Full architectural audit and module reference across `server.js`, `index.html`, `css/styles.css`, `js/data/staticChartData.js`, 11 core `js/*.js` modules, 4 `js/ui/*.js` presentation modules, 9 `js/tools/*.js` modules, and `tests/verify_mist.mjs`.

---

## 1. System Overview & Runtime Stack

MIST is a browser/Electron shipboard ECDIS / Voyage Planning simulator aligned with **IMO Resolution A.893(21)** and **STCW Code Section A-VIII/2**.

| Layer | Implementation in Current Architecture |
| :--- | :--- |
| **Server / Hosting** | Node.js ES module server (`server.js` → `server/createServer.js`) using **Express 5** on `127.0.0.1:3000` (`npm start`), with the JSON Library API (`server/libraryStore.js`) and the SQLite backup API (`server/backupStore.js`). The same server runs inside the **Electron 45** desktop app (`electron/main.cjs`, `npm run desktop` / `npm run dist`). |
| **Client Module System** | Single native browser ES Module entry point (`<script type="module" src="js/app.js"></script>`), zero bundler required. |
| **Bundled Libraries** | `maplibre-gl 6.20.0` (ESM-only; published as `window.maplibregl` by `js/maplibreGlobal.js`), `maplibre-contour 0.1.0`, `@turf/turf 7.1.0`, `@fontsource/space-grotesk`, and `@fontsource/jetbrains-mono` served directly from `/node_modules/*`. |
| **Offline Persistence** | IndexedDB-primary session store (`js/storage/cachedStorage.js`, database `mist_store_v3`), with the two-phase `mist_assessment_session_v2::<scenarioId>` / `::staging` / `::bak` scheme and FNV-1a checksums from `persistenceManager.js`. Older `localStorage` data is migrated automatically. `localStorage` keeps only UI settings (`js/storage/settingsStore.js`). Every write is mirrored through `window.mistDesktopBridge` to the server's SQLite backup (`data/mist.db`). Scenarios, rubrics and charts live as JSON files in `data/library/`. |
| **Trust Boundary & Clock Note** | MIST operates strictly offline on client hardware. Authoritative wall-clock timestamps (`startedAtMs`, `deadlineAtMs`, `submittedAtMs`) survive reload/sleep and block in-app pause/reset during timed exams, **but because there is no remote authority server, a local user with OS clock or DevTools access could manipulate system time**. |

---

## 2. Complete Module Inventory

| Category | File | Primary Role |
| :--- | :--- | :--- |
| **Server** | `server.js` | Express 5 static server for frontend assets and `/node_modules` libraries on port `3000` |
| **Markup** | `index.html` | Top command bar, floating left sidebar, MapLibre viewport, right drawer, modals, single module entry (`js/app.js`) |
| **Styles** | `css/styles.css` | S-52 Day/Dusk/Night themes, floating compact sidebar, thin scrollbar, HUDs, print styles, `body.route-locked` visual states |
| **Data** | `js/data/staticChartData.js` | Static S-52 palettes, base & Gibraltar GeoJSON charts, default map constraints, empty/ESTI-MAR 0065 templates, STCW & declarative ESTI-MAR rubrics |
| **Core** | `js/state.js` | Reactive `State`, `State.session`, `State.safetyConfig`, core-logic lock guards (`isRouteLocked`, `ensureRouteEditable`), safety sync helpers, geodetic utilities, headless-safe `setToastHandler()` / `showToast()` delegation |
| **Core** | `js/persistenceManager.js` | Atomic `::staging` → `::bak` → primary writes, FNV-1a checksum validation, IndexedDB + Electron IPC mirroring, finalized submission immutability |
| **Core** | `js/evaluationEngine.js` | Pure DOM-independent assessment engine: declarative nav rules (`waypoint_proximity`, `waypoint_bearing_to_landmark`, `leg_course_in_lane`, `outcome_summary`, `time_window`), deduction rubrics, raw findings mode |
| **Core** | `js/chartEngine.js` | MapLibre initialization, S-57/ocean/route/PI/hazard layers, shared `CHART_LAYER_GROUPS`, vessel hull sprite, depth recolor, fit padding (no barrel re-exports) |
| **Core** | `js/chartInspector.js` | Pure Chart Inspector domain/query module (zero DOM queries): `LAYER_LABELS`, `getChartInventory()`, `classifyChartFeature()`, `getInspectableObjects()`, `applyLayerVisibility()`, `syncAllLayerVisibility()`, `resetAllLayerVisibility()`, `parseInspectCoordinate()`, and `flyToChartCoordinate()` |
| **Core** | `js/safetySetup.js` | Authoritative UKC & Safety Depth/XTE setup modal (`#ukcModal`), pure `calculateUkcSafetyDepth()`, top-bar readouts, submission-locked inputs |
| **Core** | `js/scheduleManager.js` | Consolidated `commitRouteEdit` pipeline, `computePassage` (`computeScheduleMetrics` alias), passage table UI, Turf XTE corridors, waypoint selection & CRUD |
| **Core** | `js/validationEngine.js` | Pure `computeSpatialValidation()` 9-point Turf.js hydrographic check engine, Safety Drawer alerts UI, hazard map overlay; delegates declarative rubric checks to `evaluationEngine.js` |
| **Core** | `js/scenarioManager.js` | Scenario loading/validation, ESTI-MAR 0065 preset, local JSON/GeoJSON uploaders, session recovery (`restoreSessionRecord`), bounds locking, archive-preserving `clearScenario()` |
| **Core** | `js/assessmentManager.js` | Pure assessment lifecycle manager (zero DOM queries): wall-clock exam timer (`startAssessmentTimer`, `syncTimerFromClock`), duplicate-guarded submission & immutable `submittedRouteSnapshot`, rubric application/unloading, GPX 1.1 & report payload builders (`buildSubmitConfirmSummary`, `buildGpxPayload`, `buildPrintableReportData`, `recordDebriefAcknowledgment`); delegates all DOM/modals/downloads to `js/ui/assessmentUI.js` |
| **Core** | `js/app.js` | Single composition root registering `setToastHandler(showToast)` and all cross-module callbacks, interaction dispatcher, S-52 top-bar palette/category controls, startup recovery, delegating left toolbar & right drawer/inspector controls to `js/ui/*` |
| **UI** | `js/ui/toastUI.js` | Manages `#toast-container` and `.toast-msg` notification lifecycle (`showToast`) |
| **UI** | `js/ui/toolbarUI.js` | Presentation controller for `#left-toolbar` collapse/expand, `#sidebar-floating-tooltip`, active tool/panel indicators (`setActiveToolButton`, `syncSidebarPanelIndicators`), transition `map.resize()` sync, and `wireToolbarEvents()` |
| **UI** | `js/ui/drawerUI.js` | Centralized controller for `#right-drawer` collapse/expand, `.drawer-tab`/`.drawer-content` switching (`switchDrawerTab`), Route Review `#safetyFilterControl` state, schedule scroll targeting (`scrollToScheduleTarget`), `wireDrawerEvents()`, plus `#chartInspectorModal` S-57 Layers & Object Inspector rendering/events (`renderChartInspectorModal`, `openChartInspectorModal`, `closeChartInspectorModal`, `isChartInspectorOpen`, `refreshChartInspector`, `wireChartInspectorEvents`) |
| **UI** | `js/ui/assessmentUI.js` | Assessment DOM & presentation controller: timer/lock chrome (`updateTimerDisplayUI`, `syncTimerStartChromeUI`, `syncTimerPlayPauseIconUI`, `bindTimerVisibilityEvents`, `syncSubmissionLockDOM`), `#submitConfirmModal`, `#assessmentModal` results/rubric breakdown, debriefing form helpers, `#reportModal` IMO A.893(21) printable report renderer, Blob file downloads (`downloadTextFileUI`), and `wireAssessmentUIEvents()` |
| **Tool** | `js/tools/historyManager.js` | Undo/Redo snapshot stack (`maxHistorySize = 60`) guarded by `ensureRouteEditable()` / `isRouteLocked()` |
| **Tool** | `js/tools/selectPanTool.js` | Select/Pan, Edit WP, Coord Inspect, Feature Inspect, lock-aware waypoint drag-editing, stacked chart & No-Go/Marker/PI popups |
| **Tool** | `js/tools/createRouteTool.js` | Continuous multi-waypoint route plotting with 5 px guard, rubber-band leg preview, lock guard |
| **Tool** | `js/tools/insertWaypointTool.js` | Snap-insert waypoint onto nearest route leg (`< 2.5 NM`), delegates commit to `scheduleManager.insertWaypointAt()` |
| **Tool** | `js/tools/deleteWaypointTool.js` | Single-click waypoint deletion delegating to `scheduleManager.deleteWaypointByIndex()` |
| **Tool** | `js/tools/measureTool.js` | EBL/VRM Range & Bearing caliper (`measure-dist`, `measure-brg`, `measure`) + `#caliper-hud` |
| **Tool** | `js/tools/noGoAreaTool.js` | Interactive No-Go polygon drawing, existing No-Go inspection, modal labeling, lock guard |
| **Tool** | `js/tools/navMarkerTool.js` | Tactical marker drop (`Abort Point`, `Wheel Over`, `Pilot Station`, etc.) & lock-guarded deletion |
| **Tool** | `js/tools/piLineTool.js` | Parallel Index (PI) clearing line calculator using Turf `lineOffset` & radar range ticks, lock guard |
| **Tests** | `tests/verify_mist.mjs` | Headless Node test suite (7 suites) verifying route editing/UKC, submission locks, wall-clock expiry, declarative scoring parity, custom scenarios, and persistence recovery |

---

## 3. Acyclic Dependency Flow & Composition Root

Static imports form a strict directed acyclic graph without barrel re-exports in `chartEngine.js` or `scheduleManager.js` and zero circular imports into `js/ui/*`:

```text
js/data/staticChartData.js
   └──▶ js/state.js
           ├──▶ js/ui/toastUI.js
           ├──▶ js/ui/assessmentUI.js
           ├──▶ js/persistenceManager.js
           ├──▶ js/evaluationEngine.js
           └──▶ js/chartEngine.js
                   ├──▶ js/scheduleManager.js ◀── js/chartInspector.js ◀── js/ui/drawerUI.js
                   ├──▶ js/tools/* (historyManager, createRouteTool, insertWaypointTool,
                   │                deleteWaypointTool, measureTool, noGoAreaTool,
                   │                navMarkerTool, piLineTool, selectPanTool)
                   ├──▶ js/safetySetup.js
                   ├──▶ js/validationEngine.js
                   ├──▶ js/scenarioManager.js
                   ├──▶ js/assessmentManager.js (consumes js/ui/assessmentUI.js)
                   └──▶ js/app.js (single composition root + js/ui/toolbarUI.js + js/ui/drawerUI.js)
```

### Centralized Callback & UI Wiring (`js/app.js`)
- `setToastHandler(showToast)` (`state.js` ← `ui/toastUI.js`)
- `wireToolbarEvents({ onModeSelect, onPanelSelect, onUndo, onRedo, onZoomIn, onZoomOut, onFitRoute, onClearRoute, onResizeMap })` (`ui/toolbarUI.js`)
- `wireDrawerEvents({ onTabSelect, onDrawerToggle, onAddWpManual, onReverseRoute, onRunSafetyCheck, onSafetyFilterChange, onResizeMap })` (`ui/drawerUI.js`)
- `wireChartInspectorEvents({ onInspectorStateChange })` (`ui/drawerUI.js`)
- `wireExportAndAssessmentEvents()` (`assessmentManager.js` → `ui/assessmentUI.js: wireAssessmentUIEvents(...)`)
- `setSafetyCheckHandler(runAutomatedSafetyCheck)` (`scheduleManager.js`)
- `setSafetySetupHandler(runAutomatedSafetyCheck)` (`safetySetup.js`)
- `setToolResetHandler((tool) => setTool(tool))` (`scheduleManager.js`)
- `setAssessmentToolResetHandler((tool) => setTool(tool))` (`assessmentManager.js`)
- `setHistoryRestoreHandler(...)` (`historyManager.js`)
- `setScenarioUiHooks({ updateTimerDisplay, syncTimerFromClock, onSubmissionReset, onSessionRestoredLocked })` (`scenarioManager.js`)
- `setSelectPanCallbacks(...)` (`selectPanTool.js`)
- `setNoGoToolCallbacks({ inspectNoGo, resetToSelectTool, triggerSafetyCheck })` (`noGoAreaTool.js`)
- `setNavMarkerToolCallbacks({ resetToSelectTool })` (`navMarkerTool.js`)
- `setPiLineCallbacks({ resetToSelectTool })` (`piLineTool.js`)
- `setCreateRouteCallbacks({ addWaypoint, setTool })` (`createRouteTool.js`)
- `setInsertWaypointCallbacks({ addWaypoint, insertWaypointAt, resetToSelectTool })` (`insertWaypointTool.js`)
- `setDeleteWaypointCallbacks({ deleteWaypointByIndex, resetToSelectTool })` (`deleteWaypointTool.js`)

---

## 4. Key Architectural Safeguards

### 4.1 Irreversible Submission Integrity & Core-Logic Route Locking
- `isRouteLocked(State)` and `ensureRouteEditable(action)` live in `js/state.js` and inspect both `State.isSubmitted` and `State.session.status` (`'submitted' | 'expired_submitted'`).
- Enforced directly inside `scheduleManager.js` (`commitRouteEdit`, `addWaypoint`, `insertWaypointAt`, `deleteWaypointByIndex`, `moveWaypoint`, `reverseRouteOrder`, `clearRoute`, `wireTableInputs`, `renderSelectedWaypointPanel`), `safetySetup.js` (`applyUkcSetup`), `historyManager.js` (`pushUndoSnapshot`, `restoreHistorySnapshot`, `performUndo`, `performRedo`), `selectPanTool.js` (drag-and-drop and popup edits), `noGoAreaTool.js`, `navMarkerTool.js`, `piLineTool.js`, `createRouteTool.js`, `insertWaypointTool.js`, `deleteWaypointTool.js`, and `app.js` (`setTool`, hotkeys, chart clicks).
- `submitAssessment()` captures an immutable `submittedRouteSnapshot`, evaluates structured `AssessmentResult`, locks editor controls via `syncSubmissionLockDOM(true)`, blocks duplicate calls (`DUPLICATE_SUBMISSION_BLOCKED`), and persists atomically via `recordFinalizedSubmission()`.

### 4.2 Authoritative Wall-Clock Exam Timer
- `startAssessmentTimer()` records `startedAtMs`, `timeLimitSecs`, and `deadlineAtMs` in `State.session`.
- `syncTimerFromClock(nowMs)` computes `elapsedSecs` and remaining countdown directly from `Date.now()` on tick, `visibilitychange`, `focus` (bound via `bindTimerVisibilityEvents()` in `js/ui/assessmentUI.js`), and post-reload restoration—eliminating drift across laptop sleep or background throttling.
- Once an active timed exam starts (`State.currentScenario.isLoaded && State.session.status === 'in_progress'`), `handleTimerToggleClick()` blocks pause/reset. When `nowMs >= deadlineAtMs`, `syncTimerFromClock()` automatically finalizes and locks the attempt (`expired_submitted`) even if fewer than 2 waypoints exist.

### 4.3 Scenario-Independent Declarative Evaluation & Printable Report Integrity
- `evaluationEngine.js` replaces all hardcoded scenario-ID branches with declarative criterion rules (`waypoint_proximity`, `waypoint_bearing_to_landmark`, `leg_course_in_lane`, `outcome_summary`, `time_window`) plus `LEGACY_RULE_DEFAULTS` for imported legacy rubric JSONs.
- Both `#assessmentModal` (`renderAssessmentModalUI`) and `#reportModal` (`renderPrintableReportModalUI` fed by `buildPrintableReportData()`) render strictly from structured `AssessmentResult`, `computePassage()`, and `getAuthoritativeSafetyConfig()` with zero DOM scraping.

### 4.4 Headless Verification & Linting Coverage
- `node tests/verify_mist.mjs` executes 7 automated suites without requiring a browser DOM (`state.showToast()` safely no-ops when no UI handler is attached, and `js/ui/assessmentUI.js` guards all DOM operations).
- `npm run lint` validates syntax (`node --check`) across `server.js`, all core `js/*.js` modules, all 4 `js/ui/*.js` modules, and all 9 `js/tools/*.js` modules.
