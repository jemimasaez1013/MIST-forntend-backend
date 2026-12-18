/**
 * js/app.js
 * Application composition root: bootstrap, centralized hook/callback wiring,
 * left toolbar & drawer event bindings, interaction dispatcher, S-52 toggles,
 * session recovery, and submission-locked tool gating.
 */

import {
  EMPTY_SCENARIO,
  ESTI_MAR_0065_TEMPLATE_SCENARIO,
  ESTI_MAR_0065_RUBRIC,
  STCW_DEFAULT_RUBRIC,
  GIBRALTAR_CHART_GEOJSON,
  MARINDUQUE_BASE_CHART_GEOJSON
} from './data/staticChartData.js';

import {
  State,
  isRouteLocked,
  ensureRouteEditable,
  setToastHandler,
  turf
} from './state.js';

import { showToast } from './ui/toastUI.js';
import { initGamepadControls } from './ui/gamepadUI.js';
import {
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
  refreshChartInspector,
  setDrawerCollapsed
} from './ui/drawerUI.js';

import {
  getMap,
  initMap,
  setGridVisible,
  applyDepthRecolor,
  applyDisplayCategory,
  clearPlottingLine,
  fitRouteInView,
  updateZoomLimitIndicator,
  renderNoGoAreas,
  renderNavMarkers,
  renderParallelIndexLines,
  clearPiPreview,
  setZoomButtonHandlers,
  applyScenarioMapConstraints,
  resetMapConstraints,
  previewChartData
} from './chartEngine.js';

import {
  loadLatestRecoverableSession,
  saveActiveSession,
  loadActiveChart,
  listSessionRecords,
  buildSessionBackupDocument,
  importSessionRecords,
  attemptSlot,
  clearTraineeAttempt
} from './persistenceManager.js';
import { initPersistence, getStorageInfo, flushLocalStore } from './storage/persistenceBootstrap.js';
import { getBackupStatus, fetchServerBackupList } from './storage/serverBackupBridge.js';
import { loadSettings, getSetting, setSetting } from './storage/settingsStore.js';
import {
  hasInstructorPin,
  hasRecoveryCode,
  setInstructorPin,
  checkInstructorPin,
  resetInstructorPin,
  addRecoveryCodeIfMissing
} from './instructorPin.js';
import {
  openLibraryModal,
  closeLibraryModal,
  wireLibraryEvents,
  libraryApi
} from './ui/libraryUI.js';
import { initFloatingPanel, dockFloatingPanel } from './ui/floatingPanel.js';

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
  populateBriefingScreen,
  wireScenarioAndChartEvents,
  applyLocalScenarioPackage,
  applyCustomChart,
  buildLocalScenarioPackage,
  validateTraineeDetails,
  loadEstiMar0065Preset,
  loadAttemptForCurrentTrainee,
  clearScenario,
  validateAndParseLocalScenario
} from './scenarioManager.js';
import {
  showWelcome,
  hideWelcome,
  wireWelcome,
  refreshExercises,
  showInstructorResults,
  creatorClosed,
  refreshManageAfterLibrary
} from './ui/welcomeUI.js';
import { wireScenarioCreator, openCreator } from './ui/scenarioCreatorUI.js';
import { wireAppraisal, syncAppraisalUI } from './ui/appraisalUI.js';

