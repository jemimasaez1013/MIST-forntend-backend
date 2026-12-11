/**
 * js/chartSymbols.js
 * Paper-chart (INT 1 / S-52 style) symbology helpers:
 *   - computeTssArrowFeatures(): points along each TSS lane centreline with the local
 *     traffic-flow bearing, used to draw hollow direction arrows like a paper chart;
 *   - registerChartIcons(): draws the hollow TSS arrow and the magenta light flare on a
 *     canvas and registers/updates them as MapLibre images (no external sprite needed).
 * computeTssArrowFeatures is pure (turf only) so it can be tested headless.
 */

import { turf } from "./state.js";

// turf 7.1 (the browser and Electron bundle) otherwise reports a polygon's own self-touching
// vertices as crossings, e.g. a false "landmass collision" for legs in open water near Gibraltar.
// (Newer turf, as used by the Node tests, ignores them by default.)
const NO_SELF = { ignoreSelfIntersections: true };

const ARROW_SPACING_KM = 3.2;

function flowDirectionOf(props = {}) {
  const raw = props.FLOW_DIR ?? props.ORIENT ?? props.orient;
  if (raw !== undefined && raw !== null && isFinite(Number(raw))) return Number(raw);
  const m = /(\d{1,3})\s*°/.exec(String(props.OBJNAM || props.NAME || props.name || ""));
  return m ? Number(m[1]) : null;
}

function angleDiff(a, b) {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d;
}

/** Midpoint of the lane cross-section at `t` (0..1) along its major axis, or null. */
function crossSectionMid(boundary, bbox, alongLon, t) {
  const [minX, minY, maxX, maxY] = bbox;
  const pad = 1;
  let cutter;
  if (alongLon) {
    const x = minX + (maxX - minX) * t;
    cutter = turf.lineString([[x, minY - pad], [x, maxY + pad]]);
  } else {
    const y = minY + (maxY - minY) * t;
    cutter = turf.lineString([[minX - pad, y], [maxX + pad, y]]);
  }
  const hits = turf.lineIntersect(boundary, cutter, NO_SELF).features.map((f) => f.geometry.coordinates);
  if (hits.length < 2) return null;
  hits.sort((a, b) => (alongLon ? a[1] - b[1] : a[0] - b[0]));
  const a = hits[0];
  const b = hits[hits.length - 1];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/**
 * Returns a GeoJSON FeatureCollection of Point features (properties.rotation = icon rotation
 * in degrees for an east-pointing icon) placed along every TSSLPT lane in `chartData`.
 */
export function computeTssArrowFeatures(chartData) {
  const out = [];
  const lanes = (chartData?.features || []).filter(
    (f) =>
      f?.properties?.S57_CLASS === "TSSLPT" &&
      f.geometry &&
      (f.geometry.type === "Polygon" || f.geometry.type === "MultiPolygon")
  );
  for (const lane of lanes) {
    try {
      const flow = flowDirectionOf(lane.properties);
      const bbox = turf.bbox(lane);
      const midLat = (bbox[1] + bbox[3]) / 2;
      const widthKm = turf.distance([bbox[0], midLat], [bbox[2], midLat]);
      const heightKm = turf.distance([bbox[0], bbox[1]], [bbox[0], bbox[3]]);
      const alongLon = widthKm >= heightKm;
      const lengthKm = alongLon ? widthKm : heightKm;
      const count = Math.max(2, Math.round(lengthKm / ARROW_SPACING_KM));
      const boundary = turf.polygonToLine(lane);
      const eps = 0.5 / (count * 6);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        const mid = crossSectionMid(boundary, bbox, alongLon, t);
        const before = crossSectionMid(boundary, bbox, alongLon, Math.max(0.001, t - eps));
        const after = crossSectionMid(boundary, bbox, alongLon, Math.min(0.999, t + eps));
        if (!mid || !before || !after) continue;
        let bearing = turf.bearing(before, after);
        if (bearing < 0) bearing += 360;
        if (flow !== null && angleDiff(bearing, flow) > 90) bearing = (bearing + 180) % 360;
        out.push({
          type: "Feature",
          properties: {
            rotation: Math.round((bearing - 90) * 10) / 10, // icon points east (090°)
            bearing: Math.round(bearing * 10) / 10,
            lane: lane.properties?.OBJNAM || "",
          },
          geometry: { type: "Point", coordinates: mid },
        });
      }
    } catch {
      // Skip malformed lane geometry
    }
  }
  return { type: "FeatureCollection", features: out };
}

