# MIST — Frontend & User Interface Architecture Guide

This document describes the complete frontend and user interface architecture of the **MIST (Maritime Interactive Simulation Training) Voyage Planning System**, covering DOM layout, CSS theming, ECDIS S-52 chart styling, floating toolbars, workspace drawers, modals, HUD overlays, keyboard shortcuts, and UI state synchronization.

*(For system-wide workflow and module dependency details, see `SYSTEM_PROCESS_GUIDE.md` and `MIST_SYSTEM_MODULE_AUDIT.md`.)*

---

## 1. Frontend Stack & Entry Point

MIST uses a zero-bundler native ES module frontend served by Express (`server.js`) from the project root and `/node_modules/*`:

| Layer | Implementation |
| :--- | :--- |
| **Document Shell** | `index.html` (`#app-container`, `100vw × 100vh` locked viewport, no page scrolling) |
| **Styling & Themes** | `css/styles.css` (CSS custom properties for Day, Dusk, and Night palettes; `@media print`; `body.route-locked`) |
| **Typography (Offline)** | `@fontsource/montserrat` (`400/500/600/700`) for UI labels and `@fontsource/jetbrains-mono` (`500/600/700`, `tabular-nums`) for maritime coordinates, bearings, depths, and timers |
| **Map & Geometry** | `maplibre-gl` (`6.20.0`, ESM, loaded via `js/maplibreGlobal.js`) for WebGL vector/GeoJSON chart rendering and `@turf/turf` (`7.1.0`) for spatial overlays & measurements |
| **Client Entry Point** | `<script type="module" src="js/app.js"></script>` (composition root wiring all UI events and tool modes) |

---

## 2. Full-Viewport Layout Hierarchy

The workspace is structured as a full-bleed nautical chart canvas (`#map-viewport`) layered beneath floating glassmorphic and paneled ECDIS controls inside `#app-container`:

```text
#app-container (100vw × 100vh, overflow: hidden)
├── #top-bar                        (48px frosted-glass command bar, z-index: 30)
├── #toast-container                (Top-center non-blocking notifications, z-index: 1000)
├── #center-stage                   (Full-viewport container; toggles .left-sidebar-collapsed / .drawer-collapsed)
│   ├── #left-toolbar               (Floating collapsible left sidebar, z-index: 21)
│   ├── #sidebar-floating-tooltip   (Fixed hover tooltip for collapsed icon mode, z-index: 60)
│   ├── #map-viewport               (Full-screen MapLibre canvas container)
│   │   ├── #map                    (MapLibre GL JS canvas)
│   │   ├── #caliper-hud            (Floating EBL/VRM measurement readout, z-index: 20)
│   │   ├── #cursor-nav-pill        (Bottom-left cursor Lat/Lon, leg preview, scale & zoom-lock pill, z-index: 20)
│   │   └── #drawer-toggle-btn      (Floating toggle button anchored to right drawer edge, z-index: 23)
│   └── #right-drawer               (456px collapsible workspace drawer, collapsed by default, z-index: 22)
└── .modal-overlay (×7)             (Centered backdrop-blurred dialog modals, z-index: 50)
```

- **Dynamic Map Resizing:** Toggling `#left-toolbar` or `#right-drawer` triggers `syncMapSizeOnSidebarTransition()` and `syncMapSizeOnDrawerTransition()` in `js/app.js`, calling `map.resize()` across transition frames so the WebGL canvas stays crisp.
- **Responsive Overlap Prevention:** `#cursor-nav-pill` and `#caliper-hud` automatically shift left (`left: 254px` → `left: 76px`) when `#left-toolbar` collapses, and MapLibre's bottom-right attribution control shifts left (`right: calc(min(456px, 48vw) + 8px)` → `8px`) when `#right-drawer` opens.

---

## 3. Theme System & Light Nautical Chart Palette

`body` carries one theme class (`theme-day`, `theme-dusk`, or `theme-night`), switched via `#paletteControl` in the top bar. Updating the theme updates CSS variables in `css/styles.css` and triggers `applyDepthRecolor()` in `js/chartEngine.js` to repaint MapLibre layers dynamically.

### 3.1 Light Nautical Chart Theme (`body.theme-day` — Default)

