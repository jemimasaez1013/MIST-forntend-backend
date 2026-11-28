/**
 * js/scheduleManager.js
 * Passage Plan table UI, Turf.js XTE safety corridor builder, leg course/distance/ETA math,
 * waypoint CRUD, sequencing/reordering, synchronized waypoint info panel, and tool callback registration.
 */

import {
  State,
  turf,
  isRouteLocked,
  ensureRouteEditable,
  getAuthoritativeSafetyConfig,
  showToast,
  escapeHtml,
  formatMaritimeLat,
  formatMaritimeLon,
  formatMaritimeCoord,
  calculateBearing,
  calculateDistanceNM,
  createUniqueId
} from './state.js';

import {
  getMap,
  clearPlottingLine,
  renderParallelIndexLines,
  clearPiPreview,
  updateRouteSelectionLayer
} from './chartEngine.js';

import { saveActiveSession } from './persistenceManager.js';

import {
  createHistorySnapshot,
  pushUndoSnapshot
} from './tools/historyManager.js';

let safetyCheckHandler = null;
let toolResetHandler = null;

export function setSafetyCheckHandler(fn) {
  safetyCheckHandler = fn;
}

export function setToolResetHandler(fn) {
  toolResetHandler = fn;
}

function triggerSafetyCheck(onlyIfActive = false) {
  if (!safetyCheckHandler) return;
  if (onlyIfActive && State.safetyAlerts.length === 0 && State.activeTab !== 'safety') return;
  safetyCheckHandler();
}

function resetToSelectTool() {
  if (toolResetHandler) {
    toolResetHandler('select');
  }
}

// CORRIDOR GEOMETRY (TURF.JS)
export function createLegCorridor(p1, p2, portNM, stbdNM) {
  const bearing = calculateBearing(p1, p2);
  const portBearing = (bearing - 90 + 360) % 360;
  const stbdBearing = (bearing + 90) % 360;

  const p1Port = turf.destination(p1, portNM, portBearing, { units: 'nauticalmiles' }).geometry.coordinates;
  const p1Stbd = turf.destination(p1, stbdNM, stbdBearing, { units: 'nauticalmiles' }).geometry.coordinates;
  const p2Stbd = turf.destination(p2, stbdNM, stbdBearing, { units: 'nauticalmiles' }).geometry.coordinates;
  const p2Port = turf.destination(p2, portNM, portBearing, { units: 'nauticalmiles' }).geometry.coordinates;

  return turf.polygon([[p1Port, p1Stbd, p2Stbd, p2Port, p1Port]]);
}

