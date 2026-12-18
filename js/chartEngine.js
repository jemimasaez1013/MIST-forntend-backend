/**
 * js/chartEngine.js
 * MapLibre GL JS chart initialization, S-52 chart layers, 2D start ship outline symbol,
 * scenario zoom/bounds locking, depth recoloring, and S-52 display category toggles.
 */

import {
  S52_PALETTES,
  DEFAULT_MAP_CONSTRAINTS,
} from "./data/staticChartData.js";

import { maplibregl, turf, State, formatMaritimeCoord } from "./state.js";
import {
  computeTssArrowFeatures,
  computeDepthContourLines,
  maskWorldBathymetry,
  worldDepthContourLines,
  registerChartIcons,
  CHART_ICON_IDS,
} from "./chartSymbols.js";

/**
 * Authoritative logical layer group to MapLibre layer ID mapping.
 * Shared with chartInspector.js so layer visibility controls always match rendered layers.
 */
export const CHART_LAYER_GROUPS = {
  depthAreas: ["depth-areas-fill"],
  depthContours: ["depth-areas-outline", "depth-contour-labels", "depth-areas-labels"],
  soundings: ["soundings-labels"],
  atons: ["atons-circles", "lights-flare"],
  hazards: ["hazards-wrecks-circles"],
  land: ["land-areas-fill", "land-areas-outline"],
  tss: ["tss-lanes-fill", "tss-lanes-outline", "tss-precaution-outline", "tss-separation-outline", "tss-arrows"],
};

/**
 * Which chart layer groups each ECDIS display category shows, as in IHO S-52:
 *  - Display Base (can never be removed): coastline/land, depth areas and the safety contour,
 *    isolated dangers, and traffic separation schemes (routeing measures).
 *  - Standard: Display Base plus aids to navigation (lights, buoys, beacons).
 *  - All (All Other): Standard plus spot soundings.
 * The Layers panel can still switch a group off; a category never switches one on that it excludes.
 */
// Buoys and beacons (lights are drawn separately as flares). ENC imports bring all of these.
const ATON_CLASSES = [
  "BOYSAW", "BOYLAT", "BOYCAR", "BOYSPP", "BOYISD", "BOYINB",
  "BCNLAT", "BCNCAR", "BCNSPP", "BCNISD", "BCNSAW", "PILBOP",
];
// Opacity for unnamed lights/buoys/beacons: hidden below harbour scale, shown from zoom 11
// Depth labels (contour values, spot soundings, depth areas) appear from this zoom in
const DEPTH_LABELS_MIN_ZOOM = 11;

/**
 * Depth contours zoomed out (below DEPTH_LABELS_MIN_ZOOM): only the main ones (0 m and round
 * depths, MIST_MAIN) and those on the shallow side of the safety depth, a little lighter, so the
 * overview is not crowded. Zoomed in: every contour.
 */
function contourOpacity(isSafetySide) {
  const keep = isSafetySide ? ["any", ["==", ["get", "MIST_MAIN"], true], isSafetySide] : ["==", ["get", "MIST_MAIN"], true];
  return ["step", ["zoom"], ["case", keep, 0.7, 0], DEPTH_LABELS_MIN_ZOOM, 1];
}
const UNNAMED_HIDDEN_WIDE = ["step", ["zoom"], ["case", ["any", ["has", "name"], ["has", "OBJNAM"]], 1, 0], 11, 1];

export const DISPLAY_CATEGORY_GROUPS = {
  base: ["land", "depthAreas", "depthContours", "hazards", "tss"],
  standard: ["land", "depthAreas", "depthContours", "hazards", "tss", "atons"],
  all: ["land", "depthAreas", "depthContours", "hazards", "tss", "atons", "soundings"],
};

/** True when layer group `key` belongs to the display category `cat` (unknown → Standard). */
export function isGroupInDisplayCategory(key, cat = "standard") {
  const groups = DISPLAY_CATEGORY_GROUPS[cat] || DISPLAY_CATEGORY_GROUPS.standard;
  return groups.includes(key);
}

/** Group shown on the chart: in the display category and not switched off in Layers. */
function isGroupShown(key) {
  return State.layerVisibility?.[key] !== false && isGroupInDisplayCategory(key, State.displayCategory);
}

// CSS S-52 CHART PALETTE RESOLUTION (synced with css/styles.css Day, Dusk, Night)
const CSS_CHART_PALETTE_VARS = {
  land: "--chart-land",
  intertidal: "--chart-intertidal",
  shallow: "--chart-shallow",
  safety: "--chart-safety",
  deep: "--chart-deep",
  contour: "--chart-contour",
  label: "--chart-label",
  tss: "--chart-tss",
  hazard: "--chart-hazard",
  route: "--chart-route",
  corridor: "--chart-corridor",
  corridorBorder: "--chart-corridor-border",
  nogo: "--chart-nogo",
  nogoBorder: "--chart-nogo-border",
};

const CSS_CHART_PALETTE_DEFAULTS = {
  day: {
    // Sky-blue sea, sage-green land; shallow water paler than the open sea.
    land: "#A2C895",
    intertidal: "#B7D8B8",
    shallow: "#D4ECFD",
    safety: "#ACDAFB",
    deep: "#7DC4F9",
    contour: "#3F7FAE",
    label: "#26342F",
    tss: "#B0359C",
    hazard: "#D97735",
    route: "#C82333",
    corridor: "rgba(217, 119, 53, 0.14)",
    corridorBorder: "#D97735",
    nogo: "rgba(217, 119, 53, 0.22)",
    nogoBorder: "#D97735",
  },
  dusk: {
    land: "#685e49",
    intertidal: "#57633c",
    shallow: "#456882",
    safety: "#5a7e99",
    deep: "#24394c",
    contour: "#3a556b",
    label: "#cbd5e1",
    tss: "#d946ef",
    hazard: "#f43f5e",
    route: "#f97316",
    corridor: "rgba(245, 158, 11, 0.20)",
    corridorBorder: "#f59e0b",
    nogo: "rgba(239, 68, 68, 0.28)",
    nogoBorder: "#ef4444",
  },
  night: {
    land: "#26231c",
    intertidal: "#252b1b",
    shallow: "#14293a",
    safety: "#1f3c53",
    deep: "#0b1825",
    contour: "#193144",
    label: "#e2e8f0",
    tss: "#c026d3",
    hazard: "#f43f5e",
    route: "#ea580c",
    corridor: "rgba(245, 158, 11, 0.25)",
    corridorBorder: "#f59e0b",
    nogo: "rgba(239, 68, 68, 0.32)",
    nogoBorder: "#ef4444",
  },
};

export function normalizePaletteKey(paletteName = State.palette) {
  return paletteName === "dusk" || paletteName === "night"
    ? paletteName
    : "day";
}

export function getChartThemeColors(paletteName = State.palette) {
  const key = normalizePaletteKey(paletteName);
  const base = S52_PALETTES[key] || S52_PALETTES.day;
  const cssDefaults =
    CSS_CHART_PALETTE_DEFAULTS[key] || CSS_CHART_PALETTE_DEFAULTS.day;
  const resolved = { ...base, ...cssDefaults };

  if (
    typeof document !== "undefined" &&
    typeof getComputedStyle === "function"
  ) {
    const body = document.body;
    let sourceEl = null;
    if (key === "day") {
      if (
        body &&
        !body.classList.contains("theme-dusk") &&
        !body.classList.contains("theme-night")
      ) {
        sourceEl = body;
      } else if (document.documentElement) {
        sourceEl = document.documentElement;
      }
    } else if (body && body.classList.contains(`theme-${key}`)) {
      sourceEl = body;
    }

    if (sourceEl) {
      const styles = getComputedStyle(sourceEl);
      for (const [propKey, cssVar] of Object.entries(CSS_CHART_PALETTE_VARS)) {
        const val = styles.getPropertyValue(cssVar)?.trim();
        if (val) {
          resolved[propKey] = val;
        }
      }
    }
  }

  return resolved;
}

// MAPLIBRE GL JS INSTANCE & LAYER MANAGEMENT
let map = null;

// Zoom +/- buttons live in the map's bottom-right corner (above the scale bar).
// app.js supplies the handlers so scenario zoom limits and the limit indicator still apply.
let zoomButtonHandlers = { onZoomIn: null, onZoomOut: null };

export function setZoomButtonHandlers(handlers = {}) {
  zoomButtonHandlers = { ...zoomButtonHandlers, ...handlers };
}

/** Chart scale (1:n) shown just above the scale bar; updateChartScaleDisplay() fills it in. */
class ChartScaleControl {
  onAdd() {
    const el = document.createElement("div");
    el.className = "maplibregl-ctrl mist-chart-scale";
    el.innerHTML = '<span class="mist-chart-scale-label">Scale</span> <span id="chartScaleDisplay">1:50,000</span>';
    el.title = "Chart scale at the centre of the screen";
    this._el = el;
    return el;
  }

  onRemove() {
    this._el?.remove();
  }
}

class ZoomButtonsControl {
  onAdd(mapInstance) {
    this._map = mapInstance;
    const el = document.createElement("div");
    el.className = "maplibregl-ctrl mist-zoom-ctrl";
    // Horizontal: [ − | + ]
    el.innerHTML = `
      <button type="button" id="mapZoomOutBtn" title="Zoom out (-)" aria-label="Zoom out">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      </button>
      <button type="button" id="mapZoomInBtn" title="Zoom in (+)" aria-label="Zoom in">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
          <line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      </button>`;
    const inBtn = el.querySelector("#mapZoomInBtn");
    const outBtn = el.querySelector("#mapZoomOutBtn");
    inBtn.addEventListener("click", () => {
      if (typeof zoomButtonHandlers.onZoomIn === "function") zoomButtonHandlers.onZoomIn();
      else mapInstance.zoomIn({ duration: 220 });
    });
    outBtn.addEventListener("click", () => {
      if (typeof zoomButtonHandlers.onZoomOut === "function") zoomButtonHandlers.onZoomOut();
      else mapInstance.zoomOut({ duration: 220 });
    });
    // Grey out a button at the zoom limit so it's clear why it does nothing
    this._sync = () => {
      const z = mapInstance.getZoom();
      inBtn.disabled = z >= mapInstance.getMaxZoom() - 0.01;
      let outAtLimit = z <= mapInstance.getMinZoom() + 0.01;
      // With a scenario loaded the view is held inside the chart coverage (maxBounds), which
      // stops zooming out before minZoom: grey out "-" once the view fills the coverage.
      const mb = mapInstance.getMaxBounds();
      if (!outAtLimit && mb) {
        const b = mapInstance.getBounds();
        outAtLimit =
          b.getEast() - b.getWest() >= (mb.getEast() - mb.getWest()) * 0.995 ||
          b.getNorth() - b.getSouth() >= (mb.getNorth() - mb.getSouth()) * 0.995;
      }
      outBtn.disabled = outAtLimit;
    };
    for (const ev of ["zoomend", "moveend", "resize", "load"]) mapInstance.on(ev, this._sync);
    this._el = el;
    return el;
  }

  onRemove() {
    for (const ev of ["zoomend", "moveend", "resize", "load"]) this._map?.off(ev, this._sync);
    this._el?.remove();
  }
}

export function getMap() {
  return map;
}

const OFFLINE_BASE_AFTER_MS = 20000; // on screen and still no online map: start offline
let baseMapLoaded = false;
let offlineBaseMap = false;

/** True when the map runs on the local offline base (no internet when MIST started). */
export function isOfflineBaseMap() {
  return offlineBaseMap;
}

/** Replaces the online base style with a local one, before the map has loaded. */
function useOfflineBaseMap(reason) {
  if (!map || baseMapLoaded || offlineBaseMap) return;
  offlineBaseMap = true;
  console.warn(`MIST: using the offline base map (${reason}).`);
  map.setStyle({
    version: 8,
    // labels need these fonts from the internet: offline, names are simply not drawn
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {},
    layers: [
      { id: "background", type: "background", paint: { "background-color": S52_PALETTES.day.oceanBg } },
    ],
  });
}