| Element / Role | CSS Variable | Hex / Value |
| :--- | :--- | :--- |
| **Landmass (`LNDARE`)** | `--chart-land` | `#F3F0E6` |
| **Intertidal Zone** | `--chart-intertidal` | `#E2DFC8` |
| **Deep Water (`DEPARE`)** | `--chart-deep` | `#DCECF2` |
| **Shallow Water (`< safetyDepth`)** | `--chart-shallow` | `#B9DCEB` |
| **Safety Depth Transition Band** | `--chart-safety` | `#CCE5F0` |
| **Depth Contours (`DEPARE` / `DEPCNT`)** | `--chart-contour` | `#78A9C4` |
| **Navigation Labels & Soundings** | `--chart-label` / `--text-primary` | `#263D50` |
| **Warnings, Hazards & No-Go Borders** | `--warning` / `--chart-hazard` | `#D97735` |
| **Traffic Separation Schemes (TSS)** | `--chart-tss` | `#A63A9E` |
| **Planned Route Track** | `--chart-route` | `#C82333` |

### 3.2 Dusk & Night ECDIS Palettes
- **Dusk (`body.theme-dusk`):** Muted slate panels (`#1e293b`), dark bathymetry (`#24394c` deep / `#456882` shallow), `#cbd5e1` chart labels, and frosted dark glass top bar.
- **Night (`body.theme-night`):** Low-glare bridge night display (`#080c14` app / `#0b1825` deep water / `#14293a` shallow water) preserving red/amber warning contrast for dark wheelhouse viewing.

---

## 4. Top Command Bar (`#top-bar`)

A 48px frosted-glass bar (`backdrop-filter: blur(8px)`) divided into three horizontal zones:

1. **Left — Brand, Scenario Telemetry & Exam Clock (`.ecdis-brand-zone`):**
   - **Brand Badge (`.mist-brand-badge`):** Compass emblem + `MIST` / `VOYAGE PLANNING SYSTEM` subtitle (subtitle auto-hides below `1180px` width).
   - **Vessel Particulars Pill (`#vesselParticularsBadge`):** Live `#vesselNameBadge`, `#vesselDraftBadge`, and `#vesselSpeedBadge`.
   - **Assigned Passage Limits Pill (`#passageBoundsBadge`):** `#scenarioStartBadge` → `#scenarioDestBadge` (auto-hides below `1520px` width to keep the single-row layout clean).
   - **Assessment Countdown (`#examTimer`):** Monospace `#timerDisplay` (`MM:SS`) with `#timerToggleBtn` (`#timerIcon`). Turns `.warning` (danger highlight) when `≤ 300` seconds remain on a loaded scenario; locks during active timed exams.
2. **Center — Safety & UKC Controls (`.ecdis-safety-zone`):**
   - `#safetyReadoutBtn` (`SAFETY: #safetyDepthVal`) and `#xteReadoutBtn` (`XTE: #defaultXteVal`) — clickable digital readouts that open `#ukcModal`.
   - `#ukcModalBtn` (`UKC #ukcStatusIndicator`) — displays `[Req]` or `[Opt]` depending on mandatory UKC enforcement.
3. **Right — S-52 Display Controls (`.ecdis-display-zone`):**
   - `#paletteControl`: Segmented control switching `Day`, `Dusk`, and `Night`.
   - `#displayCategoryControl`: Segmented S-52 display category control switching `Base`, `Standard`, and `All`.

---

## 5. Floating Left Voyage-Planning Sidebar (`#left-toolbar`)

Expanded by default (`width: 230px`, `max-height: min(680px, calc(100vh - 84px))`) with a custom 4px thin scrollbar (`.left-toolbar-scroll`) and a collapse toggle (`#leftSidebarToggleBtn`) that shrinks it to an icon-only `52px` rail (`.collapsed`). When collapsed, hovering or focusing any button positions `#sidebar-floating-tooltip` cleanly to the right of the icon.

Buttons use `data-mode="..."` for exclusive interactive map modes (`.active`) and `data-panel="..."` for inspector/drawer panels (`.panel-active`):

