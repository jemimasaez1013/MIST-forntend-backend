/**
 * js/app.js
 * Application composition root: bootstrap, centralized hook/callback wiring,
 * left toolbar & drawer event bindings, interaction dispatcher, S-52 toggles,
 * session recovery, and submission-locked tool gating.
 */

import { EMPTY_SCENARIO } from './data/staticChartData.js';

import {
  State,
  isRouteLocked,
  ensureRouteEditable,
  setToastHandler
} from './state.js';

import { showToast } from './ui/toastUI.js';
import {
  setLeftSidebarCollapsed as setToolbarCollapsed,
  toggleLeftSidebar as toggleToolbarCollapsed,
  setActiveToolButton,
  syncSidebarPanelIndicators as syncToolbarPanelIndicators,
  wireToolbarEvents
} from './ui/toolbarUI.js';
import {
  isDrawerOpen,
  switchDrawerTab as switchDrawerTabUI,
  setSafetyFilterActive,
  scrollToScheduleTarget,
  wireDrawerEvents,
  wireChartInspectorEvents,
  openChartInspectorModal,
  closeChartInspectorModal,
  isChartInspectorOpen,
  refreshChartInspector
} from './ui/drawerUI.js';

import {
  getMap,
  initMap,
  applyDepthRecolor,
  applyDisplayCategory,
  clearPlottingLine,
  fitRouteInView,
  updateZoomLimitIndicator,
  renderNoGoAreas,
  renderNavMarkers,
  renderParallelIndexLines,
  clearPiPreview,
  setZoomButtonHandlers
} from './chartEngine.js';

import {
  loadLatestRecoverableSession,
  saveActiveSession,
  loadActiveChart,
  listSessionRecords,
  buildSessionBackupDocument,
  importSessionRecords
} from './persistenceManager.js';
import { initPersistence, getStorageInfo } from './storage/persistenceBootstrap.js';
import { getBackupStatus } from './storage/serverBackupBridge.js';
import { loadSettings, setSetting } from './storage/settingsStore.js';
import {
  openLibraryModal,
  closeLibraryModal,
  wireLibraryEvents
} from './ui/libraryUI.js';

import {
  setSafetyCheckHandler,
  setToolResetHandler,
  renderRoute,
  addWaypoint,
  addManualOffsetWaypoint,
  insertWaypointAt,
  deleteWaypointByIndex,
  clearRoute,
  renderPassageTable,
  updatePassageCalculations,
  selectWaypoint,
  selectLeg,
  moveWaypoint,
  reverseRouteOrder,
  renderSelectedWaypointPanel
} from './scheduleManager.js';

import {
  setHistoryRestoreHandler,
  updateHistoryButtons,
  performUndo,
  performRedo
} from './tools/historyManager.js';

import {
  setSelectPanCallbacks,
  activateSelectPanTool,
  activateEditWaypointTool,
  activateCoordInspectTool,
  activateFeatureInspectTool,
  handleSelectClick,
  handleCoordInspectClick,
  inspectChartPoint,
  inspectNoGoAtPoint,
  attachSelectPanEvents
} from './tools/selectPanTool.js';

import {
  setCreateRouteCallbacks,
  activateCreateRouteTool,
  deactivateCreateRouteTool,
  handleCreateRouteClick,
  handleCreateRouteMouseMove,
  exitCreateRouteTool,
  isWithinMinClickDistance
} from './tools/createRouteTool.js';

import {
  setInsertWaypointCallbacks,
  activateInsertWaypointTool,
  deactivateInsertWaypointTool,
  attachInsertWaypointEvents,
  handleInsertWaypointClick,
  handleInsertWaypointMouseMove
} from './tools/insertWaypointTool.js';

import {
  setDeleteWaypointCallbacks,
  activateDeleteWaypointTool,
  handleDeleteWaypointClick,
  attachDeleteWaypointEvents
} from './tools/deleteWaypointTool.js';

import {
  isMeasureTool,
  activateMeasureTool,
  clearMeasureTool,
  handleMeasureClick,
  handleMeasureMouseMove
} from './tools/measureTool.js';

import {
  setNoGoToolCallbacks,
  activateNoGoTool,
  deactivateNoGoTool,
  handleNoGoClick,
  handleNoGoMouseMove,
  finishNoGoArea,
  confirmSaveNoGo,
  cancelNoGoArea
} from './tools/noGoAreaTool.js';

