/**
 * js/tools/piLineTool.js
 * Static Parallel Index (PI) Line plotting tool for Voyage Appraisal & Planning:
 * Click a plotted route leg, then click a lighthouse/landmark/headland to compute
 * perpendicular Cross-Index Range (NM) via Turf.js lineOffset & bearing math,
 * render dashed cyan/amber PI lines labeled "PI: X.XX NM", and save to Undo/Redo history.
 */

import {
  State,
  turf,
  isRouteLocked,
  ensureRouteEditable,
  calculateBearing,
  calculateDistanceNM,
  formatMaritimeLat,
  formatMaritimeLon,
  createUniqueId,
  showToast
} from '../state.js';

import {
  getMap,
  renderParallelIndexLines,
  updatePiPreview,
  clearPiPreview
} from '../chartEngine.js';

import { saveActiveSession } from '../persistenceManager.js';
import { pushUndoSnapshot } from './historyManager.js';

let piLineCallbacks = {
  resetToSelectTool: null
};

export function setPiLineCallbacks(callbacks = {}) {
  piLineCallbacks = { ...piLineCallbacks, ...callbacks };
}

export function activatePiLineTool(map) {
  if (!ensureRouteEditable('plot Parallel Index lines')) {
    if (typeof piLineCallbacks.resetToSelectTool === 'function') {
      piLineCallbacks.resetToSelectTool();
    }
    return;
  }
  if (!map) return;
  map.getCanvas().style.cursor = 'crosshair';
  State.pendingPiLeg = null;
  clearPiPreview();

  if (State.waypoints.length < 2) {
    showToast('Plot at least 2 waypoints (1 route leg) first, then click a leg to create a PI line.', 'warning', 3200);
  } else {
    showToast('Parallel Index (PI): Step 1 — Click any plotted route leg on the chart.', 'info', 3000);
  }
}

export function deactivatePiLineTool() {
  State.pendingPiLeg = null;
  clearPiPreview();
}

export function cancelPendingPiLine(exitToSelect = false) {
  const hadPending = !!State.pendingPiLeg;
  State.pendingPiLeg = null;
  clearPiPreview();

  if (exitToSelect && typeof piLineCallbacks.resetToSelectTool === 'function') {
    piLineCallbacks.resetToSelectTool();
    showToast('Exited Parallel Index (PI) mode', 'info', 1800);
  } else if (hadPending) {
    showToast('Cleared selected leg. Click a route leg to plot a Parallel Index line.', 'info', 2200);
  }
}

export function findNearestRouteLeg(coord, clickPoint = null) {
  if (!Array.isArray(State.waypoints) || State.waypoints.length < 2) return null;
  const map = getMap();

  // 1. Direct MapLibre hit test on rendered route leg / XTE corridor
  if (map && clickPoint && typeof map.queryRenderedFeatures === 'function') {
    const pad = 10;
    const bbox = [
      [clickPoint.x - pad, clickPoint.y - pad],
      [clickPoint.x + pad, clickPoint.y + pad]
    ];
    const legHits = map.queryRenderedFeatures(bbox, {
      layers: ['route-legs-line', 'route-corridors-fill']
    });
    if (legHits && legHits.length > 0) {
      const idx = Number(legHits[0].properties?.legIndex);
      if (isFinite(idx) && idx >= 0 && idx < State.waypoints.length - 1) {
        const wp1 = State.waypoints[idx];
        const wp2 = State.waypoints[idx + 1];
        const p1 = [wp1.lon, wp1.lat];
        const p2 = [wp2.lon, wp2.lat];
        if (calculateDistanceNM(p1, p2) >= 0.001) {
          return {
            legIndex: idx,
            fromName: wp1.name,
            toName: wp2.name,
            p1,
            p2,
            course: calculateBearing(p1, p2)
          };
        }
      }
    }
  }

  // 2. Turf.js perpendicular distance & screen-pixel fallback
  const pt = turf.point(coord);
  let bestLeg = null;
  let minDistanceNM = Infinity;

  for (let i = 0; i < State.waypoints.length - 1; i++) {
    const wp1 = State.waypoints[i];
    const wp2 = State.waypoints[i + 1];
    const p1 = [wp1.lon, wp1.lat];
    const p2 = [wp2.lon, wp2.lat];
    if (calculateDistanceNM(p1, p2) < 0.001) continue;

    const legLine = turf.lineString([p1, p2]);
    const distNM = turf.pointToLineDistance(pt, legLine, { units: 'nauticalmiles' });

    let withinPixelThreshold = false;
    if (map && clickPoint && typeof map.project === 'function') {
      const nearest = turf.nearestPointOnLine(legLine, pt);
      const nearestPx = map.project(nearest.geometry.coordinates);
      const pxDist = Math.hypot(clickPoint.x - nearestPx.x, clickPoint.y - nearestPx.y);
      withinPixelThreshold = pxDist <= 28;
    }

    if ((distNM <= 2.5 || withinPixelThreshold) && distNM < minDistanceNM) {
      minDistanceNM = distNM;
      bestLeg = {
        legIndex: i,
        fromName: wp1.name,
        toName: wp2.name,
        p1,
        p2,
        course: calculateBearing(p1, p2)
      };
    }
  }

  return bestLeg;
}