| Group | Control ID | Label | Mode / Panel | Shortcut |
| :--- | :--- | :--- | :--- | :--- |
| **A. Chart Navigation** | `#toolSelect` | Select / Pan | `mode="select"` | `Esc` |
| | `#zoomInBtn` | Zoom In | Action (respects scenario `maxZoom`) | `+` / `=` |
| | `#zoomOutBtn` | Zoom Out | Action (respects scenario `minZoom`) | `-` / `_` |
| | `#fitRouteBtn` | Center Chart | Action (`fitRouteInView()`) | `F` |
| | `#toolCoordInspect` | Coordinate Inspection | `mode="coord-inspect"` | `C` |
| **B. Waypoint & Route Plotting** | `#toolAddWp` | Add Waypoint | `mode="add-wp"` | `W` |
| | `#toolInsertWp` | Insert Waypoint | `mode="insert-wp"` | `I` |
| | `#toolDeleteWp` | Delete Waypoint | `mode="delete-wp"` | `Del` |
| | `#toolCreateRoute` | Plot Route | `mode="create-route"` | `Ctrl/Cmd+R` |
| | `#toolEditWp` | Edit / Select Waypoint | `mode="edit-wp"` | `E` |
| | `#clearRouteBtn` | Clear Route | Action (`clearRoute()`) | — |
| **C. Measurement Tools** | `#toolMeasureDist` | Distance Measurement | `mode="measure-dist"` | `M` |
| | `#toolMeasureBrg` | Bearing Measurement | `mode="measure-brg"` | `B` |
| | `#toolPiLine` | Parallel Index Line | `mode="pi-line"` | `X` |
| | `#toolMarker` | Tactical Nav Marker | `mode="marker"` | `P` |
| **D. Chart Information** | `#toolChartLayers` | Chart Layers | `panel="layers"` | `L` |
| | `#toolObjectInfo` | Object Information | `panel="objects"` | `O` |
| | `#toolFeatureInspect` | Chart Feature Inspection | `mode="inspect-feature"` | `K` |
| **E. Navigation Hazard Tools** | `#toolInspectHazards` | Inspect Navigational Hazards | `panel="hazards"` | `H` |
| | `#toolNoGo` | No-Go Area Inspection | `mode="no-go"` | `N` |
| | `#toolHazardWarnings` | Route-Hazard Warnings | `panel="warnings"` | — |
| **F. Route Review** | `#toolWaypointList` | Waypoint List | `panel="wp-list"` | — |
| | `#toolRouteInfo` | Route Information | `panel="route-info"` | — |
| | `#toolRouteReview` | Route Review | `panel="route-review"` | — |
| | `#undoBtn` | Undo | Action (`performUndo()`) | `Ctrl/Cmd+Z` |
| | `#redoBtn` | Redo | Action (`performRedo()`) | `Ctrl/Cmd+Y` / `Ctrl+Shift+Z` |

---

## 6. Chart Viewport, Layer Organization & Floating HUDs

### 6.1 Chart Layers & S-52 Display Filtering
Chart layer visibility is shared cleanly between `js/chartEngine.js` (`CHART_LAYER_GROUPS`, `syncChartLayersVisibility()`, `syncChartLabelsFilter()`) and `js/chartInspector.js` (`LAYER_LABELS`):

1. **Depth Areas** (`depthAreas`): `depth-areas-fill` (`DEPARE`)
2. **Depth Contours** (`depthContours`): `depth-areas-outline`, `depth-areas-labels` (`DEPARE` / `DEPCNT`)
3. **Soundings** (`soundings`): `soundings-labels` (`SOUNDG`)
4. **Navigation Aids** (`atons`): `atons-circles` (`LIGHT`, `BOY*`, `PILBOP`)
5. **Hazards and Obstructions** (`hazards`): `hazards-wrecks-circles` (`WRECKS`, `UWTROC`, `OBSTRN`)
6. **Coastlines and Land Areas** (`land`): `land-areas-fill`, `land-areas-outline` (`LNDARE`)
7. **Traffic Separation Schemes** (`tss`): `tss-lanes-fill`, `tss-lanes-outline`, `tss-separation-outline` (`TSSLPT`, `TSEZNE`, `PRCARE`)

Tactical student/scenario overlays (route legs, waypoints, XTE corridors, No-Go areas, nav markers, PI lines, scenario bounds, and vessel hull symbol) remain separate from `CHART_LAYER_GROUPS` so toggling chart layers never accidentally hides plotted navigation work.

### 6.2 Viewport HUD Overlays
- **Cursor Navigation Pill (`#cursor-nav-pill`):** Displays live WGS84 `POS:` (`#cursorLatLon`), rubber-band leg preview `LEG:` (`#plottingHud` / `#plotBearingDist`) when plotting, map `SCALE:` (`#chartScaleDisplay`), and scenario zoom-boundary indicator (`#zoomLimitIndicator` / `#zoomLimitBadge` with `.at-min` or `.at-max`).
- **EBL / VRM Measurement HUD (`#caliper-hud`):** Appears while measuring distance/bearing; highlights `#caliperRowDist` (`.focus-dist`) or `#caliperRowBrg` (`.focus-brg`) and displays Range (NM & m), True & Reciprocal Bearing (°T), and steaming time at vessel service speed.
- **Toast Notifications (`#toast-container`):** Non-blocking centered stack supporting `.success`, `.warning`, `.danger`, and `.info` severity accents.

