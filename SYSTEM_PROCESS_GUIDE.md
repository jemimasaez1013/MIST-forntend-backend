# MIST Voyage Planning System — End-to-End System Process Guide

This document explains how the **MIST (Maritime Interactive Simulation Training) Voyage Planning System** operates end-to-end across its Express static server, acyclic native ES module graph, decoupled `js/ui/*` presentation layer, floating S-52 nautical chart workspace, spatial validation engine, wall-clock assessment workflow, atomic offline persistence, and maritime exports.

*(For a file-by-file module reference and callback map, see `MIST_SYSTEM_MODULE_AUDIT.md`, and for DOM/theming details see `FRONTEND_UI_GUIDE.md`.)*

---

## 1. Operational Scope & Regulatory Context

The application simulates the **Appraisal** and **Planning** phases of a shipboard ECDIS / OpenCPN voyage planning workflow aligned with **IMO Resolution A.893(21)** and **STCW Code Section A-VIII/2**:

- **Included:** Bathymetric safety-depth evaluation, Under-Keel Clearance (UKC) calculation, berth-to-berth waypoint plotting, asymmetric Cross-Track Error (XTE) safety corridors, No-Go area delineation, EBL/VRM distance & bearing measurement, Parallel Index (PI) clearing lines, S-57 layer & object inspection, 9-point spatial hazard validation, atomic offline session recovery & immutable submission locking, CSV (Excel) waypoint table export, and printable IMO passage plan reports.
- **Excluded by design:** Live Execution/Monitoring simulation (no radar target tracking, AIS streaming, GPS own-ship motion, or dynamic maneuvering physics).
- **Offline Trust & Clock Limitation:** MIST runs strictly offline in browser/Electron environments. Authoritative exam timing uses client wall-clock timestamps (`startedAtMs`, `deadlineAtMs`) with in-app pause/reset prevention, surviving reload and sleep; however, without a remote server authority, a user with local OS clock or DevTools access can still adjust client system time.

---

## 2. Modular Architecture (Express + Single Entry Point `js/app.js`)

`index.html` loads a single ES module entry point (`<script type="module" src="js/app.js"></script>`). Presentation controllers live under `js/ui/*`, domain/spatial/persistence logic lives under `js/*`, and interactive map tools live under `js/tools/*`. All cross-module runtime callbacks are wired centrally in `js/app.js`, maintaining an acyclic static import graph:

```text
server.js                     (Express 5 static server on port 3000)
index.html                    (Top bar, floating left sidebar, map viewport, right drawer, modals)
css/styles.css                (S-52 Day/Dusk/Night themes, floating sidebar, print & locked styles)
js/
├── data/staticChartData.js   (Static palettes, Marinduque & Gibraltar GeoJSON, templates, rubrics)
├── state.js                  (Single State store, State.session, State.safetyConfig, isRouteLocked, geo math, setToastHandler)
├── persistenceManager.js     (Atomic ::staging/::bak persistence, FNV-1a checksums, IDB + IPC hooks)
├── evaluationEngine.js       (Pure declarative rubric & STCW assessment evaluator)
├── chartEngine.js            (MapLibre init, S-57 layers, shared CHART_LAYER_GROUPS, hull sprite)
├── chartInspector.js         (Chart feature inventory, S-57 classifier, object directory, layer visibility & coord helpers)
├── safetySetup.js            (UKC & Safety Depth/XTE modal, pure calculateUkcSafetyDepth)
├── scheduleManager.js        (Consolidated commitRouteEdit pipeline, computePassage, table UI)
├── validationEngine.js       (9-point Turf.js spatial hazard engine + Safety Drawer rendering)
├── scenarioManager.js        (Scenario import/preset, restoreSessionRecord, map constraints)
├── assessmentManager.js      (Wall-clock timer, submission locking, CSV/rubric/report payloads, debrief persistence)
├── app.js                    (Composition root, interaction dispatcher, centralized callback & UI wiring)
├── ui/
│   ├── toastUI.js            (#toast-container renderer wired into state.js via setToastHandler)
│   ├── toolbarUI.js          (#left-toolbar collapse/expand, #sidebar-floating-tooltip, active indicators & events)
│   ├── drawerUI.js           (#right-drawer collapse/tabs/filters/scroll + Chart Layers & Object Inspector modal UI)
│   └── assessmentUI.js       (Timer/lock chrome, submit confirm modal, results/rubric modal, debrief form, IMO report & downloads)
└── tools/
    ├── historyManager.js     (Undo/Redo stacks capped at 60 snapshots, lock-guarded)
    ├── selectPanTool.js      (Select/Pan, Edit WP, Coord/Feature Inspect, WP drag-edit)
    ├── createRouteTool.js    (Continuous multi-waypoint plotting with 5px guard)
    ├── insertWaypointTool.js (Snap-insert WP onto nearest leg via scheduleManager.insertWaypointAt)
    ├── deleteWaypointTool.js (Single-click WP delete via scheduleManager.deleteWaypointByIndex)
    ├── measureTool.js        (EBL/VRM distance & bearing caliper + #caliper-hud)
    ├── noGoAreaTool.js       (Interactive No-Go polygon draw, inspection, modal labeling)
    ├── navMarkerTool.js      (Tactical marker drop/save/delete)
    └── piLineTool.js         (Static Parallel Index clearing line & radar range tick generator)
tests/
└── verify_mist.mjs           (7 headless Node verification suites for core domain, timer, lock, scoring & persistence)
```