import {
  setNavMarkerToolCallbacks,
  activateNavMarkerTool,
  handleNavMarkerClick,
  confirmSaveNavMarker,
  cancelNavMarker
} from './tools/navMarkerTool.js';

import {
  setPiLineCallbacks,
  activatePiLineTool,
  deactivatePiLineTool,
  handlePiLineClick,
  handlePiLineMouseMove,
  cancelPendingPiLine
} from './tools/piLineTool.js';

import {
  setSafetyTabSwitchHandler,
  runAutomatedSafetyCheck,
  renderSafetyAlerts
} from './validationEngine.js';

import {
  setSafetySetupHandler,
  openSafetySetupModal,
  wireUkcModalEvents
} from './safetySetup.js';

import {
  setScenarioUiHooks,
  applyScenario,
  restoreSessionRecord,
  populateScenarioModal,
  wireScenarioAndChartEvents,
  applyLocalScenarioPackage,
  applyCustomChart,
  buildLocalScenarioPackage,
  validateTraineeDetails,
  syncAssessStepper
} from './scenarioManager.js';

import {
  setAssessmentToolResetHandler,
  applySubmissionLockUI,
  startAssessmentTimer,
  syncTimerFromClock,
  startCountdownTimer,
  updateTimerDisplay,
  handleTimerToggleClick,
  wireExportAndAssessmentEvents,
  applyRubric
} from './assessmentManager.js';

setToastHandler(showToast);

const MUTATING_TOOLS = new Set([
  'add-wp',
  'create-route',
  'insert-wp',
  'delete-wp',
  'edit-wp',
  'no-go',
  'marker',
  'pi-line'
]);

// Register decoupled module hooks in single composition root
setSafetyCheckHandler(runAutomatedSafetyCheck);
setSafetySetupHandler(runAutomatedSafetyCheck);
setToolResetHandler((tool) => setTool(tool));
setAssessmentToolResetHandler((tool) => setTool(tool));
setSafetyTabSwitchHandler((tabName) => switchDrawerTab(tabName));

setHistoryRestoreHandler(() => {
  renderRoute();
  renderNoGoAreas();
  renderNavMarkers();
  renderParallelIndexLines();
  clearPiPreview();
  renderPassageTable();
  renderSelectedWaypointPanel();
  runAutomatedSafetyCheck();
  saveActiveSession(State);
});

setScenarioUiHooks({
  updateTimerDisplay,
  syncTimerFromClock,
  onSubmissionReset: () => applySubmissionLockUI(false),
  onSessionRestoredLocked: () => applySubmissionLockUI(true)
});

// LEFT TOOLBAR & RIGHT DRAWER PRESENTATION COORDINATION
let activeInspectorPanelKey = null;
let activeSchedulePanelKey = 'wp-list';
let activeSafetyPanelKey = 'route-review';

function getMapResizeCallback() {
  return () => {
    const m = getMap();
    if (m) m.resize();
  };
}

export function setLeftSidebarCollapsed(collapsed) {
  setToolbarCollapsed(collapsed, { onResize: getMapResizeCallback() });
}

export function toggleLeftSidebar() {
  return toggleToolbarCollapsed({ onResize: getMapResizeCallback() });
}

export function syncSidebarPanelIndicators() {
  syncToolbarPanelIndicators({
    isInspectorOpen: isChartInspectorOpen(),
    isDrawerOpen: isDrawerOpen(),
    activeTab: State.activeTab,
    activeInspectorPanelKey,
    activeSchedulePanelKey,
    activeSafetyPanelKey
  });
}

export function switchDrawerTab(tabName = 'briefing') {
  switchDrawerTabUI(tabName, {
    onResize: getMapResizeCallback(),
    onTabChanged: (nextTab) => {
      State.activeTab = nextTab;
      syncSidebarPanelIndicators();
    }
  });
}

setSelectPanCallbacks({
  renderRoute,
  updatePassageCalculations,
  selectWaypoint,
  selectLeg,
  addWaypoint,
  moveWaypoint,
  deleteWaypoint: deleteWaypointByIndex,
  switchDrawerTab,
  openCoordInspector: (coord) => {
    activeInspectorPanelKey = 'objects';
    openChartInspectorModal({ section: 'coord', lat: coord?.lat, lon: coord?.lon });
    syncSidebarPanelIndicators();
  },
  triggerSafetyCheck: (onlyIfActive = true) => {
    if (onlyIfActive && State.safetyAlerts.length === 0 && State.activeTab !== 'safety') return;
    runAutomatedSafetyCheck();
  }
});