---

## 7. Right Collapsible Workspace Drawer (`#right-drawer`)

Width `456px` (`max-width: 48vw`), collapsed on initial load (`class="collapsed"`), controlled via `#drawer-toggle-btn` or sidebar panel shortcuts. Houses four tabs:

| Tab (`data-tab`) | Container ID | Key UI Components |
| :--- | :--- | :--- |
| **Briefing** | `#tabBriefing` | Trainee Name/ID inputs (`#scenTraineeNameInput`, `#scenStudentIdInput`), `.json` drag-and-drop `#scenarioDropzone`, `Load Practice: ESTI-MAR 0065` (`#loadPracticeEstiMarBtn`), template download, `#briefingDetailsWrapper` vessel/instructions cards, `#briefingStartTimerBtn`, `#clearScenarioBtn`, and `<details>` GeoJSON chart uploader. |
| **Schedule** | `#tabSchedule` | 3-metric `.summary-banner` (`#totalDistVal`, `#totalTimeVal`, `#finalEtaVal`), `#selectedWpInfoPanel` inspector card, editable `#passageTable` (`#passageTableBody` with inline Name, Lat/Lon, Speed, Port/Stbd XTE, ↑/↓ resequence, and delete), `#reverseRouteBtn`, and `#addWpManualBtn`. |
| **Route Review** | `#tabSafety` | `#safetyStatusTitle` / `#safetyStatusSubtitle`, `#runSafetyCheckBtn`, 3×3 `#safetyMatrixCompact` 9-check status chips (`.passed`, `.warning`, `.failed`), `#safetyFilterControl` (`All` / `Critical` / `Warning`), and clickable `#safetyAlertsList` alert cards that pan/fly the chart to the hazard. |
| **Export & Submit** | `#tabExport` | IMO A.893(21) printable report card (`#exportReportBtn`), waypoint table CSV download (`#exportCsvBtn`), and Practical Assessment Submission card (`#submitAssessmentBtn`, `#viewResultsBtn`). |

---

## 8. Modal Dialog System

All dialogs share `.modal-overlay` + `.modal-box` (toggled with `.active`):

1. **UKC & Safety Depth / XTE Setup (`#ukcModal`):**
   - Policy enforcement toggle (`#ukcModalEnforceCheckbox`), static draft, percentage vs. fixed UKC margin (`#ukcPolicyTypeSelect`), hydrodynamic squat, CATZOC allowance (`A1`, `A2`, `B`), height of tide, default XTE, and live step-by-step equation readout (`#formulaResultVal`).
2. **Drop Navigational Marker (`#markerModal`):**
   - Marker type selector (`#markerTypeSelect`: `NO-GO AREA`, `PRECAUTIONARY AREA`, `TRAFFIC CONGESTION`, `VTS REPORTING POINT`, `ABORT POINT`, `WHEEL OVER POINT`, `PILOT STN`, `ANCHORAGE`, `FAIRWAY BUOY`, `BERTH`) + custom label (`#markerLabelInput`).
3. **Designate No-Go Hazard Area (`#nogoModal`):**
   - Captures polygon name (`#nogoNameInput`) and navigational remarks (`#nogoDescInput`) after completing a No-Go polygon.
4. **S-57 Chart Layers & Object Inspector (`#chartInspectorModal`):**
   - Chart inventory cards (`#chartInspectorSummary`), 7-item Chart Layers toggle grid (`#chartInspectorLayersList`), WGS84 coordinate inspection & jump (`#chartInspectorLatInput`, `#chartInspectorLonInput`), and filterable/searchable object directory (`#chartInspectorObjectsList`) with Fly-To buttons.
5. **Submission Confirmation (`#submitConfirmModal`):**
   - Pre-submission summary showing waypoint count, total distance, transit time, and active safety alert count before locking the route.