export function initMap(onReady) {
  const mgl = window.maplibregl || window.maplibre;
  if (!mgl) {
    setTimeout(() => initMap(onReady), 60);
    return;
  }

  map = new mgl.Map({
    container: "map",
    style: {
      version: 8,
      glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
      sources: {
        "global-land-vector": {
          type: "vector",
          tiles: ["https://demotiles.maplibre.org/tiles/{z}/{x}/{y}.pbf"],
          minzoom: 0,
          maxzoom: 6,
          attribution: "© Natural Earth / MapLibre",
        },
        openmaptiles: {
          type: "vector",
          url: "https://tiles.openfreemap.org/backup_planet",
          attribution:
            "© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors",
        },
        // Dedicated source for national borders. Kept separate from 'openmaptiles'
        // because hideBaseMapAdminAndMaritimeBorders() hides every line layer on
        // unprotected sources; this one is whitelisted there.
        // Natural Earth country polygons (clean coast + inter-country outline at low zoom)
        "country-outline-source": {
          type: "vector",
          tiles: ["https://demotiles.maplibre.org/tiles/{z}/{x}/{y}.pbf"],
          minzoom: 0,
          maxzoom: 6,
          attribution: "© Natural Earth / MapLibre",
        },
        "country-border-source": {
          type: "vector",
          url: "https://tiles.openfreemap.org/backup_planet",
          attribution:
            "© OpenFreeMap © OpenMapTiles © OpenStreetMap contributors",
        },
      },
      layers: [
        {
          id: "background",
          type: "background",
          paint: { "background-color": S52_PALETTES.day.globalLand },
        },
        {
          id: "openfreemap-landcover",
          type: "fill",
          source: "openmaptiles",
          "source-layer": "landcover",
          layout: {
            visibility: "visible",
          },
          paint: {
            "fill-color": S52_PALETTES.day.globalLand,
            "fill-opacity": 1,
          },
        },
        {
          id: "openfreemap-water",
          type: "fill",
          source: "openmaptiles",
          "source-layer": "water",
          layout: {
            visibility: "visible",
          },
          paint: {
            "fill-color": S52_PALETTES.day.oceanBg,
            "fill-opacity": 1,
          },
        },
        {
          id: "openfreemap-waterway",
          type: "line",
          source: "openmaptiles",
          "source-layer": "waterway",
          layout: {
            visibility: "none",
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": S52_PALETTES.day.oceanBg,
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              6,
              0.8,
              14,
              2.0,
            ],
          },
        },
        {
          id: "global-land-fill",
          type: "fill",
          source: "global-land-vector",
          "source-layer": "countries",
          layout: {
            visibility: "none",
          },
          paint: {
            "fill-color": S52_PALETTES.day.globalLand,
            "fill-opacity": 1,
          },
        },
        {
          id: "global-land-outline",
          type: "line",
          source: "global-land-vector",
          "source-layer": "countries",
          layout: {
            visibility: "none",
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": S52_PALETTES.day.globalLandOutline,
            "line-width": 1.2,
          },
        },
        {
          id: "openfreemap-coastline",
          type: "line",
          source: "openmaptiles",
          "source-layer": "water",
          filter: ["==", ["get", "class"], "ocean"],
          layout: {
            visibility: "visible",
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": S52_PALETTES.day.globalLandOutline,
            "line-width": ["interpolate", ["linear"], ["zoom"], 6, 0.6, 12, 1.0],
          },
        },
        {
          id: "country-outline-line",
          type: "line",
          source: "country-outline-source",
          "source-layer": "countries",
          maxzoom: 9,
          layout: {
            visibility: "visible",
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": S52_PALETTES.day.countryBorder,
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              2,
              0.6,
              6,
              1,
              9,
              1.4,
            ],
            "line-opacity": [
              "interpolate",
              ["linear"],
              ["zoom"],
              6.5,
              0.9,
              8.5,
              0,
            ],
          },
        },
        {
          id: "country-border-land",
          type: "line",
          source: "country-border-source",
          "source-layer": "boundary",
          filter: [
            "all",
            ["==", ["get", "admin_level"], 2],
            ["!=", ["get", "maritime"], 1],
          ],
          layout: {
            visibility: "visible",
            "line-cap": "round",
            "line-join": "round",
          },
          paint: {
            "line-color": S52_PALETTES.day.countryBorder,
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              3,
              0.8,
              10,
              1.2,
              17,
              2,
            ],
            "line-opacity": [
              "interpolate",
              ["linear"],
              ["zoom"],
              7,
              0,
              8.5,
              0.9,
            ],
          },
        },
        {
          id: "country-border-maritime",
          type: "line",
          source: "country-border-source",
          "source-layer": "boundary",
          filter: [
            "all",
            ["==", ["get", "admin_level"], 2],
            ["==", ["get", "maritime"], 1],
          ],
          layout: { visibility: "none", "line-join": "round" }, // set to 'visible' to show maritime boundaries
          paint: {
            "line-color": S52_PALETTES.day.countryBorder,
            "line-width": [
              "interpolate",
              ["linear"],
              ["zoom"],
              3,
              1,
              10,
              1.6,
              17,
              2.6,
            ],
            "line-dasharray": [4, 3],
            "line-opacity": 0.95,
          },
        },
        {
          id: "openfreemap-water-labels",
          type: "symbol",
          source: "openmaptiles",
          "source-layer": "water_name",
          minzoom: 2,
          layout: {
            "text-field": [
              "coalesce",
              ["get", "name:en"],
              ["get", "name:latin"],
              ["get", "name"],
            ],
            "text-font": ["Noto Sans Italic"],
            "text-size": [
              "interpolate",
              ["linear"],
              ["zoom"],
              3,
              10,
              8,
              12,
              12,
              13.5,
            ],
            "text-max-width": 10,
            "text-padding": 6,
          },
          paint: {
            "text-color": S52_PALETTES.day.label,
            "text-halo-color": "rgba(255, 255, 255, 0.85)",
            "text-halo-width": 1.6,
          },
        },
        {
          id: "openfreemap-place-labels",
          type: "symbol",
          source: "openmaptiles",
          "source-layer": "place",
          minzoom: 3,
          filter: [
            "in",
            ["get", "class"],
            ["literal", ["continent", "country", "city", "town"]],
          ],
          layout: {
            "text-field": [
              "coalesce",
              ["get", "name:en"],
              ["get", "name:latin"],
              ["get", "name"],
            ],
            "text-font": ["Noto Sans Regular"],
            "text-size": [
              "interpolate",
              ["linear"],
              ["zoom"],
              3,
              9.5,
              8,
              11,
              13,
              12.5,
            ],
            "text-max-width": 9,
            "text-padding": 5,
          },
          paint: {
            "text-color": S52_PALETTES.day.label,
            "text-halo-color": "rgba(255, 255, 255, 0.88)",
            "text-halo-width": 1.5,
          },
        },
      ],
    },
    center: [122.0, 12.5],
    zoom: 5,
    minZoom: 3,
    maxZoom: 18,
    scrollZoom: true,
    attributionControl: false,
  });

  map.addControl(
    new mgl.ScaleControl({ maxWidth: 120, unit: "nautical" }),
    "bottom-right",
  );
  // Chart scale (1:592,000) sits with the scale bar, as on a paper chart's border. Bottom corners
  // insert new controls on top, so the order is: zoom buttons, chart scale, scale bar.
  map.addControl(new ChartScaleControl(), "bottom-right");
  map.addControl(new ZoomButtonsControl(), "bottom-right");

  if (typeof ResizeObserver !== "undefined") {
    const mapContainer = map.getContainer();
    const ro = new ResizeObserver(() => {
      if (map) map.resize();
    });
    ro.observe(mapContainer);
  }

  map.on("error", (ev) => {
    const errMsg = String(ev?.error?.message || "");
    // Suppress expected offline network/tile fetch errors for external base tiles/glyphs
    if (
      /Failed to fetch|NetworkError|ERR_INTERNET_DISCONNECTED|Load failed|404|AJAXError/i.test(
        errMsg,
      )
    ) {
      return;
    }
    if (ev?.error) {
      console.warn("Chart warning:", ev.error);
    }
  });

  map.on("styledata", () => {
    hideBaseMapAdminAndMaritimeBorders();
  });

  map.on("sourcedata", (e) => {
    if (e.sourceId === "chart-source") refreshTssArrows();
  });

  // Offline start-up: the online base map (OpenFreeMap) needs the internet before the map can
  // finish loading. If it fails, or hasn't loaded after OFFLINE_BASE_AFTER_MS on screen, switch to a local
  // base (plain sea colour); MIST's own charts, exercises and overview depths are all local.
  // "?offline-map" in the address forces it (for testing).
  // The wait only counts while MIST is on screen: a hidden window (e.g. behind the desktop app's
  // splash screen) doesn't draw, so the map can't finish loading there even with internet.
  let offlineTimer = null;
  const armOfflineTimer = () => {
    if (baseMapLoaded || offlineTimer || (typeof document !== "undefined" && document.hidden)) return;
    offlineTimer = setTimeout(() => useOfflineBaseMap("the online map did not load in time"), OFFLINE_BASE_AFTER_MS);
  };
  armOfflineTimer();
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        clearTimeout(offlineTimer);
        offlineTimer = null;
      } else armOfflineTimer();
    });
  }
  map.on("error", (e) => {
    if (baseMapLoaded || e?.sourceId === "openseamap-source") return; // the seamark overlay is optional
    // the base map's own sources or index (not a single missing tile later on)
    const what = String(e?.error?.message || e?.error?.url || "");
    const baseSource = ["openmaptiles", "country-border-source"].includes(e?.sourceId);
    if (baseSource || /backup_planet|tiles\.openfreemap\.org|Failed to fetch|NetworkError/i.test(what)) {
      useOfflineBaseMap("the online map is unreachable");
    }
  });
  if (typeof location !== "undefined" && /[?&]offline-map\b/.test(location.search)) useOfflineBaseMap("requested");

  map.on("load", () => {
    baseMapLoaded = true;
    clearTimeout(offlineTimer);
    if (offlineBaseMap && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("mist:offline-base-map"));
    }
    hideBaseMapAdminAndMaritimeBorders();
    setupChartSourcesAndLayers();
    setupRouteSourcesAndLayers();
    setupScenarioBoundsLayers();
    applyDepthRecolor();
    applyDisplayCategory(State.displayCategory || "standard");
    updateChartScaleDisplay();
    map.resize();
    updateZoomLimitIndicator();
    if (typeof onReady === "function") {
      onReady(map);
    }
  });

  map.on("mousemove", (e) => {
    const { lng, lat } = e.lngLat;
    const cursorEl = document.getElementById("cursorLatLon");
    if (cursorEl) {
      cursorEl.textContent = formatMaritimeCoord(lat, lng);
    }
  });

  // Pointer off the chart: no position (an old one would read as current)
  map.on("mouseout", () => {
    const cursorEl = document.getElementById("cursorLatLon");
    if (cursorEl) cursorEl.textContent = "—";
  });

  map.on("zoom", () => {
    updateChartScaleDisplay();
    updateZoomLimitIndicator();
  });

  map.on("move", () => {
    updateChartScaleDisplay();
    updateGraticule(); // labels follow the lines while dragging
  });

  map.on("zoomend", () => {
    updateZoomLimitIndicator();
  });

  map.getCanvas().addEventListener(
    "wheel",
    (ev) => {
      if (!State.activeMapConstraints?.isScenarioLocked) return;
      const z = map.getZoom();
      const { minZoom, maxZoom } = State.activeMapConstraints;
      if (ev.deltaY > 0 && z <= minZoom + 0.06) {
        updateZoomLimitIndicator("min");
      } else if (ev.deltaY < 0 && z >= maxZoom - 0.06) {
        updateZoomLimitIndicator("max");
      } else {
        requestAnimationFrame(() => updateZoomLimitIndicator());
      }
    },
    { passive: true },
  );
}

export function updateChartScaleDisplay() {
  if (!map || typeof document === "undefined") return;
  const scaleEl = document.getElementById("chartScaleDisplay");
  if (!scaleEl) return;
  const z = map.getZoom();
  const center = map.getCenter();
  const latCos = Math.max(0.1, Math.cos((center.lat * Math.PI) / 180));
  const approxScale = Math.round((591657550 * latCos) / Math.pow(2, z));
  const roundedScale = Math.max(1000, Math.round(approxScale / 1000) * 1000);
  scaleEl.textContent = `1:${roundedScale.toLocaleString()}`;
}

// Zoom limits are shown by the map simply stopping; no badge (it read as jargon to trainees).
// Kept as a hook so existing callers need no change.
export function updateZoomLimitIndicator() {}

export function clearMapConstraintsTemporarily() {
  if (!map) return;
  State.activeMapConstraints.isScenarioLocked = false;
  map.setMaxBounds(null);
  map.setMinZoom(DEFAULT_MAP_CONSTRAINTS.minZoom);
  map.setMaxZoom(DEFAULT_MAP_CONSTRAINTS.maxZoom);
  updateZoomLimitIndicator();
}

export function applyScenarioMapConstraints(constraints) {
  if (!constraints) {
    resetMapConstraints();
    return;
  }

  const minZoom = isFinite(Number(constraints.minZoom))
    ? Number(constraints.minZoom)
    : 9;
  const maxZoom = isFinite(Number(constraints.maxZoom))
    ? Number(constraints.maxZoom)
    : 15;
  const normalizedMin = Math.min(minZoom, maxZoom);
  const normalizedMax = Math.max(minZoom, maxZoom);
  // Never let the view extend past the chart's data coverage: beyond it the chart would
  // show an artificial "cut-off" edge. Scenario bounds are intersected with the coverage,
  // unless the scenario asks to show the area around its chart (showBeyondChart).
  const ownBounds = Array.isArray(constraints.maxBounds) ? constraints.maxBounds : null;
  const maxBounds = constraints.showBeyondChart && ownBounds
    ? ownBounds
    : clampBoundsToChartCoverage(ownBounds);

  State.activeMapConstraints = {
    minZoom: normalizedMin,
    maxZoom: normalizedMax,
    maxBounds,
    isScenarioLocked: true,
  };

  if (!map) return;

  // Camera still outside the locked area (e.g. a resumed exercise that never flew in): move it
  // to the exercise's own opening view first, otherwise locking would clamp it to an edge
  if (maxBounds) {
    const c = map.getCenter();
    const [[w, so], [e, n]] = maxBounds;
    if (c.lng < w || c.lng > e || c.lat < so || c.lat > n) {
      const view = State.currentScenario?.isLoaded ? State.currentScenario.mapView : null;
      const center = Array.isArray(view?.center) ? view.center : [(w + e) / 2, (so + n) / 2];
      map.stop();
      map.jumpTo({ center, zoom: Math.max(normalizedMin, Math.min(normalizedMax, Number(view?.zoom) || normalizedMin)) });
    }
  }
  map.setMinZoom(normalizedMin);
  map.setMaxZoom(normalizedMax);
  map.setMaxBounds(maxBounds);

  const curZoom = map.getZoom();
  if (curZoom < normalizedMin) {
    map.setZoom(normalizedMin);
  } else if (curZoom > normalizedMax) {
    map.setZoom(normalizedMax);
  }

  updateZoomLimitIndicator();
}

/** [[west, south], [east, north]] of the active chart's features, or null. */
export function getChartCoverageBounds(chartData = State.chartData) {
  if (!chartData?.features?.length) return null;
  try {
    const [w, s, e, n] = turf.bbox(chartData);
    return [w, s, e, n].every(Number.isFinite) && w < e && s < n ? [[w, s], [e, n]] : null;
  } catch {
    return null;
  }
}

/** Intersects bounds with the chart coverage (or returns the coverage when bounds are null). */
export function clampBoundsToChartCoverage(bounds, chartData = State.chartData) {
  const cov = getChartCoverageBounds(chartData);
  if (!cov) return bounds;
  if (!bounds) return cov;
  const w = Math.max(bounds[0][0], cov[0][0]);
  const s = Math.max(bounds[0][1], cov[0][1]);
  const e = Math.min(bounds[1][0], cov[1][0]);
  const n = Math.min(bounds[1][1], cov[1][1]);
  // Scenario area outside this chart (e.g. no chart loaded for it yet): keep the scenario bounds.
  return w < e && s < n ? [[w, s], [e, n]] : bounds;
}

export function resetMapConstraints() {
  State.activeMapConstraints = {
    minZoom: DEFAULT_MAP_CONSTRAINTS.minZoom,
    maxZoom: DEFAULT_MAP_CONSTRAINTS.maxZoom,
    maxBounds: null,
    isScenarioLocked: false,
  };

  if (map) {
    map.setMaxBounds(null);
    map.setMinZoom(DEFAULT_MAP_CONSTRAINTS.minZoom);
    map.setMaxZoom(DEFAULT_MAP_CONSTRAINTS.maxZoom);
  }
  updateZoomLimitIndicator();
}