---

## 3. Startup, Session Recovery & Assessment Lifecycle

The operational workflow preserves the strict lifecycle: **Import JSON → Validate Scenario → Load Briefing → Explicitly Start Assessment → Start Timer → Plot Route → Validate → Submit → Lock → Evaluate → Display Results**.

1. **Bootstrap & UI Wiring (`js/app.js`, `js/ui/*`):**
   - `app.js` registers `setToastHandler(showToast)` from `js/ui/toastUI.js`, attaches cross-module domain callbacks, and initializes MapLibre (`initMap`) plus map/keyboard interaction listeners on `DOMContentLoaded`.
   - `js/ui/toolbarUI.js` controls `#left-toolbar` collapse/expand, collapsed hover tooltips (`#sidebar-floating-tooltip`), active tool/panel highlights, and `map.resize()` transition sync.
   - `js/ui/drawerUI.js` centralizes `#right-drawer` collapse/expand, `.drawer-tab` / `.drawer-content` switching, Route Review `#safetyFilterControl`, schedule scroll targeting (`passageTable` / `selectedWpInfoPanel`), and the `#chartInspectorModal` S-57 Layers & Object Inspector UI (backed by pure queries/visibility state in `js/chartInspector.js`).
2. **Session Recovery (`js/persistenceManager.js`, `js/scenarioManager.js`):**
   - On startup, `loadLatestRecoverableSession()` inspects atomic storage (`::staging` / `::bak` / FNV-1a checksums). If a recoverable session exists, `restoreSessionRecord()` hydrates waypoints, hazards, PI lines, authoritative `safetyConfig`, rubric, and `State.session` timestamps—enforcing `applySubmissionLockUI(true)` when finalized or `syncTimerFromClock()` when a timed exam elapsed across reload/sleep.
3. **Planning & Consolidated Route Edits (`js/scheduleManager.js`, `js/safetySetup.js`, `js/tools/*`):**
   - Starting planning via **Start Planning Timer & Plot Route** (`startPlanningTimerAndPlot`) starts the authoritative wall-clock exam timer (`startAssessmentTimer`). Once active on a loaded scenario, `#timerToggleBtn` blocks pausing/resetting.
   - All waypoint additions, insertions, deletions, moves, reversals, and table edits pass through `ensureRouteEditable()` + `commitRouteEdit()`, pushing undo snapshots, resequencing names, updating XTE corridors and `computePassage()` ETAs, triggering safety checks, and saving atomically via `saveActiveSession()`.
   - Safety depth and UKC configuration flows through the single `State.safetyConfig` authority (`getAuthoritativeSafetyConfig` / `applySafetyConfigToState`).
4. **9-Point Hydrographic Spatial Validation (`js/validationEngine.js`):**
   - `computeSpatialValidation()` evaluates Geometry, Start/Destination Limits, Mandatory Gates, Landmass Clearance, Safe Depth, Isolated Dangers, XTE Encroachment, TSS Rule 10 & No-Go Zones, and Course Alterations (`> 75°`), plus any declarative navigation rules on the active rubric via `evaluateDeclarativeNavRules()`.
5. **Submission, Locking & Maritime Reports (`js/assessmentManager.js`, `js/ui/assessmentUI.js`, `js/evaluationEngine.js`):**
   - Manual submission or wall-clock expiry (`nowMs >= deadlineAtMs`, even with `< 2` waypoints) executes `submitAssessment()`, capturing an immutable `submittedRouteSnapshot`, computing a structured `AssessmentResult` in `evaluationEngine.js`, locking all core mutation entry points (`isRouteLocked(State) === true`), syncing lock chrome via `syncSubmissionLockDOM()`, and persisting atomically via `recordFinalizedSubmission()` (blocking duplicate submissions).
   - `assessmentManager.js` builds structured payloads (`buildSubmitConfirmSummary`, `buildPrintableReportData`, `buildCsvPayload`, `recordDebriefAcknowledgment`), while `js/ui/assessmentUI.js` renders the submission modal, assessment results/rubric breakdown (`renderAssessmentModalUI`), debriefing acknowledgment controls, IMO A.893(21) printable report (`renderPrintableReportModalUI`), and client `.CSV`/`.JSON` file downloads (`downloadTextFileUI`) without scraping DOM elements.

---

## 4. Verification

- **Headless Domain Suite (`node tests/verify_mist.mjs`):** Verifies pre-submission route editing & UKC config, core submission locking & duplicate blocking, wall-clock timer & auto-expiry, ESTI-MAR 0065 85-pt declarative rubric parity, custom scenario rubric independence, checksum/`::bak` recovery, and `computePassage` / STCW rubric consistency.
- **Syntax & Build Checks:** `npm run lint` (`node --check` across `server.js`, `js/*.js`, `js/ui/*.js`, and `js/tools/*.js`) and `npm run build`.