// PARSE MARITIME COORDINATES FROM STRING (DD, DDM, and DMS)
export function parseCoordinateComponent(str, isLat) {
  if (typeof str !== 'string') return NaN;
  str = str.trim().toUpperCase();
  if (!str) return NaN;

  // 1. Plain decimal degrees (e.g. "13.435" or "-5.200")
  if (/^[+-]?\d+(?:\.\d+)?$/.test(str)) {
    const plainNum = parseFloat(str);
    return isFinite(plainNum) ? plainNum : NaN;
  }

  // 2. Degrees, Minutes, Seconds (e.g. 36° 05' 36" N or 005 12 00.5 W)
  const dmsMatch = str.match(
    /^([+-]?\d+)\s*(?:°|D|\s)\s*(\d+(?:\.\d+)?)\s*(?:'|M|\s)\s*(\d+(?:\.\d+)?)\s*(?:"|''|S)?\s*([NSEW])?$/i
  );
  if (dmsMatch) {
    const deg = parseFloat(dmsMatch[1]);
    const min = parseFloat(dmsMatch[2]);
    const sec = parseFloat(dmsMatch[3]);
    if (min >= 60 || sec >= 60) return NaN;
    let hem = dmsMatch[4] ? dmsMatch[4].toUpperCase() : null;
    if (!hem) hem = isLat ? (deg >= 0 ? 'N' : 'S') : (deg >= 0 ? 'E' : 'W');
    if (isLat && (hem === 'E' || hem === 'W')) return NaN;
    if (!isLat && (hem === 'N' || hem === 'S')) return NaN;
    let val = Math.abs(deg) + min / 60 + sec / 3600;
    if (hem === 'S' || hem === 'W' || deg < 0) val = -val;
    return val;
  }

  // 3. Degrees & Decimal Minutes or Degrees + Hemisphere (e.g. 13° 26.100' N or 13.435° N)
  const ddmMatch = str.match(
    /^([+-]?\d+(?:\.\d+)?)\s*[°*D]?\s*(?:([\d.]+)\s*['M]?\s*)?([NSEW])?$/i
  );
  if (ddmMatch) {
    const deg = parseFloat(ddmMatch[1]);
    const min = ddmMatch[2] ? parseFloat(ddmMatch[2]) : 0;
    if (min >= 60) return NaN;
    let hem = ddmMatch[3] ? ddmMatch[3].toUpperCase() : null;
    if (!hem) hem = isLat ? (deg >= 0 ? 'N' : 'S') : (deg >= 0 ? 'E' : 'W');
    if (isLat && (hem === 'E' || hem === 'W')) return NaN;
    if (!isLat && (hem === 'N' || hem === 'S')) return NaN;
    let val = Math.abs(deg) + min / 60;
    if (hem === 'S' || hem === 'W' || deg < 0) val = -val;
    return val;
  }

  // 4. Space-separated DDM fallback (e.g. "13 26.100 N")
  const spaceMatch = str.match(/^(\d+)\s+([\d.]+)\s*([NSEW])?$/i);
  if (spaceMatch) {
    const deg = parseFloat(spaceMatch[1]);
    const min = parseFloat(spaceMatch[2]) || 0;
    if (min >= 60) return NaN;
    const hem = spaceMatch[3] ? spaceMatch[3].toUpperCase() : (isLat ? 'N' : 'E');
    let val = deg + min / 60;
    if (hem === 'S' || hem === 'W') val = -val;
    return val;
  }

  return NaN;
}

// SHARED NAVIGATION SCHEDULE COMPUTATION (USED BY TABLE, INFO PANEL, EVALUATION & PRINT REPORT)
export function computePassage(
  waypoints = State.waypoints,
  departureTimeStr = State.currentScenario?.departureTime,
  fallbackSpeed = State.vessel?.serviceSpeed
) {
  let departureHour = 8;
  let departureMin = 0;
  if (typeof departureTimeStr === 'string' && departureTimeStr.includes(':')) {
    const parts = departureTimeStr.split(':');
    const h = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    if (!isNaN(h) && h >= 0 && h < 24) departureHour = h;
    if (!isNaN(m) && m >= 0 && m < 60) departureMin = m;
  }

  const list = Array.isArray(waypoints) ? waypoints : [];
  let totalDistNM = 0;
  let cumulativeHours = 0;
  const rows = [];

  for (let i = 0; i < list.length; i++) {
    const wp = list[i];
    const arrivalMinsFromMidnight = departureHour * 60 + departureMin + Math.round(cumulativeHours * 60);
    const etaDayOffset = Math.floor(arrivalMinsFromMidnight / 1440);
    const etaMod = ((arrivalMinsFromMidnight % 1440) + 1440) % 1440;
    const etaH = Math.floor(etaMod / 60);
    const etaM = etaMod % 60;
    const etaBase = `${etaH.toString().padStart(2, '0')}:${etaM.toString().padStart(2, '0')}`;
    const etaText = etaDayOffset > 0 ? `${etaBase} (+${etaDayOffset}d)` : etaBase;

    let courseDeg = null;
    let distanceNM = null;
    let legMinutes = 0;
    let legDurationText = '—';
    const speedKts = parseFloat(wp.speed) || parseFloat(fallbackSpeed) || 10.0;

    if (i < list.length - 1) {
      const nextWp = list[i + 1];
      const p1 = [wp.lon, wp.lat];
      const p2 = [nextWp.lon, nextWp.lat];
      distanceNM = calculateDistanceNM(p1, p2);
      totalDistNM += distanceNM;
      if (distanceNM >= 0.001) {
        courseDeg = calculateBearing(p1, p2);
      }
      const legHours = distanceNM / speedKts;
      cumulativeHours += legHours;
      legMinutes = Math.round(legHours * 60);
      const lh = Math.floor(legMinutes / 60);
      const lm = legMinutes % 60;
      legDurationText = `${lh.toString().padStart(2, '0')}h ${lm.toString().padStart(2, '0')}m`;
    }

    let turnAngleDeg = null;
    let turnDir = null;
    if (i > 0 && i < list.length - 1) {
      const prevWp = list[i - 1];
      const nextWp = list[i + 1];
      const prevDist = calculateDistanceNM([prevWp.lon, prevWp.lat], [wp.lon, wp.lat]);
      const nextDist = calculateDistanceNM([wp.lon, wp.lat], [nextWp.lon, nextWp.lat]);
      if (prevDist >= 0.001 && nextDist >= 0.001) {
        const inCrs = calculateBearing([prevWp.lon, prevWp.lat], [wp.lon, wp.lat]);
        const outCrs = calculateBearing([wp.lon, wp.lat], [nextWp.lon, nextWp.lat]);
        const signed = ((outCrs - inCrs + 540) % 360) - 180;
        turnAngleDeg = Math.abs(signed);
        if (turnAngleDeg >= 0.1) {
          turnDir = signed >= 0 ? 'STBD' : 'PORT';
        }
      }
    }

    rows.push({
      index: i,
      wp,
      courseDeg,
      courseText: courseDeg !== null ? `${courseDeg.toFixed(1).padStart(5, '0')}°` : '—',
      distanceNM,
      distText: distanceNM !== null ? `${distanceNM.toFixed(2)} NM` : '—',
      speedKts,
      legMinutes,
      legDurationText,
      etaText,
      etaDayOffset,
      turnAngleDeg,
      turnDir
    });
  }

  const totalMinutes = Math.round(cumulativeHours * 60);
  const finalMinsFromMidnight = departureHour * 60 + departureMin + totalMinutes;
  const finalDayOffset = Math.floor(finalMinsFromMidnight / 1440);
  const finalMod = ((finalMinsFromMidnight % 1440) + 1440) % 1440;
  const finalH = Math.floor(finalMod / 60);
  const finalM = finalMod % 60;
  const finalEtaBase = `${finalH.toString().padStart(2, '0')}:${finalM.toString().padStart(2, '0')}`;
  const finalEtaText = finalDayOffset > 0 ? `${finalEtaBase} (+${finalDayOffset}d)` : finalEtaBase;

  return {
    rows,
    totalDistNM,
    totalHours: cumulativeHours,
    totalMinutes,
    finalEtaText,
    finalDayOffset,
    departureHour,
    departureMin
  };
}

export const computeScheduleMetrics = computePassage;

// WAYPOINT SELECTION & SYNCHRONIZED PANEL
export function syncTableSelectionHighlight() {
  if (typeof document === 'undefined') return;
  const tbody = document.getElementById('passageTableBody');
  if (!tbody) return;
  tbody.querySelectorAll('tr[data-idx]').forEach((tr) => {
    const rowIdx = parseInt(tr.dataset.idx, 10);
    const isWpSelected = State.selectedWaypointIndex === rowIdx;
    const isLegEndpoint = State.selectedLegIndex !== null && (State.selectedLegIndex === rowIdx || State.selectedLegIndex + 1 === rowIdx);
    tr.classList.toggle('selected', isWpSelected || isLegEndpoint);
  });
}

export function selectWaypoint(index, options = {}) {
  const { flyTo = false, zoom = 13.5, scrollTable = false } = options;
  if (typeof index !== 'number' || index < 0 || index >= State.waypoints.length) {
    State.selectedWaypointIndex = null;
  } else {
    State.selectedWaypointIndex = index;
    State.selectedLegIndex = null;
  }

  updateRouteSelectionLayer();
  syncTableSelectionHighlight();
  renderSelectedWaypointPanel();

  if (State.selectedWaypointIndex !== null) {
    const wp = State.waypoints[State.selectedWaypointIndex];
    const map = getMap();
    if (flyTo && map && wp) {
      map.flyTo({ center: [wp.lon, wp.lat], zoom: Math.max(map.getZoom(), zoom) });
    }
    if (scrollTable && typeof document !== 'undefined') {
      const row = document.getElementById(`passage-row-${State.selectedWaypointIndex}`);
      if (row && typeof row.scrollIntoView === 'function') {
        row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    }
  }
}

export function selectLeg(legIndex, options = {}) {
  const { flyTo = false } = options;
  if (typeof legIndex !== 'number' || legIndex < 0 || legIndex >= State.waypoints.length - 1) {
    State.selectedLegIndex = null;
  } else {
    State.selectedLegIndex = legIndex;
    State.selectedWaypointIndex = null;
  }

  updateRouteSelectionLayer();
  syncTableSelectionHighlight();
  renderSelectedWaypointPanel();

  if (State.selectedLegIndex !== null && flyTo) {
    const wp1 = State.waypoints[State.selectedLegIndex];
    const wp2 = State.waypoints[State.selectedLegIndex + 1];
    const map = getMap();
    if (map && wp1 && wp2) {
      const midLon = (wp1.lon + wp2.lon) / 2;
      const midLat = (wp1.lat + wp2.lat) / 2;
      map.flyTo({ center: [midLon, midLat], zoom: Math.max(map.getZoom(), 12.5) });
    }
  }
}

export function clearSelection() {
  State.selectedWaypointIndex = null;
  State.selectedLegIndex = null;
  updateRouteSelectionLayer();
  syncTableSelectionHighlight();
  renderSelectedWaypointPanel();
}

export function renderSelectedWaypointPanel() {
  if (typeof document === 'undefined') return;
  const container = document.getElementById('selectedWpInfoPanel');
  if (!container) return;

  if (State.waypoints.length === 0) {
    container.innerHTML = `
      <div class="wp-inspector-empty">
        No route plotted yet. Use <strong>Plot Route Leg (Ctrl+R)</strong> or <strong>+ Add WP</strong> to start planning.
      </div>
    `;
    return;
  }

  const metrics = computeScheduleMetrics();

  if (State.selectedLegIndex !== null && State.selectedLegIndex >= 0 && State.selectedLegIndex < State.waypoints.length - 1) {
    const legIdx = State.selectedLegIndex;
    const rowInfo = metrics.rows[legIdx];
    const wp1 = State.waypoints[legIdx];
    const wp2 = State.waypoints[legIdx + 1];

    container.innerHTML = `
      <div class="wp-inspector-header">
        <div>
          <span class="wp-inspector-tag">LEG ${(legIdx + 1).toString().padStart(2, '0')} SELECTED</span>
          <strong class="wp-inspector-title">${escapeHtml(wp1.name)} &rarr; ${escapeHtml(wp2.name)}</strong>
        </div>
        <button type="button" class="btn btn-sm" id="wpInfoClearSelBtn" title="Clear Selection">Clear</button>
      </div>
      <div class="wp-inspector-grid">
        <div><span class="k">True Course:</span> <span class="v">${rowInfo.courseText}T</span></div>
        <div><span class="k">Leg Distance:</span> <span class="v">${rowInfo.distText}</span></div>
        <div><span class="k">Leg Speed:</span> <span class="v">${rowInfo.speedKts.toFixed(1)} kts</span></div>
        <div><span class="k">Steaming Time:</span> <span class="v">${rowInfo.legDurationText}</span></div>
        <div><span class="k">XTE Corridor:</span> <span class="v">P ${Number(wp1.xtePort)} / S ${Number(wp1.xteStbd)} NM</span></div>
        <div><span class="k">Next WP ETA:</span> <span class="v">${metrics.rows[legIdx + 1]?.etaText || '—'}</span></div>
      </div>
      <div class="wp-inspector-actions">
        <button type="button" class="btn btn-sm" id="wpInfoSelectFromBtn">Select ${escapeHtml(wp1.name)}</button>
        <button type="button" class="btn btn-sm" id="wpInfoSelectToBtn">Select ${escapeHtml(wp2.name)}</button>
      </div>
    `;

    container.querySelector('#wpInfoClearSelBtn')?.addEventListener('click', clearSelection);
    container.querySelector('#wpInfoSelectFromBtn')?.addEventListener('click', () => selectWaypoint(legIdx, { flyTo: true }));
    container.querySelector('#wpInfoSelectToBtn')?.addEventListener('click', () => selectWaypoint(legIdx + 1, { flyTo: true }));
    return;
  }

  const idx = State.selectedWaypointIndex;
  if (idx === null || idx < 0 || idx >= State.waypoints.length) {
    container.innerHTML = `
      <div class="wp-inspector-empty">
        <span><strong>${State.waypoints.length}</strong> WPs &middot; <strong>${Math.max(0, State.waypoints.length - 1)}</strong> Legs &middot; <strong>${metrics.totalDistNM.toFixed(2)} NM</strong>. Click any waypoint on the chart or row below to inspect &amp; resequence.</span>
      </div>
    `;
    return;
  }

  const wp = State.waypoints[idx];
  const rowInfo = metrics.rows[idx];
  const prevRow = idx > 0 ? metrics.rows[idx - 1] : null;
  const turnText = rowInfo.turnAngleDeg !== null
    ? `${rowInfo.turnAngleDeg.toFixed(1)}° ${rowInfo.turnDir || ''}`
    : '—';

  const locked = isRouteLocked(State);
  container.innerHTML = `
    <div class="wp-inspector-header">
      <div>
        <span class="wp-inspector-tag">WP ${(idx + 1).toString().padStart(2, '0')}</span>
        <strong class="wp-inspector-title">${escapeHtml(wp.name)}</strong>
      </div>
      <div style="display:flex; gap:4px; align-items:center;">
        <button type="button" class="btn btn-sm" id="wpInfoPrevBtn" ${idx === 0 ? 'disabled' : ''} title="Previous Waypoint">&lsaquo;</button>
        <button type="button" class="btn btn-sm" id="wpInfoNextBtn" ${idx >= State.waypoints.length - 1 ? 'disabled' : ''} title="Next Waypoint">&rsaquo;</button>
        <button type="button" class="btn btn-sm" id="wpInfoCenterBtn" title="Center chart on waypoint">Center</button>
      </div>
    </div>
    <div class="wp-inspector-coords font-mono">
      <div>DDM: <strong>${formatMaritimeCoord(wp.lat, wp.lon)}</strong></div>
      <div>WGS84: <span>${wp.lat.toFixed(5)}°, ${wp.lon.toFixed(5)}°</span></div>
    </div>
    <div class="wp-inspector-grid">
      <div><span class="k">Inbound:</span> <span class="v">${prevRow ? `${prevRow.courseText}T · ${prevRow.distText}` : 'Origin'}</span></div>
      <div><span class="k">Outbound:</span> <span class="v">${rowInfo.courseDeg !== null ? `${rowInfo.courseText}T · ${rowInfo.distText}` : 'Terminus'}</span></div>
      <div><span class="k">Turn Angle:</span> <span class="v">${turnText}</span></div>
      <div><span class="k">WP ETA:</span> <span class="v">${rowInfo.etaText}</span></div>
      <div><span class="k">Leg Speed:</span> <span class="v">${rowInfo.speedKts.toFixed(1)} kts (${rowInfo.legDurationText})</span></div>
      <div><span class="k">XTE (P / S):</span> <span class="v">${Number(wp.xtePort)} / ${Number(wp.xteStbd)} NM</span></div>
    </div>
    <div class="wp-inspector-actions">
      <button type="button" class="btn btn-sm" id="wpInfoMoveUpBtn" ${locked || idx === 0 ? 'disabled' : ''} title="Move earlier in sequence">Move Up</button>
      <button type="button" class="btn btn-sm" id="wpInfoMoveDownBtn" ${locked || idx >= State.waypoints.length - 1 ? 'disabled' : ''} title="Move later in sequence">Move Down</button>
      <button type="button" class="btn btn-sm" id="wpInfoInsertAfterBtn" ${locked ? 'disabled' : ''} title="Insert intermediate waypoint after this position">+ Split Leg</button>
      <button type="button" class="btn btn-sm" id="wpInfoDeleteBtn" ${locked ? 'disabled' : ''} style="color:var(--danger); border-color:color-mix(in srgb, var(--danger) 40%, var(--border-color));" title="Delete waypoint">Delete</button>
    </div>
  `;

  container.querySelector('#wpInfoPrevBtn')?.addEventListener('click', () => selectWaypoint(idx - 1, { flyTo: true, scrollTable: true }));
  container.querySelector('#wpInfoNextBtn')?.addEventListener('click', () => selectWaypoint(idx + 1, { flyTo: true, scrollTable: true }));
  container.querySelector('#wpInfoCenterBtn')?.addEventListener('click', () => selectWaypoint(idx, { flyTo: true }));
  container.querySelector('#wpInfoMoveUpBtn')?.addEventListener('click', () => moveWaypoint(idx, -1));
  container.querySelector('#wpInfoMoveDownBtn')?.addEventListener('click', () => moveWaypoint(idx, 1));
  container.querySelector('#wpInfoInsertAfterBtn')?.addEventListener('click', () => insertWaypointAfter(idx));
  container.querySelector('#wpInfoDeleteBtn')?.addEventListener('click', () => deleteWaypointByIndex(idx));
}

// WAYPOINT CRUD, SEQUENCING & UNIFIED ROUTE-EDITING PIPELINE
export function resequenceWaypoints() {
  State.waypoints.forEach((wp, i) => {
    if (/^WP\s*\d+$/i.test(String(wp.name || '').trim())) {
      wp.name = `WP ${(i + 1).toString().padStart(2, '0')}`;
    }
  });
}

/**
 * Single authoritative route mutation pipeline:
 * enforces submission lock -> snapshots undo state -> applies mutation ->
 * resequences waypoints -> updates map & table -> runs safety check -> persists session.
 */
export function commitRouteEdit(actionDescription, mutatorFn, options = {}) {
  if (!ensureRouteEditable(actionDescription)) return false;

  const preSnapshot = options.skipHistory ? null : (options.preSnapshot || createHistorySnapshot());
  const mutated = mutatorFn();
  if (mutated === false) return false;

  if (!options.skipResequence) {
    resequenceWaypoints();
  }

  if (State.selectedWaypointIndex !== null && State.selectedWaypointIndex >= State.waypoints.length) {
    State.selectedWaypointIndex = State.waypoints.length > 0 ? State.waypoints.length - 1 : null;
  }
  if (State.selectedLegIndex !== null && State.selectedLegIndex >= State.waypoints.length - 1) {
    State.selectedLegIndex = null;
  }

  if (!options.skipHistory && preSnapshot) {
    pushUndoSnapshot(preSnapshot);
  }

  renderRoute();
  if (options.tableAlreadyRendered) {
    updatePassageCalculations();
  } else {
    renderPassageTable();
  }
  triggerSafetyCheck(Boolean(options.onlyIfSafetyActive));
  saveActiveSession(State);
  return true;
}

export function deleteWaypointByIndex(index) {
  if (!ensureRouteEditable('delete waypoints')) return false;
  if (index < 0 || index >= State.waypoints.length) return false;
  let removed = null;
  const ok = commitRouteEdit('delete waypoints', () => {
    removed = State.waypoints.splice(index, 1)[0];
    return Boolean(removed);
  });
  if (ok && removed) {
    showToast(`Deleted waypoint ${removed.name}`, 'info');
  }
  return ok;
}

export function insertWaypointAt(insertIndex, newWp) {
  if (!ensureRouteEditable('insert waypoints')) return false;
  if (!newWp || !isFinite(Number(newWp.lat)) || !isFinite(Number(newWp.lon))) return false;
  const clampedIdx = Math.max(0, Math.min(State.waypoints.length, insertIndex));
  return commitRouteEdit('insert waypoints', () => {
    State.waypoints.splice(clampedIdx, 0, newWp);
    State.selectedWaypointIndex = clampedIdx;
    State.selectedLegIndex = null;
  });
}

export function moveWaypoint(index, direction) {
  if (!ensureRouteEditable('reorder waypoints')) return false;
  const targetIdx = index + direction;
  if (index < 0 || index >= State.waypoints.length || targetIdx < 0 || targetIdx >= State.waypoints.length) {
    return false;
  }
  let moved = null;
  const ok = commitRouteEdit('reorder waypoints', () => {
    [moved] = State.waypoints.splice(index, 1);
    State.waypoints.splice(targetIdx, 0, moved);
    State.selectedWaypointIndex = targetIdx;
    State.selectedLegIndex = null;
  });
  if (ok && moved) {
    showToast(`Moved ${moved.name} to position #${targetIdx + 1}`, 'info', 2000);
  }
  return ok;
}

export function reverseRouteOrder() {
  if (!ensureRouteEditable('reverse route order')) return false;
  if (State.waypoints.length < 2) {
    showToast('Need at least 2 waypoints to reverse route sequence.', 'info');
    return false;
  }
  const ok = commitRouteEdit('reverse route order', () => {
    State.waypoints.reverse();
    State.selectedWaypointIndex = null;
    State.selectedLegIndex = null;
  });
  if (ok) {
    showToast('Reversed waypoint sequence.', 'info', 2200);
  }
  return ok;
}

export function insertWaypointAfter(index) {
  if (!ensureRouteEditable('insert intermediate waypoints')) return false;
  if (index < 0 || index >= State.waypoints.length) return false;
  const wp = State.waypoints[index];
  let newLat;
  let newLon;
  if (index < State.waypoints.length - 1) {
    const nextWp = State.waypoints[index + 1];
    newLat = (wp.lat + nextWp.lat) / 2;
    newLon = (wp.lon + nextWp.lon) / 2;
  } else {
    newLat = wp.lat;
    newLon = Math.min(180, wp.lon + 0.02);
  }

  const safetyCfg = getAuthoritativeSafetyConfig(State);
  const newWp = {
    id: createUniqueId('wp'),
    name: `WP ${(index + 2).toString().padStart(2, '0')}`,
    lat: newLat,
    lon: newLon,
    speed: wp.speed || State.vessel.serviceSpeed || 10.0,
    xtePort: wp.xtePort || safetyCfg.defaultXte,
    xteStbd: wp.xteStbd || safetyCfg.defaultXte
  };
  const ok = insertWaypointAt(index + 1, newWp);
  if (ok) {
    showToast(`Inserted ${newWp.name} after WP ${(index + 1).toString().padStart(2, '0')}`, 'success', 2200);
  }
  return ok;
}

export function renderRoute() {
  const map = getMap();
  if (!map || !map.getSource('route-waypoints-source')) return;

  if (State.selectedWaypointIndex !== null && State.selectedWaypointIndex >= State.waypoints.length) {
    State.selectedWaypointIndex = State.waypoints.length > 0 ? State.waypoints.length - 1 : null;
  }
  if (State.selectedLegIndex !== null && State.selectedLegIndex >= State.waypoints.length - 1) {
    State.selectedLegIndex = null;
  }

  const wpFeatures = State.waypoints.map((wp, idx) => ({
    type: 'Feature',
    properties: {
      index: idx,
      id: wp.id,
      label: (idx + 1).toString().padStart(2, '0'),
      name: wp.name
    },
    geometry: {
      type: 'Point',
      coordinates: [wp.lon, wp.lat]
    }
  }));

  map.getSource('route-waypoints-source').setData({
    type: 'FeatureCollection',
    features: wpFeatures
  });

  const legFeatures = [];
  const corridorFeatures = [];

  for (let i = 0; i < State.waypoints.length - 1; i++) {
    const wp1 = State.waypoints[i];
    const wp2 = State.waypoints[i + 1];
    const p1 = [wp1.lon, wp1.lat];
    const p2 = [wp2.lon, wp2.lat];

    legFeatures.push({
      type: 'Feature',
      properties: {
        legIndex: i,
        from: wp1.name,
        to: wp2.name
      },
      geometry: {
        type: 'LineString',
        coordinates: [p1, p2]
      }
    });

    const corridor = createLegCorridor(p1, p2, wp1.xtePort, wp1.xteStbd);
    corridor.properties = { legIndex: i };
    corridorFeatures.push(corridor);
  }

  map.getSource('route-legs-source').setData({
    type: 'FeatureCollection',
    features: legFeatures
  });

  map.getSource('route-corridors-source').setData({
    type: 'FeatureCollection',
    features: corridorFeatures
  });

  updateRouteSelectionLayer();

  if (State.waypoints.length === 0 && typeof document !== 'undefined') {
    clearPlottingLine();
    const plottingHud = document.getElementById('plottingHud');
    if (plottingHud) plottingHud.style.display = 'none';
  }

  if (typeof document !== 'undefined') {
    const wpBadge = document.getElementById('wpCountBadge');
    if (wpBadge) wpBadge.textContent = State.waypoints.length;
  }
}

export function addWaypoint(lat, lon) {
  if (!ensureRouteEditable('add waypoints')) return false;
  const safetyCfg = getAuthoritativeSafetyConfig(State);
  let newWp = null;
  const ok = commitRouteEdit(
    'add waypoints',
    () => {
      const index = State.waypoints.length + 1;
      const lastWp = State.waypoints.length > 0 ? State.waypoints[State.waypoints.length - 1] : null;
      newWp = {
        id: createUniqueId('wp'),
        name: `WP ${index.toString().padStart(2, '0')}`,
        lat,
        lon,
        speed: lastWp ? lastWp.speed : (State.vessel.serviceSpeed || 10.0),
        xtePort: lastWp ? lastWp.xtePort : safetyCfg.defaultXte,
        xteStbd: lastWp ? lastWp.xteStbd : safetyCfg.defaultXte
      };
      State.waypoints.push(newWp);
      State.selectedWaypointIndex = State.waypoints.length - 1;
      State.selectedLegIndex = null;
    },
    { skipResequence: true }
  );
  if (ok && newWp) {
    showToast(`Plotted ${newWp.name} (${formatMaritimeLat(lat)}, ${formatMaritimeLon(lon)})`, 'success', 2000);
  }
  return ok;
}

export function addManualOffsetWaypoint() {
  if (!ensureRouteEditable('add waypoints')) return false;
  const map = getMap();
  if (!map) return false;
  const center = map.getCenter();
  let targetLat = center.lat;
  let targetLon = center.lng;

  if (State.waypoints.length > 0) {
    const collidesWithExisting = (lat, lon) => {
      const ptPx = map.project([lon, lat]);
      return State.waypoints.some(wp => {
        const wpPx = map.project([wp.lon, wp.lat]);
        const pxDist = Math.hypot(ptPx.x - wpPx.x, ptPx.y - wpPx.y);
        const degClose = Math.abs(lat - wp.lat) < 0.0005 && Math.abs(lon - wp.lon) < 0.0005;
        return pxDist < 12 || degClose;
      });
    };

    if (collidesWithExisting(targetLat, targetLon)) {
      const bounds = map.getBounds();
      const lonSpan = Math.abs(bounds.getEast() - bounds.getWest());
      const stepLon = lonSpan > 0
        ? Math.min(0.02, Math.max(0.002, Number((lonSpan * 0.08).toFixed(4))))
        : 0.02;

      const lastWp = State.waypoints[State.waypoints.length - 1];
      targetLat = lastWp.lat;
      targetLon = lastWp.lon + stepLon;

      let attempts = 0;
      while (collidesWithExisting(targetLat, targetLon) && attempts < 25) {
        targetLon += stepLon;
        attempts++;
      }

      if (targetLon > 180) {
        targetLon = lastWp.lon - stepLon;
      }
    }
  }

  return addWaypoint(targetLat, targetLon);
}

export function clearRoute() {
  if (!ensureRouteEditable('clear route')) return false;
  if (State.waypoints.length === 0 && (State.parallelIndexLines || []).length === 0) {
    showToast('Route is already empty.', 'info');
    return false;
  }
  const ok = commitRouteEdit(
    'clear route',
    () => {
      State.waypoints = [];
      State.parallelIndexLines = [];
      State.pendingPiLeg = null;
      State.selectedWaypointIndex = null;
      State.selectedLegIndex = null;
    },
    { skipResequence: true }
  );
  if (ok) {
    renderParallelIndexLines();
    clearPiPreview();
    showToast('Route & PI lines cleared. Press Ctrl+Z to Undo.', 'info');
  }
  return ok;
}

// PASSAGE PLAN TABLE & SCHEDULE CALCULATIONS
export function renderPassageTable() {
  if (typeof document === 'undefined') return;
  const map = getMap();
  const tbody = document.getElementById('passageTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (State.waypoints.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="9" style="text-align:center; padding:24px; color:var(--text-muted); font-size:11px;">
          No waypoints plotted. Select <strong>Plot Route Leg (Ctrl+R)</strong> or click <strong>Add WP</strong> to create a passage plan.
        </td>
      </tr>
    `;
    updatePassageCalculations();
    return;
  }

  const locked = isRouteLocked(State);
  State.waypoints.forEach((wp, idx) => {
    const tr = document.createElement('tr');
    tr.id = `passage-row-${idx}`;
    tr.dataset.idx = idx;

    tr.innerHTML = `
      <td style="font-weight:700; color:var(--text-primary); text-align:center;">${(idx + 1).toString().padStart(2, '0')}</td>
      <td>
        <input type="text" class="cell-input name-input" value="${escapeHtml(wp.name)}" data-idx="${idx}" data-field="name" title="Waypoint Name" style="width:78px;" ${locked ? 'disabled' : ''} />
      </td>
      <td>
        <div style="display:flex; flex-direction:column; gap:2px;">
          <input type="text" class="cell-input coord-input lat-input" value="${formatMaritimeLat(wp.lat)}" data-idx="${idx}" data-field="lat" title="Latitude (DD, DDM, or DMS)" style="width:105px; font-size:9.5px; padding:1px 3px;" ${locked ? 'disabled' : ''} />
          <input type="text" class="cell-input coord-input lon-input" value="${formatMaritimeLon(wp.lon)}" data-idx="${idx}" data-field="lon" title="Longitude (DD, DDM, or DMS)" style="width:105px; font-size:9.5px; padding:1px 3px;" ${locked ? 'disabled' : ''} />
        </div>
      </td>
      <td class="course-cell" style="font-weight:600; color:var(--text-primary);">—</td>
      <td class="dist-cell">—</td>
      <td>
        <input type="number" step="0.5" min="0.5" max="30" class="cell-input speed-input" style="width:44px;" value="${Number(wp.speed)}" data-idx="${idx}" data-field="speed" title="Leg Speed (kts)" ${locked ? 'disabled' : ''} />
      </td>
      <td>
        <div style="display:flex; align-items:center; gap:2px; font-size:9px; font-family:var(--font-mono);">
          <span style="color:var(--text-muted); font-size:8.5px;">P:</span>
          <input type="number" step="0.05" min="0.01" max="2.0" class="cell-input xte-input" style="width:36px; padding:1px 2px;" value="${Number(wp.xtePort)}" data-idx="${idx}" data-field="xtePort" title="Port XTE (NM)" ${locked ? 'disabled' : ''} />
          <span style="color:var(--text-muted); font-size:8.5px;">S:</span>
          <input type="number" step="0.05" min="0.01" max="2.0" class="cell-input xte-input" style="width:36px; padding:1px 2px;" value="${Number(wp.xteStbd)}" data-idx="${idx}" data-field="xteStbd" title="Starboard XTE (NM)" ${locked ? 'disabled' : ''} />
        </div>
      </td>
      <td class="eta-cell" style="font-weight:700; color:var(--text-primary);">08:00</td>
      <td style="text-align:center;">
        <div style="display:flex; align-items:center; justify-content:center; gap:1px;">
          <button type="button" class="row-action-btn move-wp-up-btn" data-idx="${idx}" ${locked || idx === 0 ? 'disabled' : ''} title="Move Up">&uarr;</button>
          <button type="button" class="row-action-btn move-wp-down-btn" data-idx="${idx}" ${locked || idx === State.waypoints.length - 1 ? 'disabled' : ''} title="Move Down">&darr;</button>
          <button type="button" class="row-action-btn delete-wp-btn" data-idx="${idx}" ${locked ? 'disabled' : ''} title="Delete Waypoint">&times;</button>
        </div>
      </td>
    `;

    tr.addEventListener('click', (e) => {
      if (e.target.tagName !== 'INPUT' && !e.target.closest('.row-action-btn')) {
        selectWaypoint(idx, { flyTo: !!map, zoom: 14 });
      }
    });

    tbody.appendChild(tr);
  });

  wireTableInputs();
  syncTableSelectionHighlight();
  updatePassageCalculations();
}

export function wireTableInputs() {
  const tbody = document.getElementById('passageTableBody');
  if (!tbody) return;
  const locked = isRouteLocked(State);

  const attachHistoryTracker = (input) => {
    let focusSnapshot = null;
    let focusCommitted = false;

    input.addEventListener('focus', () => {
      if (isRouteLocked(State)) {
        input.blur();
        return;
      }
      focusSnapshot = createHistorySnapshot();
      focusCommitted = false;
      const idx = parseInt(input.dataset.idx, 10);
      if (!isNaN(idx)) {
        selectWaypoint(idx, { flyTo: false });
      }
    });

    input.addEventListener('blur', () => {
      focusSnapshot = null;
      focusCommitted = false;
    });

    return () => {
      if (focusSnapshot && !focusCommitted && !isRouteLocked(State)) {
        pushUndoSnapshot(focusSnapshot);
        focusCommitted = true;
      }
    };
  };

  tbody.querySelectorAll('.cell-input').forEach(inp => {
    inp.disabled = locked;
  });

  tbody.querySelectorAll('.coord-input').forEach(input => {
    const commitHistoryOnce = attachHistoryTracker(input);
    const handleCoordEdit = () => {
      if (!ensureRouteEditable('edit waypoint coordinates')) return;
      const idx = parseInt(input.dataset.idx, 10);
      const field = input.dataset.field;
      const val = input.value.trim();
      const isLat = field === 'lat';
      const parsed = parseCoordinateComponent(val, isLat);

      if (!isNaN(parsed)) {
        if (isLat) {
          if (parsed >= -90 && parsed <= 90) {
            if (State.waypoints[idx].lat !== parsed) commitHistoryOnce();
            State.waypoints[idx].lat = parsed;
            input.classList.remove('invalid');
          } else {
            input.classList.add('invalid');
            return;
          }
        } else {
          if (parsed >= -180 && parsed <= 180) {
            if (State.waypoints[idx].lon !== parsed) commitHistoryOnce();
            State.waypoints[idx].lon = parsed;
            input.classList.remove('invalid');
          } else {
            input.classList.add('invalid');
            return;
          }
        }

        renderRoute();
        updatePassageCalculations();
        triggerSafetyCheck(true);
        saveActiveSession(State);
      } else {
        input.classList.add('invalid');
      }
    };

    input.addEventListener('input', handleCoordEdit);
    input.addEventListener('change', () => {
      if (isRouteLocked(State)) return;
      handleCoordEdit();
      const idx = parseInt(input.dataset.idx, 10);
      const wp = State.waypoints[idx];
      if (!wp) return;
      input.classList.remove('invalid');
      if (input.dataset.field === 'lat') {
        input.value = formatMaritimeLat(wp.lat);
      } else {
        input.value = formatMaritimeLon(wp.lon);
      }
    });
  });

  tbody.querySelectorAll('.speed-input').forEach(input => {
    const commitHistoryOnce = attachHistoryTracker(input);
    const handleSpeedEdit = () => {
      if (!ensureRouteEditable('edit leg speed')) return;
      const idx = parseInt(input.dataset.idx, 10);
      const val = parseFloat(input.value);
      if (!isNaN(val) && val > 0 && val <= 50) {
        input.classList.remove('invalid');
        if (State.waypoints[idx].speed !== val) commitHistoryOnce();
        State.waypoints[idx].speed = val;
        updatePassageCalculations();
        saveActiveSession(State);
      } else {
        input.classList.add('invalid');
      }
    };
    input.addEventListener('input', handleSpeedEdit);
    input.addEventListener('change', () => {
      if (isRouteLocked(State)) return;
      handleSpeedEdit();
      const idx = parseInt(input.dataset.idx, 10);
      const wp = State.waypoints[idx];
      if (!wp) return;
      input.classList.remove('invalid');
      input.value = wp.speed;
    });
  });

  tbody.querySelectorAll('.xte-input').forEach(input => {
    const commitHistoryOnce = attachHistoryTracker(input);
    const handleXteEdit = () => {
      if (!ensureRouteEditable('edit XTE corridor')) return;
      const idx = parseInt(input.dataset.idx, 10);
      const field = input.dataset.field;
      const val = parseFloat(input.value);
      if (!isNaN(val) && val > 0 && val <= 5.0) {
        input.classList.remove('invalid');
        if (field === 'xtePort' && State.waypoints[idx].xtePort !== val) {
          commitHistoryOnce();
          State.waypoints[idx].xtePort = val;
        }
        if (field === 'xteStbd' && State.waypoints[idx].xteStbd !== val) {
          commitHistoryOnce();
          State.waypoints[idx].xteStbd = val;
        }
        renderRoute();
        updatePassageCalculations();
        triggerSafetyCheck(true);
        saveActiveSession(State);
      } else {
        input.classList.add('invalid');
      }
    };
    input.addEventListener('input', handleXteEdit);
    input.addEventListener('change', () => {
      if (isRouteLocked(State)) return;
      handleXteEdit();
      const idx = parseInt(input.dataset.idx, 10);
      const field = input.dataset.field;
      const wp = State.waypoints[idx];
      if (!wp) return;
      input.classList.remove('invalid');
      input.value = field === 'xtePort' ? wp.xtePort : wp.xteStbd;
    });
  });

  tbody.querySelectorAll('.name-input').forEach(input => {
    const commitHistoryOnce = attachHistoryTracker(input);
    input.addEventListener('input', () => {
      if (!ensureRouteEditable('rename waypoints')) return;
      const idx = parseInt(input.dataset.idx, 10);
      if (State.waypoints[idx].name !== input.value) {
        commitHistoryOnce();
        State.waypoints[idx].name = input.value;
        renderRoute();
        renderSelectedWaypointPanel();
        saveActiveSession(State);
      }
    });
  });

  tbody.querySelectorAll('.move-wp-up-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.dataset.idx, 10);
      moveWaypoint(idx, -1);
    });
  });

  tbody.querySelectorAll('.move-wp-down-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.dataset.idx, 10);
      moveWaypoint(idx, 1);
    });
  });

  tbody.querySelectorAll('.delete-wp-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.dataset.idx, 10);
      deleteWaypointByIndex(idx);
    });
  });
}

export function updatePassageCalculations() {
  const metrics = computePassage();

  if (State.waypoints.length === 0) {
    updatePassageSummary(0, 0, metrics.departureHour, metrics.departureMin);
    renderSelectedWaypointPanel();
    return;
  }

  if (typeof document === 'undefined') return;
  metrics.rows.forEach((rowInfo) => {
    const row = document.getElementById(`passage-row-${rowInfo.index}`);
    if (!row) return;

    const courseCell = row.querySelector('.course-cell');
    const distCell = row.querySelector('.dist-cell');
    const etaCell = row.querySelector('.eta-cell');

    if (courseCell) courseCell.textContent = rowInfo.courseText;
    if (distCell) distCell.textContent = rowInfo.distText;
    if (etaCell) etaCell.textContent = rowInfo.etaText;
  });

  updatePassageSummary(metrics.totalDistNM, metrics.totalMinutes, metrics.departureHour, metrics.departureMin, metrics.finalEtaText);
  renderSelectedWaypointPanel();
}

export function updatePassageSummary(totalDist, totalMinutes, departureHour = 8, departureMin = 0, preformattedEta = null) {
  if (typeof document === 'undefined') return;
  const totalDistEl = document.getElementById('totalDistVal');
  const totalTimeEl = document.getElementById('totalTimeVal');
  const finalEtaEl = document.getElementById('finalEtaVal');
  if (totalDistEl) totalDistEl.textContent = `${totalDist.toFixed(2)} NM`;
  const totalH = Math.floor(totalMinutes / 60);
  const totalM = totalMinutes % 60;
  if (totalTimeEl) totalTimeEl.textContent = `${totalH.toString().padStart(2, '0')}h ${totalM.toString().padStart(2, '0')}m`;

  if (finalEtaEl) {
    if (preformattedEta) {
      finalEtaEl.textContent = preformattedEta;
    } else {
      const finalEtaTotalMins = departureHour * 60 + departureMin + totalMinutes;
      const finalH = Math.floor((finalEtaTotalMins / 60) % 24);
      const finalM = Math.floor(finalEtaTotalMins % 60);
      finalEtaEl.textContent = `${finalH.toString().padStart(2, '0')}:${finalM.toString().padStart(2, '0')}`;
    }
  }
}