import {
  setAssessmentToolResetHandler,
  applySubmissionLockUI,
  startAssessmentTimer,
  syncTimerFromClock,
  startCountdownTimer,
  updateTimerDisplay,
  handleTimerToggleClick,
  wireExportAndAssessmentEvents,
  applyRubric,
  setInstructorResultsAccess,
  hasInstructorResultsAccess,
  openResultsForInstructor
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

export function switchDrawerTab(tabName = 'schedule') {
  switchDrawerTabUI(tabName, {
    onResize: getMapResizeCallback(),
    onTabChanged: (nextTab) => {
      State.activeTab = nextTab;
      if (nextTab === 'appraisal') syncAppraisalUI();
      if (nextTab === 'safety' && State.waypoints?.length) runAutomatedSafetyCheck();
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
    if (document.body.classList.contains('welcome-open')) return; // welcome screen: map is only a preview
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
    if (document.body.classList.contains('welcome-open')) return; // welcome screen: map is only a preview
    if (State.activeTool === 'no-go') {
      e.preventDefault();
      finishNoGoArea();
    } else if (State.activeTool === 'create-route') {
      e.preventDefault();
    }
  });

  map.on('contextmenu', (e) => {
    if (document.body.classList.contains('welcome-open')) return; // welcome screen: map is only a preview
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
    if (document.body.classList.contains('welcome-open')) return; // no tool shortcuts on the welcome screen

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
      zoomInAction();
    } else if ((e.key === '-' || e.key === '_') && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      zoomOutAction();
    }
  });
}

export function openBriefingDrawer() {
  populateScenarioModal(State.currentScenario || EMPTY_SCENARIO);
  openBriefingScreen();
}

/**
 * Top bar View menu: display category, colours, layers and the UKC calculator. Choosing Display or
 * Colours keeps it open (to compare); Layers and UKC calculator close it; so do Esc and a click outside.
 */
function wireTopViewMenu() {
  const btn = document.getElementById('topViewBtn');
  const menu = document.getElementById('topViewMenu');
  if (!btn || !menu) return;
  const setOpen = (open) => {
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    btn.classList.toggle('active', open);
  };
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(menu.hidden);
  });
  menu.addEventListener('click', (e) => {
    if (e.target.closest('.top-view-item')) setOpen(false);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !e.target.closest('.top-view')) setOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      setOpen(false);
      btn.focus();
    }
  });
}

/**
 * Opening the practical leaves the whole chart free for plotting: the Workspace is minimised
 * (the button on the right edge, or clicking a waypoint or a Route check warning, opens it again).
 * It is also put back at its default top-right spot and size, wherever it was dragged before.
 */
function minimizeWorkspace() {
  dockFloatingPanel();
  setDrawerCollapsed(true, { onResize: getMapResizeCallback(), onToggle: () => syncSidebarPanelIndicators() });
}