// TOOLBAR STATE HANDLER (with submission lock enforcement)
export function setTool(toolName) {
  let resolvedTool = toolName || 'select';
  if (MUTATING_TOOLS.has(resolvedTool) && !ensureRouteEditable('use route or hazard editing tools')) {
    resolvedTool = 'select';
  }

  const prevTool = State.activeTool;
  const map = getMap();
  State.activeTool = resolvedTool;
  setActiveToolButton(resolvedTool);

  if (!isMeasureTool(resolvedTool) || (isMeasureTool(prevTool) && prevTool !== resolvedTool)) {
    clearMeasureTool();
  }
  if (resolvedTool !== 'create-route') {
    deactivateCreateRouteTool(map);
  }
  if (resolvedTool !== 'insert-wp') {
    deactivateInsertWaypointTool();
  }
  if (resolvedTool !== 'no-go') {
    deactivateNoGoTool(map);
  }
  if (resolvedTool !== 'pi-line') {
    deactivatePiLineTool(map);
  }

  if (!map) return;
  if (map.dragPan && typeof map.dragPan.enable === 'function') {
    map.dragPan.enable();
  }

  switch (resolvedTool) {
    case 'add-wp':
      map.getCanvas().style.cursor = 'crosshair';
      showToast('Add Waypoint mode: Left-click chart to plot a waypoint (Esc or Right-click to exit).', 'info', 2400);
      break;
    case 'create-route':
      activateCreateRouteTool(map);
      break;
    case 'insert-wp':
      activateInsertWaypointTool(map);
      break;
    case 'delete-wp':
      activateDeleteWaypointTool(map);
      break;
    case 'edit-wp':
      activateEditWaypointTool(map);
      showToast('Edit / Select Waypoint mode: Click or drag waypoints on the chart to modify.', 'info', 2400);
      break;
    case 'coord-inspect':
      activateCoordInspectTool(map);
      showToast('Coordinate Inspection: Click anywhere on the chart to inspect WGS84 coordinates.', 'info', 2400);
      break;
    case 'measure-dist':
      activateMeasureTool(map, 'distance');
      break;
    case 'measure-brg':
      activateMeasureTool(map, 'bearing');
      break;
    case 'measure':
      activateMeasureTool(map, 'both');
      break;
    case 'inspect-feature':
      activateFeatureInspectTool(map);
      showToast('Chart Feature Inspection: Click any depth area, wreck, buoy, TSS, or landmass.', 'info', 2400);
      break;
    case 'no-go':
      activateNoGoTool(map);
      break;
    case 'marker':
      activateNavMarkerTool(map);
      break;
    case 'pi-line':
      activatePiLineTool(map);
      break;
    case 'select':
    default:
      activateSelectPanTool(map);
      break;
  }
}

// Wire tool callbacks into app.js composition root
setNoGoToolCallbacks({
  inspectNoGo: inspectNoGoAtPoint,
  resetToSelectTool: () => setTool('select'),
  triggerSafetyCheck: (onlyIfActive = true) => {
    if (onlyIfActive && State.safetyAlerts.length === 0 && State.activeTab !== 'safety') return;
    runAutomatedSafetyCheck();
  }
});

setNavMarkerToolCallbacks({
  resetToSelectTool: () => setTool('select')
});

setPiLineCallbacks({
  resetToSelectTool: () => setTool('select')
});

setCreateRouteCallbacks({
  addWaypoint,
  setTool
});

setInsertWaypointCallbacks({
  addWaypoint,
  insertWaypointAt,
  resetToSelectTool: () => setTool('select')
});

setDeleteWaypointCallbacks({
  deleteWaypointByIndex,
  resetToSelectTool: () => setTool('select')
});

function ensureSafeToolForPanel() {
  if (State.activeTool !== 'select' && State.activeTool !== 'edit-wp') {
    setTool('select');
  }
}