export function normalizeChartGeoJson(fc) {
  if (!fc || fc.type !== "FeatureCollection" || !Array.isArray(fc.features)) {
    return { type: "FeatureCollection", features: [] };
  }

  const normalizedFeatures = [];
  fc.features.forEach((feat) => {
    if (!feat || feat.type !== "Feature" || !feat.geometry) return;
    const props = { ...(feat.properties || {}) };

    if (!props.S57_CLASS) {
      const candidateClass = String(
        props.s57_class ||
          props.LAYER ||
          props.layer ||
          props.CLASS ||
          props.class ||
          props.OBJCLASS ||
          "",
      )
        .trim()
        .toUpperCase();
      if (candidateClass) {
        props.S57_CLASS = candidateClass;
      } else if (Number(props.OBJL) === 129) {
        props.S57_CLASS = "SOUNDG";
      } else if (Number(props.OBJL) === 42) {
        props.S57_CLASS = "DEPARE";
      } else if (Number(props.OBJL) === 71) {
        props.S57_CLASS = "LNDARE";
      }
    }

    const s57Class = String(props.S57_CLASS || "").toUpperCase();
    const isSounding = s57Class === "SOUNDG" || Number(props.OBJL) === 129;

    if (
      isSounding &&
      feat.geometry.type === "MultiPoint" &&
      Array.isArray(feat.geometry.coordinates)
    ) {
      feat.geometry.coordinates.forEach((coord) => {
        if (!Array.isArray(coord) || coord.length < 2) return;
        const lon = Number(coord[0]);
        const lat = Number(coord[1]);
        if (!isFinite(lon) || !isFinite(lat)) return;
        const rawDepth =
          props.DEPTH ??
          props.depth ??
          props.VALSOU ??
          props.valsou ??
          props.DRVAL1 ??
          props.Z ??
          props.z ??
          coord[2];
        const depthNum = Number(rawDepth);
        if (!isFinite(depthNum)) return;
        normalizedFeatures.push({
          type: "Feature",
          properties: {
            ...props,
            S57_CLASS: "SOUNDG",
            DEPTH: depthNum,
          },
          geometry: {
            type: "Point",
            coordinates: [lon, lat],
          },
        });
      });
      return;
    }

    if (
      isSounding &&
      feat.geometry.type === "Point" &&
      Array.isArray(feat.geometry.coordinates)
    ) {
      const coord = feat.geometry.coordinates;
      const lon = Number(coord[0]);
      const lat = Number(coord[1]);
      if (!isFinite(lon) || !isFinite(lat)) return;
      const rawDepth =
        props.DEPTH ??
        props.depth ??
        props.VALSOU ??
        props.valsou ??
        props.DRVAL1 ??
        props.Z ??
        props.z ??
        coord[2];
      const depthNum = Number(rawDepth);
      normalizedFeatures.push({
        type: "Feature",
        properties: {
          ...props,
          S57_CLASS: "SOUNDG",
          ...(isFinite(depthNum) ? { DEPTH: depthNum } : {}),
        },
        geometry: {
          type: "Point",
          coordinates: [lon, lat],
        },
      });
      return;
    }

    normalizedFeatures.push({
      ...feat,
      properties: props,
    });
  });

  return {
    type: "FeatureCollection",
    // keep the chart's own name and metadata (e.g. an imported ENC's source and edition)
    ...(typeof fc.name === "string" ? { name: fc.name } : {}),
    ...(fc.properties && typeof fc.properties === "object" ? { properties: { ...fc.properties } } : {}),
    features: normalizedFeatures,
  };
}

let lastArrowChartData = null;
// Choosing an exercise puts a fresh copy of the chart in State.chartData every time, so the
// object check above misses even when nothing changed. The arrows and contours are kept by a
// fingerprint of the chart's features instead: same content -> nothing rebuilt or re-sent.
let chartSymbolsShown = null; // fingerprint of the chart whose arrows/contours are on the map
const chartSymbolsCache = new Map(); // fingerprint -> { arrows, contours } (a few charts at most)