export function startPlanningTimerAndPlot() {
  if (!State.currentScenario?.isLoaded) {
    showToast('Choose an exercise first.', 'warning');
    showWelcome();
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
    showToast('Choose who is training first.', 'warning', 3000);
    showWelcome();
    return;
  }

  startAssessmentTimer({ forceStart: true });
  startCountdownTimer();
  syncAppraisalUI(); // the appraisal opens with the exam
  populateScenarioModal(State.currentScenario);
  switchDrawerTab('schedule');
  minimizeWorkspace();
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

// WELCOME SCREEN + INSTRUCTOR SCENARIO CREATOR
const PRACTICE_ID = ESTI_MAR_0065_TEMPLATE_SCENARIO.scenarioId;

function setWelcomeMapPadding(on) {
  const map = getMap();
  if (!map) return;
  const side = document.querySelector('.welcome-side');
  const left = on && side && window.innerWidth > 900 ? side.getBoundingClientRect().right : 0;
  map.setPadding({ left, top: 0, right: 0, bottom: 0 });
}

function restoreScenarioView() {
  const c = State.activeMapConstraints;
  if (c?.isScenarioLocked) applyScenarioMapConstraints(c);
  else resetMapConstraints();
}

async function getKnownTrainees() {
  const byKey = new Map();
  const add = (name, id, t) => {
    const n = String(name || '').trim();
    if (!n) return;
    const i = String(id || '').trim();
    const k = `${n.toLowerCase()}|${i.toLowerCase()}`;
    const prev = byKey.get(k);
    if (!prev || (t || 0) > prev.savedAtMs) byKey.set(k, { name: n, id: i, savedAtMs: t || 0 });
  };
  listSessionRecords().forEach((r) => add(r.candidate?.traineeName, r.candidate?.studentId, r.savedAtMs));
  try {
    (await fetchServerBackupList()).forEach((it) => add(it.traineeName, it.studentId, it.savedAtMs));
  } catch {
    // server backup unavailable: local trainees only
  }
  add(State.candidate?.traineeName, State.candidate?.studentId, Date.now());
  const hidden = new Set(getSetting('hiddenTrainees') || []);
  return [...byKey.entries()]
    .filter(([k]) => !hidden.has(k))
    .map(([, u]) => u)
    .sort((a, b) => b.savedAtMs - a.savedAtMs);
}

const traineeKey = (name, id) => `${String(name || '').trim().toLowerCase()}|${String(id || '').trim().toLowerCase()}`;

/** Removes a trainee from the welcome list. Their saved attempts and backups are kept. */
function deleteWelcomeTrainee({ name, id }) {
  const key = traineeKey(name, id);
  const hidden = new Set(getSetting('hiddenTrainees') || []);
  hidden.add(key);
  setSetting('hiddenTrainees', [...hidden].slice(-1000));
  // Signed in as this trainee: sign them out by switching to an attempt with no trainee, and save
  // that, so a reload doesn't bring them back. Their own attempt (and results) stay in their slot.
  if (traineeKey(State.candidate?.traineeName, State.candidate?.studentId) === key) {
    selectTraineeAttempt({ name: '', id: '' });
    if (!isRouteLocked(State)) saveActiveSession(State);
    populateScenarioModal(State.currentScenario);
  }
}

/** Moves a JSON Library scenario to the library trash (restorable from the JSON Library). */
async function deleteWelcomeExercise(key) {
  if (!String(key).startsWith('lib:')) throw new Error('Built-in exercises cannot be deleted.');
  await libraryApi.remove('scenarios', key.slice(4));
  showToast('Scenario moved to the JSON Library trash.', 'info', 3000);
}

// Library scenarios fetched for the welcome screen, so the card thumbnail and picking the exercise
// share one download (a scenario with an official ENC chart can be several MB). An entry is used
// only while the file's last-changed time matches the latest library list, so edits are picked up.
const welcomeLibraryCache = new Map(); // id → { updatedAtMs, item: Promise }
const welcomeLibraryVersions = new Map(); // id → updatedAtMs from the latest list

function getWelcomeLibraryScenario(id) {
  const version = welcomeLibraryVersions.get(id) ?? null;
  const hit = welcomeLibraryCache.get(id);
  if (hit && hit.updatedAtMs === version) return hit.item;
  const item = libraryApi.get('scenarios', id);
  welcomeLibraryCache.set(id, { updatedAtMs: version, item });
  item.catch(() => welcomeLibraryCache.delete(id)); // a failed download is tried again next time
  return item;
}

async function getWelcomeExercises() {
  const t = ESTI_MAR_0065_TEMPLATE_SCENARIO;
  const list = [{
    key: 'practice',
    scenarioId: PRACTICE_ID,
    title: t.title,
    subtitle: `Built-in practice · ${t.examDurationMinutes} min`
  }];
  try {
    const items = await libraryApi.list('scenarios');
    welcomeLibraryVersions.clear();
    for (const it of items) welcomeLibraryVersions.set(it.id, it.updatedAtMs ?? null);
    for (const it of items) {
      if (!it.valid) continue;
      const scenarioId = String(it.summary || '').split(' · ')[0];
      if (scenarioId === PRACTICE_ID) continue; // the seeded copy of the practice scenario
      list.push({ key: `lib:${it.id}`, scenarioId, title: it.title, subtitle: `JSON Library · ${it.summary}`, deletable: true });
    }
  } catch {
    // library unavailable (e.g. opened without the server): built-in exercises only
  }
  // An exercise that is loaded but no longer in the list (e.g. its scenario was deleted from the
  // library) is offered only while there is an attempt to resume or review; otherwise it is dropped.
  const cur = State.currentScenario;
  const hasAttempt = Boolean(State.session?.startedAtMs || State.waypoints?.length || isRouteLocked(State));
  if (cur?.isLoaded && hasAttempt && !list.some((e) => e.scenarioId === cur.scenarioId)) {
    list.unshift({ key: 'current', scenarioId: cur.scenarioId, title: cur.title, subtitle: 'Currently loaded' });
  }
  list.push({ key: 'free', scenarioId: null, title: 'Free plotting', subtitle: 'No scenario · no timer · base chart' });
  return list;
}

/** Data for an exercise card thumbnail on the welcome screen. */
async function getWelcomeExercisePreview(key) {
  let scenario = null;
  let chart = null;
  if (key === 'practice') {
    scenario = ESTI_MAR_0065_TEMPLATE_SCENARIO;
    chart = GIBRALTAR_CHART_GEOJSON;
  } else if (String(key).startsWith('lib:')) {
    const item = await getWelcomeLibraryScenario(key.slice(4));
    const parsed = validateAndParseLocalScenario(item.content);
    if (!parsed.ok) return null;
    scenario = parsed.scenario;
    chart = parsed.embeddedChartData || null;
  } else if (key === 'current') {
    scenario = State.currentScenario;
    chart = State.chartData;
  }
  if (!scenario) return null;
  return {
    chart,
    start: scenario.passageBounds?.startPoint || null,
    dest: scenario.passageBounds?.destinationPoint || null,
    minutes: Number(scenario.examDurationMinutes) || null,
    draft: Number(scenario.vesselParticulars?.draft) || null
  };
}

function getWelcomeCurrent() {
  const cur = State.currentScenario;
  const s = State.session || {};
  let attemptText = '';
  // Only a running exam gets a note (so the trainee can pick it up again); a submitted one needs none
  if (cur?.isLoaded && !isRouteLocked(State) && s.status === 'in_progress' && s.startedAtMs) {
    const left = s.deadlineAtMs ? Math.max(0, Math.round((s.deadlineAtMs - Date.now()) / 60000)) : null;
    attemptText = `Your exam on “${cur.title}” is in progress${left !== null ? ` · ${left} min left` : ''}. Choose it and press Start exercise to continue.`;
  }
  const removed = (getSetting('hiddenTrainees') || []).includes(traineeKey(State.candidate?.traineeName, State.candidate?.studentId));
  return {
    trainee: removed ? { name: '', id: '' } : { name: State.candidate?.traineeName || '', id: State.candidate?.studentId || '' },
    scenarioId: cur?.isLoaded ? cur.scenarioId : null,
    attemptText
  };
}

async function previewWelcomeExercise(key) {
  if (key === 'practice') {
    loadEstiMar0065Preset();
  } else if (key.startsWith('lib:')) {
    const item = await getWelcomeLibraryScenario(key.slice(4));
    const res = applyLocalScenarioPackage(item.content, item.title);
    if (res && res.ok === false) throw new Error(res.error);
  } else if (key === 'free') {
    if (State.currentScenario?.isLoaded) clearScenario();
  }
  document.querySelectorAll('.toast-msg').forEach((t) => t.remove());
}

/**
 * Makes `{ name, id }` the current trainee and, when that is a different trainee, loads their own
 * attempt on the loaded exercise (or a fresh one). Attempts are kept per trainee, so on a shared
 * computer nobody sees or continues someone else's route.
 */
function selectTraineeAttempt({ name, id }) {
  const changed = traineeKey(State.candidate?.traineeName, State.candidate?.studentId) !== traineeKey(name, id);
  State.candidate.traineeName = name;
  State.candidate.studentId = id;
  if (changed && State.currentScenario?.isLoaded) loadAttemptForCurrentTrainee();
}

function enterFromWelcome({ name, id }) {
  // A removed trainee who signs in again is shown in the list again
  const hidden = getSetting('hiddenTrainees') || [];
  if (hidden.includes(traineeKey(name, id))) setSetting('hiddenTrainees', hidden.filter((k) => k !== traineeKey(name, id)));
  // Each trainee has their own attempt: make sure the one on screen is this trainee's
  selectTraineeAttempt({ name, id });
  if (!isRouteLocked(State)) saveActiveSession(State);
  populateScenarioModal(State.currentScenario);
  if (State.currentScenario?.isLoaded) {
    switchDrawerTab('schedule');
    minimizeWorkspace(); // the practical opens with the chart clear; the Workspace stays minimised
  }
  if (State.waypoints?.length) runAutomatedSafetyCheck(); // Route Review shows the current route at once
  showToast(`Welcome, ${name}.`, 'success', 2400);
  // The instructions are always the first thing after choosing an exercise: Start exam (new attempt),
  // Back to chart (attempt in progress) or Close (submitted). Free plotting has no briefing.
  if (State.currentScenario?.isLoaded) openBriefingScreen();
}

// ---------------------------------------------------------------------------
// Instructor area (welcome screen → Manage, PIN-protected): results of every submitted attempt.
// Trainees never see scores; only this area opens the results report.
// ---------------------------------------------------------------------------

function submittedRecords() {
  return listSessionRecords().filter((r) => r.isSubmitted && r.assessmentResult);
}

// Exercise attempts a trainee has started (submitted or still running), for the instructor's list
function startedAttemptRecords() {
  return listSessionRecords().filter((r) =>
    r.scenario?.isLoaded && (r.isSubmitted || r.startedAtMs || r.waypoints?.length > 0)
  );
}

/**
 * Instructor: adds the attempts saved on another PC. `file` is the mist.db from that PC's MIST data
 * folder. The server reads it (read-only, checksums checked) and keeps a copy in this PC's backup;
 * here the records join this PC's own store, one attempt per trainee and exercise, as usual:
 *   - an attempt that is already here (same or newer) is left alone;
 *   - a submission made here is never replaced;
 *   - a submitted attempt from the other PC replaces an unfinished one here, never the reverse.
 */
async function importResultsFromOtherPc(file) {
  let res;
  try {
    res = await fetch('/api/backup/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file
    });
  } catch {
    throw new Error('MIST could not read that file. Try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw new Error(data?.error || 'That file could not be imported.');
  const records = Array.isArray(data.records) ? data.records : [];
  const done = [
    importSessionRecords(records.filter((r) => r.isSubmitted), { overwriteInProgress: true }),
    importSessionRecords(records.filter((r) => !r.isSubmitted), { overwriteInProgress: false })
  ];
  const skipped = done.flatMap((d) => d.skipped);
  await flushLocalStore().catch(() => {});
  return {
    found: data.found || 0,
    imported: done.reduce((n, d) => n + d.imported, 0),
    alreadyHere: skipped.filter((x) => x.reason === 'LOCAL_IS_NEWER_OR_SAME').length,
    keptHere: skipped.filter((x) => /KEPT|IMMUTABLE/.test(x.reason)).length,
    invalid: (data.invalid || 0) + skipped.filter((x) => x.reason === 'INVALID_OR_TAMPERED').length
  };
}

function getInstructorResults() {
  const now = Date.now();
  return startedAttemptRecords()
    .map((r) => {
      const a = r.isSubmitted ? r.assessmentResult : null;
      const msLeft = !r.isSubmitted && r.deadlineAtMs ? r.deadlineAtMs - now : null;
      // status: passed / failed (submitted), running (time left), timeup (time ran out, never submitted:
      // it is submitted automatically the next time that trainee opens it)
      const status = a ? (a.passed ? 'passed' : 'failed') : msLeft !== null && msLeft <= 0 ? 'timeup' : 'running';
      const title = r.scenario?.title || r.scenarioId;
      return {
        slot: attemptSlot(r.scenarioId, r.candidate),
        traineeName: r.candidate?.traineeName || '',
        traineeId: r.candidate?.studentId || '',
        exerciseTitle: title,
        exerciseCode: String(title).split(':')[0].trim() || title,
        submittedAtMs: r.isSubmitted ? (r.submittedAtMs || r.savedAtMs) : null,
        startedAtMs: r.startedAtMs || null,
        sortAtMs: r.submittedAtMs || r.startedAtMs || r.savedAtMs || 0,
        submitted: Boolean(a),
        status,
        minutesLeft: status === 'running' && msLeft !== null ? Math.max(1, Math.ceil(msLeft / 60000)) : null,
        scoreText: a ? (a.mode === 'raw' ? (a.passed ? 'Pass' : 'Not yet') : `${a.score} / ${a.maxScore}`) : '',
        passed: Boolean(a?.passed)
      };
    })
    .sort((a, b) => b.sortAtMs - a.sortAtMs);
}

/** Instructor: let a trainee take the exercise again. Their old attempt stays in the server backup. */
function retryInstructorAttempt(slot) {
  if (!hasInstructorResultsAccess()) throw new Error('Enter the instructor PIN first.');
  const record = startedAttemptRecords().find((r) => attemptSlot(r.scenarioId, r.candidate) === slot);
  if (!record) throw new Error('That attempt is no longer on this computer.');
  clearTraineeAttempt(record.scenarioId, record.candidate);
  // The attempt on screen is that one: replace it with a fresh attempt on the exercise as it is now
  if (State.currentScenario?.isLoaded && attemptSlot(State.currentScenario.scenarioId, State.candidate) === slot) {
    loadAttemptForCurrentTrainee();
  }
  return { traineeName: record.candidate?.traineeName || 'The trainee', exerciseTitle: record.scenario?.title || record.scenarioId };
}

async function openInstructorResult(slot) {
  if (!hasInstructorResultsAccess()) throw new Error('Enter the instructor PIN first.');
  const record = submittedRecords().find((r) => attemptSlot(r.scenarioId, r.candidate) === slot);
  if (!record) throw new Error('That attempt has no results yet, or is no longer on this computer.');
  restoreSessionRecord(record); // the trainee's route is drawn on the chart behind the report
  hideWelcome();
  openResultsForInstructor();
}

// Closing the report (and the printable passage plan opened from it) goes back to the Results list.
function watchInstructorResultsClose() {
  const modals = ['assessmentModal', 'reportModal'].map((id) => document.getElementById(id)).filter(Boolean);
  const check = () => {
    if (!hasInstructorResultsAccess()) return;
    if (modals.some((m) => m.classList.contains('active'))) return;
    if (!document.getElementById('welcomeScreen')?.hidden) return;
    showInstructorResults();
  };
  const obs = new MutationObserver(check);
  modals.forEach((m) => obs.observe(m, { attributes: true, attributeFilter: ['class'] }));
}

// ---------------------------------------------------------------------------
// Full-screen exercise briefing (#briefingScreen)
// ---------------------------------------------------------------------------

function openBriefingScreen() {
  if (!State.currentScenario?.isLoaded) {
    showToast('No exercise is loaded. Choose one on the welcome screen.', 'info', 2800);
    return;
  }
  populateBriefingScreen(State.currentScenario);
  const el = document.getElementById('briefingScreen');
  if (!el) return;
  el.classList.add('active');
  setTimeout(() => document.getElementById('bsStartBtn')?.focus(), 50);
}

function closeBriefingScreen() {
  document.getElementById('briefingScreen')?.classList.remove('active');
}

function wireBriefingScreen() {
  const screen = document.getElementById('briefingScreen');
  if (!screen) return;
  document.getElementById('instructionsBtn')?.addEventListener('click', openBriefingScreen);
  document.getElementById('bsCloseBtn')?.addEventListener('click', closeBriefingScreen);
  // Safety depth → the UKC calculator that explains it (Instructions reopens the briefing after)
  document.getElementById('bsUkcLink')?.addEventListener('click', () => {
    closeBriefingScreen();
    openSafetySetupModal();
  });
  document.getElementById('bsChangeBtn')?.addEventListener('click', () => {
    closeBriefingScreen();
    showWelcome();
  });
  screen.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      closeBriefingScreen();
    }
  });
  document.getElementById('bsStartBtn')?.addEventListener('click', (e) => {
    const mode = e.currentTarget.dataset.mode;
    closeBriefingScreen();
    // 'start' starts the exam, 'back' resumes plotting; 'done' (submitted) just closes
    if (mode === 'start' || mode === 'back') startPlanningTimerAndPlot();
  });
}

