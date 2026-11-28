/**
 * js/tools/navMarkerTool.js
 * Tactical Nav Marker tool: Abort Point / Wheel Over / Pilot Station pin placement,
 * modal confirmation, deletion, and Undo/Redo snapshot recording.
 */

import {
  State,
  ensureRouteEditable,
  createUniqueId,
  showToast
} from '../state.js';

import { renderNavMarkers } from '../chartEngine.js';
import { saveActiveSession } from '../persistenceManager.js';
import { pushUndoSnapshot } from './historyManager.js';

let navMarkerToolCallbacks = {
  resetToSelectTool: null
};

export function setNavMarkerToolCallbacks(callbacks = {}) {
  navMarkerToolCallbacks = { ...navMarkerToolCallbacks, ...callbacks };
}

export function activateNavMarkerTool(map) {
  if (!ensureRouteEditable('place tactical nav markers')) {
    if (typeof navMarkerToolCallbacks.resetToSelectTool === 'function') {
      navMarkerToolCallbacks.resetToSelectTool();
    }
    return;
  }
  if (!map) return;
  map.getCanvas().style.cursor = 'crosshair';
}

export function handleNavMarkerClick(coord) {
  if (!ensureRouteEditable('place tactical nav markers')) return;
  State.pendingMarkerCoord = coord;
  const labelEl = document.getElementById('markerLabelInput');
  if (labelEl) labelEl.value = '';
  const markerModal = document.getElementById('markerModal');
  if (markerModal) markerModal.classList.add('active');
}

export function confirmSaveNavMarker() {
  if (!ensureRouteEditable('save tactical nav markers')) return;
  if (!State.pendingMarkerCoord) return;
  pushUndoSnapshot();
  const typeEl = document.getElementById('markerTypeSelect');
  const labelEl = document.getElementById('markerLabelInput');
  const type = typeEl ? typeEl.value : 'Abort Point';
  const notes = labelEl ? labelEl.value.trim() : '';
  const markerName = notes ? `${type}: ${notes}` : type;
  const markerId = createUniqueId('marker');

  State.navMarkers.push({
    type: 'Feature',
    properties: { id: markerId, name: markerName, markerType: type },
    geometry: { type: 'Point', coordinates: State.pendingMarkerCoord }
  });

  renderNavMarkers();
  const markerModal = document.getElementById('markerModal');
  if (markerModal) markerModal.classList.remove('active');
  State.pendingMarkerCoord = null;
  saveActiveSession(State);
  if (typeof navMarkerToolCallbacks.resetToSelectTool === 'function') {
    navMarkerToolCallbacks.resetToSelectTool();
  }
  showToast(`Placed Tactical Nav Marker: "${markerName}"`, 'info');
}

export function cancelNavMarker() {
  State.pendingMarkerCoord = null;
  if (typeof document !== 'undefined') {
    const markerModal = document.getElementById('markerModal');
    if (markerModal) markerModal.classList.remove('active');
  }
  if (typeof navMarkerToolCallbacks.resetToSelectTool === 'function') {
    navMarkerToolCallbacks.resetToSelectTool();
  }
}

export function deleteNavMarker(id, name) {
  if (!ensureRouteEditable('remove tactical nav markers')) return false;
  pushUndoSnapshot();
  if (id) {
    State.navMarkers = State.navMarkers.filter(m => m.properties.id !== id);
  } else {
    State.navMarkers = State.navMarkers.filter(m => m.properties.name !== name);
  }
  renderNavMarkers();
  saveActiveSession(State);
  showToast(`Removed marker "${name}"`, 'info');
  return true;
}