/** FNV-1a hash of the chart's features (an edited chart gets a new fingerprint). */
function chartFingerprint(chartData) {
  let text;
  try {
    text = JSON.stringify(chartData?.features || []);
  } catch {
    return null;
  }
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}:${(h >>> 0).toString(16)}`;
}

/** Recomputes TSS direction arrows (and the chart's depth contours) when the chart changes. */
export function refreshTssArrows() {
  if (!map || !map.getSource("tss-arrows-source")) return;
  if (lastArrowChartData === State.chartData) return;
  lastArrowChartData = State.chartData;
  const fp = chartFingerprint(State.chartData);
  if (fp === null || fp !== chartSymbolsShown) {
    let symbols = fp !== null ? chartSymbolsCache.get(fp) : null;
    if (!symbols) {
      symbols = {
        arrows: computeTssArrowFeatures(State.chartData),
        contours: computeDepthContourLines(State.chartData),
      };
      if (fp !== null) {
        if (chartSymbolsCache.size >= 4) chartSymbolsCache.delete(chartSymbolsCache.keys().next().value);
        chartSymbolsCache.set(fp, symbols);
      }
    }
    map.getSource("tss-arrows-source").setData(symbols.arrows);
    map.getSource("depth-contours-source")?.setData(symbols.contours);
    chartSymbolsShown = fp;
  }
  refreshWorldBathymetry();
}

// ---------------------------------------------------------------------------
// World overview depths (offline): Natural Earth bathymetry bands (200 m … 5000 m, public domain,
// js/data/world-bathymetry.geojson, simplified with mapshaper), shown faintly
// outside the loaded chart's area only. The exercise chart stays the one source of depths where
// trainees plot, and the Route check never uses these. Not for navigation.
// ---------------------------------------------------------------------------
const WORLD_BATHYMETRY_URL = "js/data/world-bathymetry.geojson";
let worldBathymetry = null; // loaded once
let worldBathymetryLoading = null;
// The masked bands depend only on the chart's outline box (see chartBoxKey), so they are kept by it.
const maskedBathymetryCache = new Map(); // chart box key -> masked bands (a few charts at most)
let maskedBathymetryShown = undefined; // the box key on the map now

function refreshWorldBathymetry() {
  if (!map || !map.getSource("world-bathymetry-source")) return;
  if (!worldBathymetry) {
    if (!worldBathymetryLoading && typeof fetch === "function") {
      worldBathymetryLoading = fetch(WORLD_BATHYMETRY_URL)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          worldBathymetry = data;
          if (data) refreshWorldBathymetry();
        })
        .catch(() => {
          worldBathymetryLoading = null; // missing file: the world map simply has no overview depths
        });
    }
    return;
  }
  const key = chartBoxKey(State.chartData);
  if (maskedBathymetryShown !== key) {
    let masked = maskedBathymetryCache.get(key);
    if (!masked) {
      masked = maskWorldBathymetry(worldBathymetry, State.chartData);
      if (maskedBathymetryCache.size >= 4) maskedBathymetryCache.delete(maskedBathymetryCache.keys().next().value);
      maskedBathymetryCache.set(key, masked);
    }
    maskedBathymetryShown = key;
    map.getSource("world-bathymetry-source").setData(masked);
  }
  refreshWorldDepthContours();
}

// World contour lines take ~0.2-0.5 s to build: only in Free plotting, and once per chart area.
// They depend only on the chart's outline box, and the chart is a fresh copy every time Free
// plotting is chosen, so they are kept by that box (switching back and forth reuses them).
const worldContoursCache = new Map(); // chart box key -> contour lines (a few charts at most)
let worldContoursShown = undefined; // the box key on the map now

function chartBoxKey(chartData) {
  if (!chartData?.features?.length) return "none";
  try {
    return turf.bbox(chartData).map((n) => n.toFixed(5)).join(",");
  } catch {
    return "none";
  }
}

function refreshWorldDepthContours() {
  if (!map || !worldBathymetry || !map.getSource("world-depth-contours-source")) return;
  if (State.currentScenario?.isLoaded) return;
  const key = chartBoxKey(State.chartData);
  if (worldContoursShown === key) return;
  let lines = worldContoursCache.get(key);
  if (!lines) {
    lines = worldDepthContourLines(worldBathymetry, State.chartData);
    if (worldContoursCache.size >= 4) worldContoursCache.delete(worldContoursCache.keys().next().value);
    worldContoursCache.set(key, lines);
  }
  worldContoursShown = key;
  map.getSource("world-depth-contours-source").setData(lines);
}

// ---------------------------------------------------------------------------
// Free plotting world detail. With no exercise loaded the trainee can plot anywhere in the world,
// so outside the chart MIST shows:
//  - the world depth bands a little stronger, with their contour lines and labels (offline);
//  - the OpenSeaMap seamark overlay: buoys, beacons, lights, wrecks worldwide (tiles from
//    tiles.openseamap.org, © OpenSeaMap contributors, ODbL; needs internet). It is a picture only:
//    the Route check never reads it.
// An exercise keeps only its own chart (the overlay could give away or contradict its seamarks).
// ---------------------------------------------------------------------------
const WORLD_DEPTH_OPACITY = [
  "interpolate", ["linear"], ["to-number", ["get", "depth"], 200],
  200, 0.05, 1000, 0.09, 2000, 0.12, 3000, 0.15, 4000, 0.18, 5000, 0.21,
];
const WORLD_DEPTH_OPACITY_FREE = [
  "interpolate", ["linear"], ["to-number", ["get", "depth"], 200],
  200, 0.08, 1000, 0.13, 2000, 0.18, 3000, 0.23, 4000, 0.28, 5000, 0.32,
];

/** Shows or hides the Free plotting world detail for the current scenario state. */
export function refreshFreePlotWorldDetail() {
  if (!map) return;
  const isFree = !State.currentScenario?.isLoaded;
  if (isFree) refreshWorldDepthContours();
  if (map.getLayer("world-bathymetry-fill")) {
    map.setPaintProperty("world-bathymetry-fill", "fill-opacity", isFree ? WORLD_DEPTH_OPACITY_FREE : WORLD_DEPTH_OPACITY);
  }
  const contours = isFree && State.layerVisibility?.depthContours !== false ? "visible" : "none";
  for (const id of ["world-depth-contours", "world-depth-contour-labels"]) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", contours);
  }
  if (map.getLayer("openseamap-seamarks")) {
    const show = isFree && !offlineBaseMap && (isGroupShown("atons") || isGroupShown("hazards"));
    map.setLayoutProperty("openseamap-seamarks", "visibility", show ? "visible" : "none");
  }
}

// ---------------------------------------------------------------------------
// World land (offline only): Natural Earth 1:50m land polygons (public domain,
// js/data/world-land.geojson, coordinates rounded to 4 decimals). Online, the OpenFreeMap base
// map draws land; with no internet this gives Free plotting (and the area around an exercise chart)
// coastlines. Drawn under everything from the chart, whose own land and depths cover it.
// Not for navigation, and the Route check never uses it.
// ---------------------------------------------------------------------------
const WORLD_LAND_URL = "js/data/world-land.geojson";
let worldLandLoading = null;

function refreshWorldLand() {
  if (!map || !map.getSource("world-land-source") || !offlineBaseMap) return;
  if (worldLandLoading || typeof fetch !== "function") return;
  worldLandLoading = fetch(WORLD_LAND_URL)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (data && map?.getSource("world-land-source")) map.getSource("world-land-source").setData(data);
    })
    .catch(() => {
      worldLandLoading = null; // missing file: the offline map simply has no land
    });
}

// ---------------------------------------------------------------------------
// Temporary chart preview (scenario creator): shows another chart and hides the loaded
// exercise's overlays, without touching State. previewChartData(null) puts everything back.
// ---------------------------------------------------------------------------
const PREVIEW_HIDDEN_SOURCES = new Set([
  "scenario-vessel-source",
  "scenario-bounds-source",
  "route-corridors-source",
  "route-legs-source",
  "route-hazards-source",
  "route-selection-source",
  "route-waypoints-source",
  "insert-preview-source",
  "plotting-line-source",
  "measure-source",
  "nogo-source",
  "nav-markers-source",
  "pi-lines-source",
  "pi-preview-source",
]);
let previewHidden = null; // layer id -> visibility before the preview

export function previewChartData(fc) {
  if (!map || !map.getSource("chart-source")) return;
  if (fc) {
    const data = normalizeChartGeoJson(JSON.parse(JSON.stringify(fc)));
    map.getSource("chart-source").setData(data);
    map.getSource("tss-arrows-source")?.setData(computeTssArrowFeatures(data));
    map.getSource("depth-contours-source")?.setData(computeDepthContourLines(data));
    chartSymbolsShown = null; // the map shows the preview's arrows/contours now
    if (!previewHidden) {
      previewHidden = new Map();
      for (const layer of map.getStyle().layers) {
        if (!PREVIEW_HIDDEN_SOURCES.has(layer.source)) continue;
        previewHidden.set(layer.id, map.getLayoutProperty(layer.id, "visibility") || "visible");
        map.setLayoutProperty(layer.id, "visibility", "none");
      }
    }
    return;
  }
  // end of preview: back to the loaded exercise
  map.getSource("chart-source").setData(State.chartData);
  lastArrowChartData = null;
  refreshTssArrows();
  if (previewHidden) {
    for (const [id, vis] of previewHidden) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", vis);
    previewHidden = null;
  }
}

export function setupChartSourcesAndLayers() {
  const dayPal = getChartThemeColors("day");
  State.chartData = normalizeChartGeoJson(State.chartData);
  // new sources start empty or freshly computed: nothing cached is on the map yet
  maskedBathymetryShown = undefined;
  worldContoursShown = undefined;
  map.addSource("chart-source", {
    type: "geojson",
    data: State.chartData,
  });

  // 0. WORLD OVERVIEW DEPTHS (outside the chart): deeper water a little darker (200, 1000, 2000,
  //    3000, 4000, 5000 m bands). Drawn under everything from the chart.
  map.addSource("world-bathymetry-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    attribution: "Overview depths: Natural Earth (not for navigation)",
  });
  map.addLayer({
    id: "world-bathymetry-fill",
    type: "fill",
    source: "world-bathymetry-source",
    paint: {
      "fill-color": "#0b3d73",
      "fill-opacity": [
        "interpolate", ["linear"], ["to-number", ["get", "depth"], 200],
        200, 0.05, 1000, 0.09, 2000, 0.12, 3000, 0.15, 4000, 0.18, 5000, 0.21,
      ],
      "fill-antialias": false,
    },
  });
  // (No outline or labels: the source polygons are cut into tiles, so their edges include straight
  //  seams that are not contours. The shading bands show the depths on their own.)
  // Free plotting only: the band edges as contour lines, seams removed (worldDepthContourLines).
  map.addSource("world-depth-contours-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer({
    id: "world-depth-contours",
    type: "line",
    source: "world-depth-contours-source",
    layout: { visibility: "none", "line-join": "round" },
    paint: { "line-color": "#0b3d73", "line-opacity": 0.35, "line-width": 0.7 },
  });
  map.addLayer({
    id: "world-depth-contour-labels",
    type: "symbol",
    source: "world-depth-contours-source",
    minzoom: 4,
    layout: {
      visibility: "none",
      "symbol-placement": "line",
      "symbol-spacing": 400,
      "text-field": ["concat", ["to-string", ["get", "VALDCO"]], " m"],
      "text-font": ["Noto Sans Regular"],
      "text-size": 10,
    },
    paint: { "text-color": "#0b3d73", "text-opacity": 0.7, "text-halo-color": "rgba(255,255,255,0.8)", "text-halo-width": 1.2 },
  });
  refreshWorldBathymetry();

  // 0b. WORLD LAND (offline base map only; online, OpenFreeMap draws the land)
  map.addSource("world-land-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
    attribution: "Land: Natural Earth (not for navigation)",
  });
  map.addLayer({
    id: "world-land-fill",
    type: "fill",
    source: "world-land-source",
    layout: { visibility: offlineBaseMap ? "visible" : "none" },
    paint: { "fill-color": dayPal.globalLand, "fill-opacity": 1 },
  });
  map.addLayer({
    id: "world-land-outline",
    type: "line",
    source: "world-land-source",
    layout: { visibility: offlineBaseMap ? "visible" : "none" },
    paint: { "line-color": dayPal.globalLandOutline, "line-width": 0.8 },
  });
  refreshWorldLand();

  // 1. LOCAL DEPTH AREAS (DEPARE) & DEPTH CONTOURS (DEPARE / DEPCNT)
  map.addLayer({
    id: "depth-areas-fill",
    type: "fill",
    source: "chart-source",
    filter: ["==", ["get", "S57_CLASS"], "DEPARE"],
    // Shallower areas always draw above deeper ones (higher key = on top), so a deep-water
    // polygon can never paint over a coastal shallow band.
    layout: {
      "fill-sort-key": ["-", 0, ["to-number", ["coalesce", ["get", "DRVAL1"], 0]]],
    },
    paint: {
      "fill-color": dayPal.deep,
      "fill-opacity": 0.9,
      "fill-antialias": false, // no hairline where a deep area's edge crosses a shallow band
    },
  });

  // Contours: shallow/coastal depth-area limits without the chart-coverage edge (no cut-off lines)
  map.addSource("depth-contours-source", {
    type: "geojson",
    data: computeDepthContourLines(State.chartData),
  });
  map.addLayer({
    id: "depth-areas-outline",
    type: "line",
    source: "depth-contours-source",
    paint: {
      "line-color": dayPal.contour,
      "line-width": 0.8,
      "line-opacity": contourOpacity(null),
    },
  });
  // Contour depths printed along the lines ("20 m"), only once zoomed in to harbour/approach
  // scale: zoomed out, the lines and shading alone keep the overview clean
  map.addLayer({
    id: "depth-contour-labels",
    type: "symbol",
    source: "depth-contours-source",
    minzoom: DEPTH_LABELS_MIN_ZOOM,
    filter: ["has", "VALDCO"],
    layout: {
      "symbol-placement": "line",
      "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 11, 260, 14, 420],
      "text-field": [
        "concat",
        [
          "number-format",
          ["to-number", ["get", "VALDCO"]],
          { "min-fraction-digits": 0, "max-fraction-digits": 1 },
        ],
        " m",
      ],
      "text-font": ["Noto Sans Bold"],
      "text-size": ["interpolate", ["linear"], ["zoom"], 9, 9.5, 13, 11.5],
      "text-keep-upright": true,
      "text-padding": 2,
    },
    paint: {
      "text-color": dayPal.contour,
      "text-halo-color": "rgba(255, 255, 255, 0.9)",
      "text-halo-width": 1.6,
    },
  });

  // 2. LOCAL SCENARIO VECTOR LAND AREAS (LNDARE) - SOLID OPAQUE S-52 FILL
  map.addLayer({
    id: "land-areas-fill",
    type: "fill",
    source: "chart-source",
    filter: ["==", ["get", "S57_CLASS"], "LNDARE"],
    paint: {
      "fill-color": dayPal.land,
      "fill-opacity": 1,
    },
  });

  map.addLayer({
    id: "land-areas-outline",
    type: "line",
    source: "chart-source",
    filter: ["==", ["get", "S57_CLASS"], "LNDARE"],
    paint: {
      "line-color": dayPal.landOutline,
      // 0: polygon edges along the chart-coverage limit would show as a fake straight coast.
      // The continuous coastline comes from the base map ("openfreemap-coastline", moved above).
      "line-width": 0,
    },
  });

  // 3. TRAFFIC SEPARATION SCHEME (TSS) LANES & SEPARATION ZONES
  map.addLayer({
    id: "tss-lanes-fill",
    type: "fill",
    source: "chart-source",
    filter: [
      "in",
      ["get", "S57_CLASS"],
      ["literal", ["TSSLPT", "TSEZNE", "PRCARE"]],
    ],
    paint: {
      "fill-color": dayPal.tss,
      // Paper-chart style: only the separation zone is tinted; lanes and
      // precautionary areas are shown by their limits and direction arrows.
      "fill-opacity": ["case", ["==", ["get", "S57_CLASS"], "TSEZNE"], 0.22, 0],
    },
  });

  map.addLayer({
    id: "tss-lanes-outline",
    type: "line",
    source: "chart-source",
    filter: ["==", ["get", "S57_CLASS"], "TSSLPT"],
    paint: {
      "line-color": dayPal.tss,
      "line-width": 1.1,
    },
  });

  map.addLayer({
    id: "tss-precaution-outline",
    type: "line",
    source: "chart-source",
    filter: ["==", ["get", "S57_CLASS"], "PRCARE"],
    paint: {
      "line-color": dayPal.tss,
      "line-width": 1.1,
      "line-dasharray": [5, 3],
    },
  });

  map.addLayer({
    id: "tss-separation-outline",
    type: "line",
    source: "chart-source",
    filter: ["==", ["get", "S57_CLASS"], "TSEZNE"],
    paint: {
      "line-color": dayPal.tss,
      "line-width": 1.0,
    },
  });

  // Hollow traffic-direction arrows along each lane centreline (computed from TSSLPT polygons)
  registerChartIcons(map, dayPal);
  map.addSource("tss-arrows-source", {
    type: "geojson",
    data: computeTssArrowFeatures(State.chartData),
  });
  lastArrowChartData = State.chartData;
  chartSymbolsShown = null; // computed directly above, not through refreshTssArrows
  map.addLayer({
    id: "tss-arrows",
    type: "symbol",
    source: "tss-arrows-source",
    layout: {
      "icon-image": CHART_ICON_IDS.tssArrow,
      "icon-rotate": ["get", "rotation"],
      "icon-rotation-alignment": "map",
      "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.45, 11, 0.8, 14, 1.15],
      "icon-allow-overlap": false,
      "icon-padding": 24,
    },
  });

  map.addLayer({
    id: "hazards-wrecks-circles",
    type: "circle",
    source: "chart-source",
    filter: [
      "in",
      ["get", "S57_CLASS"],
      ["literal", ["WRECKS", "UWTROC", "OBSTRN"]],
    ],
    paint: {
      // never shrinks below a clear dot when zoomed out: dangers must stay visible at every scale
      // (smaller when a chart has many, as an ENC with hundreds of charted rocks does)
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 2.5, 9, 5, 12, 7, 14, 9],
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 6, 0.8, 9, 1.5, 12, 2],
      "circle-color": dayPal.hazard,
      "circle-stroke-color": "#ffffff",
    },
  });

  map.addLayer({
    id: "atons-circles",
    type: "circle",
    source: "chart-source",
    filter: ["in", ["get", "S57_CLASS"], ["literal", ATON_CLASSES]],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 4.5, 12, 6],
      // Charted colour first (S-57 COLOUR: 1 white, 2 black, 3 red, 4 green, 6 yellow), then by type
      "circle-color": [
        "match",
        ["slice", ["to-string", ["coalesce", ["get", "COLOUR"], ""]], 0, 1],
        "3", "#C82333",
        "4", "#15803d",
        "6", "#eab308",
        "2", "#1f2937",
        [
          "case",
          ["==", ["get", "S57_CLASS"], "BOYSAW"],
          "#C82333",
          ["==", ["get", "S57_CLASS"], "PILBOP"],
          "#0284c7",
          ["in", ["get", "S57_CLASS"], ["literal", ["BOYCAR", "BCNCAR"]]],
          "#D97735",
          "#0d9488",
        ],
      ],
      "circle-stroke-width": 2,
      "circle-stroke-color": "#ffffff",
      // Unnamed minor buoys/beacons only from harbour scale (zoom 11) in, so the wide view stays readable
      "circle-opacity": UNNAMED_HIDDEN_WIDE,
      "circle-stroke-opacity": UNNAMED_HIDDEN_WIDE,
    },
  });

  // Lights: magenta flare from the light position (paper-chart symbol) with a small dot
  map.addLayer({
    id: "lights-flare",
    type: "symbol",
    source: "chart-source",
    filter: ["==", ["get", "S57_CLASS"], "LIGHT"],
    layout: {
      "icon-image": CHART_ICON_IDS.lightFlare,
      "icon-anchor": "top-left",
      "icon-offset": [-2, -2],
      "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.6, 13, 0.95],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
    paint: { "icon-opacity": UNNAMED_HIDDEN_WIDE },
  });

  map.addLayer({
    id: "soundings-labels",
    type: "symbol",
    source: "chart-source",
    minzoom: DEPTH_LABELS_MIN_ZOOM, // spot depths only when zoomed in
    filter: [
      "all",
      ["==", ["get", "S57_CLASS"], "SOUNDG"],
      ["any", ["has", "DEPTH"], ["has", "VALSOU"], ["has", "DRVAL1"]],
    ],
    layout: {
      visibility: isGroupShown("soundings") ? "visible" : "none",
      "text-field": [
        "case",
        [
          "<",
          [
            "to-number",
            [
              "coalesce",
              ["get", "DEPTH"],
              ["get", "VALSOU"],
              ["get", "DRVAL1"],
              0,
            ],
          ],
          31,
        ],
        [
          "number-format",
          [
            "to-number",
            [
              "coalesce",
              ["get", "DEPTH"],
              ["get", "VALSOU"],
              ["get", "DRVAL1"],
              0,
            ],
          ],
          { "min-fraction-digits": 1, "max-fraction-digits": 1 },
        ],
        [
          "number-format",
          [
            "to-number",
            [
              "coalesce",
              ["get", "DEPTH"],
              ["get", "VALSOU"],
              ["get", "DRVAL1"],
              0,
            ],
          ],
          { "min-fraction-digits": 0, "max-fraction-digits": 0 },
        ],
      ],
      "text-font": ["Noto Sans Regular"],
      // readable at the widest exercise zoom, and the shallowest soundings win when labels collide
      "text-size": ["interpolate", ["linear"], ["zoom"], 9, 9.5, 12, 10.5, 14, 11.5],
      "symbol-sort-key": [
        "to-number",
        ["coalesce", ["get", "DEPTH"], ["get", "VALSOU"], ["get", "DRVAL1"], 0],
      ],
      "text-anchor": "center",
      "text-padding": 2,
      "text-allow-overlap": false,
    },
    paint: {
      "text-color": dayPal.sounding || dayPal.label,
      "text-halo-color": "rgba(255, 255, 255, 0.85)",
      "text-halo-width": 1.0,
    },
  });

  map.addLayer({
    id: "chart-labels",
    type: "symbol",
    source: "chart-source",
    filter: [
      "all",
      ["!=", ["get", "S57_CLASS"], "DEPARE"],
      ["!=", ["get", "S57_CLASS"], "SOUNDG"],
      [
        "any",
        ["has", "NAME"],
        ["has", "name"],
        ["has", "OBJNAM"],
        ["has", "LABEL"],
      ],
    ],
    layout: {
      "text-field": [
        "coalesce",
        ["get", "NAME"],
        ["get", "name"],
        ["get", "OBJNAM"],
        ["get", "LABEL"],
      ],
      "text-size": [
        "interpolate",
        ["linear"],
        ["zoom"],
        7,
        9.5,
        10,
        11,
        14,
        12.5,
      ],
      "text-font": ["Noto Sans Bold"],
      "text-offset": [
        "case",
        [
          "in",
          ["get", "S57_CLASS"],
          ["literal", ["TSS_LABEL", "TSSLPT", "TSEZNE", "PRCARE", "LNDARE"]],
        ],
        ["literal", [0, 0]],
        ["literal", [0, 1.35]],
      ],
      "text-anchor": [
        "case",
        [
          "in",
          ["get", "S57_CLASS"],
          ["literal", ["TSS_LABEL", "TSSLPT", "TSEZNE", "PRCARE", "LNDARE"]],
        ],
        "center",
        "top",
      ],
      "text-max-width": 12,
      "text-padding": 4,
      "text-allow-overlap": false,
      // danger names (shoals, rocks, wrecks) are placed first so they survive label collisions
      "symbol-sort-key": [
        "case",
        ["in", ["get", "S57_CLASS"], ["literal", ["WRECKS", "UWTROC", "OBSTRN"]]],
        0,
        1,
      ],
    },
    paint: {
      "text-color": [
        "case",
        [
          "in",
          ["get", "S57_CLASS"],
          ["literal", ["TSS_LABEL", "TSSLPT", "TSEZNE", "PRCARE"]],
        ],
        "#8B2D84",
        [
          "in",
          ["get", "S57_CLASS"],
          ["literal", ["WRECKS", "UWTROC", "OBSTRN"]],
        ],
        "#B85418",
        dayPal.label,
      ],
      "text-halo-color": "#ffffff",
      "text-halo-width": 2.0,
    },
  });

  map.addLayer({
    id: "depth-areas-labels",
    type: "symbol",
    source: "chart-source",
    minzoom: DEPTH_LABELS_MIN_ZOOM + 0.5, // avoid repeating the value on every piece of a coastal band
    filter: [
      "all",
      ["==", ["get", "S57_CLASS"], "DEPARE"],
      ["has", "DRVAL1"],
      ["<", ["to-number", ["get", "DRVAL1"]], 50],
    ],
    layout: {
      visibility:
        State.layerVisibility?.depthContours !== false ? "visible" : "none",
      "text-field": [
        "concat",
        [
          "number-format",
          ["to-number", ["get", "DRVAL1"]],
          { "min-fraction-digits": 1, "max-fraction-digits": 1 },
        ],
        " m",
      ],
      "text-font": ["Noto Sans Bold"],
      "text-size": [
        "interpolate",
        ["linear"],
        ["zoom"],
        7,
        10,
        10,
        11.5,
        14,
        13,
      ],
      "text-anchor": "center",
      "text-padding": 4,
      "text-allow-overlap": false,
    },
    paint: {
      "text-color": dayPal.label,
      "text-halo-color": "rgba(255, 255, 255, 0.92)",
      "text-halo-width": 2.0,
    },
  });

  // OpenSeaMap seamarks worldwide (Free plotting only, needs internet): drawn above the chart,
  // under the route (route layers are added after this). See refreshFreePlotWorldDetail().
  map.addSource("openseamap-source", {
    type: "raster",
    tiles: ["https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png"],
    tileSize: 256,
    maxzoom: 18,
    attribution: "Seamarks © OpenSeaMap contributors (not for navigation)",
  });
  map.addLayer({
    id: "openseamap-seamarks",
    type: "raster",
    source: "openseamap-source",
    minzoom: 7,
    layout: { visibility: "none" },
  });
  refreshFreePlotWorldDetail();
}

export function registerVesselHullImage() {
  if (
    !map ||
    typeof map.hasImage !== "function" ||
    map.hasImage("vessel-hull-2d")
  )
    return;
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function"
  )
    return;

  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext && canvas.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, 128, 128);

  // Heading reference bow pointer line extending from bow tip (0° North in canvas)
  ctx.save();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 4.5;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(64, 22);
  ctx.lineTo(64, 6);
  ctx.stroke();

  ctx.strokeStyle = "#0f766e";
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(64, 22);
  ctx.lineTo(64, 6);
  ctx.stroke();

  // Bow arrowhead
  ctx.fillStyle = "#0f766e";
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(64, 3);
  ctx.lineTo(59, 12);
  ctx.lineTo(69, 12);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // 2D Ship Hull Polygon (pointing North/up; rotated on map by initial heading e.g. 236°T)
  const drawHullPath = () => {
    ctx.beginPath();
    ctx.moveTo(64, 18); // Bow tip
    ctx.quadraticCurveTo(75, 30, 75, 44); // Starboard bow shoulder
    ctx.lineTo(75, 96); // Starboard parallel midbody
    ctx.quadraticCurveTo(75, 105, 71, 108); // Starboard stern quarter
    ctx.lineTo(57, 108); // Transom stern
    ctx.quadraticCurveTo(53, 105, 53, 96); // Port stern quarter
    ctx.lineTo(53, 44); // Port parallel midbody
    ctx.quadraticCurveTo(53, 30, 64, 18); // Port bow shoulder
    ctx.closePath();
  };

  // Outer white halo for Day/Dusk/Night chart contrast
  drawHullPath();
  ctx.fillStyle = "rgba(14, 165, 233, 0.28)";
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 5;
  ctx.lineJoin = "round";
  ctx.stroke();

  // Crisp primary S-52 hull outline
  drawHullPath();
  ctx.strokeStyle = "#0369a1";
  ctx.lineWidth = 2.4;
  ctx.lineJoin = "round";
  ctx.stroke();

  // Aft bridge/superstructure & athwartship conning line inside hull
  ctx.strokeStyle = "#0369a1";
  ctx.lineWidth = 1.6;
  ctx.strokeRect(56.5, 86, 15, 10);

  ctx.beginPath();
  ctx.moveTo(56, 64);
  ctx.lineTo(72, 64);
  ctx.stroke();

  const imgData = ctx.getImageData(0, 0, 128, 128);
  map.addImage(
    "vessel-hull-2d",
    { width: 128, height: 128, data: imgData.data },
    { pixelRatio: 2 },
  );
}

export function buildStaticVesselHullFeatures(
  startPoint,
  vesselParticulars = {},
  headingDeg = 236,
) {
  if (
    !startPoint ||
    !isFinite(Number(startPoint.lon)) ||
    !isFinite(Number(startPoint.lat)) ||
    !isFinite(Number(headingDeg))
  ) {
    return [];
  }

  const lon = Number(startPoint.lon);
  const lat = Number(startPoint.lat);
  const hdg = ((Number(headingDeg) % 360) + 360) % 360;
  const loa =
    Number(vesselParticulars?.loa) > 0 ? Number(vesselParticulars.loa) : 190.0;
  const beam =
    Number(vesselParticulars?.beam) > 0 ? Number(vesselParticulars.beam) : 32.2;
  const halfLoa = loa / 2;
  const halfBeam = beam / 2;

  const rad = (hdg * Math.PI) / 180;
  const metersPerDegLat = 111320;
  const metersPerDegLon =
    111320 * Math.max(0.1, Math.cos((lat * Math.PI) / 180));

  const toLonLat = (rightM, forwardM) => {
    const eastM = rightM * Math.cos(rad) + forwardM * Math.sin(rad);
    const northM = -rightM * Math.sin(rad) + forwardM * Math.cos(rad);
    return [
      Number((lon + eastM / metersPerDegLon).toFixed(7)),
      Number((lat + northM / metersPerDegLat).toFixed(7)),
    ];
  };

  // True-scale 2D ship hull outline polygon oriented along headingDeg
  const hullRatios = [
    [0, 1.0],
    [0.72, 0.68],
    [1.0, 0.34],
    [1.0, -0.78],
    [0.78, -1.0],
    [-0.78, -1.0],
    [-1.0, -0.78],
    [-1.0, 0.34],
    [-0.72, 0.68],
    [0, 1.0],
  ];
  const hullRing = hullRatios.map(([rx, fy]) =>
    toLonLat(rx * halfBeam, fy * halfLoa),
  );

  // Static 0.40 NM heading reference line ahead of bow for laying out WP 1
  const bowTip = toLonLat(0, halfLoa);
  const headingAheadTip = toLonLat(0, halfLoa + 740.8);

  const sharedProps = {
    vesselName: vesselParticulars?.name || "OWN SHIP (STATIC REF)",
    heading: hdg,
    loa,
    beam,
    lat,
    lon,
  };

  return [
    {
      type: "Feature",
      properties: { ...sharedProps, part: "heading-vector" },
      geometry: {
        type: "LineString",
        coordinates: [bowTip, headingAheadTip],
      },
    },
    {
      type: "Feature",
      properties: { ...sharedProps, part: "hull-polygon" },
      geometry: {
        type: "Polygon",
        coordinates: [hullRing],
      },
    },
    {
      type: "Feature",
      properties: { ...sharedProps, part: "vessel-icon" },
      geometry: {
        type: "Point",
        coordinates: [lon, lat],
      },
    },
  ];
}

export function setupScenarioBoundsLayers() {
  registerVesselHullImage();

  map.addSource("scenario-vessel-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "scenario-vessel-heading-line",
    type: "line",
    source: "scenario-vessel-source",
    filter: ["==", ["get", "part"], "heading-vector"],
    paint: {
      "line-color": "#0f766e",
      "line-width": 2,
      "line-dasharray": [4, 3],
      "line-opacity": 0.88,
    },
  });

  map.addLayer({
    id: "scenario-vessel-hull-fill",
    type: "fill",
    source: "scenario-vessel-source",
    filter: ["==", ["get", "part"], "hull-polygon"],
    paint: {
      "fill-color": "#0ea5e9",
      "fill-opacity": 0.25,
    },
  });

  map.addLayer({
    id: "scenario-vessel-hull-outline",
    type: "line",
    source: "scenario-vessel-source",
    filter: ["==", ["get", "part"], "hull-polygon"],
    paint: {
      "line-color": "#0369a1",
      "line-width": 2,
    },
  });

  map.addLayer({
    id: "scenario-vessel-symbol",
    type: "symbol",
    source: "scenario-vessel-source",
    filter: ["==", ["get", "part"], "vessel-icon"],
    layout: {
      "icon-image": "vessel-hull-2d",
      "icon-rotate": ["get", "heading"],
      "icon-rotation-alignment": "map",
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      "icon-size": [
        "interpolate",
        ["linear"],
        ["zoom"],
        8,
        0.68,
        10,
        0.82,
        12,
        0.96,
        14,
        0.85,
        15,
        0.72,
      ],
    },
  });

  map.addSource("scenario-bounds-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "scenario-bounds-points",
    type: "circle",
    source: "scenario-bounds-source",
    paint: {
      "circle-radius": [
        "case",
        ["==", ["get", "pointRole"], "start-with-vessel"],
        4.5,
        11,
      ],
      "circle-color": ["get", "color"],
      "circle-stroke-width": 2.5,
      "circle-stroke-color": "#ffffff",
    },
  });

  map.addLayer({
    id: "scenario-bounds-labels",
    type: "symbol",
    source: "scenario-bounds-source",
    layout: {
      "text-field": ["get", "label"],
      "text-size": 11,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [
        "case",
        ["==", ["get", "pointRole"], "start-with-vessel"],
        ["literal", [0, -2.5]],
        ["literal", [0, -1.8]],
      ],
      "text-anchor": "bottom",
    },
    paint: {
      "text-color": ["get", "color"],
      "text-halo-color": "#ffffff",
      "text-halo-width": 2,
    },
  });
}

export function updateScenarioBoundsLayers() {
  if (!map || !map.getSource("scenario-bounds-source")) return;

  const bounds = State.currentScenario?.passageBounds;
  if (!bounds) {
    map.getSource("scenario-bounds-source").setData({
      type: "FeatureCollection",
      features: [],
    });
    if (map.getSource("scenario-vessel-source")) {
      map.getSource("scenario-vessel-source").setData({
        type: "FeatureCollection",
        features: [],
      });
    }
    return;
  }

  let startHeading = null;
  if (
    bounds.startPoint &&
    bounds.startPoint.heading !== undefined &&
    bounds.startPoint.heading !== null &&
    isFinite(Number(bounds.startPoint.heading))
  ) {
    startHeading = ((Number(bounds.startPoint.heading) % 360) + 360) % 360;
  } else if (
    State.currentScenario?.scenarioId === "ESTI-MAR-0065-GIBRALTAR-WB" ||
    State.currentScenario?.chartRegion === "gibraltar"
  ) {
    startHeading = 236;
  }

  if (map.getSource("scenario-vessel-source")) {
    const vesselFeatures =
      startHeading !== null
        ? buildStaticVesselHullFeatures(
            bounds.startPoint,
            State.currentScenario?.vesselParticulars,
            startHeading,
          )
        : [];
    map.getSource("scenario-vessel-source").setData({
      type: "FeatureCollection",
      features: vesselFeatures,
    });
  }

  const hdgText =
    startHeading !== null
      ? ` · ${Math.round(startHeading).toString().padStart(3, "0")}°T`
      : "";

  const features = [
    {
      type: "Feature",
      properties: {
        pointRole: startHeading !== null ? "start-with-vessel" : "start",
        label: `Start: ${bounds.startPoint.name}${hdgText}`,
        color: "#16a34a",
      },
      geometry: {
        type: "Point",
        coordinates: [bounds.startPoint.lon, bounds.startPoint.lat],
      },
    },
    {
      type: "Feature",
      properties: {
        pointRole: "destination",
        label: `Destination: ${bounds.destinationPoint.name}`,
        color: "#dc2626",
      },
      geometry: {
        type: "Point",
        coordinates: [bounds.destinationPoint.lon, bounds.destinationPoint.lat],
      },
    },
  ];

  const landmarks = State.currentScenario.referenceLandmarks || [];
  landmarks.forEach((lm) => {
    features.push({
      type: "Feature",
      properties: {
        pointRole: "landmark",
        label: lm.name,
        color: lm.color || "#0284c7",
      },
      geometry: {
        type: "Point",
        coordinates: [lm.lon, lm.lat],
      },
    });
  });

  map.getSource("scenario-bounds-source").setData({
    type: "FeatureCollection",
    features,
  });
}

// ---------------------------------------------------------------------------
// Latitude / longitude grid (graticule), like a paper chart: faint lines over the map, and the
// position of each line labelled along the top and left edges. The spacing follows the zoom
// (1', 2', 5', 10', 15', 20', 30', 1°, 2°, 5°) so there are about 4–8 lines across the screen.
// ---------------------------------------------------------------------------
const GRID_STEPS_MIN = [1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600];
let gridVisible = true;

export function setGridVisible(on) {
  gridVisible = Boolean(on);
  // The grid's edge rulers already show the pointer position; POS only when the grid is off
  const posItem = typeof document !== "undefined" ? document.getElementById("cursorPosItem") : null;
  if (posItem) posItem.hidden = gridVisible;
  if (map?.getLayer("graticule-lines")) map.setLayoutProperty("graticule-lines", "visibility", gridVisible ? "visible" : "none");
  updateGraticule();
}

export function isGridVisible() {
  return gridVisible;
}

function gridStepMinutes(spanDeg, lines = 7) {
  const target = (spanDeg * 60) / lines; // about `lines` grid lines across
  return GRID_STEPS_MIN.find((s) => s >= target) || GRID_STEPS_MIN[GRID_STEPS_MIN.length - 1];
}

/** "36°10'N" / "005°20'W" (minutes shown to one decimal only when needed). */
export function formatGridLabel(value, isLat) {
  const hemi = isLat ? (value >= 0 ? "N" : "S") : value >= 0 ? "E" : "W";
  const a = Math.abs(value);
  let d = Math.floor(a + 1e-9);
  let m = Math.round((a - d) * 600) / 10;
  if (m >= 60) {
    d += 1;
    m = 0;
  }
  const mm = Number.isInteger(m) ? String(m).padStart(2, "0") : m.toFixed(1).padStart(4, "0");
  return `${String(d).padStart(isLat ? 2 : 3, "0")}°${mm}'${hemi}`;
}