/**
 * Depth contours for display: the outlines of shallow/coastal DEPARE polygons (DRVAL1 < maxDepth)
 * plus any DEPCNT lines, with every segment that runs along the chart's coverage boundary removed.
 * Without this, each depth area that reaches the edge of the chart data draws an artificial
 * straight "cut-off" line there.
 */
export function computeDepthContourLines(chartData, { maxDepth = 50 } = {}) {
  const features = chartData?.features || [];
  if (!features.length) return { type: "FeatureCollection", features: [] };
  let bbox;
  try {
    bbox = turf.bbox(chartData);
  } catch {
    return { type: "FeatureCollection", features: [] };
  }
  const [minX, minY, maxX, maxY] = bbox;
  const tol = 1e-6;
  const onEdge = (a, b) =>
    (Math.abs(a[0] - minX) < tol && Math.abs(b[0] - minX) < tol) ||
    (Math.abs(a[0] - maxX) < tol && Math.abs(b[0] - maxX) < tol) ||
    (Math.abs(a[1] - minY) < tol && Math.abs(b[1] - minY) < tol) ||
    (Math.abs(a[1] - maxY) < tol && Math.abs(b[1] - maxY) < tol);

  const out = [];
  // A chart with its own contour lines (an ENC import) uses those; otherwise they are traced
  // from the depth-area edges, which would only draw the same lines twice.
  const hasDepcnt = features.some((f) => f?.properties?.S57_CLASS === "DEPCNT");
  for (const f of features) {
    const cls = f?.properties?.S57_CLASS;
    const g = f?.geometry;
    if (!g) continue;
    if (cls === "DEPCNT" && (g.type === "LineString" || g.type === "MultiLineString")) {
      out.push({ type: "Feature", properties: { ...f.properties }, geometry: g });
      continue;
    }
    if (cls !== "DEPARE" || hasDepcnt) continue;
    const d1 = Number(f.properties?.DRVAL1);
    if (isFinite(d1) && d1 >= maxDepth) continue;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    const lines = [];
    for (const poly of polys) {
      for (const ring of poly) {
        let run = [];
        for (let i = 1; i < ring.length; i++) {
          const a = ring[i - 1];
          const b = ring[i];
          if (onEdge(a, b)) {
            if (run.length > 1) lines.push(run);
            run = [];
          } else {
            if (run.length === 0) run.push(a);
            run.push(b);
          }
        }
        if (run.length > 1) lines.push(run);
      }
    }
    if (lines.length) {
      // A depth area's seaward edge is where the water reaches its deeper limit (DRVAL2), so that is
      // the contour's value (S-57 VALDCO) printed along the line; DRVAL1 still drives the colouring.
      const d2 = Number(f.properties?.DRVAL2);
      out.push({
        type: "Feature",
        properties: {
          S57_CLASS: "DEPCNT",
          DRVAL1: f.properties?.DRVAL1,
          DRVAL2: f.properties?.DRVAL2,
          VALDCO: isFinite(d2) ? d2 : f.properties?.DRVAL1,
        },
        geometry: { type: "MultiLineString", coordinates: lines },
      });
    }
  }
  markMainContours(out);
  return { type: "FeatureCollection", features: out };
}

// Round contour depths kept when zoomed out (m). A chart's own values are matched to the nearest
// one (an NOAA ENC in fathoms has 5.4, 18.2, 54.8 ... m), so every chart keeps a similar set.
const MAIN_CONTOUR_DEPTHS = [2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];

