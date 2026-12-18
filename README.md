# MIST — Maritime Interactive Simulation Training

Voyage planning and ECDIS assessment simulator (IMO A.893(21) / STCW A-VIII/2). It is a Windows
desktop app built with Electron and runs with no server. A browser test mode is kept for development.

## Requirements
- Node.js 22.13+ (24 recommended). The built-in `node:sqlite` module is used for the backup database.
- A browser with WebGL 2.

## Developer test mode (browser)
```
npm install
npm start
```
For development and testing only; the desktop app does not use it.
Open `http://127.0.0.1:3000`. By default the server only accepts connections from this computer.
To serve a classroom network on purpose, set `HOST=0.0.0.0` (and optionally `PORT`) before starting.
JSON Library changes (upload, update, delete) are still only allowed from the host computer.

## Run as a desktop app (Electron)
```
npm run desktop
```
No server and no open port: the app answers its own requests (the page, the JSON Library and the
SQLite backup) inside Electron, using `server/mistCore.js`. The window keeps the address
`127.0.0.1:47821` only as its name, so saved work stays where it was; nothing listens on that port.
It opens in a locked-down window: no Node access, no pop-ups, no navigation away from MIST.

## Build the Windows installer
```
npm run dist
```
Output: `dist/MIST Setup <version>.exe` (unsigned; Windows SmartScreen will warn until it is code-signed).
`npm run pack` builds an unpacked app in `dist/win-unpacked/` for a quick test.

## Instructor password

Manage (results, retries, trainees, scenarios, the JSON Library) asks for one instructor password,
the same on every PC. Set it once, on the PC you develop MIST on:

```
npm run set-instructor-password
```

It asks for the password twice (typing is hidden) and writes `js/data/instructorPassword.json`,
which holds only a salt and a PBKDF2 hash. Commit that file; every PC that gets this version of MIST
uses the same password. To change it, run the command again and update MIST on the PCs. A forgotten
password is replaced the same way. After 5 wrong tries, MIST waits 30 seconds before the next one.

## Where data is stored
| What | Where |
| :--- | :--- |
| In-progress sessions, submissions, the active custom chart | Browser **IndexedDB** (`mist_store_v3`). Older versions' `localStorage` data is moved there automatically. |
| Small UI settings (palette, display category, last-session pointer) | Browser `localStorage` (`mist_settings_v1`) |
| JSON Library (scenarios, rubrics, charts) | `data/library/<kind>/<id>.json`: plain JSON you can also edit by hand. Updates keep the old file in `data/library/.versions/`; deletes go to `data/library/.trash/`. |
| Server backup of every session | `data/mist.db` (SQLite). Sessions are saved here automatically. If browser data is cleared, MIST restores them on the next start. Submitted routes can't be changed here, and every save is logged in `session_history`. |

The data folder is `./data` for `npm start` and `npm run desktop`, and `%APPDATA%\MIST\data` for the
installed app. Set `MIST_DATA_DIR` to use another folder. On first run, the library is seeded with
the ESTI-MAR 0065 practice scenario, two rubrics and the two built-in charts.

Open **Data & Library → JSON Library & Backups** in the left toolbar to:
- upload, load, update, download and delete library items, and restore them from Trash;
- export all sessions to a `.json` file, or import them back;
- view and download the backups.

## Charts
- The built-in Gibraltar and Marinduque charts use the **real coastline** from OpenStreetMap
  (via OpenFreeMap, © OpenStreetMap contributors, ODbL), simplified to about 10 m. Their shallow
  shelves follow that coast. The grounding check tests routes against the same coastline the map shows.
- The Day palette uses sky-blue sea (`#7DC4F9`) and sage-green land (`#A2C895`) with a dark teal coastline, plus paper-chart (INT 1) symbols:
  - shallow water inside the safety contour drawn paler than the open sea;
  - magenta TSS lane limits with hollow traffic-direction arrows;
  - a tinted separation zone and magenta light flares.
- When a scenario is loaded, the view is limited to the chart's data coverage, so the edge of
  the chart data never shows on screen.
- The Gibraltar chart is a **training chart, not an official one**. Its depth areas, contours
  (5–500 m) and spot soundings are built from **EMODnet Bathymetry** (EMODnet Bathymetry
  Consortium, CC-BY 4.0), and its lights, buoys, beacons and wrecks come from **OpenSeaMap**
  (© OpenStreetMap contributors, ODbL); see `js/data/gibraltarChartDetail.js`. Its TSS, the TSS
  gate buoy, Tarifa and Europa Point lights and the two named shoals are MIST's own.
- Display categories follow IHO S-52: **Base** (land, depths and safety contour, dangers, TSS),
  **Standard** (+ lights, buoys, beacons), **All** (+ spot soundings).
- Outside the loaded chart, the world map shows faint **overview depths** (Natural Earth
  bathymetry, public domain, bundled in `js/data/world-bathymetry.geojson`, works offline).
  They are cut away over the chart and never used by the Route check. Not for navigation.

### Importing an official ENC (e.g. free NOAA charts)
1. Download a cell from NOAA (https://charts.noaa.gov/ENCs/ENCs.shtml), e.g. `US3WA01M.zip`
   (Strait of Juan de Fuca approaches).
2. In MIST: **JSON Library → Charts → Upload chart** and pick the `.zip` as downloaded, or the
   `.000` file inside it.
3. MIST converts it (in the browser, offline, `js/enc/s57Reader.js`) and adds it to the library.
   Depth areas, contours, soundings, rocks, wrecks, obstructions, lights, buoys, beacons and the
   traffic separation scheme (with lane directions) are kept, so the Route check works on it.

Only the **base edition** is read: NOAA's update files (`.001`, `.002`, …) are not applied, and the
chart notes its edition and issue date. A converted chart must stay under the library's 15 MB limit;
choose a larger-scale (smaller area) cell if it doesn't. MIST is a training tool, not a
type-approved ECDIS: imported charts are for training, not navigation.

## Tests
```
npm test        # app logic (9 suites) + server, library, backup and storage (9 suites)
npm run lint    # syntax-checks every source file
```

## Notes
- MapLibre GL 6, Turf and the fonts (Montserrat for the UI, JetBrains Mono for coordinates and
  numbers) are bundled from npm. No CDN is needed.
- MapLibre GL 6 is ESM-only. `index.html` loads it through `js/maplibreGlobal.js` (a
  `<script type="module">` that must stay before `js/app.js`), which exposes it as `window.maplibregl`.
- Map background tiles and glyphs (OpenFreeMap, MapLibre demo tiles) still need internet. See `initMap()` in `js/chartEngine.js`.
- MIST sends a Content-Security-Policy. If you add a remote tile or glyph host in
  `js/chartEngine.js`, add it to `MAP_TILE_HOSTS` in `server/mistCore.js` too, or the map can't load it.
- Debugging the desktop app: `npm run desktop` includes *View → Toggle Developer Tools*.