/** Grid lines (meridians and parallels) for a lon/lat box at a step in minutes. */
export function computeGraticule([west, south, east, north], stepMin, stepLatMin = stepMin) {
  const step = stepMin / 60;
  const stepLat = stepLatMin / 60;
  const features = [];
  const lons = [];
  const lats = [];
  for (let lon = Math.ceil(west / step) * step; lon <= east + 1e-9; lon += step) lons.push(Math.round(lon * 1e6) / 1e6);
  for (let lat = Math.ceil(south / stepLat) * stepLat; lat <= north + 1e-9; lat += stepLat) lats.push(Math.round(lat * 1e6) / 1e6);
  for (const lon of lons) features.push({ type: "Feature", properties: { kind: "meridian", value: lon }, geometry: { type: "LineString", coordinates: [[lon, south], [lon, north]] } });
  for (const lat of lats) {
    // parallels as several points so they bend correctly on the map
    const coords = [];
    const n = 24;
    for (let i = 0; i <= n; i++) coords.push([west + ((east - west) * i) / n, lat]);
    features.push({ type: "Feature", properties: { kind: "parallel", value: lat }, geometry: { type: "LineString", coordinates: coords } });
  }
  return { type: "FeatureCollection", features, lons, lats };
}

function gridLabelBox() {
  let box = document.getElementById("graticuleLabels");
  if (!box && map) {
    box = document.createElement("div");
    box.id = "graticuleLabels";
    box.className = "graticule-labels";
    box.setAttribute("aria-hidden", "true");
    map.getContainer().appendChild(box);
  }
  return box;
}

export function updateGraticule() {
  if (!map || !map.getSource("graticule-source") || typeof document === "undefined") return;
  const box = gridLabelBox();
  if (!gridVisible) {
    if (box) box.innerHTML = "";
    return;
  }
  const b = map.getBounds();
  const west = b.getWest(), east = b.getEast(), south = Math.max(-85, b.getSouth()), north = Math.min(85, b.getNorth());
  // Latitude and longitude get their own spacing, so both edges carry a handful of labels
  // (on a wide screen the longitude span is much larger than the latitude span).
  const stepLon = gridStepMinutes(east - west, 8);
  const stepLat = gridStepMinutes(north - south, 7);
  const pad = Math.max(stepLon, stepLat) / 60;
  const grid = computeGraticule([west - pad, south - pad, east + pad, north + pad], stepLon, stepLat);
  map.getSource("graticule-source").setData({ type: "FeatureCollection", features: grid.features });
  if (!box) return;
  // Graduated scales, like a paper chart's border: longitude along the top, latitude down the
  // left (clear of the top bar and the left toolbar). Long ticks on the labelled grid lines,
  // short ticks every minor step, so a position can be read off to the minute.
  const c = map.getContainer();
  const W = c.clientWidth, H = c.clientHeight;
  const { top: T, left: L, size: S } = GRID_SCALE;
  const centre = map.getCenter();
  const minorLon = GRID_MINOR_MIN[stepLon] / 60;
  const minorLat = GRID_MINOR_MIN[stepLat] / 60;
  const html = [
    `<div class="graticule-scale is-top" style="left:${L}px;top:${T}px;width:${W - L - 12}px;height:${S}px"></div>`,
    `<div class="graticule-scale is-left" style="left:${L}px;top:${T}px;width:${S}px;height:${H - T - 56}px"></div>`,
  ];
  const isMajor = (v, stepMin) => Math.abs(v * 60 / stepMin - Math.round(v * 60 / stepMin)) < 1e-6;
  for (let lon = Math.ceil(west / minorLon) * minorLon; lon <= east; lon += minorLon) {
    const x = map.project([lon, centre.lat]).x;
    if (x < L + S || x > W - 12) continue;
    html.push(`<span class="graticule-tick is-x${isMajor(lon, stepLon) ? " is-major" : ""}" style="left:${x.toFixed(1)}px;top:${T}px"></span>`);
  }
  for (let lat = Math.ceil(south / minorLat) * minorLat; lat <= north; lat += minorLat) {
    const y = map.project([centre.lng, lat]).y;
    if (y < T + S || y > H - 56) continue;
    html.push(`<span class="graticule-tick is-y${isMajor(lat, stepLat) ? " is-major" : ""}" style="left:${L}px;top:${y.toFixed(1)}px"></span>`);
  }
  for (const lon of grid.lons) {
    const x = map.project([lon, centre.lat]).x;
    if (x < L + S + 40 || x > W - 60) continue;
    html.push(`<span class="graticule-label is-lon" style="left:${x.toFixed(0)}px;top:${T + S + 3}px">${formatGridLabel(lon, false)}</span>`);
  }
  for (const lat of grid.lats) {
    const y = map.project([centre.lng, lat]).y;
    if (y < T + S + 24 || y > H - 60) continue;
    html.push(`<span class="graticule-label is-lat" style="left:${L + S + 3}px;top:${y.toFixed(0)}px">${formatGridLabel(lat, true)}</span>`);
  }
  box.innerHTML = html.join("");
}