6. **Practical Assessment Results & Spatial Debrief (`#assessmentModal`):**
   - Score circle / raw findings header (`#assessmentScoreSection`), 9-Point Spatial Hydrographic Validation Matrix (`#assessmentMatrixTable`), optional Rubric Deductions breakdown (`#assessmentRubricDetailsContainer`), itemized findings (`#assessmentFindingsList`), Rubric JSON import/export (`#loadDefaultRubricBtn`, `#importRubricBtn`), Exercise Debriefing Acknowledgment form (`#debriefAcknowledgmentSection`), and CSV/PDF actions.
7. **Printable IMO A.893(21) Passage Plan Report (`#reportModal`):**
   - Clean light-paper formal passage schedule (`#reportContent`) with vessel/UKC particulars, waypoint & leg breakdown, PI clearing lines summary, navigational safety summary, debrief block, and 3-column officer sign-off lines. Uses `@media print` in `css/styles.css` to hide all interactive chrome and print only `#reportContent`.

---

## 9. Interaction Guards & Locked Post-Submission UI

- **Mouse & Keyboard Shortcuts (`js/app.js`):**
  - Input focus guard ignores hotkeys when focus is inside `<input>`, `<select>`, or `<textarea>`.
  - `Right-click` (`contextmenu`) or `Esc` exits active plotting (`create-route`), cancels pending PI/No-Go/measure states, and returns cleanly to `Select / Pan`.
  - `Enter` or `double-click` finishes an active `no-go` polygon.
- **Submission Lock UI (`applySubmissionLockUI` in `js/assessmentManager.js` + `css/styles.css`):**
  - Adds `body.route-locked` to visually dim disabled mutation controls (`opacity: 0.42`, `cursor: not-allowed`) and style `#passageTable` / `#selectedWpInfoPanel` inputs as read-only.
  - Disables `#toolAddWp`, `#toolInsertWp`, `#toolDeleteWp`, `#toolCreateRoute`, `#toolEditWp`, `#toolNoGo`, `#toolMarker`, `#toolPiLine`, `#clearRouteBtn`, `#addWpManualBtn`, `#reverseRouteBtn`, `#timerToggleBtn`, `#undoBtn`, `#redoBtn`, and UKC inputs, while keeping inspection, measurement, zoom, layer visibility, results viewing, CSV export, and printable report controls accessible.
  - Updates `#submitAssessmentBtn` text to `Submitted (Locked)` and replaces `#timerIcon` with a padlock icon.

---

## 10. Frontend File-to-UI Responsibility Map

| File | UI / Frontend Ownership |
| :--- | :--- |
| `index.html` | Top bar, left sidebar markup, map viewport & HUDs, right drawer tabs, and all 7 modal skeletons |
| `css/styles.css` | Day/Dusk/Night variables, glassmorphism top bar, floating sidebar/collapsed rail, table & modal styles, `@media print`, `.route-locked` |
| `js/app.js` | Sidebar collapse/expand & tooltips, drawer tab switching, `map.resize()` sync, `setTool()`, hotkey & map event dispatcher, palette/display-category toggles |
| `js/chartEngine.js` | MapLibre style/layers, `CHART_LAYER_GROUPS`, `applyDepthRecolor()`, `applyDisplayCategory()`, `syncChartLayersVisibility()`, scale & zoom-limit HUD updates |
| `js/chartInspector.js` | `#chartInspectorModal` rendering, 7 Chart Layer checkboxes, coordinate jump, S-57 object filter/search & Fly-To |
| `js/safetySetup.js` | Top-bar `#safetyReadoutBtn` / `#xteReadoutBtn` / `#ukcStatusIndicator` sync and `#ukcModal` live calculation UI |
| `js/scheduleManager.js` | `#tabSchedule` summary banner, `#selectedWpInfoPanel`, `#passageTableBody` inline editing & resequencing, `#wpCountBadge` |
| `js/validationEngine.js` | `#tabSafety` compact 9-check matrix, `#safetyAlertsBadge`, alert filtering, and click-to-fly hazard cards |
| `js/scenarioManager.js` | Top-bar vessel/route badges, `#tabBriefing` drag-drop upload & scenario briefing cards, GeoJSON chart upload UI |
| `js/assessmentManager.js` | `#examTimer` countdown UI, `applySubmissionLockUI()`, `#submitConfirmModal`, `#assessmentModal`, `#reportModal` |
| `js/tools/*.js` | Interactive canvas cursors, rubber-band previews, `#caliper-hud`, `#markerModal` / `#nogoModal` flows, and stacked feature popups |
