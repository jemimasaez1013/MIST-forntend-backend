# MIST — Maritime Interactive Simulation Training

Voyage planning and ECDIS assessment simulator (IMO A.893(21) / STCW A-VIII/2). It runs in a
browser, served by a small local Node server, or as a Windows desktop app built with Electron.

## Requirements
- Node.js 22.13+ (24 recommended). The built-in `node:sqlite` module is used for the backup database.
- A browser with WebGL 2.

## Run in the browser
```
npm install
npm start
```
Open `http://127.0.0.1:3000`. By default the server only accepts connections from this computer.
To serve a classroom network on purpose, set `HOST=0.0.0.0` (and optionally `PORT`) before starting.
JSON Library changes (upload, update, delete) are still only allowed from the host computer.

## Run as a desktop app (Electron)
```
npm run desktop
```
This runs the same server inside the app on `127.0.0.1:47821` (override with `MIST_DESKTOP_PORT`)
and opens it in a locked-down window: no Node access, no pop-ups, no navigation away from MIST.

## Build the Windows installer
```
npm run dist
```
Output: `dist/MIST Setup <version>.exe` (unsigned; Windows SmartScreen will warn until it is code-signed).
`npm run pack` builds an unpacked app in `dist/win-unpacked/` for a quick test.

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
- view and download the server backups.

## Charts
- The built-in Gibraltar and Marinduque charts use the **real coastline** from OpenStreetMap
  (via OpenFreeMap, © OpenStreetMap contributors, ODbL), simplified to about 10 m. Their shallow
  shelves follow that coast. The grounding check tests routes against the same coastline the map shows.
- Day mode water follows the *MIST Daytime Nautical Chart – Water Color Specification*
  (Dusk and Night keep their own palettes):

  | Water | Depth band | Colour |
  | :--- | :--- | :--- |
  | Deepest | beyond the deep contour (30 m, or 1.5 × safety depth if deeper); open sea | `#040c0c` |
  | Deep | safety depth to deep contour | `#3d4b53` |
  | Medium | ½ safety depth to safety depth (also lakes and rivers) | `#7096a3` |
  | Shallow | under ½ safety depth | `#aacdd6` |
  | Depth contour lines | | `#9cdcf0` |

  Land is sage green (`#A2C895`) with a dark teal coastline. Chart symbols follow paper-chart (INT 1) conventions:
  - magenta TSS lane limits with hollow traffic-direction arrows;
  - a tinted separation zone and magenta light flares.
- When a scenario is loaded, the view is limited to the chart's data coverage, so the edge of
  the chart data never shows on screen.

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
- The server sends a Content-Security-Policy. If you add a remote tile or glyph host in
  `js/chartEngine.js`, add it to `MAP_TILE_HOSTS` in `server/createServer.js` too, or the map can't load it.
- Debugging the desktop app: `npm run desktop` includes *View → Toggle Developer Tools*.