// Edge scale position (px inside the map) and minor tick step for each grid step (minutes)
// The toolbar docks along the bottom, so the latitude scale sits against the left edge
const GRID_SCALE = { top: 62, left: 18, size: 12 };
const GRID_MINOR_MIN = { 1: 0.2, 2: 0.5, 5: 1, 10: 2, 15: 5, 20: 5, 30: 10, 60: 10, 120: 30, 300: 60, 600: 120 };

/** "35°49.0'N" / "005°37.6'W": a position to a tenth of a minute (cursor read-out on the scales). */
export function formatPosition(value, isLat) {
  const hemi = isLat ? (value >= 0 ? "N" : "S") : value >= 0 ? "E" : "W";
  const a = Math.abs(value);
  let d = Math.floor(a);
  let m = Math.round((a - d) * 600) / 10;
  if (m >= 60) {
    d += 1;
    m = 0;
  }
  return `${String(d).padStart(isLat ? 2 : 3, "0")}°${m.toFixed(1).padStart(4, "0")}'${hemi}`;
}

/**
 * Cursor guides: thin lines from the pointer out to both edge scales, with the pointer's exact
 * latitude and longitude shown on the scales (like running dividers out to the chart border).
 */
function setupGridCursorGuides() {
  const container = map.getContainer();
  const layer = document.createElement("div");
  layer.className = "graticule-cursor";
  layer.setAttribute("aria-hidden", "true");
  layer.innerHTML = `<span class="gc-line is-v"></span><span class="gc-line is-h"></span><span class="gc-tag is-lon"></span><span class="gc-tag is-lat"></span>`;
  container.appendChild(layer);
  const [vLine, hLine, lonTag, latTag] = layer.children;
  const hide = () => { layer.hidden = true; };
  hide();
  map.on("mousemove", (e) => {
    const { top: T, left: L, size: S } = GRID_SCALE;
    const { x, y } = e.point;
    if (!gridVisible || document.body.classList.contains("welcome-open") || x < L + S || y < T + S) return hide();
    layer.hidden = false;
    vLine.style.cssText = `left:${x}px;top:${T + S}px;height:${Math.max(0, y - T - S)}px`;
    hLine.style.cssText = `left:${L + S}px;top:${y}px;width:${Math.max(0, x - L - S)}px`;
    lonTag.textContent = formatPosition(e.lngLat.lng, false);
    latTag.textContent = formatPosition(e.lngLat.lat, true);
    lonTag.style.cssText = `left:${x}px;top:${T - 1}px`;
    latTag.style.cssText = `left:${L - 1}px;top:${y}px`;
  });
  map.getCanvas().addEventListener("mouseleave", hide);
}

function setupGraticuleLayer() {
  map.addSource("graticule-source", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({
    id: "graticule-lines",
    type: "line",
    source: "graticule-source",
    layout: { visibility: gridVisible ? "visible" : "none" },
    paint: {
      "line-color": getChartThemeColors(normalizePaletteKey(State.palette)).label || "#1e3a5f",
      "line-opacity": 0.28,
      "line-width": 0.8,
    },
  });
  map.on("moveend", updateGraticule);
  map.on("resize", updateGraticule);
  setupGridCursorGuides();
  updateGraticule();
}

export function setupRouteSourcesAndLayers() {
  // the lat/long grid sits on the chart, under the route and everything plotted
  setupGraticuleLayer();
  const dayPal = getChartThemeColors("day");
  map.addSource("route-corridors-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "route-corridors-fill",
    type: "fill",
    source: "route-corridors-source",
    paint: {
      "fill-color": dayPal.corridor,
      "fill-outline-color": dayPal.corridorBorder,
    },
  });

  map.addLayer({
    id: "route-corridors-outline",
    type: "line",
    source: "route-corridors-source",
    paint: {
      "line-color": dayPal.corridorBorder,
      "line-width": 1.5,
      "line-dasharray": [4, 4],
    },
  });

  map.addSource("route-legs-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "route-legs-line",
    type: "line",
    source: "route-legs-source",
    paint: {
      "line-color": dayPal.route,
      "line-width": 3.5,
      "line-opacity": 0.95,
    },
  });

  map.addSource("route-hazards-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "route-hazards-legs",
    type: "line",
    source: "route-hazards-source",
    filter: ["==", ["get", "kind"], "hazard-leg"],
    paint: {
      "line-color": [
        "case",
        ["==", ["get", "severity"], "CRITICAL"],
        "#dc2626",
        dayPal.hazard,
      ],
      "line-width": 7,
      "line-opacity": 0.55,
      "line-dasharray": [2, 2],
    },
  });

  map.addLayer({
    id: "route-hazards-points",
    type: "circle",
    source: "route-hazards-source",
    filter: ["==", ["get", "kind"], "hazard-point"],
    paint: {
      "circle-radius": 12,
      "circle-color": "rgba(217, 119, 53, 0.16)",
      "circle-stroke-width": 2.5,
      "circle-stroke-color": [
        "case",
        ["==", ["get", "severity"], "CRITICAL"],
        "#dc2626",
        dayPal.hazard,
      ],
    },
  });

  map.addSource("route-selection-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "route-leg-selected-line",
    type: "line",
    source: "route-selection-source",
    filter: ["==", ["get", "kind"], "selected-leg"],
    paint: {
      "line-color": "#0284c7",
      "line-width": 7,
      "line-opacity": 0.55,
    },
  });

  map.addLayer({
    id: "route-waypoint-selected-ring",
    type: "circle",
    source: "route-selection-source",
    filter: ["==", ["get", "kind"], "selected-wp"],
    paint: {
      "circle-radius": 17,
      "circle-color": "rgba(2, 132, 199, 0.18)",
      "circle-stroke-width": 2.5,
      "circle-stroke-color": "#0284c7",
    },
  });

  map.addSource("route-waypoints-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "route-waypoints-circles",
    type: "circle",
    source: "route-waypoints-source",
    paint: {
      "circle-radius": 11,
      "circle-color": dayPal.route,
      "circle-stroke-width": 2.5,
      "circle-stroke-color": "#ffffff",
    },
  });

  map.addLayer({
    id: "route-waypoints-labels",
    type: "symbol",
    source: "route-waypoints-source",
    layout: {
      "text-field": ["get", "label"],
      "text-size": 11,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [0, 0],
    },
    paint: {
      "text-color": "#ffffff",
    },
  });

  map.addSource("insert-preview-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "insert-preview-point",
    type: "circle",
    source: "insert-preview-source",
    paint: {
      "circle-radius": 8,
      "circle-color": "#16a34a",
      "circle-stroke-width": 2.5,
      "circle-stroke-color": "#ffffff",
    },
  });

  map.addLayer({
    id: "insert-preview-label",
    type: "symbol",
    source: "insert-preview-source",
    filter: ["has", "label"],
    layout: {
      "text-field": ["get", "label"],
      "text-size": 10,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [0, -1.4],
      "text-anchor": "bottom",
    },
    paint: {
      "text-color": "#15803d",
      "text-halo-color": "#ffffff",
      "text-halo-width": 2,
    },
  });

  map.addSource("plotting-line-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "plotting-line",
    type: "line",
    source: "plotting-line-source",
    paint: {
      "line-color": dayPal.route,
      "line-width": 2,
      "line-dasharray": [3, 2],
    },
  });

  map.addSource("measure-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "measure-line",
    type: "line",
    source: "measure-source",
    paint: {
      "line-color": "#0284c7",
      "line-width": 2.5,
      "line-dasharray": [4, 3],
    },
  });

  map.addLayer({
    id: "measure-labels",
    type: "symbol",
    source: "measure-source",
    filter: ["has", "label"],
    layout: {
      "text-field": ["get", "label"],
      "text-size": 11,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [0, -1.2],
      "text-anchor": "bottom",
    },
    paint: {
      "text-color": "#0284c7",
      "text-halo-color": "#ffffff",
      "text-halo-width": 2.5,
    },
  });

  map.addSource("nogo-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "nogo-fill",
    type: "fill",
    source: "nogo-source",
    paint: {
      "fill-color": dayPal.nogo,
      "fill-outline-color": dayPal.nogoBorder,
    },
  });

  map.addLayer({
    id: "nogo-line",
    type: "line",
    source: "nogo-source",
    paint: {
      "line-color": dayPal.nogoBorder,
      "line-width": 2,
      "line-dasharray": [3, 2],
    },
  });

  map.addLayer({
    id: "nogo-labels",
    type: "symbol",
    source: "nogo-source",
    filter: ["has", "name"],
    layout: {
      "text-field": ["get", "name"],
      "text-size": 11,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [0, 0],
      "text-anchor": "center",
    },
    paint: {
      "text-color": dayPal.nogoBorder,
      "text-halo-color": "#ffffff",
      "text-halo-width": 2,
    },
  });

  map.addSource("nav-markers-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "nav-markers-pins",
    type: "circle",
    source: "nav-markers-source",
    paint: {
      "circle-radius": 8,
      "circle-color": [
        "match",
        ["get", "markerType"],
        "NO-GO AREA",
        "#dc2626",
        "PRECAUTIONARY AREA",
        dayPal.hazard,
        "TRAFFIC CONGESTION",
        dayPal.hazard,
        "VTS REPORTING POINT",
        "#0284c7",
        "#6d28d9",
      ],
      "circle-stroke-width": 2,
      "circle-stroke-color": "#ffffff",
    },
  });

  map.addLayer({
    id: "nav-markers-text",
    type: "symbol",
    source: "nav-markers-source",
    layout: {
      "text-field": ["get", "name"],
      "text-size": 11,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [0, 1.2],
      "text-anchor": "top",
    },
    paint: {
      "text-color": dayPal.label,
      "text-halo-color": "#ffffff",
      "text-halo-width": 2,
    },
  });

  // PARALLEL INDEX (PI) RADAR CLEARING LINES & PERPENDICULAR RANGE TICKS
  map.addSource("pi-lines-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "pi-perpendicular-ticks",
    type: "line",
    source: "pi-lines-source",
    filter: ["==", ["get", "featureKind"], "pi-tick"],
    paint: {
      "line-color": S52_PALETTES.day.piTick,
      "line-width": 1.8,
      "line-dasharray": [2, 2],
      "line-opacity": 0.9,
    },
  });

  map.addLayer({
    id: "pi-lines-halo",
    type: "line",
    source: "pi-lines-source",
    filter: ["==", ["get", "featureKind"], "pi-line"],
    paint: {
      "line-color": "#ffffff",
      "line-width": 4.5,
      "line-opacity": 0.55,
    },
  });

  map.addLayer({
    id: "pi-lines-line",
    type: "line",
    source: "pi-lines-source",
    filter: ["==", ["get", "featureKind"], "pi-line"],
    paint: {
      "line-color": S52_PALETTES.day.piLine,
      "line-width": 2.6,
      "line-dasharray": [5, 3],
      "line-opacity": 0.98,
    },
  });

  map.addLayer({
    id: "pi-landmark-rings",
    type: "circle",
    source: "pi-lines-source",
    filter: ["==", ["get", "featureKind"], "pi-anchor"],
    paint: {
      "circle-radius": 8.5,
      "circle-color": "rgba(6, 182, 212, 0.14)",
      "circle-stroke-width": 2,
      "circle-stroke-color": S52_PALETTES.day.piTick,
    },
  });

  map.addLayer({
    id: "pi-lines-labels",
    type: "symbol",
    source: "pi-lines-source",
    filter: ["==", ["get", "featureKind"], "pi-label"],
    layout: {
      "text-field": ["get", "label"],
      "text-size": 11,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [0, -1.2],
      "text-anchor": "bottom",
      "text-allow-overlap": true,
    },
    paint: {
      "text-color": S52_PALETTES.day.piLine,
      "text-halo-color": "#ffffff",
      "text-halo-width": 2.2,
    },
  });

  // INTERACTIVE PI SELECTION & LIVE PREVIEW SOURCE
  map.addSource("pi-preview-source", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });

  map.addLayer({
    id: "pi-selected-leg-highlight",
    type: "line",
    source: "pi-preview-source",
    filter: ["==", ["get", "featureKind"], "selected-leg"],
    paint: {
      "line-color": "#06b6d4",
      "line-width": 6,
      "line-opacity": 0.65,
    },
  });

  map.addLayer({
    id: "pi-preview-tick",
    type: "line",
    source: "pi-preview-source",
    filter: ["==", ["get", "featureKind"], "preview-tick"],
    paint: {
      "line-color": S52_PALETTES.day.piTick,
      "line-width": 1.5,
      "line-dasharray": [2, 2],
      "line-opacity": 0.85,
    },
  });

  map.addLayer({
    id: "pi-preview-line",
    type: "line",
    source: "pi-preview-source",
    filter: ["==", ["get", "featureKind"], "preview-line"],
    paint: {
      "line-color": S52_PALETTES.day.piLine,
      "line-width": 2.2,
      "line-dasharray": [4, 3],
      "line-opacity": 0.85,
    },
  });

  map.addLayer({
    id: "pi-preview-label",
    type: "symbol",
    source: "pi-preview-source",
    filter: ["==", ["get", "featureKind"], "preview-label"],
    layout: {
      "text-field": ["get", "label"],
      "text-size": 11,
      "text-font": ["Noto Sans Bold"],
      "text-offset": [0, -1.2],
      "text-anchor": "bottom",
      "text-allow-overlap": true,
    },
    paint: {
      "text-color": S52_PALETTES.day.piLine,
      "text-halo-color": "#ffffff",
      "text-halo-width": 2,
    },
  });
}