export function resolveLandmarkOrHeadland(coord, clickPoint = null) {
  const map = getMap();

  // 1. Rendered lights, buoys, scenario reference landmarks, and isolated rocks
  if (map && clickPoint && typeof map.queryRenderedFeatures === 'function') {
    const pad = 14;
    const bbox = [
      [clickPoint.x - pad, clickPoint.y - pad],
      [clickPoint.x + pad, clickPoint.y + pad]
    ];
    const pointHits = map.queryRenderedFeatures(bbox, {
      layers: ['atons-circles', 'scenario-bounds-points', 'hazards-wrecks-circles']
    });
    if (pointHits && pointHits.length > 0) {
      const hit = pointHits[0];
      const coords = hit.geometry?.coordinates;
      if (Array.isArray(coords) && coords.length >= 2) {
        const rawLabel = hit.properties?.OBJNAM || hit.properties?.label || 'Chart Landmark';
        const cleaned = String(rawLabel)
          .replace(/^\[(REF|START|DESTINATION)\]\s*/i, '')
          .replace(/\s*\(HDG\s+\d+°T\)$/i, '')
          .trim();
        return {
          name: cleaned || 'Reference Landmark',
          coord: [Number(coords[0]), Number(coords[1])],
          isSnapped: true
        };
      }
    }
  }

  // 2. Programmatic snap to scenario referenceLandmarks & chartData ATONs within ~20px or 0.25 NM
  const candidates = [];
  if (Array.isArray(State.currentScenario?.referenceLandmarks)) {
    State.currentScenario.referenceLandmarks.forEach((lm) => {
      if (isFinite(Number(lm.lon)) && isFinite(Number(lm.lat))) {
        candidates.push({
          name: lm.name || 'Reference Landmark',
          coord: [Number(lm.lon), Number(lm.lat)]
        });
      }
    });
  }
  if (Array.isArray(State.chartData?.features)) {
    State.chartData.features.forEach((feat) => {
      if (feat?.geometry?.type === 'Point' && Array.isArray(feat.geometry.coordinates)) {
        const cls = feat.properties?.S57_CLASS || '';
        if (['LIGHT', 'BOYSAW', 'BOYLAT', 'BOYCAR', 'PILBOP', 'UWTROC', 'WRECKS', 'OBSTRN'].includes(cls)) {
          candidates.push({
            name: feat.properties?.OBJNAM || cls,
            coord: [Number(feat.geometry.coordinates[0]), Number(feat.geometry.coordinates[1])]
          });
        }
      }
    });
  }

  let bestSnap = null;
  let bestSnapDistNM = Infinity;
  for (const cand of candidates) {
    const distNM = calculateDistanceNM(coord, cand.coord);
    let pxClose = false;
    if (map && clickPoint && typeof map.project === 'function') {
      const candPx = map.project(cand.coord);
      pxClose = Math.hypot(clickPoint.x - candPx.x, clickPoint.y - candPx.y) <= 20;
    }
    if ((pxClose || distNM <= 0.25) && distNM < bestSnapDistNM) {
      bestSnapDistNM = distNM;
      bestSnap = { ...cand, isSnapped: true };
    }
  }
  if (bestSnap) return bestSnap;

  // 3. Check if click lies on a charted headland / landmass polygon
  if (map && clickPoint && typeof map.queryRenderedFeatures === 'function') {
    const landHits = map.queryRenderedFeatures(clickPoint, { layers: ['land-areas-fill'] });
    if (landHits && landHits.length > 0) {
      const landName = landHits[0].properties?.OBJNAM;
      if (landName) {
        return {
          name: `Headland (${landName})`,
          coord: [Number(coord[0]), Number(coord[1])],
          isSnapped: false
        };
      }
    }
  }

  return {
    name: `Headland (${formatMaritimeLat(coord[1])}, ${formatMaritimeLon(coord[0])})`,
    coord: [Number(coord[0]), Number(coord[1])],
    isSnapped: false
  };
}

