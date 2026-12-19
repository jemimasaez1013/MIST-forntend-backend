/**
 * js/validationEngine.js
 * Automated 9-point Turf.js hydrographic spatial validation engine and
 * Safety Drawer alerts panel renderer.
 * Scoring, rubric grading, and assessment modal rendering live in evaluationEngine.js & assessmentManager.js.
 */

import {
  State,
  turf,
  escapeHtml,
  calculateBearing,
  calculateDistanceNM,
  getAuthoritativeSafetyConfig
} from './state.js';

import {
  getMap,
  updateRouteHazardOverlay
} from './chartEngine.js';

import {
  createLegCorridor,
  selectWaypoint,
  selectLeg
} from './scheduleManager.js';

import { evaluateDeclarativeNavRules } from './evaluationEngine.js';

// turf 7.1 (the browser and Electron bundle) otherwise reports a polygon's own self-touching
// vertices as crossings, e.g. a false "landmass collision" for legs in open water near Gibraltar.
// (Newer turf, as used by the Node tests, ignores them by default.)
const NO_SELF = { ignoreSelfIntersections: true };

// ---------------------------------------------------------------------------
// Speed-ups for large charts (an official ENC has hundreds of depth and land areas). Neither
// changes any result: bounding boxes only skip features that cannot touch a leg, and the shallow
// areas are the same whether worked out now or remembered from the last check on this chart.
// ---------------------------------------------------------------------------
const boxCache = new WeakMap();
function featureBox(f) {
  if (!f || typeof f !== "object") return [-Infinity, -Infinity, Infinity, Infinity];
  let b = boxCache.get(f);
  if (!b) {
    try {
      b = turf.bbox(f);
    } catch {
      b = [-Infinity, -Infinity, Infinity, Infinity];
    }
    boxCache.set(f, b);
  }
  return b;
}
const boxesOverlap = (a, b) => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
const expandBox = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

const shallowCache = new WeakMap(); // chart feature array → Map(safety depth → shallow areas)
function getEffectiveShallowPolygons(chartFeatures, depthPolygons, safetyDepth, { noOverlaps = false } = {}) {
  let bySafety = shallowCache.get(chartFeatures);
  const key = `${safetyDepth}|${chartFeatures.length}|${noOverlaps}`;
  if (bySafety?.has(key)) return bySafety.get(key);
  const safeDepthPolygons = noOverlaps ? [] : depthPolygons.filter(d => Number(d.properties.DRVAL1) >= safetyDepth);
  const out = [];
  depthPolygons.forEach(depth => {
    const minDepth = Number(depth.properties.DRVAL1);
    if (isNaN(minDepth) || minDepth >= safetyDepth) return;
    let effectiveGeom = depth;
    for (const safePoly of safeDepthPolygons) {
      if (!effectiveGeom) break;
      if (!boxesOverlap(featureBox(effectiveGeom), featureBox(safePoly))) continue;
      try {
        if (turf.booleanIntersects(effectiveGeom, safePoly, NO_SELF)) {
          effectiveGeom = safeTurfDifference(effectiveGeom, safePoly);
        }
      } catch {
        // Retain effectiveGeom if imported polygon geometry fails boolean operation
      }
    }
    if (effectiveGeom && effectiveGeom.geometry) {
      out.push({
        minDepth,
        label: depth.properties.LABEL || depth.properties.OBJNAM || `Depth area ${minDepth} m`,
        feature: effectiveGeom
      });
    }
  });
  if (!bySafety) {
    bySafety = new Map();
    shallowCache.set(chartFeatures, bySafety);
  }
  bySafety.set(key, out);
  return out;
}

// Shallow areas with the berth harbour areas cut out: the same for every check on one chart,
// safety depth and pair of berths, so worked out once (it was redone on every route edit).
const berthClipCache = new WeakMap(); // shallow-area list → Map(berth zones → clipped list)
function rememberBerthClipped(shallow, berthZones, compute) {
  const key = JSON.stringify(berthZones.map((z) => z?.geometry?.coordinates));
  let byZones = berthClipCache.get(shallow);
  if (!byZones) {
    byZones = new Map();
    berthClipCache.set(shallow, byZones);
  }
  if (!byZones.has(key)) byZones.set(key, compute());
  return byZones.get(key);
}

