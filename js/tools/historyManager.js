/**
 * js/tools/historyManager.js
 * Snapshot-based Undo/Redo history stack for waypoints, No-Go areas, and tactical nav markers.
 */

import {
  State,
  isRouteLocked,
  ensureRouteEditable,
  showToast
} from '../state.js';

let historyRestoreHandler = null;

export function setHistoryRestoreHandler(fn) {
  historyRestoreHandler = fn;
}

export function createHistorySnapshot() {
  return {
    waypoints: JSON.parse(JSON.stringify(State.waypoints)),
    noGoAreas: JSON.parse(JSON.stringify(State.noGoAreas)),
    navMarkers: JSON.parse(JSON.stringify(State.navMarkers)),
    parallelIndexLines: JSON.parse(JSON.stringify(State.parallelIndexLines || [])),
    selectedWaypointIndex: State.selectedWaypointIndex
  };
}

export function updateHistoryButtons() {
  if (typeof document === 'undefined') return;
  const locked = isRouteLocked(State);
  const undoBtn = document.getElementById('undoBtn');
  const redoBtn = document.getElementById('redoBtn');
  if (undoBtn) {
    undoBtn.disabled = locked || State.undoStack.length === 0;
  }
  if (redoBtn) {
    redoBtn.disabled = locked || State.redoStack.length === 0;
  }
}

export function pushUndoSnapshot(snapshot = null) {
  if (isRouteLocked(State)) return false;
  const snap = snapshot || createHistorySnapshot();
  State.undoStack.push(snap);
  if (State.undoStack.length > State.maxHistorySize) {
    State.undoStack.shift();
  }
  State.redoStack = [];
  updateHistoryButtons();
  return true;
}

export function restoreHistorySnapshot(snapshot) {
  if (!ensureRouteEditable('restore planning history')) return false;
  if (!snapshot) return false;
  State.waypoints = JSON.parse(JSON.stringify(snapshot.waypoints || []));
  State.noGoAreas = JSON.parse(JSON.stringify(snapshot.noGoAreas || []));
  State.navMarkers = JSON.parse(JSON.stringify(snapshot.navMarkers || []));
  State.parallelIndexLines = JSON.parse(JSON.stringify(snapshot.parallelIndexLines || []));
  State.selectedWaypointIndex =
    typeof snapshot.selectedWaypointIndex === 'number' &&
    snapshot.selectedWaypointIndex >= 0 &&
    snapshot.selectedWaypointIndex < State.waypoints.length
      ? snapshot.selectedWaypointIndex
      : null;
  State.selectedLegIndex = null;
  State.pendingPiLeg = null;

  if (typeof historyRestoreHandler === 'function') {
    historyRestoreHandler(snapshot);
  }
  updateHistoryButtons();
  return true;
}

export function performUndo() {
  if (!ensureRouteEditable('undo route changes')) return false;
  if (State.undoStack.length === 0) return false;
  const currentSnapshot = createHistorySnapshot();
  const prevSnapshot = State.undoStack.pop();
  State.redoStack.push(currentSnapshot);
  restoreHistorySnapshot(prevSnapshot);
  showToast('Undid last planning change', 'info', 1800);
  return true;
}

export function performRedo() {
  if (!ensureRouteEditable('redo route changes')) return false;
  if (State.redoStack.length === 0) return false;
  const currentSnapshot = createHistorySnapshot();
  const nextSnapshot = State.redoStack.pop();
  State.undoStack.push(currentSnapshot);
  restoreHistorySnapshot(nextSnapshot);
  showToast('Redid planning change', 'info', 1800);
  return true;
}