export function openSidebarPanel(panelKey) {
  ensureSafeToolForPanel();

  const closeInspectorIfOpen = () => {
    closeChartInspectorModal();
    activeInspectorPanelKey = null;
  };

  switch (panelKey) {
    case 'library':
      closeInspectorIfOpen();
      openLibraryModal();
      break;

    case 'layers':
      activeInspectorPanelKey = 'layers';
      openChartInspectorModal({ section: 'layers' });
      break;

    case 'objects':
      activeInspectorPanelKey = 'objects';
      openChartInspectorModal({ section: 'objects', filter: 'all' });
      break;

    case 'hazards':
      activeInspectorPanelKey = 'hazards';
      runAutomatedSafetyCheck();
      openChartInspectorModal({ section: 'objects', filter: 'hazards' });
      break;

    case 'warnings': {
      closeInspectorIfOpen();
      activeSafetyPanelKey = 'warnings';
      runAutomatedSafetyCheck();
      const hasWarnings = State.safetyAlerts.some(a => a.severity === 'WARNING');
      const targetFilter = hasWarnings ? 'warning' : 'all';
      State.activeSafetyFilter = targetFilter;
      setSafetyFilterActive(targetFilter);
      renderSafetyAlerts();
      switchDrawerTab('safety');
      break;
    }

    case 'wp-list':
      closeInspectorIfOpen();
      activeSchedulePanelKey = 'wp-list';
      switchDrawerTab('schedule');
      scrollToScheduleTarget('passageTable');
      break;

    case 'route-info':
      closeInspectorIfOpen();
      activeSchedulePanelKey = 'route-info';
      if (State.waypoints.length > 0 && State.selectedWaypointIndex === null && State.selectedLegIndex === null) {
        selectWaypoint(0, { flyTo: false, scrollTable: false });
      } else {
        renderSelectedWaypointPanel();
      }
      switchDrawerTab('schedule');
      scrollToScheduleTarget('selectedWpInfoPanel');
      break;

    case 'route-review':
    default: {
      closeInspectorIfOpen();
      activeSafetyPanelKey = 'route-review';
      State.activeSafetyFilter = 'all';
      setSafetyFilterActive('all');
      runAutomatedSafetyCheck();
      switchDrawerTab('safety');
      break;
    }
  }
  syncSidebarPanelIndicators();
}