/** Sets MIST_MAIN on the contours kept at overview scale: the 0 m line and the round depths. */
function markMainContours(contours) {
  const values = [...new Set(contours.map((c) => Number(c.properties.VALDCO)).filter(Number.isFinite))];
  const main = new Set([0]);
  for (const target of MAIN_CONTOUR_DEPTHS) {
    let best = null;
    for (const v of values) {
      const ratio = v / target;
      if (ratio < 0.7 || ratio > 1.45) continue;
      if (best === null || Math.abs(Math.log(ratio)) < Math.abs(Math.log(best / target))) best = v;
    }
    if (best !== null) main.add(best);
  }
  for (const c of contours) c.properties.MIST_MAIN = main.has(Number(c.properties.VALDCO));
}

/**
 * World overview depths (Natural Earth bathymetry, bundled for offline use) with the loaded
 * chart's area cut out, so the coarse overview never sits under or contradicts the exercise
 * chart's own depths. Each feature is "deeper than `depth` metres". Not for navigation.
 */
export function maskWorldBathymetry(bathymetry, chartData) {
  const features = bathymetry?.features || [];
  if (!chartData?.features?.length) return { type: "FeatureCollection", features };
  let cover;
  try {
    cover = turf.bboxPolygon(turf.bbox(chartData));
  } catch {
    return { type: "FeatureCollection", features };
  }
  const [cx1, cy1, cx2, cy2] = cover.bbox || turf.bbox(cover);
  const out = [];
  for (const f of features) {
    let fb;
    try {
      fb = f.bbox || turf.bbox(f);
    } catch {
      continue;
    }
    const overlaps = !(fb[2] < cx1 || fb[0] > cx2 || fb[3] < cy1 || fb[1] > cy2);
    if (!overlaps) {
      out.push(f);
      continue;
    }
    try {
      const cut = turf.difference(turf.featureCollection([f, cover]));
      if (cut) out.push({ type: "Feature", properties: { ...f.properties }, geometry: cut.geometry });
    } catch {
      // A polygon the clipper can't handle is dropped near the chart rather than drawn under it
    }
  }
  return { type: "FeatureCollection", features: out };
}

/**
 * Depth contour lines for the world overview (Free plotting): the edges of the Natural Earth
 * depth bands, one MultiLineString per band ("VALDCO" = its depth). The source polygons are cut
 * into tiles, so their edges include straight seams along a few meridians/parallels that are not
 * contours: an axis-aligned segment on a value that many such segments share (>= 20) is a seam and
 * is left out, and so is an edge two pieces of the same band share (it borders the band on neither
 * side). Segments inside the loaded chart's area are left out too (the chart has its own).
 */
export function worldDepthContourLines(bathymetry, chartData) {
  const features = (bathymetry?.features || []).filter((f) => f?.geometry);
  const ringsOf = (g) => (g.type === "Polygon" ? g.coordinates : g.type === "MultiPolygon" ? g.coordinates.flat() : []);
  const counts = new Map();
  const shared = new Map(); // "depth|segment" (either direction) -> how many rings use it
  const segKey = (d, a, b) =>
    a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? `${d}|${a[0]},${a[1]},${b[0]},${b[1]}` : `${d}|${b[0]},${b[1]},${a[0]},${a[1]}`;
  for (const f of features) {
    const d = f.properties?.depth;
    for (const r of ringsOf(f.geometry)) {
      for (let i = 1; i < r.length; i++) {
        const a = r[i - 1], b = r[i];
        const k = segKey(d, a, b);
        shared.set(k, (shared.get(k) || 0) + 1);
        if (a[0] === b[0]) counts.set(`x${a[0]}`, (counts.get(`x${a[0]}`) || 0) + 1);
        if (a[1] === b[1]) counts.set(`y${a[1]}`, (counts.get(`y${a[1]}`) || 0) + 1);
      }
    }
  }
  const isSeam = (d, a, b) =>
    (shared.get(segKey(d, a, b)) || 0) > 1 ||
    (a[0] === b[0] && (counts.get(`x${a[0]}`) || 0) >= 20) || (a[1] === b[1] && (counts.get(`y${a[1]}`) || 0) >= 20);
  let box = null;
  if (chartData?.features?.length) {
    try {
      box = turf.bbox(chartData);
    } catch {
      box = null;
    }
  }
  const inBox = (p) => box && p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3];
  const out = [];
  for (const f of features) {
    const d = f.properties?.depth;
    const lines = [];
    for (const r of ringsOf(f.geometry)) {
      let cur = [];
      for (let i = 1; i < r.length; i++) {
        const a = r[i - 1], b = r[i];
        if (isSeam(d, a, b) || (inBox(a) && inBox(b))) {
          if (cur.length > 1) lines.push(cur);
          cur = [];
          continue;
        }
        if (!cur.length) cur.push(a);
        cur.push(b);
      }
      if (cur.length > 1) lines.push(cur);
    }
    if (lines.length) {
      out.push({
        type: "Feature",
        properties: { VALDCO: Number(f.properties?.depth) || 0 },
        geometry: { type: "MultiLineString", coordinates: lines },
      });
    }
  }
  return { type: "FeatureCollection", features: out };
}

