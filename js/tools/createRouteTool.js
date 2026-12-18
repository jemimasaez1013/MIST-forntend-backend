/**
 * js/tools/createRouteTool.js
 * Persistent Create Route tool: continuous multi-waypoint plotting on left-click,
 * 5px duplicate click-distance guard, rubber-band leg preview, and explicit exit via Esc/right-click/toolbar.
 */

import {
  State,
  isRouteLocked,
  ensureRouteEditable,
  calculateBearing,
  calculateDistanceNM,
  showToast
} from '../state.js';

import {
  getMap,
  updatePlottingLine,
  clearPlottingLine
} from '../chartEngine.js';

let createRouteCallbacks = {
  addWaypoint: null,
  setTool: null
};

export function setCreateRouteCallbacks(callbacks = {}) {
  createRouteCallbacks = { ...createRouteCallbacks, ...callbacks };
}

export function isWithinMinClickDistance(clickPoint, wp, minPx = 5) {
  const map = getMap();
  if (!map || !clickPoint || !wp) return false;
  const wpPx = map.project([wp.lon, wp.lat]);
  return Math.hypot(clickPoint.x - wpPx.x, clickPoint.y - wpPx.y) < minPx;
}

export function activateCreateRouteTool(map) {
  if (!ensureRouteEditable('plot route waypoints')) {
    if (typeof createRouteCallbacks.setTool === 'function') {
      createRouteCallbacks.setTool('select');
    }
    return;
  }
  if (!map) return;
  map.getCanvas().style.cursor = 'crosshair';
  if (map.doubleClickZoom) {
    map.doubleClickZoom.disable();
  }
}

export function deactivateCreateRouteTool(map) {
  clearPlottingLine();
  const plottingHud = document.getElementById('plottingHud');
  if (plottingHud) plottingHud.style.display = 'none';
  if (map && map.doubleClickZoom) {
    map.doubleClickZoom.enable();
  }
}

export function handleCreateRouteClick(e) {
  if (!ensureRouteEditable('plot waypoints')) return false;
  if (!e || !e.lngLat) return false;
  const { lng, lat } = e.lngLat;
  const lastWp = State.waypoints.length > 0 ? State.waypoints[State.waypoints.length - 1] : null;
  if (lastWp && isWithinMinClickDistance(e.point, lastWp, 5)) {
    return false;
  }
  if (typeof createRouteCallbacks.addWaypoint === 'function') {
    createRouteCallbacks.addWaypoint(lat, lng);
    return true;
  }
  return false;
}

export function handleCreateRouteMouseMove(lng, lat) {
  if (isRouteLocked(State)) {
    const hud = document.getElementById('plottingHud');
    if (hud) hud.style.display = 'none';
    clearPlottingLine();
    return;
  }
  if (State.activeTool === 'create-route' && State.waypoints.length > 0) {
    const lastWp = State.waypoints[State.waypoints.length - 1];
    const p1 = [lastWp.lon, lastWp.lat];
    const p2 = [lng, lat];
    const dist = calculateDistanceNM(p1, p2);
    const brg = calculateBearing(p1, p2);

    const hud = document.getElementById('plottingHud');
    const readout = document.getElementById('plotBearingDist');
    if (hud) hud.style.display = 'flex';
    if (readout) readout.textContent = `${brg.toFixed(1)}°T · ${dist.toFixed(2)} NM`;

    updatePlottingLine(p1, p2);
  } else {
    const hud = document.getElementById('plottingHud');
    if (hud) hud.style.display = 'none';
  }
}

export function exitCreateRouteTool(notify = true) {
  if (typeof createRouteCallbacks.setTool === 'function') {
    createRouteCallbacks.setTool('select');
  } else {
    State.activeTool = 'select';
    deactivateCreateRouteTool(getMap());
  }
  clearPlottingLine();
  if (notify) {
    showToast('Stopped plotting. You can move the chart again.', 'info');
  }
}
