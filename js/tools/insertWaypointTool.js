/**
 * js/tools/insertWaypointTool.js
 * Insert Waypoint tool: snaps new waypoints onto an existing route leg within 2.5 NM,
 * guards against near-endpoint duplicates, and preserves Undo/Redo history.
 */

import {
  State,
  turf,
  isRouteLocked,
  ensureRouteEditable,
  calculateDistanceNM,
  createUniqueId,
  showToast
} from '../state.js';

import {
  getMap,
  updateInsertPreview,
  clearInsertPreview
} from '../chartEngine.js';

let insertWaypointCallbacks = {
  addWaypoint: null,
  insertWaypointAt: null,
  resetToSelectTool: null
};

export function setInsertWaypointCallbacks(callbacks = {}) {
  insertWaypointCallbacks = { ...insertWaypointCallbacks, ...callbacks };
}

export function activateInsertWaypointTool(map) {
  if (!ensureRouteEditable('insert waypoints')) {
    if (typeof insertWaypointCallbacks.resetToSelectTool === 'function') {
      insertWaypointCallbacks.resetToSelectTool();
    }
    return;
  }
  if (!map) return;
  map.getCanvas().style.cursor = 'copy';
  clearInsertPreview();
}

export function deactivateInsertWaypointTool() {
  clearInsertPreview();
}

export function handleInsertWaypointMouseMove(coord) {
  if (isRouteLocked(State) || State.activeTool !== 'insert-wp' || State.waypoints.length < 2) {
    clearInsertPreview();
    return;
  }

  const pt = turf.point(coord);
  let nearestLegIdx = -1;
  let minDistance = Infinity;
  let snappedCoord = null;

  for (let i = 0; i < State.waypoints.length - 1; i++) {
    const p1 = [State.waypoints[i].lon, State.waypoints[i].lat];
    const p2 = [State.waypoints[i + 1].lon, State.waypoints[i + 1].lat];
    if (calculateDistanceNM(p1, p2) < 0.001) continue;
    const legLine = turf.lineString([p1, p2]);
    const dist = turf.pointToLineDistance(pt, legLine, { units: 'nauticalmiles' });
    if (dist < minDistance) {
      minDistance = dist;
      nearestLegIdx = i;
      snappedCoord = turf.nearestPointOnLine(legLine, pt).geometry.coordinates;
    }
  }

  if (nearestLegIdx !== -1 && minDistance < 2.5 && snappedCoord) {
    updateInsertPreview(snappedCoord, `INSERT IN LEG ${(nearestLegIdx + 1).toString().padStart(2, '0')}`);
  } else {
    clearInsertPreview();
  }
}

export function attachInsertWaypointEvents(map) {
  if (!map) return;
  map.on('mouseenter', 'route-legs-line', () => {
    if (State.activeTool === 'insert-wp' && !isRouteLocked(State)) {
      map.getCanvas().style.cursor = 'copy';
    }
  });
  map.on('mouseleave', 'route-legs-line', () => {
    if (State.activeTool === 'insert-wp' && !isRouteLocked(State)) {
      map.getCanvas().style.cursor = 'copy';
    }
  });
}

export function handleInsertWaypointClick(coord, clickPoint = null) {
  if (!ensureRouteEditable('insert waypoints')) return false;
  const map = getMap();
  if (State.waypoints.length < 2) {
    const lastWp = State.waypoints.length > 0 ? State.waypoints[State.waypoints.length - 1] : null;
    if (map && clickPoint && lastWp) {
      const lastPx = map.project([lastWp.lon, lastWp.lat]);
      if (Math.hypot(clickPoint.x - lastPx.x, clickPoint.y - lastPx.y) < 5) {
        return false;
      }
    }
    if (typeof insertWaypointCallbacks.addWaypoint === 'function') {
      insertWaypointCallbacks.addWaypoint(coord[1], coord[0]);
    }
    if (typeof insertWaypointCallbacks.resetToSelectTool === 'function') {
      insertWaypointCallbacks.resetToSelectTool();
    }
    showToast('Added waypoint to passage plan', 'info');
    return true;
  }

  const pt = turf.point(coord);
  let nearestLegIdx = -1;
  let minDistance = Infinity;

  for (let i = 0; i < State.waypoints.length - 1; i++) {
    const p1 = [State.waypoints[i].lon, State.waypoints[i].lat];
    const p2 = [State.waypoints[i + 1].lon, State.waypoints[i + 1].lat];
    if (calculateDistanceNM(p1, p2) < 0.001) continue;
    const legLine = turf.lineString([p1, p2]);
    const dist = turf.pointToLineDistance(pt, legLine, { units: 'nauticalmiles' });

    if (dist < minDistance) {
      minDistance = dist;
      nearestLegIdx = i;
    }
  }

  if (nearestLegIdx !== -1 && minDistance < 2.5) {
    const p1 = [State.waypoints[nearestLegIdx].lon, State.waypoints[nearestLegIdx].lat];
    const p2 = [State.waypoints[nearestLegIdx + 1].lon, State.waypoints[nearestLegIdx + 1].lat];
    const legLine = turf.lineString([p1, p2]);
    const snapped = turf.nearestPointOnLine(legLine, pt);
    const snappedCoord = snapped.geometry.coordinates;

    if (map) {
      const snappedPx = map.project(snappedCoord);
      const p1Px = map.project(p1);
      const p2Px = map.project(p2);
      if (
        Math.hypot(snappedPx.x - p1Px.x, snappedPx.y - p1Px.y) < 5 ||
        Math.hypot(snappedPx.x - p2Px.x, snappedPx.y - p2Px.y) < 5
      ) {
        showToast('Click further along the route leg (away from existing waypoints) to insert', 'warning');
        return false;
      }
    }

    const parentWp = State.waypoints[nearestLegIdx];
    const newWp = {
      id: createUniqueId('wp'),
      name: `WP ${(nearestLegIdx + 2).toString().padStart(2, '0')}`,
      lat: snappedCoord[1],
      lon: snappedCoord[0],
      speed: parentWp.speed || State.vessel.serviceSpeed || 10.0,
      xtePort: parentWp.xtePort || State.defaultXte,
      xteStbd: parentWp.xteStbd || State.defaultXte
    };

    if (typeof insertWaypointCallbacks.insertWaypointAt === 'function') {
      insertWaypointCallbacks.insertWaypointAt(nearestLegIdx + 1, newWp);
    }
    if (typeof insertWaypointCallbacks.resetToSelectTool === 'function') {
      insertWaypointCallbacks.resetToSelectTool();
    }
    showToast(`Inserted ${newWp.name} into Leg ${nearestLegIdx + 1}`, 'success');
    return true;
  } else {
    showToast('Click near an existing route leg line to insert a waypoint', 'warning');
    return false;
  }
}