// ---------------------------------------------------------------------------
// Canvas-drawn icons
// ---------------------------------------------------------------------------

const ICON_PIXEL_RATIO = 2;

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  return null;
}

/** Hollow traffic-direction arrow pointing east, like the outlined arrows on paper charts. */
function drawTssArrow(color, fill) {
  const w = 132, h = 44;
  const c = makeCanvas(w, h);
  if (!c) return null;
  const g = c.getContext("2d");
  const s = 5; // stroke inset
  const shaftH = 14, headLen = 40;
  const cy = h / 2;
  g.beginPath();
  g.moveTo(s, cy - shaftH / 2);
  g.lineTo(w - headLen, cy - shaftH / 2);
  g.lineTo(w - headLen, s);
  g.lineTo(w - s, cy);
  g.lineTo(w - headLen, h - s);
  g.lineTo(w - headLen, cy + shaftH / 2);
  g.lineTo(s, cy + shaftH / 2);
  g.closePath();
  g.fillStyle = fill;
  g.fill();
  g.lineJoin = "miter";
  g.lineWidth = 3.2;
  g.strokeStyle = color;
  g.stroke();
  return g.getImageData(0, 0, w, h);
}

/** Magenta light flare (teardrop); its tip is the light position (top-left of the image). */
function drawLightFlare(color) {
  const w = 56, h = 56;
  const c = makeCanvas(w, h);
  if (!c) return null;
  const g = c.getContext("2d");
  g.translate(4, 4);
  g.rotate(Math.PI / 4); // point the flare toward 135°T (down-right), as on charts
  g.beginPath();
  g.moveTo(0, 0);
  g.bezierCurveTo(10, -9, 46, -10, 50, 0);
  g.bezierCurveTo(46, 10, 10, 9, 0, 0);
  g.closePath();
  g.fillStyle = color;
  g.fill();
  g.lineWidth = 1.5;
  g.strokeStyle = "rgba(255,255,255,0.9)";
  g.stroke();
  return g.getImageData(0, 0, w, h);
}

export const CHART_ICON_IDS = {
  tssArrow: "chart-tss-arrow",
  lightFlare: "chart-light-flare",
};

/** Adds or refreshes the chart icons for the given palette colours. */
export function registerChartIcons(map, pal) {
  if (!map) return;
  const arrowFill = pal.arrowFill || "rgba(255,255,255,0.75)";
  const images = [
    [CHART_ICON_IDS.tssArrow, drawTssArrow(pal.tss, arrowFill)],
    [CHART_ICON_IDS.lightFlare, drawLightFlare(pal.lightFlare || pal.tss)],
  ];
  for (const [id, data] of images) {
    if (!data) continue;
    if (map.hasImage(id)) map.updateImage(id, data);
    else map.addImage(id, data, { pixelRatio: ICON_PIXEL_RATIO });
  }
}