// INTERACTION DISPATCHER (CLICKS, DRAGS, HOTKEYS)
export function setupInteractions() {
  const map = getMap();
  if (!map) return;

  map.on('click', (e) => {
    const { lng, lat } = e.lngLat;

    switch (State.activeTool) {
      case 'coord-inspect':
        handleCoordInspectClick(e);
        break;

      case 'add-wp': {
        if (!ensureRouteEditable('add waypoints')) {
          setTool('select');
          break;
        }
        const lastWp = State.waypoints.length > 0 ? State.waypoints[State.waypoints.length - 1] : null;
        if (lastWp && isWithinMinClickDistance(e.point, lastWp, 5)) {
          break;
        }
        addWaypoint(lat, lng);
        break;
      }

      case 'create-route':
        handleCreateRouteClick(e);
        break;

      case 'insert-wp':
        handleInsertWaypointClick([lng, lat], e.point);
        break;

      case 'delete-wp':
        handleDeleteWaypointClick(e);
        break;

      case 'edit-wp':
        handleSelectClick(e);
        break;

      case 'measure-dist':
      case 'measure-brg':
      case 'measure':
        handleMeasureClick(lng, lat);
        break;

      case 'inspect-feature':
        inspectChartPoint(e, true);
        break;

      case 'no-go':
        handleNoGoClick([lng, lat], e.point);
        break;

      case 'marker':
        handleNavMarkerClick([lng, lat]);
        break;

      case 'pi-line':
        handlePiLineClick(e);
        break;

      case 'select':
      default:
        handleSelectClick(e);
        break;
    }
  });

  map.on('mousemove', (e) => {
    const { lng, lat } = e.lngLat;
    if (State.activeTool === 'create-route') {
      handleCreateRouteMouseMove(lng, lat);
    } else if (State.activeTool === 'insert-wp') {
      handleInsertWaypointMouseMove([lng, lat]);
    } else if (isMeasureTool(State.activeTool)) {
      handleMeasureMouseMove(lng, lat);
    } else if (State.activeTool === 'no-go') {
      handleNoGoMouseMove([lng, lat]);
    } else if (State.activeTool === 'pi-line') {
      handlePiLineMouseMove(e);
    }
  });

  map.on('dblclick', (e) => {
    if (State.activeTool === 'no-go') {
      e.preventDefault();
      finishNoGoArea();
    } else if (State.activeTool === 'create-route') {
      e.preventDefault();
    }
  });

  map.on('contextmenu', (e) => {
    e.preventDefault();
    if (State.activeTool === 'create-route') {
      exitCreateRouteTool(true);
    } else if (State.activeTool === 'pi-line') {
      cancelPendingPiLine(!State.pendingPiLeg);
    } else if (isMeasureTool(State.activeTool)) {
      clearMeasureTool();
    } else if (State.activeTool === 'no-go') {
      cancelNoGoArea();
    } else if (
      State.activeTool === 'add-wp' ||
      State.activeTool === 'coord-inspect' ||
      State.activeTool === 'edit-wp' ||
      State.activeTool === 'inspect-feature'
    ) {
      setTool('select');
    }
  });

  attachSelectPanEvents(map);
  attachDeleteWaypointEvents(map);
  attachInsertWaypointEvents(map);

  // KEYBOARD SHORTCUTS (including Undo/Redo, guarded when submitted)
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA') return;

    const keyLower = (e.key || '').toLowerCase();

    if ((e.ctrlKey || e.metaKey) && keyLower === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        performRedo();
      } else {
        performUndo();
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && keyLower === 'y') {
      e.preventDefault();
      performRedo();
      return;
    }

    if (e.key === 'Escape') {
      const openModalIds = [
        'reportModal',
        'assessmentModal',
        'submitConfirmModal',
        'chartInspectorModal',
        'libraryModal',
        'ukcModal',
        'nogoModal',
        'markerModal'
      ];
      const activeModalId = openModalIds.find((id) =>
        document.getElementById(id)?.classList.contains('active')
      );
      if (activeModalId) {
        if (activeModalId === 'nogoModal') {
          cancelNoGoArea();
        } else if (activeModalId === 'markerModal') {
          cancelNavMarker();
        } else if (activeModalId === 'libraryModal') {
          closeLibraryModal();
        } else if (activeModalId === 'chartInspectorModal') {
          closeChartInspectorModal();
          activeInspectorPanelKey = null;
          syncSidebarPanelIndicators();
        } else {
          document.getElementById(activeModalId)?.classList.remove('active');
        }
        return;
      }

      const prevTool = State.activeTool;
      setTool('select');
      clearPlottingLine();
      clearMeasureTool();
      if (prevTool === 'no-go') cancelNoGoArea();
      if (prevTool === 'create-route') showToast('Exited Create Route mode (Select / Pan active)', 'info');
      if (prevTool === 'pi-line') showToast('Exited Parallel Index (PI) mode (Select / Pan active)', 'info');
      if (prevTool === 'add-wp' || prevTool === 'edit-wp' || prevTool === 'coord-inspect' || prevTool === 'inspect-feature') {
        showToast('Returned to Select / Pan mode', 'info');
      }
    } else if (e.key === 'Enter') {
      if (State.activeTool === 'no-go') finishNoGoArea();
    } else if ((e.ctrlKey || e.metaKey) && keyLower === 'r') {
      e.preventDefault();
      setTool('create-route');
    } else if (keyLower === 'w' && !e.ctrlKey && !e.metaKey) {
      setTool('add-wp');
    } else if (keyLower === 'e' && !e.ctrlKey && !e.metaKey) {
      setTool('edit-wp');
    } else if (keyLower === 'i' && !e.ctrlKey && !e.metaKey) {
      setTool('insert-wp');
    } else if (e.key === 'Delete') {
      setTool('delete-wp');
    } else if (keyLower === 'm' && !e.ctrlKey && !e.metaKey) {
      setTool('measure-dist');
    } else if (keyLower === 'b' && !e.ctrlKey && !e.metaKey) {
      setTool('measure-brg');
    } else if (keyLower === 'c' && !e.ctrlKey && !e.metaKey) {
      setTool('coord-inspect');
    } else if (keyLower === 'k' && !e.ctrlKey && !e.metaKey) {
      setTool('inspect-feature');
    } else if (keyLower === 'l' && !e.ctrlKey && !e.metaKey) {
      openSidebarPanel('layers');
    } else if (keyLower === 'o' && !e.ctrlKey && !e.metaKey) {
      openSidebarPanel('objects');
    } else if (keyLower === 'h' && !e.ctrlKey && !e.metaKey) {
      openSidebarPanel('hazards');
    } else if (keyLower === 'n' && !e.ctrlKey && !e.metaKey) {
      setTool('no-go');
    } else if (keyLower === 'p' && !e.ctrlKey && !e.metaKey) {
      setTool('marker');
    } else if (keyLower === 'x' && !e.ctrlKey && !e.metaKey) {
      setTool('pi-line');
    } else if (keyLower === 'f' && !e.ctrlKey && !e.metaKey) {
      fitRouteInView();
    } else if ((e.key === '+' || e.key === '=') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const { isScenarioLocked, maxZoom } = State.activeMapConstraints || {};
      if (isScenarioLocked && map.getZoom() >= maxZoom - 0.06) {
        updateZoomLimitIndicator('max');
      } else {
        map.zoomIn({ duration: 220 });
      }
    } else if ((e.key === '-' || e.key === '_') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      const { isScenarioLocked, minZoom } = State.activeMapConstraints || {};
      if (isScenarioLocked && map.getZoom() <= minZoom + 0.06) {
        updateZoomLimitIndicator('min');
      } else {
        map.zoomOut({ duration: 220 });
      }
    }
  });
}

