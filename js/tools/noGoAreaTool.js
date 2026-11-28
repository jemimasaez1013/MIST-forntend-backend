/**
 * js/tools/noGoAreaTool.js
 * No-Go Hazard Area polygon drawing tool: interactive vertex collection, double-click/Enter
 * polygon closing, modal labeling, Turf.js safety polygon storage, and Undo/Redo integration.
 */

import {
  State,
  turf,
  isRouteLocked,
  ensureRouteEditable,
  createUniqueId,
  showToast
} from '../state.js';

import {
  getMap,
  renderNoGoAreas,
  renderInProgressNoGo
} from '../chartEngine.js';

import { saveActiveSession } from '../persistenceManager.js';
import { pushUndoSnapshot } from './historyManager.js';

let noGoToolCallbacks = {
  triggerSafetyCheck: null,
  resetToSelectTool: null,
  inspectNoGo: null
};

export function setNoGoToolCallbacks(callbacks = {}) {
  noGoToolCallbacks = { ...noGoToolCallbacks, ...callbacks };
}

export function activateNoGoTool(map) {
  if (!ensureRouteEditable('draw No-Go areas')) {
    if (typeof noGoToolCallbacks.resetToSelectTool === 'function') {
      noGoToolCallbacks.resetToSelectTool();
    }
    return;
  }
  if (!map) return;
  map.getCanvas().style.cursor = 'crosshair';
  if (map.doubleClickZoom) {
    map.doubleClickZoom.disable();
  }
}

export function deactivateNoGoTool(map) {
  if (map && map.doubleClickZoom) {
    map.doubleClickZoom.enable();
  }
}

export function handleNoGoClick(coord, clickPoint = null) {
  const map = getMap();
  const verts = State.currentNoGoVertices;
  if (verts.length === 0 && clickPoint && typeof noGoToolCallbacks.inspectNoGo === 'function') {
    if (noGoToolCallbacks.inspectNoGo(clickPoint, coord)) {
      return;
    }
  }
  if (!ensureRouteEditable('draw No-Go areas')) return;
  if (verts.length > 0) {
    const prev = verts[verts.length - 1];
    if (map && clickPoint) {
      const prevPx = map.project(prev);
      if (Math.hypot(clickPoint.x - prevPx.x, clickPoint.y - prevPx.y) < 6) {
        return;
      }
    } else if (Math.abs(coord[0] - prev[0]) < 1e-6 && Math.abs(coord[1] - prev[1]) < 1e-6) {
      return;
    }
  }
  State.currentNoGoVertices.push(coord);
  renderInProgressNoGo(State.currentNoGoVertices);
  showToast(`Vertex ${State.currentNoGoVertices.length} added. Double-click or press Enter to close.`, 'info', 1800);
}

export function handleNoGoMouseMove(coord) {
  if (isRouteLocked(State) || State.activeTool !== 'no-go' || State.currentNoGoVertices.length === 0) return;
  renderInProgressNoGo(State.currentNoGoVertices, coord);
}

export function finishNoGoArea() {
  if (!ensureRouteEditable('create No-Go areas')) return;
  const deduped = [];
  State.currentNoGoVertices.forEach((v) => {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(v[0] - prev[0], v[1] - prev[1]) > 1e-6) {
      deduped.push(v);
    }
  });
  if (deduped.length < 3) {
    showToast('A No-Go hazard area requires at least 3 distinct vertices', 'warning');
    State.currentNoGoVertices = [];
    renderNoGoAreas();
    return;
  }

  State.pendingNoGoVertices = [...deduped];
  const nogoModal = document.getElementById('nogoModal');
  const defaultName = `NO-GO HAZARD ${State.noGoAreas.length + 1}`;
  const nameInput = document.getElementById('nogoNameInput');
  const descInput = document.getElementById('nogoDescInput');
  if (nameInput) nameInput.value = defaultName;
  if (descInput) descInput.value = 'Shallow reef / Submerged pinnacle / Restricted foul ground';
  if (nogoModal) nogoModal.classList.add('active');
}

export function confirmSaveNoGo() {
  if (!ensureRouteEditable('save No-Go areas')) return;
  if (!State.pendingNoGoVertices || State.pendingNoGoVertices.length < 3) return;

  pushUndoSnapshot();
  const closed = [...State.pendingNoGoVertices, State.pendingNoGoVertices[0]];
  const poly = turf.polygon([closed]);
  const nameEl = document.getElementById('nogoNameInput');
  const descEl = document.getElementById('nogoDescInput');
  const name = (nameEl ? nameEl.value.trim() : '') || `NO-GO HAZARD ${State.noGoAreas.length + 1}`;
  const desc = (descEl ? descEl.value.trim() : '') || 'Restricted Hazard Area';

  const nogoId = createUniqueId('nogo');
  State.noGoAreas.push({
    id: nogoId,
    name,
    desc,
    polygon: poly,
    feature: {
      type: 'Feature',
      properties: { id: nogoId, name, desc },
      geometry: { type: 'Polygon', coordinates: [closed] }
    }
  });

  State.pendingNoGoVertices = null;
  State.currentNoGoVertices = [];
  renderNoGoAreas();
  const nogoModal = document.getElementById('nogoModal');
  if (nogoModal) nogoModal.classList.remove('active');
  saveActiveSession(State);
  if (typeof noGoToolCallbacks.resetToSelectTool === 'function') {
    noGoToolCallbacks.resetToSelectTool();
  }
  showToast(`Created restricted No-Go Area: "${name}"`, 'danger');

  if (State.waypoints.length >= 2 && typeof noGoToolCallbacks.triggerSafetyCheck === 'function') {
    noGoToolCallbacks.triggerSafetyCheck(false);
  }
}

export function cancelNoGoArea() {
  State.pendingNoGoVertices = null;
  State.currentNoGoVertices = [];
  renderNoGoAreas();
  const nogoModal = document.getElementById('nogoModal');
  if (nogoModal) nogoModal.classList.remove('active');
  if (typeof noGoToolCallbacks.resetToSelectTool === 'function') {
    noGoToolCallbacks.resetToSelectTool();
  }
}

export function deleteNoGoArea(id) {
  if (!ensureRouteEditable('delete No-Go areas')) return false;
  pushUndoSnapshot();
  State.noGoAreas = State.noGoAreas.filter(ng => ng.id !== id);
  renderNoGoAreas();
  saveActiveSession(State);
  showToast('No-Go hazard area deleted', 'info');
  if (State.waypoints.length >= 2 && typeof noGoToolCallbacks.triggerSafetyCheck === 'function') {
    noGoToolCallbacks.triggerSafetyCheck(false);
  }
  return true;
}