/** A TSS lane's traffic direction (°T): FLOW_DIR on MIST charts, ORIENT on official S-57 ENCs. */
export function laneFlowDirection(props = {}) {
  for (const v of [props.FLOW_DIR, props.ORIENT]) {
    if (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

/** "Inbound TSS lane (090°T)" when an ENC lane has no name of its own. */
function laneName(props = {}, flow = null) {
  if (props.OBJNAM) return props.OBJNAM;
  const dir = flow === null ? "" : ` (${String(Math.round(flow)).padStart(3, "0")}°T)`;
  return props.INFORM ? `${props.INFORM} TSS lane${dir}` : `Traffic Separation Scheme lane${dir}`;
}

let safetyTabSwitchHandler = null;

export function setSafetyTabSwitchHandler(fn) {
  safetyTabSwitchHandler = typeof fn === 'function' ? fn : null;
}

function computeIntersectionCoord(legLine, polygonFeature, fallbackCoord) {
  try {
    const hits = turf.lineIntersect(legLine, polygonFeature, NO_SELF);
    if (hits && Array.isArray(hits.features) && hits.features.length > 0) {
      const c = hits.features[0]?.geometry?.coordinates;
      if (Array.isArray(c) && c.length >= 2 && isFinite(c[0]) && isFinite(c[1])) {
        return c;
      }
    }
  } catch {
    // fallback below
  }
  try {
    const coords = legLine?.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) {
      return [(coords[0][0] + coords[1][0]) / 2, (coords[0][1] + coords[1][1]) / 2];
    }
  } catch {
    // ignore
  }
  return fallbackCoord || null;
}

/** The harbour area (berthRadiusNM) around a berth point, or null when the point is not a berth. */
function harbourZoneAround(point) {
  const radius = Number(point?.berthRadiusNM);
  if (!point || !(radius > 0) || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) return null;
  return turf.circle([point.lon, point.lat], radius, { units: 'nauticalmiles', steps: 32 });
}

/** The berth area around a berth start (startPoint.berthRadiusNM), or null. */
export function berthZoneOf(scenario) {
  return harbourZoneAround(scenario?.passageBounds?.startPoint);
}

/** The harbour areas around the departure and arrival berths (berth to berth), possibly empty. */
export function berthZonesOf(scenario) {
  const bounds = scenario?.passageBounds || {};
  return [bounds.startPoint, bounds.destinationPoint].map(harbourZoneAround).filter(Boolean);
}

function safeTurfDifference(polyA, polyB) {
  try {
    return turf.difference(turf.featureCollection([polyA, polyB]));
  } catch {
    try {
      return turf.difference(polyA, polyB);
    } catch {
      return polyA;
    }
  }
}

/**
 * Pure 9-point spatial hydrographic validation computation.
 * Safe for both browser runtime and headless Node verification suites.
 */
export function computeSpatialValidation({
  waypoints = State.waypoints,
  scenario = State.currentScenario,
  rubric = State.rubric,
  chartData = State.chartData,
  noGoAreas = State.noGoAreas,
  safetyConfig = getAuthoritativeSafetyConfig(State)
} = {}) {
  const wpList = Array.isArray(waypoints) ? waypoints : [];
  const nogoList = Array.isArray(noGoAreas) ? noGoAreas : [];
  const safetyDepth = Number(safetyConfig?.safetyDepth) || 9.8;
  const maxAllowedXte = Number(safetyConfig?.maxAllowedXte ?? scenario?.safetyParameters?.maxAllowedXte) || 0.50;
  const routeAdvisories = [];

  const checks = [
    { number: 1, id: 'route_geometry', name: 'Route shape', findings: [] },
    { number: 2, id: 'start_dest_proximity', name: 'Start and destination', findings: [] },
    { number: 3, id: 'required_waypoints', name: 'Required waypoints (e.g. pilot station)', findings: [] },
    { number: 4, id: 'land_intersection', name: 'Clear of land', findings: [] },
    { number: 5, id: 'unsafe_depth', name: 'Safe depth on the track', findings: [] },
    { number: 6, id: 'isolated_dangers', name: 'Rocks, wrecks and obstructions', findings: [] },
    { number: 7, id: 'corridor_encroachment', name: 'Safety corridor (XTE)', findings: [] },
    { number: 8, id: 'restricted_tss', name: 'Traffic lanes (Rule 10) and no-go areas', findings: [] },
    { number: 9, id: 'sharp_alterations', name: 'Course changes', findings: [] }
  ];

  // CHECK 1: Route Geometry & Topology
  if (wpList.length < 2) {
    checks[0].findings.push({
      id: 'geom-too-few-wps',
      checkId: 'route_geometry',
      checkNumber: 1,
      checkName: checks[0].name,
      severity: 'CRITICAL',
      leg: 'Whole route',
      title: 'Route not finished (fewer than 2 waypoints)',
      featureName: 'Route',
      explanation: 'A passage plan needs at least a start and a destination waypoint.',
      desc: 'Plot at least two waypoints on the chart.',
      coord: wpList.length === 1 ? [wpList[0].lon, wpList[0].lat] : null
    });
  } else {
    for (let i = 0; i < wpList.length; i++) {
      const wp = wpList[i];
      if (!isFinite(wp.lat) || !isFinite(wp.lon) || wp.lat < -90 || wp.lat > 90 || wp.lon < -180 || wp.lon > 180) {
        checks[0].findings.push({
          id: `geom-invalid-coord-${i}`,
          checkId: 'route_geometry',
          checkNumber: 1,
          checkName: checks[0].name,
          severity: 'CRITICAL',
          leg: `WP ${(i + 1).toString().padStart(2, '0')} (${wp.name})`,
          title: 'Position not possible',
          featureName: wp.name,
          explanation: `The position ${wp.lat}, ${wp.lon} is not on the globe.`,
          desc: 'Latitude must be between 90° S and 90° N, longitude between 180° W and 180° E. Check the position you typed.',
          coord: null
        });
      }
      if (i < wpList.length - 1) {
        const nextWp = wpList[i + 1];
        const distToNext = calculateDistanceNM([wp.lon, wp.lat], [nextWp.lon, nextWp.lat]);
        if (distToNext < 0.05) {
          checks[0].findings.push({
            id: `geom-duplicate-wp-${i}`,
            checkId: 'route_geometry',
            checkNumber: 1,
            checkName: checks[0].name,
            severity: 'CRITICAL',
            leg: `WP ${(i + 1).toString().padStart(2, '0')} → WP ${(i + 2).toString().padStart(2, '0')}`,
            title: 'Two waypoints almost on top of each other',
            featureName: `${wp.name} / ${nextWp.name}`,
            explanation: `These waypoints are only ${(distToNext * 1852).toFixed(0)} m apart (less than 0.05 NM).`,
            desc: 'Delete one of them. A leg this short gives no usable course to steer.',
            coord: [wp.lon, wp.lat]
          });
        }
      }
    }

    try {
      const coords = wpList.map(w => [w.lon, w.lat]);
      if (coords.length >= 4) {
        const routeLine = turf.lineString(coords);
        const kinks = turf.kinks(routeLine);
        if (kinks && kinks.features && kinks.features.length > 0) {
          kinks.features.forEach((kink, kIdx) => {
            checks[0].findings.push({
              id: `geom-kink-${kIdx}`,
              checkId: 'route_geometry',
              checkNumber: 1,
              checkName: checks[0].name,
              severity: 'CRITICAL',
              leg: 'Whole route',
              title: 'Route crosses itself',
              featureName: 'Crossing legs',
              explanation: 'Your track crosses over an earlier part of the route.',
              desc: 'Move or delete waypoints so the route runs one way from start to destination.',
              coord: kink.geometry.coordinates
            });
          });
        }
      }
    } catch (e) {
      console.warn('Kinks check exception:', e);
    }
  }

  // CHECK 2: Start / Destination Proximity
  const bounds = scenario?.passageBounds;
  if (bounds && wpList.length >= 2) {
    if (bounds.startPoint) {
      const firstWp = wpList[0];
      const distStart = calculateDistanceNM([firstWp.lon, firstWp.lat], [bounds.startPoint.lon, bounds.startPoint.lat]);
      if (distStart > 0.6) {
        checks[1].findings.push({
          id: 'bounds-start-divergence',
          checkId: 'start_dest_proximity',
          checkNumber: 2,
          checkName: checks[1].name,
          severity: 'WARNING',
          leg: `WP 01 (${firstWp.name})`,
          title: 'Route does not start at the start position',
          featureName: bounds.startPoint.name,
          explanation: `Your first waypoint is ${distStart.toFixed(2)} NM from the start position (${bounds.startPoint.name}).`,
          desc: `Start the route at ${bounds.startPoint.name}, as given in the briefing.`,
          coord: [bounds.startPoint.lon, bounds.startPoint.lat]
        });
      }
    }
    if (bounds.destinationPoint) {
      const lastWp = wpList[wpList.length - 1];
      const distDest = calculateDistanceNM([lastWp.lon, lastWp.lat], [bounds.destinationPoint.lon, bounds.destinationPoint.lat]);
      if (distDest > 0.6) {
        checks[1].findings.push({
          id: 'bounds-dest-divergence',
          checkId: 'start_dest_proximity',
          checkNumber: 2,
          checkName: checks[1].name,
          severity: 'WARNING',
          leg: `WP ${wpList.length.toString().padStart(2, '0')} (${lastWp.name})`,
          title: 'Route does not end at the destination',
          featureName: bounds.destinationPoint.name,
          explanation: `Your last waypoint is ${distDest.toFixed(2)} NM from the destination (${bounds.destinationPoint.name}).`,
          desc: `End the route at ${bounds.destinationPoint.name}, as given in the briefing.`,
          coord: [bounds.destinationPoint.lon, bounds.destinationPoint.lat]
        });
      }
    }
  }

  // CHECK 3: Required Waypoints / Mandatory Passage Gates
  const reqWps = scenario?.requiredWaypoints || [];
  if (reqWps.length > 0 && wpList.length >= 2) {
    const coords = wpList.map(w => [w.lon, w.lat]);
    const routeLine = turf.lineString(coords);

    reqWps.forEach((reqGate, rIdx) => {
      const gatePt = turf.point([reqGate.lon, reqGate.lat]);
      const allowedRadius = reqGate.radiusNM || 0.5;

      let wpCleared = false;
      for (const wp of wpList) {
        const d = calculateDistanceNM([wp.lon, wp.lat], [reqGate.lon, reqGate.lat]);
        if (d <= allowedRadius) {
          wpCleared = true;
          break;
        }
      }

      let lineDist = 999;
      try {
        lineDist = turf.pointToLineDistance(gatePt, routeLine, { units: 'nauticalmiles' });
      } catch {
        lineDist = 999;
      }

      if (!wpCleared && lineDist > allowedRadius) {
        checks[2].findings.push({
          id: `req-wp-missed-${rIdx}`,
          checkId: 'required_waypoints',
          checkNumber: 3,
          checkName: checks[2].name,
          severity: 'CRITICAL',
          leg: 'Whole route',
          title: `Required waypoint missed: ${reqGate.name}`,
          featureName: reqGate.name,
          explanation: `Your route passes ${lineDist.toFixed(2)} NM from ${reqGate.name}. It must pass within ${allowedRadius} NM.`,
          desc: `${reqGate.desc || 'The briefing requires the route to pass this point.'} Plan a waypoint at or near it.`,
          coord: [reqGate.lon, reqGate.lat]
        });
      }
    });
  }

  // Spatial features from chart
  const chartFeatures = Array.isArray(chartData?.features) ? chartData.features : [];
  const landPolygons = chartFeatures.filter(f => f.properties?.S57_CLASS === 'LNDARE');
  const depthPolygons = chartFeatures.filter(f => f.properties?.S57_CLASS === 'DEPARE');
  const spotSoundings = chartFeatures.filter(f => f.properties?.S57_CLASS === 'SOUNDG');
  const hazardPoints = chartFeatures.filter(f => ['WRECKS', 'UWTROC', 'OBSTRN'].includes(f.properties?.S57_CLASS));
  const tssLanes = chartFeatures.filter(f => f.properties?.S57_CLASS === 'TSSLPT');
  const tssSepZones = chartFeatures.filter(f => f.properties?.S57_CLASS === 'TSEZNE');
  const precautionaryAreas = chartFeatures.filter(f => f.properties?.S57_CLASS === 'PRCARE');

  // Shallow water: DEPARE shallower than the safety depth, minus any deeper area overlapping it.
  // Worked out once per chart and safety depth (an official ENC has hundreds of depth areas).
  // (On an official S-57 ENC depth areas never overlap, IHO S-57 "skin of the earth", so nothing
  //  needs subtracting: skipping it saves seconds on a large chart.)
  const isEncChart = chartData?.properties?.source === "S-57 ENC";
  // Only the leg checks (2+ waypoints) use the shallow areas: with no route yet (e.g. just after
  // picking an exercise) this costs nothing instead of up to seconds on a large chart.
  const hasLegs = wpList.length >= 2;
  const allShallowPolygons = hasLegs
    ? getEffectiveShallowPolygons(chartFeatures, depthPolygons, safetyDepth, { noOverlaps: isEncChart })
    : [];

  // Berth to berth: alongside and in the harbour (dredged, pilot and tugs) the water is shallower
  // than the sea-passage safety depth on a small-scale chart. Inside the harbour area around the
  // departure and arrival berths (berthRadiusNM) depth and shoreline-corridor checks are not
  // applied; the passage between them still is.
  const berthZones = berthZonesOf(scenario);
  const clipBerthZones = (feature) => berthZones.reduce((geom, zone) => (
    geom && boxesOverlap(featureBox(geom), featureBox(zone)) ? safeTurfDifference(geom, zone) : geom
  ), feature);
  const effectiveShallowPolygons = berthZones.length && allShallowPolygons.length
    ? rememberBerthClipped(allShallowPolygons, berthZones, () => allShallowPolygons
        .map((item) => ({ ...item, feature: clipBerthZones(item.feature) }))
        .filter((item) => item.feature))
    : allShallowPolygons;
  const inBerthZone = (coord) => berthZones.some((zone) => {
    try { return turf.booleanPointInPolygon(turf.point(coord), zone); } catch { return false; }
  });

  // Route legs evaluation for Checks 4 through 9
  if (wpList.length >= 2) {
    for (let i = 0; i < wpList.length - 1; i++) {
      const wp1 = wpList[i];
      const wp2 = wpList[i + 1];
      const p1 = [wp1.lon, wp1.lat];
      const p2 = [wp2.lon, wp2.lat];
      if (calculateDistanceNM(p1, p2) < 0.001) continue;

      const legLine = turf.lineString([p1, p2]);
      const corridor = createLegCorridor(p1, p2, wp1.xtePort, wp1.xteStbd);
      const legBearing = calculateBearing(p1, p2);
      const legLabel = `Leg ${(i + 1).toString().padStart(2, '0')} (${wp1.name} → ${wp2.name})`;
      // Only chart features whose bounding box reaches this leg's corridor can touch it
      const legBox = expandBox(featureBox(corridor), featureBox(legLine));
      const nearLeg = (f) => boxesOverlap(featureBox(f), legBox);

      // CHECK 4: Landmass Clearance (LNDARE) - Centerline intersection
      landPolygons.forEach((land, landIdx) => {
        if (!nearLeg(land)) return;
        let centerIntersects = false;
        try {
          centerIntersects = turf.booleanIntersects(legLine, land, NO_SELF);
        } catch {
          centerIntersects = false;
        }
        if (centerIntersects) {
          checks[3].findings.push({
            id: `land-center-${i}-${landIdx}`,
            checkId: 'land_intersection',
            checkNumber: 4,
            checkName: checks[3].name,
            severity: 'CRITICAL',
            legIndex: i,
            leg: legLabel,
            title: `Track crosses land: ${land.properties.OBJNAM || 'coastline'}`,
            featureName: land.properties.OBJNAM || 'Land',
            explanation: `This leg runs over land (${land.properties.OBJNAM || 'coastline'}). The ship would run aground.`,
            desc: 'Move the waypoints so the whole leg stays in open water.',
            coord: computeIntersectionCoord(legLine, land, p1)
          });
        }
      });

      // CHECK 5: Bathymetric Safety Depth Clearance (DRVAL1 < safetyDepth & SOUNDG centerline)
      effectiveShallowPolygons.forEach((shallowItem, shIdx) => {
        if (!nearLeg(shallowItem.feature)) return;
        const minDepth = shallowItem.minDepth;
        let centerCrosses = false;
        try {
          centerCrosses = turf.booleanIntersects(legLine, shallowItem.feature, NO_SELF);
        } catch {
          centerCrosses = false;
        }
        if (centerCrosses) {
          checks[4].findings.push({
            id: `depth-center-${i}-${shIdx}-${minDepth}`,
            checkId: 'unsafe_depth',
            checkNumber: 5,
            checkName: checks[4].name,
            severity: 'CRITICAL',
            legIndex: i,
            leg: legLabel,
            title: `Track crosses shallow water (${minDepth} m, safety depth ${safetyDepth} m)`,
            featureName: shallowItem.label,
            explanation: `This leg crosses an area as shallow as ${minDepth} m. Your safety depth is ${safetyDepth} m.`,
            desc: 'Not enough water under the keel (UKC): the ship could touch bottom. Move the leg into deeper water.',
            coord: computeIntersectionCoord(legLine, shallowItem.feature, p1)
          });
        }
      });

      spotSoundings.forEach((snd, sIdx) => {
        const sDepth = Number(snd.properties.DEPTH ?? snd.properties.VALSOU ?? snd.properties.DRVAL1);
        if (!isFinite(sDepth) || sDepth >= safetyDepth || !snd.geometry?.coordinates) return;
        if (inBerthZone(snd.geometry.coordinates)) return;
        if (!nearLeg(snd)) return;
        const pt = turf.point(snd.geometry.coordinates);
        let distToCenter = Infinity;
        try {
          distToCenter = turf.pointToLineDistance(pt, legLine, { units: 'nauticalmiles' });
        } catch {
          distToCenter = Infinity;
        }
        if (distToCenter < 0.05) {
          checks[4].findings.push({
            id: `soundg-center-${i}-${sIdx}`,
            checkId: 'unsafe_depth',
            checkNumber: 5,
            checkName: checks[4].name,
            severity: 'CRITICAL',
            legIndex: i,
            leg: legLabel,
            title: `Shallow sounding on the track (${sDepth.toFixed(1)} m, safety depth ${safetyDepth} m)`,
            featureName: `Sounding ${sDepth.toFixed(1)} m`,
            explanation: `A charted sounding of ${sDepth.toFixed(1)} m is within 0.05 NM of this leg. Your safety depth is ${safetyDepth} m.`,
            desc: 'Move the leg clear of the shallow sounding, or check that the height of tide allows it.',
            coord: snd.geometry.coordinates
          });
        } else {
          let inCorridor = false;
          try {
            inCorridor = turf.booleanPointInPolygon(pt, corridor);
          } catch {
            inCorridor = false;
          }
          if (inCorridor) {
            checks[6].findings.push({
              id: `soundg-corridor-${i}-${sIdx}`,
              checkId: 'corridor_encroachment',
              checkNumber: 7,
              checkName: checks[6].name,
              severity: 'WARNING',
              legIndex: i,
              leg: legLabel,
              title: `Shallow sounding inside the safety corridor (${sDepth.toFixed(1)} m, safety depth ${safetyDepth} m)`,
              featureName: `Sounding ${sDepth.toFixed(1)} m`,
              explanation: `A charted sounding of ${sDepth.toFixed(1)} m is inside this leg's XTE corridor (port or starboard).`,
              desc: 'Make the XTE limit narrower on that side, or move the leg away from the sounding.',
              coord: snd.geometry.coordinates
            });
          }
        }
      });

      // CHECK 6: Isolated Dangers & Wrecks in Safety Corridor
      hazardPoints.forEach((hazard, hIdx) => {
        if (!nearLeg(hazard)) return;
        // As on an ECDIS: a rock, wreck or obstruction is a danger to this ship when its charted
        // depth (VALSOU) is unknown or shallower than the safety depth. One with more water over
        // it (e.g. a 67 m obstruction for a 13.2 m safety depth) is not.
        const charted = Number(hazard.properties.VALSOU);
        if (hazard.properties.VALSOU !== undefined && hazard.properties.VALSOU !== null && hazard.properties.VALSOU !== ""
          && Number.isFinite(charted) && charted >= safetyDepth) return;
        const pt = turf.point(hazard.geometry.coordinates);
        let inCorridor = false;
        try {
          inCorridor = turf.booleanPointInPolygon(pt, corridor);
        } catch {
          inCorridor = false;
        }
        if (inCorridor) {
          const depthVal = hazard.properties.VALSOU || hazard.properties.DRVAL1 || 0;
          const s57Type = hazard.properties.S57_CLASS === 'WRECKS'
            ? 'Wreck'
            : (hazard.properties.S57_CLASS === 'UWTROC' ? 'Underwater rock' : 'Obstruction');
          checks[5].findings.push({
            id: `hazard-${i}-${hIdx}`,
            checkId: 'isolated_dangers',
            checkNumber: 6,
            checkName: checks[5].name,
            severity: 'CRITICAL',
            legIndex: i,
            leg: legLabel,
            // most charted rocks and obstructions on an ENC have no name: describe them by depth instead
            title: `${s57Type} inside the safety corridor: ${hazard.properties.OBJNAM || (hazard.properties.VALSOU !== undefined ? `charted ${s57Type.toLowerCase()}, ${hazard.properties.VALSOU} m` : `charted ${s57Type.toLowerCase()}`)}`,
            featureName: hazard.properties.OBJNAM || s57Type,
            explanation: `A charted ${s57Type.toLowerCase()} (${depthVal ? `${depthVal} m over it` : 'depth unknown'}) is inside this leg's XTE corridor.`,
            desc: 'If the ship drifts off track it could hit it. Move the leg, or narrow the XTE limit so the danger is outside the corridor.',
            coord: hazard.geometry.coordinates
          });
        }
      });

      // CHECK 7: Cross-Track Safety Corridor Encroachment
      if (wp1.xtePort > maxAllowedXte || wp1.xteStbd > maxAllowedXte) {
        checks[6].findings.push({
          id: `xte-limit-exceeded-${i}`,
          checkId: 'corridor_encroachment',
          checkNumber: 7,
          checkName: checks[6].name,
          severity: 'WARNING',
          legIndex: i,
          wpIndex: i,
          leg: legLabel,
          title: `XTE limit wider than allowed (max ${maxAllowedXte} NM)`,
          featureName: 'XTE limit',
          explanation: `This leg's XTE limit (port ${wp1.xtePort} NM, starboard ${wp1.xteStbd} NM) is more than the ${maxAllowedXte} NM this exercise allows.`,
          desc: 'Set a narrower XTE limit in the Route plan table.',
          coord: p1
        });
      }

      landPolygons.forEach((land, landIdx) => {
        if (!nearLeg(land)) return;
        let centerIntersects = false;
        let corridorIntersects = false;
        try {
          centerIntersects = turf.booleanIntersects(legLine, land, NO_SELF);
          if (!centerIntersects) {
            const outsideBerth = clipBerthZones(corridor);
            corridorIntersects = Boolean(outsideBerth) && turf.booleanIntersects(outsideBerth, land, NO_SELF);
          }
        } catch {
          corridorIntersects = false;
        }
        if (!centerIntersects && corridorIntersects) {
          checks[6].findings.push({
            id: `land-corridor-${i}-${landIdx}`,
            checkId: 'corridor_encroachment',
            checkNumber: 7,
            checkName: checks[6].name,
            severity: 'CRITICAL',
            legIndex: i,
            leg: legLabel,
            title: `Safety corridor reaches land: ${land.properties.OBJNAM || 'coastline'}`,
            featureName: land.properties.OBJNAM || 'Land',
            explanation: 'The XTE corridor of this leg (port or starboard side) reaches onto land.',
            desc: `A ship at the edge of its corridor would ground on ${land.properties.OBJNAM || 'the coast'}. Narrow the XTE limit or move the leg.`,
            coord: computeIntersectionCoord(legLine, land, p1)
          });
        }
      });

      effectiveShallowPolygons.forEach((shallowItem, shIdx) => {
        if (!nearLeg(shallowItem.feature)) return;
        const minDepth = shallowItem.minDepth;
        let centerCrosses = false;
        let corridorCrosses = false;
        try {
          centerCrosses = turf.booleanIntersects(legLine, shallowItem.feature, NO_SELF);
          if (!centerCrosses) {
            corridorCrosses = turf.booleanIntersects(corridor, shallowItem.feature, NO_SELF);
          }
        } catch {
          corridorCrosses = false;
        }
        if (!centerCrosses && corridorCrosses) {
          checks[6].findings.push({
            id: `depth-corridor-${i}-${shIdx}-${minDepth}`,
            checkId: 'corridor_encroachment',
            checkNumber: 7,
            checkName: checks[6].name,
            severity: 'WARNING',
            legIndex: i,
            leg: legLabel,
            title: `Safety corridor reaches shallow water (${minDepth} m, safety depth ${safetyDepth} m)`,
            featureName: shallowItem.label,
            explanation: `The XTE corridor of this leg reaches an area as shallow as ${minDepth} m.`,
            desc: 'If the ship is set off track (wind, current) it would not have enough water under the keel. Narrow the XTE limit or move the leg.',
            coord: computeIntersectionCoord(legLine, shallowItem.feature, p1)
          });
        }
      });

      // CHECK 8: TSS Traffic Flow, Separation Zones (Rule 10) & No-Go Zones
      nogoList.forEach((nogo, nogoIdx) => {
        let intersectsNoGo = false;
        try {
          intersectsNoGo = turf.booleanIntersects(corridor, nogo.polygon || nogo.feature, NO_SELF);
        } catch {
          intersectsNoGo = false;
        }
        if (intersectsNoGo) {
          checks[7].findings.push({
            id: `nogo-${i}-${nogoIdx}`,
            checkId: 'restricted_tss',
            checkNumber: 8,
            checkName: checks[7].name,
            severity: 'CRITICAL',
            legIndex: i,
            leg: legLabel,
            title: `Route enters a no-go area: ${nogo.name}`,
            featureName: nogo.name,
            explanation: 'This leg or its safety corridor goes into a no-go area (marked by you or by the exercise).',
            desc: 'A no-go area must be avoided completely. Move the leg so the track and its corridor stay outside it.',
            coord: computeIntersectionCoord(legLine, nogo.polygon || nogo.feature, p1)
          });
        }
      });

      tssSepZones.forEach((zone, zIdx) => {
        if (!nearLeg(zone)) return;
        let intersectsZone = false;
        try {
          intersectsZone = turf.booleanIntersects(legLine, zone, NO_SELF) || turf.booleanIntersects(corridor, zone, NO_SELF);
        } catch {
          intersectsZone = false;
        }
        if (intersectsZone) {
          checks[7].findings.push({
            id: `tss-sepzone-${i}-${zIdx}`,
            checkId: 'restricted_tss',
            checkNumber: 8,
            checkName: checks[7].name,
            severity: 'CRITICAL',
            legIndex: i,
            leg: legLabel,
            title: 'Rule 10: route enters a separation zone',
            featureName: zone.properties.OBJNAM || 'TSS separation zone',
            explanation: `This leg or its safety corridor goes into the separation zone between traffic lanes${zone.properties.OBJNAM ? ` (${zone.properties.OBJNAM})` : ''}.`,
            desc: 'COLREGs Rule 10: keep out of a separation zone except when crossing or in an emergency. Plan the leg inside the correct traffic lane.',
            coord: computeIntersectionCoord(legLine, zone, p1)
          });
        }
      });

      precautionaryAreas.forEach((prc, pIdx) => {
        if (!nearLeg(prc)) return;
        let crossesPrc = false;
        try {
          crossesPrc = turf.booleanIntersects(legLine, prc, NO_SELF);
        } catch {
          crossesPrc = false;
        }
        if (crossesPrc) {
          routeAdvisories.push({
            id: `prc-area-${i}-${pIdx}`,
            checkId: 'restricted_tss',
            checkNumber: 8,
            checkName: checks[7].name,
            severity: 'INFO',
            legIndex: i,
            leg: legLabel,
            title: `Passes through a precautionary area: ${prc.properties.OBJNAM || 'precautionary area'}`,
            featureName: prc.properties.OBJNAM || 'Precautionary area',
            explanation: 'This leg goes through a precautionary area, where traffic from several directions meets.',
            desc: 'Allowed, for information only. Note extra lookout and VHF watch here in your plan.',
            coord: computeIntersectionCoord(legLine, prc, p1)
          });
        }
      });

      tssLanes.forEach((lane, lIdx) => {
        if (!nearLeg(lane)) return;
        let inLane = false;
        try {
          inLane = turf.booleanIntersects(legLine, lane, NO_SELF);
        } catch {
          inLane = false;
        }
        // Lane traffic direction: MIST charts use FLOW_DIR, official ENCs ORIENT (S-57)
        const flow = laneFlowDirection(lane.properties);
        if (inLane && flow !== null) {
          let angleDiff = Math.abs(legBearing - flow);
          if (angleDiff > 180) angleDiff = 360 - angleDiff;

          if (angleDiff > 90) {
            checks[7].findings.push({
              id: `tss-violation-${i}-${lIdx}`,
              checkId: 'restricted_tss',
              checkNumber: 8,
              checkName: checks[7].name,
              severity: 'CRITICAL',
              legIndex: i,
              leg: legLabel,
              title: 'Rule 10: going the wrong way in a traffic lane',
              featureName: laneName(lane.properties, flow),
              explanation: `This leg steers ${legBearing.toFixed(1)}°T, against the lane's traffic direction (${flow}°T) in ${laneName(lane.properties, flow)}.`,
              desc: 'COLREGs Rule 10: follow the traffic direction of the lane. Going against it means meeting ships head-on. Use the lane for your direction.',
              coord: computeIntersectionCoord(legLine, lane, p1)
            });
          }
        }
      });

      // CHECK 9: Course Alterations & Maneuvering Limits (>75°)
      // (not inside a berth's harbour area: turning off or onto the berth is done at slow speed
      //  with pilot and tugs)
      if (i > 0 && !inBerthZone(p1)) {
        const prevWp = wpList[i - 1];
        if (calculateDistanceNM([prevWp.lon, prevWp.lat], p1) >= 0.001) {
          const prevBearing = calculateBearing([prevWp.lon, prevWp.lat], p1);
          let alteration = Math.abs(legBearing - prevBearing);
          if (alteration > 180) alteration = 360 - alteration;

          if (alteration > 75) {
            checks[8].findings.push({
              id: `turn-angle-${i}`,
              checkId: 'sharp_alterations',
              checkNumber: 9,
              checkName: checks[8].name,
              severity: 'WARNING',
              wpIndex: i,
              leg: `WP ${(i + 1).toString().padStart(2, '0')} (${wp1.name})`,
              title: `Course change too large: ${alteration.toFixed(1)}° (more than 75°)`,
              featureName: 'Course change',
              explanation: `The course changes by ${alteration.toFixed(1)}° at this waypoint. The limit is 75°.`,
              desc: 'A turn this sharp is hard to steer and slows the ship. Split it into smaller turns with an extra waypoint.',
              coord: p1
            });
          }
        }
      }
    }
  }

  // Evaluate declarative navigation rules declared on the active rubric (no scenario ID hardcoding)
  const { navResultsByCheckId, findingsToAttach } = evaluateDeclarativeNavRules({
    scenario,
    rubric,
    waypoints: wpList,
    chartFeatures
  });

  findingsToAttach.forEach(({ targetCheckIndex, finding }) => {
    const idx = Math.max(0, Math.min(checks.length - 1, Number(targetCheckIndex) || 2));
    const existingList = checks[idx].findings;

    // Avoid duplicate findings for the exact same waypoint/gate/leg already caught by spatial checks.
    // The rubric finding replaces the plain one for scoring; the trainee still sees the plain one.
    if (finding.id === 'rule-wp1_initial_position' && idx === 1) {
      const generic = existingList.find(f => f.id === 'bounds-start-divergence');
      if (generic) generic.supersededByRubric = true;
    } else if (idx === 2) {
      const duplicateGate = existingList.find((f) => {
        if (!String(f.id || '').startsWith('req-wp-missed-')) return false;
        if (f.featureName && finding.featureName && f.featureName === finding.featureName) return true;
        if (Array.isArray(f.coord) && Array.isArray(finding.coord)) {
          return calculateDistanceNM(f.coord, finding.coord) <= 0.1;
        }
        return false;
      });
      if (duplicateGate) {
        if (finding.desc && !String(duplicateGate.desc || '').includes(finding.desc)) {
          if (duplicateGate.traineeDesc === undefined) duplicateGate.traineeDesc = duplicateGate.desc;
          duplicateGate.desc = `${duplicateGate.desc} (${finding.desc})`;
        }
        return;
      }
    } else if (idx === 7 && String(finding.id || '').includes('tss_leg_course')) {
      const hasOpposingTss = existingList.some(f => {
        const fid = String(f.id || '');
        return fid === 'tss-violation-2' || fid.startsWith('tss-violation-2-');
      });
      if (hasOpposingTss) {
        return;
      }
    }

    if (existingList.some(f => f.id === finding.id)) {
      return;
    }

    existingList.push({
      ...finding,
      // From the rubric (target bearings, courses, points): for scoring and the instructor only
      rubricOnly: true,
      checkNumber: checks[idx].number,
      checkName: checks[idx].name
    });
  });

  // What the trainee sees while planning: the safety checks without the rubric's answer key or points
  const traineeChecks = checks.map(c => ({
    ...c,
    findings: c.findings
      .filter(f => !f.rubricOnly)
      .map(({ traineeDesc, supersededByRubric, ...f }) => (traineeDesc !== undefined ? { ...f, desc: traineeDesc } : f))
  }));
  // Scoring and the instructor's results: the rubric findings replace the plain ones they duplicate
  checks.forEach(c => {
    c.findings = c.findings.filter(f => !f.supersededByRubric).map(({ traineeDesc, ...f }) => f);
  });

  const summarize = (list) => list.map(c => {
    const critCount = c.findings.filter(f => f.severity === 'CRITICAL').length;
    const warnCount = c.findings.filter(f => f.severity === 'WARNING').length;
    const status = critCount > 0 ? 'FAILED' : (warnCount > 0 ? 'WARNING' : 'PASSED');
    return {
      number: c.number,
      id: c.id,
      name: c.name,
      status,
      findingsCount: c.findings.length,
      criticalCount: critCount,
      warningCount: warnCount,
      findings: c.findings
    };
  });
  const alertsOf = (list) => list.flatMap(c => c.findings);

  const validationSummary = summarize(checks);
  const safetyAlerts = alertsOf(checks);

  return {
    checks,
    validationSummary,
    safetyAlerts,
    routeAdvisories,
    scenarioNavChecks: Object.keys(navResultsByCheckId).length > 0 ? navResultsByCheckId : null,
    traineeView: { validationSummary: summarize(traineeChecks), safetyAlerts: alertsOf(traineeChecks) }
  };
}

export function runAutomatedSafetyCheck() {
  const result = computeSpatialValidation({
    waypoints: State.waypoints,
    scenario: State.currentScenario,
    rubric: State.rubric,
    chartData: State.chartData,
    noGoAreas: State.noGoAreas,
    safetyConfig: getAuthoritativeSafetyConfig(State)
  });

  // The Route check panel and the chart show the trainee's view (no rubric answer key or points);
  // scoring (the caller) gets the full result
  State.validationSummary = result.traineeView.validationSummary;
  State.safetyAlerts = result.traineeView.safetyAlerts;
  State.routeAdvisories = result.routeAdvisories;
  State.scenarioNavChecks = result.scenarioNavChecks;

  updateRouteHazardOverlay(State.safetyAlerts);
  renderSafetyAlerts();
  return result;
}

/** Short labels for the 9 checks in Route Review (the full name stays in the chip's tooltip). */
const CHECK_SHORT_NAMES = {
  route_geometry: 'Route shape',
  start_dest_proximity: 'Start & destination',
  required_waypoints: 'Required waypoints',
  land_intersection: 'Land',
  unsafe_depth: 'Safety depth',
  isolated_dangers: 'Rocks & wrecks',
  corridor_encroachment: 'XTE corridor',
  restricted_tss: 'TSS & no-go areas',
  sharp_alterations: 'Course changes'
};

// RENDER SAFETY ALERTS DRAWER PANEL & 9-CHECK MATRIX
// What the trainee reads on each finding card
const SEVERITY_LABEL = { CRITICAL: 'Danger', WARNING: 'Warning', INFO: 'Note', ADVISORY: 'Note' };

export function renderSafetyAlerts() {
  if (typeof document === 'undefined') return;
  const map = getMap();
  const list = document.getElementById('safetyAlertsList');
  const matrixCompact = document.getElementById('safetyMatrixCompact');
  const badge = document.getElementById('safetyAlertsBadge');
  const title = document.getElementById('safetyStatusTitle');
  const subtitle = document.getElementById('safetyStatusSubtitle');

  const criticalCount = State.safetyAlerts.filter(a => a.severity === 'CRITICAL').length;
  const warningCount = State.safetyAlerts.filter(a => a.severity === 'WARNING').length;
  const advisories = Array.isArray(State.routeAdvisories) ? State.routeAdvisories : [];

  if (badge) badge.textContent = State.safetyAlerts.length;
  if (title && subtitle) {
    if (criticalCount > 0) {
      if (badge) badge.className = 'badge danger';
      title.textContent = `${criticalCount} danger${criticalCount === 1 ? "" : "s"} on your route`;
      title.style.color = 'var(--danger)';
      subtitle.textContent = 'Fix the legs listed below before you submit.';
    } else if (warningCount > 0) {
      if (badge) badge.className = 'badge';
      title.textContent = `No dangers, ${warningCount} warning${warningCount === 1 ? "" : "s"} to review`;
      title.style.color = 'var(--warning)';
      subtitle.textContent = 'Check the cross-track limits and any sharp course changes.';
    } else {
      if (badge) badge.className = 'badge';
      title.textContent = State.waypoints.length < 2 ? 'No route yet' : 'No dangers found';
      title.style.color = State.waypoints.length < 2 ? 'var(--text-primary)' : 'var(--success)';
      subtitle.textContent = advisories.length > 0
        ? `All checks passed (${advisories.length} advisory note).`
        : State.waypoints.length < 2
          ? 'Dangers on your route appear here as you plot.'
          : 'Every leg is clear of land, shallow water and charted dangers.';
    }
  }

  const foldSummary = document.getElementById('checksFoldSummary');
  if (foldSummary) {
    const checks = Array.isArray(State.validationSummary) ? State.validationSummary : [];
    const okCount = checks.filter((c) => c.status === 'PASSED').length;
    foldSummary.textContent = checks.length ? `${okCount} of ${checks.length} checks OK · show all` : 'Show all checks';
  }

  if (matrixCompact) {
    if (Array.isArray(State.validationSummary) && State.validationSummary.length > 0) {
      matrixCompact.style.display = 'grid';
      matrixCompact.innerHTML = State.validationSummary.map((c) => {
        const cls = c.status === 'PASSED' ? 'passed' : (c.status === 'FAILED' ? 'failed' : 'warning');
        const label = c.status === 'PASSED' ? 'OK' : (c.status === 'FAILED' ? `${c.criticalCount} danger${c.criticalCount === 1 ? '' : 's'}` : `${c.warningCount} warning${c.warningCount === 1 ? '' : 's'}`);
        return `
          <div class="safety-matrix-chip ${cls}" title="${escapeHtml(c.name)}: ${c.findingsCount} finding(s)">
            <span class="chip-num">${c.number}</span>
            <span class="chip-name">${escapeHtml(CHECK_SHORT_NAMES[c.id] || c.name)}</span>
            <span class="chip-status">${label}</span>
          </div>
        `;
      }).join('');
    } else {
      matrixCompact.style.display = 'none';
      matrixCompact.innerHTML = '';
    }
  }

  const baseItems = State.activeSafetyFilter === 'all'
    ? [...State.safetyAlerts, ...advisories]
    : State.safetyAlerts.filter(a => {
        if (State.activeSafetyFilter === 'critical') return a.severity === 'CRITICAL';
        if (State.activeSafetyFilter === 'warning') return a.severity === 'WARNING';
        return true;
      });

  if (!list) return;

  if (baseItems.length === 0) {
    list.innerHTML = `
      <div style="text-align:center; padding:26px 10px; color:var(--text-muted); font-size:11px;">
        ${State.safetyAlerts.length === 0 ? 'No dangers found. Your route passes all 9 safety checks.' : 'Nothing to show for this filter.'}
      </div>
    `;
    return;
  }

  list.innerHTML = '';
  baseItems.forEach(alert => {
    const sevClass = (alert.severity || 'INFO').toLowerCase();
    const hasLeg = typeof alert.legIndex === 'number' && alert.legIndex >= 0 && alert.legIndex < State.waypoints.length - 1;
    const hasWp = typeof alert.wpIndex === 'number' && alert.wpIndex >= 0 && alert.wpIndex < State.waypoints.length;

    const card = document.createElement('div');
    card.className = `alert-card ${sevClass}`;
    card.innerHTML = `
      <div class="alert-header">
        <span class="alert-title">${escapeHtml(alert.title)}</span>
        <span class="alert-badge ${sevClass}">${escapeHtml(SEVERITY_LABEL[alert.severity] || alert.severity)}</span>
      </div>
      <div class="alert-loc">${alert.leg ? `<span class="alert-loc-leg">${escapeHtml(alert.leg)}</span><span class="alert-loc-what"> · ${escapeHtml(alert.featureName || alert.checkName)}</span>` : `<span class="alert-loc-what">${escapeHtml(alert.featureName || alert.checkName)}</span>`}</div>
      <div class="alert-desc">${escapeHtml(alert.desc || alert.explanation)}</div>
      <div style="display:flex; gap:6px; justify-content:flex-end; flex-wrap:wrap; margin-top:2px;">
        ${(hasLeg || hasWp) ? `<button type="button" class="btn btn-sm inspect-target-btn" style="padding:2px 8px; font-size:10px;">${hasWp ? 'Edit waypoint' : 'Show leg'}</button>` : ''}
        ${alert.coord ? `<button type="button" class="btn btn-sm fly-hazard-btn" style="padding:2px 8px; font-size:10px;">Show on chart</button>` : ''}
      </div>
    `;

    card.addEventListener('click', () => {
      if (alert.coord && map) {
        map.flyTo({ center: alert.coord, zoom: Math.max(map.getZoom(), 14) });
      }
    });

    const flyBtn = card.querySelector('.fly-hazard-btn');
    if (flyBtn) {
      flyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (alert.coord && map) {
          map.flyTo({ center: alert.coord, zoom: Math.max(map.getZoom(), 14.5) });
        }
      });
    }

    const inspectBtn = card.querySelector('.inspect-target-btn');
    if (inspectBtn) {
      inspectBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (hasWp) {
          selectWaypoint(alert.wpIndex, { flyTo: true, scrollTable: true });
        } else if (hasLeg) {
          selectLeg(alert.legIndex, { flyTo: true });
        }
        if (typeof safetyTabSwitchHandler === 'function') {
          safetyTabSwitchHandler('schedule');
        } else {
          const scheduleTabBtn = document.querySelector('.drawer-tab[data-tab="schedule"]');
          if (scheduleTabBtn) scheduleTabBtn.click();
        }
      });
    }

    list.appendChild(card);
  });
}