export function openBriefingDrawer() {
  populateScenarioModal(State.currentScenario || EMPTY_SCENARIO);
  switchDrawerTab('briefing');
}

export function startPlanningTimerAndPlot() {
  if (!State.currentScenario?.isLoaded) {
    showToast('Upload a valid local scenario .json file first.', 'warning');
    switchDrawerTab('briefing');
    return;
  }

  if (isRouteLocked(State)) {
    applySubmissionLockUI(true);
    showToast('This scenario has already been submitted and locked.', 'info', 2800);
    switchDrawerTab('export');
    return;
  }

  const alreadyRunning = State.session?.status === 'in_progress' && Boolean(State.session?.startedAtMs);
  if (!alreadyRunning && !validateTraineeDetails()) {
    switchDrawerTab('briefing');
    showToast('Enter the trainee name and student ID first.', 'warning', 3000);
    return;
  }

  startAssessmentTimer({ forceStart: true });
  startCountdownTimer();
  populateScenarioModal(State.currentScenario);
  syncAssessStepper();
  switchDrawerTab('schedule');
  setTool('create-route');
  showToast('Timer started. Left-click chart to plot waypoints (Right-click or Esc to exit).', 'success', 3200);
}

// MAP ZOOM ACTIONS (respect scenario zoom limits and show the limit indicator)
function zoomInAction() {
  const map = getMap();
  if (!map) return;
  const { isScenarioLocked, maxZoom } = State.activeMapConstraints || {};
  if (isScenarioLocked && map.getZoom() >= maxZoom - 0.06) {
    updateZoomLimitIndicator('max');
  } else {
    map.zoomIn({ duration: 220 });
  }
}

function zoomOutAction() {
  const map = getMap();
  if (!map) return;
  const { isScenarioLocked, minZoom } = State.activeMapConstraints || {};
  const before = map.getZoom();
  if (isScenarioLocked && before <= minZoom + 0.06) {
    updateZoomLimitIndicator('min');
    return;
  }
  map.zoomOut({ duration: 220 });
  // The chart-coverage bounds can stop zooming out before minZoom: show the limit then too
  setTimeout(() => {
    if (isScenarioLocked && Math.abs(map.getZoom() - before) < 0.01) updateZoomLimitIndicator('min');
  }, 300);
}

// JSON LIBRARY BRIDGE (apply library items to the running app)
function applyLibraryItem(kind, content, title) {
  if (kind === 'scenarios') {
    return applyLocalScenarioPackage(content, title).ok;
  }
  if (kind === 'rubrics') {
    if (!content || !Array.isArray(content.criteria)) {
      showToast('Invalid rubric: missing "criteria" array.', 'danger');
      return false;
    }
    const res = applyRubric(content);
    return !(res && res.ok === false);
  }
  if (kind === 'charts') {
    return applyCustomChart(content, title);
  }
  return false;
}

function getCurrentLibraryContent(kind) {
  if (kind === 'scenarios') {
    if (!State.currentScenario?.isLoaded) return { reason: 'Load a scenario first, then save it to the library.' };
    return {
      content: buildLocalScenarioPackage(State.currentScenario, State.rubric, State.chartData),
      fileName: `${State.currentScenario.scenarioId || 'scenario'}.json`
    };
  }
  if (kind === 'rubrics') {
    if (!State.rubric) return { reason: 'No rubric is applied right now.' };
    return { content: State.rubric, fileName: `${State.rubric.rubricId || 'rubric'}.json` };
  }
  if (kind === 'charts') {
    if (!State.chartData?.features?.length) return { reason: 'No chart is loaded.' };
    return {
      content: { ...State.chartData, name: State.chartMeta?.name || 'Chart' },
      fileName: `${State.chartMeta?.name || 'chart'}.geojson`
    };
  }
  return { reason: 'Unknown library section.' };
}