function wireWelcomeScreen() {
  wireWelcome({
    getKnownTrainees,
    getExercises: getWelcomeExercises,
    getExercisePreview: getWelcomeExercisePreview,
    getCurrent: getWelcomeCurrent,
    onPreviewExercise: previewWelcomeExercise,
    onEnter: enterFromWelcome,
    onTraineeChosen: selectTraineeAttempt,
    onDeleteTrainee: deleteWelcomeTrainee,
    onDeleteExercise: deleteWelcomeExercise,
    hasInstructorPin,
    hasRecoveryCode,
    setInstructorPin,
    checkInstructorPin,
    resetInstructorPin,
    addRecoveryCodeIfMissing,
    onInstructorAccess: (on) => {
      setInstructorResultsAccess(on);
      if (!on) closeLibraryModal(); // leaving the instructor area closes the library too
    },
    // Instructor only (Manage is unlocked): the JSON Library and Create scenario
    onOpenLibrary: () => openLibraryModal(null, { aboveWelcome: true }),
    onCreateScenario: () => openCreator(),
    getResults: getInstructorResults,
    onImportResults: importResultsFromOtherPc,
    onOpenResult: openInstructorResult,
    onRetryResult: retryInstructorAttempt,
    onOpen: () => setWelcomeMapPadding(true),
    onClose: () => {
      setWelcomeMapPadding(false);
      // Keep the exercise on screen after a reload, even when the welcome screen was closed
      // with × / Esc instead of Enter (otherwise the previous session comes back on restart).
      if (State.currentScenario?.isLoaded && !isRouteLocked(State)) saveActiveSession(State);
    }
  });
  watchInstructorResultsClose();

  const builtinCharts = [
    { value: 'builtin:gibraltar', label: 'Strait of Gibraltar (built-in)', data: GIBRALTAR_CHART_GEOJSON },
    { value: 'builtin:marinduque', label: 'Marinduque / Tayabas Bay (built-in)', data: MARINDUQUE_BASE_CHART_GEOJSON },
    // no chart features: the route can go anywhere and trainees plot on the base map
    { value: 'builtin:none', label: 'Base map only', data: { type: 'FeatureCollection', features: [] } }
  ];
  const builtinRubrics = [
    { value: 'builtin:stcw', label: STCW_DEFAULT_RUBRIC.title, data: STCW_DEFAULT_RUBRIC },
    { value: 'builtin:estimar', label: ESTI_MAR_0065_RUBRIC.title, data: ESTI_MAR_0065_RUBRIC }
  ];
  const libraryOptions = async (kind, builtins) => {
    let items = [];
    try {
      items = (await libraryApi.list(kind)).filter((it) => it.valid);
    } catch {
      items = [];
    }
    const builtinTitles = new Set(builtins.map((b) => b.label.replace(/ \(built-in\)$/, '').toLowerCase()));
    return [
      ...builtins.map(({ value, label }) => ({ value, label })),
      ...items
        .filter((it) => !builtinTitles.has(String(it.title).toLowerCase()) && !/^(strait of gibraltar|marinduque)/i.test(it.title))
        .map((it) => ({ value: `lib:${it.id}`, label: `${it.title} (library)` }))
    ];
  };
  const resolve = async (kind, value, builtins) => {
    const b = builtins.find((x) => x.value === value);
    if (b) return JSON.parse(JSON.stringify(b.data));
    if (String(value).startsWith('lib:')) return (await libraryApi.get(kind, value.slice(4))).content;
    return null;
  };

  wireScenarioCreator({
    canOpen: hasInstructorResultsAccess, // Create scenario is in Manage, behind the instructor PIN
    getMap,
    listCharts: () => libraryOptions('charts', builtinCharts),
    listRubrics: () => libraryOptions('rubrics', builtinRubrics),
    getChart: (value) => resolve('charts', value, builtinCharts),
    getRubric: (value) => resolve('rubrics', value, builtinRubrics),
    previewChart: (chart) => {
      const map = getMap();
      if (!map || !chart) return;
      previewChartData(chart); // show the chosen chart instead of the loaded exercise
      if (!chart.features?.length) return; // base map only: keep the current view
      map.setMaxBounds(null);
      map.setMinZoom(3);
      const [w, s, e, n] = turf.bbox(chart);
      map.fitBounds([[w, s], [e, n]], { padding: 40, duration: 600 });
    },
    save: (pkg, fileName) => libraryApi.create('scenarios', pkg, fileName),
    onClose: async ({ savedId }) => {
      previewChartData(null);
      restoreScenarioView();
      await refreshExercises(savedId ? `lib:${savedId}` : null);
      await creatorClosed();
    }
  });

  // Home button in the top bar (always visible, also in Free plotting): back to the welcome screen
  document.getElementById('topGridToggle')?.addEventListener('change', (e) => {
    setGridVisible(e.target.checked);
    setSetting('showGrid', e.target.checked);
  });
  const badge = document.getElementById('mistBrandBadge');
  badge?.addEventListener('click', () => showWelcome());
  badge?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      showWelcome();
    }
  });
  window.addEventListener('resize', () => {
    if (document.body.classList.contains('welcome-open')) setWelcomeMapPadding(true);
  });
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
  // Lat/long grid: on unless switched off in View
  const showGrid = settings.showGrid !== false;
  const gridToggle = document.getElementById('topGridToggle');
  if (gridToggle) gridToggle.checked = showGrid;
  setGridVisible(showGrid);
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

  window.addEventListener('mist:offline-base-map', () => {
    showToast('No internet: the background world map is not available. Charts, exercises and scoring work as normal.', 'info', 6000);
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

    // A remembered chart comes back only where it belongs: a scenario's own embedded chart with that
    // scenario, an uploaded chart only in Free plotting (an exercise always uses its own chart)
    const savedChartFits = savedChart && (savedChart.source === 'scenario'
      ? savedChart.scenarioId === State.currentScenario?.scenarioId
      : !State.currentScenario?.isLoaded);
    if (savedChartFits) {
      applyCustomChart(savedChart.chartData, savedChart.name, { restoring: true, persist: true, silent: true });
    }

    syncTimerFromClock();
    refreshChartInspector();
    const m = getMap();
    if (m) m.resize();

    // Start on the welcome screen: pick trainee + exercise, with a live chart preview
    showWelcome();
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
    onFitRoute: fitRouteInView,
    onClearRoute: clearRoute,
    onResizeMap: getMapResizeCallback()
  });

  // Xbox / standard game controller: on-screen pointer and button shortcuts
  initGamepadControls();

  // Top Bar Clickable Digital Safety Readouts (open UKC / Safety Setup Modal)
  document.getElementById('topChartLayersBtn')?.addEventListener('click', () => openSidebarPanel('layers'));
  wireTopViewMenu();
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

  // Assessment tab: Session "Change" reopens the welcome screen; chart shortcut into the Library
  document.getElementById('sessionChangeBtn')?.addEventListener('click', () => showWelcome());

  // JSON Library & Backups modal
  wireLibraryEvents({
    // Instructor only: opened from Manage after the PIN (scores, rubrics and other trainees' records)
    canOpen: hasInstructorResultsAccess,
    onClose: () => refreshManageAfterLibrary(),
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
  wireScenarioAndChartEvents({ startPlanningTimerAndPlot, openBriefingScreen });
  wireBriefingScreen();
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

  // Appraisal tab (exercises only): leaving free plotting hides it, so fall back to Route plan
  wireAppraisal({ onTabHidden: () => switchDrawerTab('schedule') });

  // Workspace panel floats over the map: drag, resize, dock, minimise (position remembered)
  initFloatingPanel();

  // Welcome screen (shown after startup restore) + instructor scenario creator
  wireWelcomeScreen();

  // Tactical Marker Modal
  document.getElementById('markerCloseBtn')?.addEventListener('click', cancelNavMarker);
  document.getElementById('markerCancelBtn')?.addEventListener('click', cancelNavMarker);
  document.getElementById('markerConfirmBtn')?.addEventListener('click', confirmSaveNavMarker);

  // No-Go Hazard Area Modal
  document.getElementById('nogoCloseBtn')?.addEventListener('click', cancelNoGoArea);
  document.getElementById('nogoCancelBtn')?.addEventListener('click', cancelNoGoArea);
  document.getElementById('nogoConfirmBtn')?.addEventListener('click', confirmSaveNoGo);
});