export function computeParallelIndexGeometry(legInfo, landmarkCoord) {
  if (!legInfo || !Array.isArray(legInfo.p1) || !Array.isArray(legInfo.p2) || !Array.isArray(landmarkCoord)) {
    return null;
  }

  const p1 = legInfo.p1;
  const p2 = legInfo.p2;
  const legLenNM = calculateDistanceNM(p1, p2);
  if (!isFinite(legLenNM) || legLenNM < 0.001) return null;

  const legCourse = calculateBearing(p1, p2);
  const recipCourse = (legCourse + 180) % 360;

  // Extend the leg collinearly along the [p1, p2] chart vector (zero chord sag)
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const clampLat = (lat) => Math.max(-85, Math.min(85, lat));
  const extFactor = Math.max(4, 50 / Math.max(0.5, legLenNM));
  const extStart = [p1[0] - extFactor * dx, clampLat(p1[1] - extFactor * dy)];
  const extEnd = [p2[0] + extFactor * dx, clampLat(p2[1] + extFactor * dy)];
  const extLine = turf.lineString([extStart, extEnd]);

  const lmPt = turf.point(landmarkCoord);
  const footPt = turf.nearestPointOnLine(extLine, lmPt);
  const abeamFootCoord = footPt.geometry.coordinates;
  const crossRangeNM = turf.pointToLineDistance(lmPt, extLine, { units: 'nauticalmiles' });

  // Determine Port vs Starboard side relative to route leg direction
  let side = 'ON TRACK';
  let sideSign = 1;
  if (crossRangeNM >= 0.0005) {
    const brgFootToLm = calculateBearing(abeamFootCoord, landmarkCoord);
    const relAngle = ((brgFootToLm - legCourse + 540) % 360) - 180;
    side = relAngle >= 0 ? 'STBD' : 'PORT';
    sideSign = relAngle >= 0 ? 1 : -1;
  }

  // Signed along-track position of the landmark's abeam foot relative to p1
  const distFromP1 = turf.distance(turf.point(p1), footPt, { units: 'nauticalmiles' });
  const brgP1ToFoot = distFromP1 > 1e-6 ? calculateBearing(p1, abeamFootCoord) : legCourse;
  const dirDiff = Math.abs(((brgP1ToFoot - legCourse + 540) % 360) - 180);
  const sFoot = dirDiff < 90 ? distFromP1 : -distFromP1;

  // Cover full leg span and ensure clean extension past the landmark on both sides
  const leadMargin = Math.max(0.8, Math.min(2.0, legLenNM * 0.25));
  const sMin = Math.min(0, sFoot - leadMargin);
  const sMax = Math.max(legLenNM, sFoot + leadMargin);

  const tMin = sMin / legLenNM;
  const tMax = sMax / legLenNM;
  const spanStart = [p1[0] + tMin * dx, clampLat(p1[1] + tMin * dy)];
  const spanEnd = [p1[0] + tMax * dx, clampLat(p1[1] + tMax * dy)];

  // Use Turf.js lineOffset parallel to route leg, then anchor cleanly through landmarkCoord
  const baseSpanLine = turf.lineString([spanStart, spanEnd]);
  let lineCoordinates;
  if (crossRangeNM >= 0.0005 && typeof turf.lineOffset === 'function') {
    const offsetLine = turf.lineOffset(baseSpanLine, sideSign * crossRangeNM, { units: 'nauticalmiles' });
    const rawCoords = offsetLine.geometry?.coordinates || [spanStart, spanEnd];
    const snappedOffset = turf.nearestPointOnLine(offsetLine, lmPt).geometry.coordinates;
    const dLon = landmarkCoord[0] - snappedOffset[0];
    const dLat = landmarkCoord[1] - snappedOffset[1];
    lineCoordinates = rawCoords.map(c => [c[0] + dLon, c[1] + dLat]);
  } else {
    const piStart = [landmarkCoord[0] + (tMin - sFoot / legLenNM) * dx, clampLat(landmarkCoord[1] + (tMin - sFoot / legLenNM) * dy)];
    const piEnd = [landmarkCoord[0] + (tMax - sFoot / legLenNM) * dx, clampLat(landmarkCoord[1] + (tMax - sFoot / legLenNM) * dy)];
    lineCoordinates = [piStart, landmarkCoord, piEnd];
  }

  // Place PI range label cleanly along the PI line
  const labelOffsetNM = Math.min(0.6, Math.max(0.25, legLenNM * 0.15));
  const labelDir = sFoot > legLenNM * 0.6 ? recipCourse : legCourse;
  const labelCoord = turf.destination(landmarkCoord, labelOffsetNM, labelDir, { units: 'nauticalmiles' }).geometry.coordinates;

  return {
    crossRangeNM: Number(crossRangeNM.toFixed(3)),
    side,
    course: legCourse,
    abeamFootCoord,
    landmarkCoord,
    lineCoordinates,
    labelCoord
  };
}