function applySavedDisplaySettings() {
  const settings = loadSettings();
  if (settings.palette) {
    document.querySelector(`#paletteControl button[data-palette="${settings.palette}"]`)?.click();
  }
  if (settings.displayCategory) {
    document.querySelector(`#displayCategoryControl button[data-cat="${settings.displayCategory}"]`)?.click();
  }
}

// DOM EVENT WIRING & INITIALIZATION
window.addEventListener('DOMContentLoaded', () => {
  let writeErrorShown = false;
  const persistenceReady = initPersistence({
    onWriteError: (err) => {
      if (writeErrorShown) return;
      writeErrorShown = true;
      showToast(`Saving to browser storage failed: ${err?.message || err}. Export a JSON backup from the Library.`, 'danger', 7000);
    }
  }).then((info) => {
    if (info.restoredFromServer > 0) {
      showToast(`Restored ${info.restoredFromServer} session(s) from the server backup.`, 'info', 4000);
    }
    return info;
  });

  initMap(() => persistenceReady.then(() => {
    setupInteractions();
    applySavedDisplaySettings();

    // Read before any applyScenario() call, which clears the saved chart for built-in charts.
    const savedChart = loadActiveChart();
    const recovered = loadLatestRecoverableSession();
    const hasRecoverableContent = Boolean(
      recovered && (
        recovered.isSubmitted ||
        recovered.startedAtMs ||
        recovered.scenario?.isLoaded ||
        (Array.isArray(recovered.waypoints) && recovered.waypoints.length > 0) ||
        (Array.isArray(recovered.noGoAreas) && recovered.noGoAreas.length > 0) ||
        (Array.isArray(recovered.navMarkers) && recovered.navMarkers.length > 0) ||
        (Array.isArray(recovered.parallelIndexLines) && recovered.parallelIndexLines.length > 0)
      )
    );

    if (hasRecoverableContent) {
      if (!recovered.scenario?.isLoaded) {
        applyScenario(EMPTY_SCENARIO, false, { preserveAutosave: true, skipRecordLookup: true });
      }
      restoreSessionRecord(recovered);
      if (isRouteLocked(State)) {
        applySubmissionLockUI(true);
        showToast('Restored submitted voyage plan (locked).', 'info', 3000);
      } else if (State.waypoints.length > 0) {
        showToast(`Restored ${State.waypoints.length} waypoint(s) from previous session.`, 'info', 2600);
      }
    } else {
      applyScenario(State.currentScenario, false, { preserveAutosave: true });
      renderRoute();
      renderNoGoAreas();
      renderNavMarkers();
      renderParallelIndexLines();
      renderPassageTable();
      renderSelectedWaypointPanel();
      populateScenarioModal(State.currentScenario || EMPTY_SCENARIO);
    }

    if (savedChart && (savedChart.source !== 'scenario' || savedChart.scenarioId === State.currentScenario?.scenarioId)) {
      applyCustomChart(savedChart.chartData, savedChart.name, { restoring: true, persist: true, silent: true });
    }

    syncTimerFromClock();
    refreshChartInspector();
    const m = getMap();
    if (m) m.resize();
  }));

  startCountdownTimer();
  updateHistoryButtons();

  // Authoritative Timer Toggle Button
  document.getElementById('timerToggleBtn')?.addEventListener('click', handleTimerToggleClick);

  // Zoom +/- control in the map's bottom-right corner
  setZoomButtonHandlers({ onZoomIn: zoomInAction, onZoomOut: zoomOutAction });

  // Left Toolbar Collapse, Tooltips, Mode & Panel Buttons
  wireToolbarEvents({
    onModeSelect: (mode) => setTool(mode),
    onPanelSelect: (panelKey) => openSidebarPanel(panelKey),
    onUndo: performUndo,
    onRedo: performRedo,
    onZoomIn: zoomInAction,
    onZoomOut: zoomOutAction,
    onFitRoute: fitRouteInView,
    onClearRoute: clearRoute,
    onResizeMap: getMapResizeCallback()
  });

  // Top Bar Clickable Digital Safety Readouts (open UKC / Safety Setup Modal)
  document.getElementById('safetyReadoutBtn')?.addEventListener('click', openSafetySetupModal);
  document.getElementById('xteReadoutBtn')?.addEventListener('click', openSafetySetupModal);
  document.getElementById('topChartLayersBtn')?.addEventListener('click', () => openSidebarPanel('layers'));
  document.getElementById('safetyProceedSubmitBtn')?.addEventListener('click', () => switchDrawerTab('export'));

  // S-52 Palette Segmented Control
  document.getElementById('paletteControl')?.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById('paletteControl').querySelectorAll('button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const pal = btn.dataset.palette;
      State.palette = pal;
      setSetting('palette', pal);
      document.body.classList.remove('theme-day', 'theme-dusk', 'theme-night');
      document.body.classList.add(`theme-${pal}`);
      applyDepthRecolor();
    });
  });

  // Display Category Segmented Control
  document.getElementById('displayCategoryControl')?.querySelectorAll('button').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById('displayCategoryControl').querySelectorAll('button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      applyDisplayCategory(btn.dataset.cat);
      setSetting('displayCategory', btn.dataset.cat);
    });
  });

  // Assessment tab shortcuts into the JSON Library
  document.getElementById('openLibraryScenariosBtn')?.addEventListener('click', () => openLibraryModal('scenarios'));
  document.getElementById('openLibraryChartsBtn')?.addEventListener('click', () => openLibraryModal('charts'));

  // JSON Library & Backups modal
  wireLibraryEvents({
    onLoad: applyLibraryItem,
    getCurrent: getCurrentLibraryContent,
    buildSessionBackup: buildSessionBackupDocument,
    importSessionBackup: (doc, opts) => {
      const records = Array.isArray(doc?.records) ? doc.records : (doc?.schemaVersion ? [doc] : []);
      return importSessionRecords(records, opts);
    },
    getLocalStorageSummary: () => {
      const info = getStorageInfo();
      return {
        mode: info.mode === 'indexedDB' ? 'IndexedDB' : 'localStorage (fallback)',
        records: listSessionRecords().length,
        note: info.mode === 'indexedDB'
          ? (info.migratedFromLocalStorage ? `moved ${info.migratedFromLocalStorage} item(s) from localStorage` : '')
          : info.reason
      };
    },
    getBackupStatus,
    toast: showToast
  });

  // Wire modular manager event listeners
  wireScenarioAndChartEvents({ startPlanningTimerAndPlot });
  wireUkcModalEvents();
  wireExportAndAssessmentEvents();
  wireChartInspectorEvents({
    onInspectorStateChange: (detail) => {
      if (!detail?.open) {
        activeInspectorPanelKey = null;
      } else if (detail.section === 'layers') {
        activeInspectorPanelKey = 'layers';
      } else if (detail.filter === 'hazards') {
        activeInspectorPanelKey = 'hazards';
      } else {
        activeInspectorPanelKey = 'objects';
      }
      syncSidebarPanelIndicators();
    }
  });

  // Right Drawer Collapse, Tabs, Schedule Actions & Route Review Filters
  wireDrawerEvents({
    onTabSelect: (tabName) => switchDrawerTab(tabName),
    onDrawerToggle: () => syncSidebarPanelIndicators(),
    onAddWpManual: addManualOffsetWaypoint,
    onReverseRoute: reverseRouteOrder,
    onRunSafetyCheck: runAutomatedSafetyCheck,
    onSafetyFilterChange: (filter) => {
      State.activeSafetyFilter = filter;
      renderSafetyAlerts();
    },
    onResizeMap: getMapResizeCallback()
  });

  // Tactical Marker Modal
  document.getElementById('markerCloseBtn')?.addEventListener('click', cancelNavMarker);
  document.getElementById('markerCancelBtn')?.addEventListener('click', cancelNavMarker);
  document.getElementById('markerConfirmBtn')?.addEventListener('click', confirmSaveNavMarker);

  // No-Go Hazard Area Modal
  document.getElementById('nogoCloseBtn')?.addEventListener('click', cancelNoGoArea);
  document.getElementById('nogoCancelBtn')?.addEventListener('click', cancelNoGoArea);
  document.getElementById('nogoConfirmBtn')?.addEventListener('click', confirmSaveNoGo);
});