export function applyDepthRecolor() {
  if (!map || !map.getLayer("depth-areas-fill")) return;

  const safetyDepth = parseFloat(State.safetyDepth) || 9.8;
  const paletteKey = normalizePaletteKey(State.palette);
  const pal = getChartThemeColors(paletteKey);
  const shallowThreshold = safetyDepth * 0.5;

  // Local scenario DEPARE dynamic S-52 Safety Depth shading using css/styles.css palette variables:
  // --chart-intertidal (<= 0m), --chart-shallow (< 0.5*safetyDepth),
  // --chart-safety (< safetyDepth), --chart-deep (>= safetyDepth)
  map.setPaintProperty("depth-areas-fill", "fill-color", [
    "case",
    ["all", ["has", "DRVAL1"], ["<=", ["to-number", ["get", "DRVAL1"]], 0]],
    pal.intertidal,
    [
      "<",
      ["to-number", ["coalesce", ["get", "DRVAL1"], safetyDepth]],
      shallowThreshold,
    ],
    pal.shallow,
    [
      "<",
      ["to-number", ["coalesce", ["get", "DRVAL1"], safetyDepth]],
      safetyDepth,
    ],
    pal.safety,
    pal.deep,
  ]);
  map.setPaintProperty("depth-areas-fill", "fill-opacity", 1);
  if (map.getLayer("depth-areas-outline")) {
    map.setPaintProperty("depth-areas-outline", "line-color", pal.contour);
    // Heavier line on shallower-than-safety-depth contours so the safety contour stands out; both
    // a little thicker when zoomed out so the contours still read at the widest exercise scale
    const isSafetySide = [
      "<",
      ["to-number", ["coalesce", ["get", "DRVAL1"], ["get", "VALDCO"], safetyDepth]],
      safetyDepth,
    ];
    map.setPaintProperty("depth-areas-outline", "line-width", [
      "interpolate", ["linear"], ["zoom"],
      9, ["case", isSafetySide, 1.8, 1.0],
      13, ["case", isSafetySide, 1.5, 0.8],
    ]);
    map.setPaintProperty("depth-areas-outline", "line-opacity", contourOpacity(isSafetySide));
  }
  if (map.getLayer("depth-contour-labels")) {
    map.setPaintProperty("depth-contour-labels", "text-color", pal.contour);
  }
  if (map.getLayer("graticule-lines")) {
    map.setPaintProperty("graticule-lines", "line-color", pal.label || "#1e3a5f");
  }
  refreshTssArrows();
  registerChartIcons(map, pal);
  if (map.getLayer("soundings-labels"))
    map.setPaintProperty("soundings-labels", "text-color", pal.sounding || pal.label);

  // Unified Light Nautical Chart Vector Base + Global Land Mask
  // Online, the background is land (the base map draws the sea over it); on the offline base there
  // is no world map, so the background is sea and only the chart's own land is drawn.
  map.setPaintProperty("background", "background-color", offlineBaseMap ? pal.oceanBg : pal.globalLand);
  if (map.getLayer("openfreemap-landcover")) {
    map.setPaintProperty("openfreemap-landcover", "fill-color", pal.globalLand);
    map.setPaintProperty("openfreemap-landcover", "fill-opacity", 1);
  }
  if (map.getLayer("openfreemap-water")) {
    map.setPaintProperty("openfreemap-water", "fill-color", pal.oceanBg);
    map.setPaintProperty("openfreemap-water", "fill-opacity", 1);
  }
  if (map.getLayer("openfreemap-waterway")) {
    map.setPaintProperty("openfreemap-waterway", "line-color", pal.oceanBg);
  }
  if (map.getLayer("global-land-fill")) {
    map.setPaintProperty("global-land-fill", "fill-color", pal.globalLand);
    map.setPaintProperty("global-land-fill", "fill-opacity", 1);
  }
  if (map.getLayer("world-land-fill")) map.setPaintProperty("world-land-fill", "fill-color", pal.globalLand);
  if (map.getLayer("world-land-outline"))
    map.setPaintProperty("world-land-outline", "line-color", pal.globalLandOutline);
  if (map.getLayer("global-land-outline")) {
    map.setPaintProperty(
      "global-land-outline",
      "line-color",
      pal.globalLandOutline,
    );
  }
  if (map.getLayer("openfreemap-coastline")) {
    map.setPaintProperty(
      "openfreemap-coastline",
      "line-color",
      pal.globalLandOutline,
    );
  }
  [
    "country-outline-line",
    "country-border-land",
    "country-border-maritime",
  ].forEach((id) => {
    if (map.getLayer(id))
      map.setPaintProperty(id, "line-color", pal.countryBorder);
  });
  const baseLabelHalo =
    State.palette === "night"
      ? "rgba(8, 12, 20, 0.85)"
      : State.palette === "dusk"
        ? "rgba(24, 32, 45, 0.85)"
        : "rgba(255, 255, 255, 0.88)";
  if (map.getLayer("openfreemap-water-labels")) {
    map.setPaintProperty(
      "openfreemap-water-labels",
      "text-color",
      State.palette === "day" ? pal.waterLabel || pal.label : "#93c5fd",
    );
    map.setPaintProperty(
      "openfreemap-water-labels",
      "text-halo-color",
      baseLabelHalo,
    );
  }
  if (map.getLayer("openfreemap-place-labels")) {
    map.setPaintProperty(
      "openfreemap-place-labels",
      "text-color",
      State.palette === "day" ? pal.label : "#e2e8f0",
    );
    map.setPaintProperty(
      "openfreemap-place-labels",
      "text-halo-color",
      baseLabelHalo,
    );
  }

  // Local Scenario Land Polygons (LNDARE)
  map.setPaintProperty("land-areas-fill", "fill-color", pal.globalLand);
  if (map.getLayer("openfreemap-coastline") && map.getLayer("tss-lanes-fill")) {
    map.moveLayer("openfreemap-coastline", "tss-lanes-fill");
  }
  map.setPaintProperty("land-areas-fill", "fill-opacity", 1);
  if (map.getLayer("land-areas-outline")) {
    map.setPaintProperty("land-areas-outline", "line-color", pal.landOutline);
  }
  if (map.getLayer("tss-lanes-fill"))
    map.setPaintProperty("tss-lanes-fill", "fill-color", pal.tss);
  if (map.getLayer("tss-lanes-outline"))
    map.setPaintProperty("tss-lanes-outline", "line-color", pal.tss);
  if (map.getLayer("tss-separation-outline"))
    map.setPaintProperty("tss-separation-outline", "line-color", pal.tss);
  if (map.getLayer("tss-precaution-outline"))
    map.setPaintProperty("tss-precaution-outline", "line-color", pal.tss);
  if (map.getLayer("hazards-wrecks-circles"))
    map.setPaintProperty("hazards-wrecks-circles", "circle-color", pal.hazard);
  if (map.getLayer("route-legs-line"))
    map.setPaintProperty("route-legs-line", "line-color", pal.route);
  if (map.getLayer("route-waypoints-circles"))
    map.setPaintProperty("route-waypoints-circles", "circle-color", pal.route);
  if (map.getLayer("route-corridors-fill")) {
    map.setPaintProperty("route-corridors-fill", "fill-color", pal.corridor);
    map.setPaintProperty(
      "route-corridors-fill",
      "fill-outline-color",
      pal.corridorBorder,
    );
  }
  if (map.getLayer("route-corridors-outline"))
    map.setPaintProperty(
      "route-corridors-outline",
      "line-color",
      pal.corridorBorder,
    );
  if (map.getLayer("plotting-line"))
    map.setPaintProperty("plotting-line", "line-color", pal.route);
  if (map.getLayer("nogo-fill")) {
    map.setPaintProperty("nogo-fill", "fill-color", pal.nogo);
    map.setPaintProperty("nogo-fill", "fill-outline-color", pal.nogoBorder);
  }
  if (map.getLayer("nogo-line"))
    map.setPaintProperty("nogo-line", "line-color", pal.nogoBorder);
  if (map.getLayer("nogo-labels")) {
    map.setPaintProperty("nogo-labels", "text-color", pal.nogoBorder);
    map.setPaintProperty("nogo-labels", "text-halo-color", baseLabelHalo);
  }
  if (map.getLayer("nav-markers-text")) {
    map.setPaintProperty("nav-markers-text", "text-color", pal.label);
    map.setPaintProperty("nav-markers-text", "text-halo-color", baseLabelHalo);
  }
  if (map.getLayer("scenario-vessel-heading-line")) {
    map.setPaintProperty(
      "scenario-vessel-heading-line",
      "line-color",
      State.palette === "night" ? "#38bdf8" : "#0f766e",
    );
  }
  if (map.getLayer("scenario-vessel-hull-outline")) {
    map.setPaintProperty(
      "scenario-vessel-hull-outline",
      "line-color",
      State.palette === "night" ? "#38bdf8" : "#0369a1",
    );
  }
  const labelHalo =
    State.palette === "night"
      ? "#080c14"
      : State.palette === "dusk"
        ? "#18202d"
        : "#ffffff";
  if (map.getLayer("chart-labels")) {
    const isDarkText = State.palette === "night" || State.palette === "dusk";
    map.setPaintProperty("chart-labels", "text-color", [
      "case",
      [
        "in",
        ["get", "S57_CLASS"],
        ["literal", ["TSS_LABEL", "TSSLPT", "TSEZNE", "PRCARE"]],
      ],
      isDarkText ? "#e879f9" : "#8B2D84",
      ["in", ["get", "S57_CLASS"], ["literal", ["WRECKS", "UWTROC", "OBSTRN"]]],
      isDarkText ? "#fb923c" : "#B85418",
      pal.label,
    ]);
    map.setPaintProperty("chart-labels", "text-halo-color", labelHalo);
  }
  if (map.getLayer("depth-areas-labels")) {
    map.setPaintProperty(
      "depth-areas-labels",
      "text-color",
      State.palette === "day" ? pal.label : "#bae6fd",
    );
    map.setPaintProperty("depth-areas-labels", "text-halo-color", labelHalo);
  }
  if (map.getLayer("soundings-labels")) {
    const isDay = State.palette === "day";
    const safeSoundingColor = isDay
      ? pal.label
      : State.palette === "dusk"
        ? "#cbd5e1"
        : "#94a3b8";
    const shallowSoundingColor = isDay ? pal.label : "#60a5fa";
    const soundingHalo = isDay ? "rgba(255, 255, 255, 0.90)" : labelHalo;

    map.setPaintProperty("soundings-labels", "text-color", [
      "case",
      [
        "<",
        [
          "to-number",
          [
            "coalesce",
            ["get", "DEPTH"],
            ["get", "VALSOU"],
            ["get", "DRVAL1"],
            0,
          ],
        ],
        safetyDepth,
      ],
      shallowSoundingColor,
      safeSoundingColor,
    ]);
    map.setPaintProperty("soundings-labels", "text-halo-color", soundingHalo);
    map.setLayoutProperty("soundings-labels", "text-font", [
      "case",
      [
        "<",
        [
          "to-number",
          [
            "coalesce",
            ["get", "DEPTH"],
            ["get", "VALSOU"],
            ["get", "DRVAL1"],
            0,
          ],
        ],
        safetyDepth,
      ],
      ["literal", ["Noto Sans Bold"]],
      ["literal", ["Noto Sans Regular"]],
    ]);
  }
  if (map.getLayer("pi-lines-line"))
    map.setPaintProperty("pi-lines-line", "line-color", pal.piLine);
  if (map.getLayer("pi-perpendicular-ticks"))
    map.setPaintProperty("pi-perpendicular-ticks", "line-color", pal.piTick);
  if (map.getLayer("pi-landmark-rings"))
    map.setPaintProperty(
      "pi-landmark-rings",
      "circle-stroke-color",
      pal.piTick,
    );
  if (map.getLayer("pi-lines-labels")) {
    map.setPaintProperty("pi-lines-labels", "text-color", pal.piLine);
    map.setPaintProperty("pi-lines-labels", "text-halo-color", labelHalo);
  }
  if (map.getLayer("pi-preview-line"))
    map.setPaintProperty("pi-preview-line", "line-color", pal.piLine);
  if (map.getLayer("pi-preview-tick"))
    map.setPaintProperty("pi-preview-tick", "line-color", pal.piTick);
  if (map.getLayer("pi-preview-label")) {
    map.setPaintProperty("pi-preview-label", "text-color", pal.piLine);
    map.setPaintProperty("pi-preview-label", "text-halo-color", labelHalo);
  }
}

export function syncChartLabelsFilter() {
  if (!map || !map.getLayer("chart-labels")) return;
  // Paper-chart style: lane/separation-zone/land names are not printed on the chart
  // (direction arrows and base-map place names do that job); they stay in the inspector.
  const hiddenClasses = ["DEPARE", "SOUNDG", "TSS_LABEL", "TSSLPT", "TSEZNE", "LNDARE"];
  if (State.layerVisibility?.land === false) {
    hiddenClasses.push("LNDARE");
  }
  if (!isGroupShown("tss")) {
    hiddenClasses.push("TSS_LABEL", "TSSLPT", "TSEZNE", "PRCARE");
  }
  if (!isGroupShown("hazards")) {
    hiddenClasses.push("WRECKS", "UWTROC", "OBSTRN");
  }
  if (!isGroupShown("atons")) {
    hiddenClasses.push("LIGHT", ...ATON_CLASSES);
  }
  map.setFilter("chart-labels", [
    "all",
    ["!", ["in", ["get", "S57_CLASS"], ["literal", hiddenClasses]]],
    [
      "any",
      ["has", "NAME"],
      ["has", "name"],
      ["has", "OBJNAM"],
      ["has", "LABEL"],
    ],
  ]);
}

export function syncSoundingsVisibility() {
  if (!map || !map.getLayer("soundings-labels")) return;
  map.setLayoutProperty(
    "soundings-labels",
    "visibility",
    isGroupShown("soundings") ? "visible" : "none",
  );
}

export function syncChartLayersVisibility() {
  if (!map) return;
  Object.entries(CHART_LAYER_GROUPS).forEach(([key, layerIds]) => {
    const visible = isGroupShown(key);
    layerIds.forEach((layerId) => {
      if (map.getLayer(layerId)) {
        map.setLayoutProperty(
          layerId,
          "visibility",
          visible ? "visible" : "none",
        );
      }
    });
  });

  syncChartLabelsFilter();
  refreshFreePlotWorldDetail();
}

let isSuppressingBaseLines = false;

export function hideBaseMapAdminAndMaritimeBorders() {
  if (!map || isSuppressingBaseLines || typeof map.getStyle !== "function")
    return;
  const style = map.getStyle();
  if (!style || !Array.isArray(style.layers)) return;

  const localProtectedSources = new Set([
    "chart-source",
    "route-corridors-source",
    "route-legs-source",
    "route-waypoints-source",
    "route-selection-source",
    "route-hazards-source",
    "insert-preview-source",
    "nogo-source",
    "nav-markers-source",
    "pi-lines-source",
    "pi-preview-source",
    "measure-source",
    "plotting-line-source",
    "scenario-bounds-source",
    "scenario-vessel-source",
    "country-border-source",
    "country-outline-source",
    "depth-contours-source",
    "world-bathymetry-source",
    "world-land-source",
    "world-depth-contours-source",
    "openseamap-source",
    "graticule-source",
    "tss-arrows-source",
    "create-route-preview", // scenario creator route preview (js/ui/scenarioCreatorUI.js)
  ]);
  // Base-map lines that MIST draws on purpose (the real coastline replaces traced land outlines).
  const keepBaseLayers = new Set(["openfreemap-coastline"]);
  const hiddenBasePattern =
    /boundary|admin|border|maritime|country|state|province|rail|road|bridge|aeroway|waterway/i;

  isSuppressingBaseLines = true;
  try {
    style.layers.forEach((layer) => {
      if (!layer || !layer.id) return;
      if (localProtectedSources.has(layer.source)) return;
      if (keepBaseLayers.has(layer.id)) return;
      const layerId = String(layer.id || "");
      const sourceLayer = String(layer["source-layer"] || "");
      if (
        layer.type === "line" ||
        hiddenBasePattern.test(layerId) ||
        hiddenBasePattern.test(sourceLayer)
      ) {
        if (map.getLayoutProperty(layer.id, "visibility") !== "none") {
          map.setLayoutProperty(layer.id, "visibility", "none");
        }
      }
    });
  } finally {
    isSuppressingBaseLines = false;
  }
}

