/**
 * js/maplibreGlobal.js
 * MapLibre GL JS 6 ships only as an ES module (no UMD build / window.maplibregl).
 * The rest of MIST reads the library from window.maplibregl (see js/state.js), so this
 * module loads the ESM build and publishes it on window before js/app.js runs.
 * index.html must include this <script type="module"> BEFORE js/app.js: module
 * scripts execute in document order. The worker (maplibre-gl-worker.mjs) is resolved
 * by the library relative to its own URL, so no setWorkerUrl() call is needed.
 */
import * as maplibregl from "../node_modules/maplibre-gl/dist/maplibre-gl.mjs";

window.maplibregl = maplibregl;