export function handlePiLineClick(e) {
  if (!ensureRouteEditable('plot Parallel Index lines')) return;
  if (!e || !e.lngLat) return;
  const coord = [e.lngLat.lng, e.lngLat.lat];
  const clickPoint = e.point || null;

  if (State.waypoints.length < 2) {
    showToast('Plot at least 2 waypoints (1 route leg) before creating a Parallel Index line.', 'warning');
    return;
  }

  // Step 1: Select a route leg
  if (!State.pendingPiLeg) {
    const selectedLeg = findNearestRouteLeg(coord, clickPoint);
    if (!selectedLeg) {
      showToast('Click directly on or near a plotted route leg first.', 'warning');
      return;
    }

    State.pendingPiLeg = selectedLeg;
    updatePiPreview(selectedLeg, null);
    showToast(
      `Selected Leg ${selectedLeg.legIndex + 1} (${selectedLeg.fromName} → ${selectedLeg.toName}, ${selectedLeg.course.toFixed(1)}°T). Now click a lighthouse, landmark, or headland.`,
      'info',
      3500
    );
    return;
  }

  // Step 2: Select a lighthouse/landmark or headland and plot the PI line
  const landmark = resolveLandmarkOrHeadland(coord, clickPoint);
  const geom = computeParallelIndexGeometry(State.pendingPiLeg, landmark.coord);
  if (!geom) {
    showToast('Unable to compute Parallel Index line for the selected leg.', 'danger');
    return;
  }

  pushUndoSnapshot();

  const existingCount = Array.isArray(State.parallelIndexLines) ? State.parallelIndexLines.length : 0;
  const piObj = {
    id: createUniqueId('pi'),
    code: `PI-${(existingCount + 1).toString().padStart(2, '0')}`,
    legIndex: State.pendingPiLeg.legIndex,
    legLabel: `${State.pendingPiLeg.fromName} → ${State.pendingPiLeg.toName}`,
    course: Number(geom.course.toFixed(1)),
    landmarkName: landmark.name,
    landmarkCoord: landmark.coord,
    abeamFootCoord: geom.abeamFootCoord,
    crossRangeNM: geom.crossRangeNM,
    side: geom.side,
    label: `PI: ${geom.crossRangeNM.toFixed(2)} NM`,
    lineCoordinates: geom.lineCoordinates,
    labelCoord: geom.labelCoord
  };

  if (!Array.isArray(State.parallelIndexLines)) {
    State.parallelIndexLines = [];
  }
  State.parallelIndexLines.push(piObj);

  State.pendingPiLeg = null;
  clearPiPreview();
  renderParallelIndexLines();
  saveActiveSession(State);

  const sideText = piObj.side === 'ON TRACK' ? 'ON TRACK' : `${piObj.side}`;
  showToast(
    `Plotted ${piObj.label} (${sideText}) off ${piObj.landmarkName} parallel to ${piObj.legLabel}`,
    'success',
    3500
  );
}

export function handlePiLineMouseMove(e) {
  const map = getMap();
  if (!map || isRouteLocked(State) || State.activeTool !== 'pi-line' || !e || !e.lngLat) return;

  if (!State.pendingPiLeg) {
    const hoveredLeg = findNearestRouteLeg([e.lngLat.lng, e.lngLat.lat], e.point || null);
    map.getCanvas().style.cursor = hoveredLeg ? 'pointer' : 'crosshair';
    return;
  }

  const target = resolveLandmarkOrHeadland([e.lngLat.lng, e.lngLat.lat], e.point || null);
  map.getCanvas().style.cursor = target.isSnapped ? 'pointer' : 'crosshair';

  const previewGeom = computeParallelIndexGeometry(State.pendingPiLeg, target.coord);
  updatePiPreview(State.pendingPiLeg, previewGeom);
}

export function deleteParallelIndexLine(id) {
  if (!ensureRouteEditable('delete Parallel Index lines')) return false;
  if (!id || !Array.isArray(State.parallelIndexLines)) return false;
  const target = State.parallelIndexLines.find(p => p.id === id);
  if (!target) return false;

  pushUndoSnapshot();
  State.parallelIndexLines = State.parallelIndexLines.filter(p => p.id !== id);
  renderParallelIndexLines();
  saveActiveSession(State);
  showToast(`Removed ${target.label} (${target.landmarkName})`, 'info');
  return true;
}