export function applyDisplayCategory(cat) {
  State.displayCategory = cat;
  if (!map) return;

  const showAll = cat === "all";
  const showStd = cat === "standard" || showAll;

  if (map.getLayer("openfreemap-water-labels"))
    map.setLayoutProperty(
      "openfreemap-water-labels",
      "visibility",
      showStd ? "visible" : "none",
    );
  if (map.getLayer("openfreemap-place-labels"))
    map.setLayoutProperty(
      "openfreemap-place-labels",
      "visibility",
      showStd ? "visible" : "none",
    );
  if (map.getLayer("chart-labels"))
    map.setLayoutProperty(
      "chart-labels",
      "visibility",
      showStd || State.layerVisibility?.land !== false ? "visible" : "none",
    );
  syncChartLayersVisibility();
}

export function updatePlottingLine(p1, p2) {
  if (!map || !map.getSource("plotting-line-source")) return;
  map.getSource("plotting-line-source").setData({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "LineString", coordinates: [p1, p2] },
      },
    ],
  });
}

export function clearPlottingLine() {
  if (!map || !map.getSource("plotting-line-source")) return;
  map
    .getSource("plotting-line-source")
    .setData({ type: "FeatureCollection", features: [] });
}

export function updateMeasureLine(p1, p2, brg = 0, dist = 0) {
  if (!map || !map.getSource("measure-source")) return;

  const lineFeature = {
    type: "Feature",
    geometry: { type: "LineString", coordinates: [p1, p2] },
  };

  const midPoint = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
  const labelFeature = {
    type: "Feature",
    properties: {
      label: dist > 0.01 ? `${brg.toFixed(1)}°T · ${dist.toFixed(2)} NM` : "",
    },
    geometry: { type: "Point", coordinates: midPoint },
  };

  map.getSource("measure-source").setData({
    type: "FeatureCollection",
    features: [lineFeature, labelFeature],
  });
}

export function renderNoGoAreas() {
  if (!map || !map.getSource("nogo-source")) return;
  const features = (State.noGoAreas || [])
    .map((ng) => ng?.feature || ng?.polygon)
    .filter((f) => f && f.geometry);
  map.getSource("nogo-source").setData({
    type: "FeatureCollection",
    features,
  });
}

export function renderInProgressNoGo(vertices, cursorCoord = null) {
  if (!map || !map.getSource("nogo-source")) return;
  const features = (State.noGoAreas || [])
    .map((ng) => ng?.feature || ng?.polygon)
    .filter((f) => f && f.geometry);
  const previewVerts =
    Array.isArray(cursorCoord) &&
    cursorCoord.length >= 2 &&
    vertices.length >= 1
      ? [...vertices, cursorCoord]
      : [...vertices];

  if (previewVerts.length >= 2) {
    features.push({
      type: "Feature",
      properties: { name: "DRAWING NO-GO AREA" },
      geometry: {
        type: previewVerts.length >= 3 ? "Polygon" : "LineString",
        coordinates:
          previewVerts.length >= 3
            ? [[...previewVerts, previewVerts[0]]]
            : previewVerts,
      },
    });
  }

  map.getSource("nogo-source").setData({
    type: "FeatureCollection",
    features,
  });
}

export function updateInsertPreview(coord, label = "INSERT WP") {
  if (!map || !map.getSource("insert-preview-source")) return;
  map.getSource("insert-preview-source").setData({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { label },
        geometry: { type: "Point", coordinates: coord },
      },
    ],
  });
}

export function clearInsertPreview() {
  if (!map || !map.getSource("insert-preview-source")) return;
  map.getSource("insert-preview-source").setData({
    type: "FeatureCollection",
    features: [],
  });
}

export function updateRouteSelectionLayer() {
  if (!map || !map.getSource("route-selection-source")) return;
  const features = [];

  if (
    State.selectedWaypointIndex !== null &&
    State.selectedWaypointIndex >= 0 &&
    State.selectedWaypointIndex < State.waypoints.length
  ) {
    const wp = State.waypoints[State.selectedWaypointIndex];
    features.push({
      type: "Feature",
      properties: { kind: "selected-wp", index: State.selectedWaypointIndex },
      geometry: { type: "Point", coordinates: [wp.lon, wp.lat] },
    });
  }

  if (
    State.selectedLegIndex !== null &&
    State.selectedLegIndex >= 0 &&
    State.selectedLegIndex < State.waypoints.length - 1
  ) {
    const wp1 = State.waypoints[State.selectedLegIndex];
    const wp2 = State.waypoints[State.selectedLegIndex + 1];
    features.push({
      type: "Feature",
      properties: { kind: "selected-leg", legIndex: State.selectedLegIndex },
      geometry: {
        type: "LineString",
        coordinates: [
          [wp1.lon, wp1.lat],
          [wp2.lon, wp2.lat],
        ],
      },
    });
  }

  map.getSource("route-selection-source").setData({
    type: "FeatureCollection",
    features,
  });
}

export function updateRouteHazardOverlay(alerts = []) {
  if (!map || !map.getSource("route-hazards-source")) return;
  const features = [];
  const addedLegIndices = new Set();

  (alerts || []).forEach((alert) => {
    if (
      !alert ||
      (alert.severity !== "CRITICAL" && alert.severity !== "WARNING")
    ) {
      return;
    }
    if (
      typeof alert.legIndex === "number" &&
      alert.legIndex >= 0 &&
      alert.legIndex < State.waypoints.length - 1 &&
      !addedLegIndices.has(alert.legIndex)
    ) {
      addedLegIndices.add(alert.legIndex);
      const wp1 = State.waypoints[alert.legIndex];
      const wp2 = State.waypoints[alert.legIndex + 1];
      features.push({
        type: "Feature",
        properties: {
          kind: "hazard-leg",
          severity: alert.severity,
          legIndex: alert.legIndex,
        },
        geometry: {
          type: "LineString",
          coordinates: [
            [wp1.lon, wp1.lat],
            [wp2.lon, wp2.lat],
          ],
        },
      });
    }
    if (
      Array.isArray(alert.coord) &&
      alert.coord.length >= 2 &&
      isFinite(Number(alert.coord[0])) &&
      isFinite(Number(alert.coord[1]))
    ) {
      features.push({
        type: "Feature",
        properties: {
          kind: "hazard-point",
          severity: alert.severity,
          title: alert.title || "",
        },
        geometry: {
          type: "Point",
          coordinates: [Number(alert.coord[0]), Number(alert.coord[1])],
        },
      });
    }
  });

  map.getSource("route-hazards-source").setData({
    type: "FeatureCollection",
    features,
  });
}

export function renderNavMarkers() {
  if (!map || !map.getSource("nav-markers-source")) return;
  map.getSource("nav-markers-source").setData({
    type: "FeatureCollection",
    features: State.navMarkers,
  });
}

export function renderParallelIndexLines() {
  if (!map || !map.getSource("pi-lines-source")) return;
  const features = [];

  (State.parallelIndexLines || []).forEach((pi) => {
    if (
      !pi ||
      !Array.isArray(pi.lineCoordinates) ||
      pi.lineCoordinates.length < 2
    )
      return;

    const sharedMeta = {
      id: pi.id,
      legIndex: pi.legIndex,
      legLabel: pi.legLabel,
      landmarkName: pi.landmarkName,
      landmarkCoord: JSON.stringify(pi.landmarkCoord),
      crossRangeNM: pi.crossRangeNM,
      side: pi.side,
      course: pi.course,
      label: pi.label,
    };

    if (Array.isArray(pi.abeamFootCoord) && Array.isArray(pi.landmarkCoord)) {
      features.push({
        type: "Feature",
        properties: { ...sharedMeta, featureKind: "pi-tick" },
        geometry: {
          type: "LineString",
          coordinates: [pi.abeamFootCoord, pi.landmarkCoord],
        },
      });
    }

    features.push({
      type: "Feature",
      properties: { ...sharedMeta, featureKind: "pi-line" },
      geometry: {
        type: "LineString",
        coordinates: pi.lineCoordinates,
      },
    });

    if (Array.isArray(pi.landmarkCoord)) {
      features.push({
        type: "Feature",
        properties: { ...sharedMeta, featureKind: "pi-anchor" },
        geometry: {
          type: "Point",
          coordinates: pi.landmarkCoord,
        },
      });
    }

    const labelPt = Array.isArray(pi.labelCoord)
      ? pi.labelCoord
      : pi.landmarkCoord;
    if (Array.isArray(labelPt)) {
      features.push({
        type: "Feature",
        properties: { ...sharedMeta, featureKind: "pi-label" },
        geometry: {
          type: "Point",
          coordinates: labelPt,
        },
      });
    }
  });

  map.getSource("pi-lines-source").setData({
    type: "FeatureCollection",
    features,
  });
}

export function updatePiPreview(legInfo, previewGeom = null) {
  if (!map || !map.getSource("pi-preview-source")) return;
  const features = [];

  if (legInfo && Array.isArray(legInfo.p1) && Array.isArray(legInfo.p2)) {
    features.push({
      type: "Feature",
      properties: { featureKind: "selected-leg" },
      geometry: {
        type: "LineString",
        coordinates: [legInfo.p1, legInfo.p2],
      },
    });
  }

  if (
    previewGeom &&
    Array.isArray(previewGeom.lineCoordinates) &&
    previewGeom.lineCoordinates.length >= 2
  ) {
    features.push({
      type: "Feature",
      properties: { featureKind: "preview-line" },
      geometry: {
        type: "LineString",
        coordinates: previewGeom.lineCoordinates,
      },
    });
    if (
      Array.isArray(previewGeom.abeamFootCoord) &&
      Array.isArray(previewGeom.landmarkCoord)
    ) {
      features.push({
        type: "Feature",
        properties: { featureKind: "preview-tick" },
        geometry: {
          type: "LineString",
          coordinates: [previewGeom.abeamFootCoord, previewGeom.landmarkCoord],
        },
      });
    }
    const labelPt = Array.isArray(previewGeom.labelCoord)
      ? previewGeom.labelCoord
      : previewGeom.landmarkCoord;
    if (Array.isArray(labelPt)) {
      features.push({
        type: "Feature",
        properties: {
          featureKind: "preview-label",
          label: `PI: ${previewGeom.crossRangeNM.toFixed(2)} NM`,
        },
        geometry: {
          type: "Point",
          coordinates: labelPt,
        },
      });
    }
  }

  map.getSource("pi-preview-source").setData({
    type: "FeatureCollection",
    features,
  });
}

export function clearPiPreview() {
  if (!map || !map.getSource("pi-preview-source")) return;
  map.getSource("pi-preview-source").setData({
    type: "FeatureCollection",
    features: [],
  });
}

export function getMapFitPadding() {
  const drawer =
    typeof document !== "undefined"
      ? document.getElementById("right-drawer")
      : null;
  const isRightDrawerOpen = !!(
    drawer && !drawer.classList.contains("collapsed")
  );
  const maxSafeRight =
    typeof window !== "undefined" && window.innerWidth
      ? Math.max(100, Math.floor(window.innerWidth - 180))
      : 440;
  return {
    top: 96,
    bottom: 80,
    left: 40,
    right: isRightDrawerOpen ? Math.min(440, maxSafeRight) : 80,
  };
}

export function buildScenarioFitBounds(scenario) {
  const bounds = new maplibregl.LngLatBounds();
  if (!scenario) return bounds;

  const extendIfValid = (pt) => {
    if (!pt) return;
    const lon = Number(pt.lon ?? pt.lng ?? pt.longitude);
    const lat = Number(pt.lat ?? pt.latitude);
    if (isFinite(lon) && isFinite(lat)) {
      bounds.extend([lon, lat]);
    }
  };

  if (scenario.passageBounds) {
    extendIfValid(scenario.passageBounds.startPoint);
    extendIfValid(scenario.passageBounds.destinationPoint);
  }
  if (Array.isArray(scenario.requiredWaypoints)) {
    scenario.requiredWaypoints.forEach(extendIfValid);
  }
  if (Array.isArray(scenario.referenceLandmarks)) {
    scenario.referenceLandmarks.forEach(extendIfValid);
  }

  return bounds;
}

export function fitRouteInView() {
  if (!map) return;
  const padding = getMapFitPadding();
  const maxZoom = State.activeMapConstraints?.isScenarioLocked
    ? State.activeMapConstraints.maxZoom
    : 16;

  // Center Chart (F) returns a scenario to its own starting view (mapView), if it has one
  const view = State.currentScenario?.isLoaded ? State.currentScenario.mapView : null;
  if (view && Array.isArray(view.center)) {
    const minZoom = State.activeMapConstraints?.isScenarioLocked ? State.activeMapConstraints.minZoom : 0;
    map.flyTo({ center: view.center, zoom: Math.max(minZoom, Math.min(maxZoom, view.zoom || 10.6)), duration: 800 });
    return;
  }

  if (State.currentScenario?.isLoaded) {
    const scenarioBounds = buildScenarioFitBounds(State.currentScenario);
    if (!scenarioBounds.isEmpty()) {
      const sw = scenarioBounds.getSouthWest();
      const ne = scenarioBounds.getNorthEast();
      if (sw.lng === ne.lng && sw.lat === ne.lat) {
        map.flyTo({
          center: [sw.lng, sw.lat],
          zoom: Math.min(maxZoom, 11.5),
          padding,
          duration: 800,
        });
      } else {
        map.fitBounds(scenarioBounds, { padding, duration: 800, maxZoom });
      }
      return;
    }
  }

  const bounds = new maplibregl.LngLatBounds();
  if (State.waypoints.length > 0) {
    State.waypoints.forEach((wp) => bounds.extend([wp.lon, wp.lat]));
    const sw = bounds.getSouthWest();
    const ne = bounds.getNorthEast();
    if (sw.lng === ne.lng && sw.lat === ne.lat) {
      map.flyTo({
        center: [sw.lng, sw.lat],
        zoom: Math.min(maxZoom, 11.5),
        padding,
        duration: 800,
      });
    } else {
      map.fitBounds(bounds, { padding, duration: 800, maxZoom });
    }
  } else if (State.chartData?.features?.length > 0) {
    try {
      const bbox = turf.bbox(State.chartData);
      if (
        isFinite(bbox[0]) &&
        isFinite(bbox[1]) &&
        isFinite(bbox[2]) &&
        isFinite(bbox[3])
      ) {
        map.fitBounds(
          [
            [bbox[0], bbox[1]],
            [bbox[2], bbox[3]],
          ],
          { padding, duration: 800, maxZoom },
        );
      }
    } catch (e) {
      // ignore empty geometry bbox
    }
  }
}
