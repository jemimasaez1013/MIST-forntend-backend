/**
 * js/tools/deleteWaypointTool.js
 * Delete Waypoint tool: single-click waypoint deletion, automatic resequencing,
 * passage table synchronization, and Undo/Redo snapshot support.
 */

import {
  State,
  isRouteLocked,
  ensureRouteEditable
} from '../state.js';

import { getMap } from '../chartEngine.js';

let deleteWaypointCallbacks = {
  deleteWaypointByIndex: null,
  resetToSelectTool: null
};

export function setDeleteWaypointCallbacks(callbacks = {}) {
  deleteWaypointCallbacks = { ...deleteWaypointCallbacks, ...callbacks };
}

export function activateDeleteWaypointTool(map) {
  if (!ensureRouteEditable('delete waypoints')) {
    if (typeof deleteWaypointCallbacks.resetToSelectTool === 'function') {
      deleteWaypointCallbacks.resetToSelectTool();
    }
    return;
  }
  if (!map) return;
  map.getCanvas().style.cursor = 'not-allowed';
}

export function deleteWaypoint(index) {
  if (!ensureRouteEditable('delete waypoints')) return false;
  if (typeof deleteWaypointCallbacks.deleteWaypointByIndex === 'function') {
    return deleteWaypointCallbacks.deleteWaypointByIndex(index);
  }
  return false;
}

export function handleDeleteWaypointClick(e) {
  if (!ensureRouteEditable('delete waypoints')) return false;
  const map = getMap();
  if (!map || !e || !e.point) return false;
  const features = map.queryRenderedFeatures(e.point, {
    layers: ['route-waypoints-circles', 'route-waypoints-labels']
  });
  if (features.length > 0) {
    const idx = Number(features[0].properties.index);
    return deleteWaypoint(idx);
  }
  return false;
}

export function attachDeleteWaypointEvents(map) {
  if (!map) return;
  ['route-waypoints-circles', 'route-waypoints-labels'].forEach((layerId) => {
    map.on('mouseenter', layerId, () => {
      if (State.activeTool === 'delete-wp' && !isRouteLocked(State)) {
        map.getCanvas().style.cursor = 'pointer';
      }
    });
    map.on('mouseleave', layerId, () => {
      if (State.activeTool === 'delete-wp' && !isRouteLocked(State)) {
        map.getCanvas().style.cursor = 'not-allowed';
      }
    });
  });
}
