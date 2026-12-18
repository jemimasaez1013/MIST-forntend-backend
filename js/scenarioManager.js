/**
 * js/scenarioManager.js
 * Scenario loading & validation, preset package builder, local JSON scenario &
 * GeoJSON chart uploaders, session recovery/restoration, centered bounding-box fit,
 * and scenario zoom/bounds constraint locks.
 */

import {
  EMPTY_SCENARIO,
  ESTI_MAR_0065_TEMPLATE_SCENARIO,
  MARINDUQUE_BASE_CHART_GEOJSON,
  GIBRALTAR_CHART_GEOJSON,
  STCW_DEFAULT_RUBRIC,
  ESTI_MAR_0065_RUBRIC
} from './data/staticChartData.js';

import {
  State,
  turf,
  isRouteLocked,
  ensureChartEditable,
  createInitialSessionState,
  createDefaultSafetyConfig,
  applySafetyConfigToState,
  getAuthoritativeSafetyConfig,
  showToast,
  isValidFeatureCollection
} from './state.js';

import {
  getMap,
  normalizeChartGeoJson,
  updateScenarioBoundsLayers,
  applyDepthRecolor,
  getMapFitPadding,
  buildScenarioFitBounds,
  clearMapConstraintsTemporarily,
  applyScenarioMapConstraints,
  resetMapConstraints,
  renderNoGoAreas,
  renderNavMarkers,
  renderParallelIndexLines,
  clearPiPreview,
  updateRouteHazardOverlay,
  refreshFreePlotWorldDetail,
} from './chartEngine.js';

import {
  loadSessionRecord,
  saveActiveSession,
  clearSessionStorage,
  saveActiveChart,
  clearActiveChart
} from './persistenceManager.js';

import {
  renderRoute,
  renderPassageTable,
  renderSelectedWaypointPanel
} from './scheduleManager.js';

import { updateHistoryButtons } from './tools/historyManager.js';

import {
  updateTopSafetyReadouts,
  syncSafetySetupInputsFromState,
  toggleUkcPolicyFields
} from './safetySetup.js';

import { runAutomatedSafetyCheck } from './validationEngine.js';
import { createEmptyAppraisal, normalizeAppraisal } from './appraisal.js';
import { syncAppraisalUI } from './ui/appraisalUI.js';
import { syncTimerPlayPauseIconUI, downloadTextFileUI } from './ui/assessmentUI.js';

let scenarioUiHooks = {
  updateTimerDisplay: null,
  syncTimerFromClock: null,
  onSubmissionReset: null,
  onSessionRestoredLocked: null,
  onScenarioStarted: null
};

export function setScenarioUiHooks(hooks = {}) {
  scenarioUiHooks = { ...scenarioUiHooks, ...hooks };
}

let scenarioTransitionToken = 0;
let pendingConstraintTimer = null;

function renderInstructionBullets(container, rawInstructions) {
  if (!container) return;
  container.innerHTML = '';

  let items = [];
  if (Array.isArray(rawInstructions)) {
    items = rawInstructions.map(item => String(item || '').trim()).filter(Boolean);
  } else {
    const text = String(rawInstructions || '').trim();
    if (text) {
      const lines = text.split(/\r?\n+/).map(l => l.replace(/^[-•*]\s*/, '').trim()).filter(Boolean);
      if (lines.length > 1) {
        items = lines;
      } else {
        items = text
          .split(/\.(?=\s+[A-Z0-9])/)
          .map(s => s.trim())
          .filter(Boolean)
          .map(s => (/[.!?]$/.test(s) ? s : `${s}.`));
      }
    }
  }

  if (items.length === 0) {
    items = ['Plot a safe berth-to-berth passage plan and validate against safety depth and hazards.'];
  }

  items.forEach((line) => {
    const li = document.createElement('li');
    li.textContent = line;
    container.appendChild(li);
  });
}

export function populateBriefingFields(scen) {
  if (typeof document === 'undefined') return;
  const s = scen || State.currentScenario;
  const isLoaded = !!s?.isLoaded;
  const emptyNotice = document.getElementById('briefingEmptyNotice');
  const detailsWrapper = document.getElementById('briefingDetailsWrapper');

  if (!isLoaded) {
    if (emptyNotice) emptyNotice.style.display = 'block';
    if (detailsWrapper) detailsWrapper.style.display = 'none';
    return;
  }

  if (emptyNotice) emptyNotice.style.display = 'none';
  if (detailsWrapper) detailsWrapper.style.display = 'flex';

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  setText('briefingScenarioTitle', s.title);
  setText('briefingVesselName', s.vesselParticulars.name);
  setText('briefingVesselDraft', `${s.vesselParticulars.draft.toFixed(2)} m`);
  setText('briefingVesselSpeed', `${s.vesselParticulars.serviceSpeed.toFixed(1)} kts`);
  setText('briefingDepartureTime', `${s.departureTime || '08:00'}H`);
  const durMins = Math.max(1, Math.round(Number(s.examDurationMinutes) || 60));
  setText('briefingDuration', `${durMins} min`);

  const startBtn = document.getElementById('briefingStartTimerBtn');
  const locked = isRouteLocked(State);
  const inProg = !locked && State.session?.status === 'in_progress' && Boolean(State.session?.startedAtMs);
  if (startBtn) {
    startBtn.disabled = locked;
    if (locked) {
      startBtn.textContent = 'Submitted · locked';
    } else if (inProg) {
      startBtn.textContent = 'Resume Route Plotting →';
    } else {
      startBtn.textContent = 'Read briefing & start exam →';
    }
  }
  setText(
    'briefingStartNote',
    locked
      ? 'This attempt is submitted and locked. Your instructor will review your results.'
      : inProg
        ? 'Assessment in progress: the countdown is running in the top bar.'
        : `Read the briefing, then press Start exam. The ${durMins}-minute countdown can’t be paused.`
  );

  renderInstructionBullets(document.getElementById('briefingScenarioInstructions'), s.instructions);
  populateBriefingScreen(s);

  syncTopBarForScenario(s);
}

/**
 * Top bar for the loaded exercise: the Home button (its tooltip names what is loaded), and the
 * countdown and Instructions button only while an exercise is loaded.
 */
export function syncTopBarForScenario(scenario = State.currentScenario) {
  if (typeof document === 'undefined') return;
  const isLoaded = Boolean(scenario?.isLoaded);
  const timer = document.getElementById('examTimer');
  if (timer) timer.hidden = !isLoaded; // Free plotting has no exam, so no countdown
  const instr = document.getElementById('instructionsBtn');
  if (instr) instr.hidden = !isLoaded; // ...and no briefing to reopen
}

/**
 * Fills the full-screen briefing (#briefingScreen): title, ship facts, the exercise's safety depth
 * and cross-track limit, and the numbered tasks. Its footer button changes with the exam state:
 * Start exam (not started), Back to chart (running), Close (submitted; only the instructor sees results).
 */
export function populateBriefingScreen(scen) {
  if (typeof document === 'undefined') return;
  const s = scen || State.currentScenario;
  if (!s?.isLoaded) return;
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  const safety = getAuthoritativeSafetyConfig(State);
  const durMins = Math.max(1, Math.round(Number(s.examDurationMinutes) || 60));

  setText('bsTitle', s.title || s.scenarioId || 'Exercise');
  const traineeName = State.candidate?.traineeName?.trim();
  const traineeId = State.candidate?.studentId?.trim();
  setText('bsTrainee', traineeName ? `Trainee: ${traineeName}${traineeId ? ` · ${traineeId}` : ''}` : 'No trainee chosen');
  setText('bsVessel', s.vesselParticulars?.name || '—');
  setText('bsDraft', `${Number(s.vesselParticulars?.draft || 0).toFixed(1)} m`);
  setText('bsSpeed', `${Number(s.vesselParticulars?.serviceSpeed || 0).toFixed(1)} kn`);
  setText('bsDeparture', `${s.departureTime || '08:00'}H`);
  setText('bsSafetyDepth', `${Number(safety.safetyDepth).toFixed(1)} m`);
  setText('bsXte', `${Number(safety.defaultXte).toFixed(2)} NM`);
  setText('bsDuration', `${durMins} min`);
  renderInstructionBullets(document.getElementById('bsInstructions'), s.instructions);

  const locked = isRouteLocked(State);
  const running = !locked && State.session?.status === 'in_progress' && Boolean(State.session?.startedAtMs);
  const startBtn = document.getElementById('bsStartBtn');
  if (startBtn) {
    startBtn.dataset.mode = locked ? 'done' : running ? 'back' : 'start';
    startBtn.innerHTML = locked ? 'Close' : running ? 'Back to chart &rarr;' : 'Start exam &rarr;';
  }
  const left = running && State.session?.deadlineAtMs
    ? Math.max(0, Math.round((State.session.deadlineAtMs - Date.now()) / 60000))
    : null;
  setText('bsKicker', locked ? 'Exercise submitted' : running ? `Exam in progress${left !== null ? ` · ${left} min left` : ''}` : 'Exercise briefing');
  setText(
    'bsNote',
    locked
      ? 'Your route is submitted and locked. Your instructor will review your results.'
      : running
        ? 'The countdown keeps running while you read. Reopen this any time with Instructions in the top bar.'
        : `Read your tasks first. The ${durMins}-minute countdown starts when you press Start exam and can't be paused.`
  );
}

/** True when the trainee's name and student ID are set (chosen on the welcome screen). */
export function validateTraineeDetails() {
  return Boolean(State.candidate?.traineeName?.trim() && State.candidate?.studentId?.trim());
}

export function populateScenarioModal(scen) {
  if (typeof document === 'undefined') return;
  const s = scen || State.currentScenario || EMPTY_SCENARIO;
  const isLoaded = !!s.isLoaded;
  const locked = isRouteLocked(State);

  const traineeVal = document.getElementById('sessionTraineeVal');
  if (traineeVal) {
    const name = State.candidate?.traineeName?.trim();
    const id = State.candidate?.studentId?.trim();
    traineeVal.textContent = name ? `${name}${id ? ` · ${id}` : ''}` : 'Not set';
    traineeVal.classList.toggle('is-missing', !name);
  }
  const exerciseVal = document.getElementById('sessionExerciseVal');
  if (exerciseVal) exerciseVal.textContent = isLoaded ? (s.title || s.scenarioId) : 'Free plotting';

  const statusBadge = document.getElementById('scenLoadedStatusBadge');
  if (statusBadge) {
    if (locked) {
      statusBadge.textContent = 'Submitted';
      statusBadge.className = 'scenario-status-pill loaded';
    } else {
      statusBadge.textContent = isLoaded ? 'Loaded' : 'Not loaded';
      statusBadge.className = isLoaded ? 'scenario-status-pill loaded' : 'scenario-status-pill';
    }
  }

  populateBriefingFields(s);

  const scenChartName = document.getElementById('scenChartSourceName');
  const scenChartCount = document.getElementById('scenChartFeatureCount');
  const scenClearBtn = document.getElementById('scenClearChartBtn');
  const featureLen = State.chartData?.features?.length || 0;
  if (scenChartName) scenChartName.textContent = State.chartMeta?.name || (featureLen > 0 ? 'Custom GeoJSON Chart' : 'No chart loaded');
  if (scenChartCount) scenChartCount.textContent = `(${featureLen} chart objects)`;
  if (scenClearBtn) scenClearBtn.style.display = State.chartMeta?.isCustom ? 'inline-flex' : 'none';
}

export function updateChartSourceBanner(isCustom, filename) {
  State.chartMeta.isCustom = isCustom;
  State.chartMeta.name = filename;
  State.chartMeta.featureCount = State.chartData.features.length;

  if (typeof document !== 'undefined') {
    const scenChartName = document.getElementById('scenChartSourceName');
    const scenChartCount = document.getElementById('scenChartFeatureCount');
    const scenClearBtn = document.getElementById('scenClearChartBtn');

    if (scenChartName) scenChartName.textContent = filename;
    if (scenChartCount) scenChartCount.textContent = `(${State.chartData.features.length} chart objects)`;
    if (scenClearBtn) scenClearBtn.style.display = isCustom ? 'inline-flex' : 'none';
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mist:chart-updated'));
  }
}

function normalizeRestoredNoGoArea(ng) {
  const geomSource = ng?.feature || ng?.polygon || null;
  const geometry = geomSource?.geometry
    ? JSON.parse(JSON.stringify(geomSource.geometry))
    : (geomSource?.type === 'Polygon' ? JSON.parse(JSON.stringify(geomSource)) : null);
  const feature = ng?.feature && ng.feature.geometry
    ? {
        ...JSON.parse(JSON.stringify(ng.feature)),
        properties: { id: ng.id, name: ng.name, desc: ng.desc, ...(ng.feature.properties || {}) }
      }
    : (geometry
        ? {
            type: 'Feature',
            properties: { id: ng.id, name: ng.name, desc: ng.desc },
            geometry
          }
        : null);
  const polygon = ng?.polygon && ng.polygon.geometry
    ? JSON.parse(JSON.stringify(ng.polygon))
    : (feature ? JSON.parse(JSON.stringify(feature)) : null);
  return {
    id: ng.id,
    name: ng.name,
    desc: ng.desc,
    polygon,
    feature
  };
}

function hydrateStateFromRecord(record) {
  if (!record) return false;

  if (Array.isArray(record.waypoints)) {
    State.waypoints = JSON.parse(JSON.stringify(record.waypoints));
  }
  if (Array.isArray(record.noGoAreas)) {
    State.noGoAreas = record.noGoAreas.map(normalizeRestoredNoGoArea);
  }
  if (Array.isArray(record.navMarkers)) {
    State.navMarkers = JSON.parse(JSON.stringify(record.navMarkers));
  }
  if (Array.isArray(record.parallelIndexLines)) {
    State.parallelIndexLines = JSON.parse(JSON.stringify(record.parallelIndexLines));
  }
  State.appraisal = normalizeAppraisal(record.appraisal);

  if (record.safetyConfig) {
    applySafetyConfigToState(record.safetyConfig, State);
  }
  if (record.candidate) {
    State.candidate = { ...State.candidate, ...record.candidate };
  }
  if (record.rubric) {
    State.rubric = JSON.parse(JSON.stringify(record.rubric));
  }
  if (record.debriefAcknowledgment) {
    State.debriefAcknowledgment = JSON.parse(JSON.stringify(record.debriefAcknowledgment));
  }

  const timeLimitSecs = Number(record.timeLimitSecs || 0);
  State.session = {
    sessionId: record.sessionId || `sess-${record.scenarioId}-${Date.now()}`,
    scenarioId: record.scenarioId || '',
    status: record.status || (record.isSubmitted ? 'submitted' : 'in_progress'),
    startedAtMs: record.startedAtMs ?? null,
    timeLimitSecs,
    deadlineAtMs: record.deadlineAtMs ?? null,
    submittedAtMs: record.submittedAtMs ?? null,
    elapsedAtSubmitSecs: Number(record.elapsedAtSubmitSecs || 0),
    submittedRouteSnapshot: record.submittedRouteSnapshot
      ? JSON.parse(JSON.stringify(record.submittedRouteSnapshot))
      : null,
    assessmentResult: record.assessmentResult
      ? JSON.parse(JSON.stringify(record.assessmentResult))
      : null,
    timerExpiredAutoSubmit: record.status === 'expired_submitted'
  };

  State.assessmentResult = State.session.assessmentResult;
  State.isSubmitted = Boolean(
    record.isSubmitted ||
    State.session.status === 'submitted' ||
    State.session.status === 'expired_submitted'
  );
  State.timerExpiredSubmitted = State.session.status === 'expired_submitted';

  if (State.isSubmitted && State.session.submittedRouteSnapshot) {
    const snap = State.session.submittedRouteSnapshot;
    if (Array.isArray(snap.waypoints)) State.waypoints = JSON.parse(JSON.stringify(snap.waypoints));
    if (Array.isArray(snap.noGoAreas)) {
      State.noGoAreas = snap.noGoAreas.map(normalizeRestoredNoGoArea);
    }
    if (Array.isArray(snap.navMarkers)) State.navMarkers = JSON.parse(JSON.stringify(snap.navMarkers));
    if (Array.isArray(snap.parallelIndexLines)) State.parallelIndexLines = JSON.parse(JSON.stringify(snap.parallelIndexLines));
    if (snap.appraisal) State.appraisal = normalizeAppraisal(snap.appraisal);
    if (snap.safetyConfig) applySafetyConfigToState(snap.safetyConfig, State);
    State.elapsedSecs = State.session.elapsedAtSubmitSecs || 0;
    State.timerRunning = false;
  } else if (State.session.startedAtMs && timeLimitSecs > 0) {
    const now = Date.now();
    const elapsed = Math.max(0, Math.floor((now - State.session.startedAtMs) / 1000));
    const deadline = State.session.deadlineAtMs || (State.session.startedAtMs + timeLimitSecs * 1000);
    State.session.deadlineAtMs = deadline;
    State.elapsedSecs = elapsed;
    State.timerRemainingSecs = Math.max(0, Math.ceil((deadline - now) / 1000));
    State.timerRunning = true;
  }

  return true;
}

/**
 * Restores a full persisted session record on startup (either an active session or
 * a previously finalized submission).
 */
export function restoreSessionRecord(record) {
  if (!record) return false;

  if (record.scenario && record.scenario.isLoaded) {
    // An attempt that hasn't started yet gets the exercise as it is now (its saved copy may be older,
    // e.g. a longer time limit); a started or submitted attempt keeps the copy it was taken with.
    const started = record.isSubmitted || record.startedAtMs || record.waypoints?.length > 0;
    const scenario = (!started && currentExerciseDefinition(record.scenario.scenarioId)) || record.scenario;
    applyScenario(scenario, true, {
      preserveChart: false,
      preserveRubric: true,
      skipFlyTo: false,
      preserveAutosave: true,
      skipRecordLookup: true
    });
  }

  hydrateStateFromRecord(record);

  if (State.isSubmitted) {
    if (typeof scenarioUiHooks.onSessionRestoredLocked === 'function') {
      scenarioUiHooks.onSessionRestoredLocked(record);
    }
  } else {
    if (typeof scenarioUiHooks.onSubmissionReset === 'function') {
      scenarioUiHooks.onSubmissionReset();
    }
  }

  syncSafetySetupInputsFromState();
  applyDepthRecolor();
  updateHistoryButtons();
  renderRoute();
  renderNoGoAreas();
  renderNavMarkers();
  renderParallelIndexLines();
  clearPiPreview();
  renderPassageTable();
  renderSelectedWaypointPanel();
  runAutomatedSafetyCheck();
  populateScenarioModal(State.currentScenario);

  if (typeof scenarioUiHooks.syncTimerFromClock === 'function') {
    scenarioUiHooks.syncTimerFromClock();
  } else if (typeof scenarioUiHooks.updateTimerDisplay === 'function') {
    scenarioUiHooks.updateTimerDisplay();
  }

  return true;
}

export function applyScenario(scenario, resetRoute = false, options = {}) {
  const {
    preserveChart = false,
    preserveRubric = false,
    skipFlyTo = false,
    preserveAutosave = false,
    skipRecordLookup = false
  } = options;
  const prevScenarioId = State.currentScenario?.scenarioId;
  const scenarioChanged = prevScenarioId !== scenario.scenarioId;

  State.currentScenario = JSON.parse(JSON.stringify(scenario));
  refreshFreePlotWorldDetail(); // world depth contours and seamark overlay: Free plotting only

  const isLoaded = !!scenario.isLoaded;
  State.vessel.name = scenario.vesselParticulars.name;
  State.vessel.draft = scenario.vesselParticulars.draft;
  State.vessel.serviceSpeed = scenario.vesselParticulars.serviceSpeed;

  const setText = (id, text) => {
    if (typeof document === 'undefined') return;
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setText('vesselNameBadge', State.vessel.name);
  // Top bar: Home label ("ESTI-MAR 0065" / "Free plotting"), countdown and Instructions
  syncTopBarForScenario(scenario);
  setText('vesselDraftBadge', isLoaded ? `${State.vessel.draft.toFixed(1)}m` : '--m');
  setText('vesselSpeedBadge', isLoaded ? `${State.vessel.serviceSpeed.toFixed(1)} kts` : '-- kts');
  setText('caliperSpeedRef', (State.vessel.serviceSpeed || 10.0).toFixed(1));

  const map = getMap();
  if (!preserveChart) {
    if (scenario.chartData && Array.isArray(scenario.chartData.features)) {
      State.chartData = normalizeChartGeoJson(JSON.parse(JSON.stringify(scenario.chartData)));
      if (map && map.getSource('chart-source')) {
        map.getSource('chart-source').setData(State.chartData);
      }
      updateChartSourceBanner(true, `${scenario.scenarioId || 'Scenario'} Chart`);
      clearActiveChart(); // chart travels with the scenario record itself
    } else if (!State.chartMeta.isCustom || (isLoaded && scenario.chartRegion === 'gibraltar')) {
      // (a Gibraltar exercise always gets the Gibraltar chart, even if another chart was loaded)
      clearActiveChart();
      const useGibraltar = isLoaded && scenario.chartRegion === 'gibraltar';
      State.chartData = normalizeChartGeoJson(JSON.parse(JSON.stringify(useGibraltar ? GIBRALTAR_CHART_GEOJSON : MARINDUQUE_BASE_CHART_GEOJSON)));
      if (map && map.getSource('chart-source')) {
        map.getSource('chart-source').setData(State.chartData);
      }
      updateChartSourceBanner(
        useGibraltar,
        useGibraltar ? 'Strait of Gibraltar Chart' : 'Base Chart: Marinduque / Tayabas Bay'
      );
    }
  }

  if (scenario.passageBounds) {
    setText('scenarioStartBadge', scenario.passageBounds.startPoint.name);
    setText('scenarioDestBadge', scenario.passageBounds.destinationPoint.name);
  } else {
    setText('scenarioStartBadge', 'UNASSIGNED');
    setText('scenarioDestBadge', 'UPLOAD .JSON');
  }
  updateScenarioBoundsLayers();

  // Single authoritative safety configuration hydration
  const baseSafety = createDefaultSafetyConfig(scenario);
  applySafetyConfigToState(baseSafety, State);
  syncSafetySetupInputsFromState();
  updateTopSafetyReadouts();
  toggleUkcPolicyFields(baseSafety.policy);

  if (!preserveRubric) {
    State.rubric = null;
  }

  const timeLimitSecs = isLoaded ? (Number(scenario.examDurationMinutes) || 60) * 60 : 0;
  State.timerRemainingSecs = timeLimitSecs;
  State.timerExpiredSubmitted = false;
  if (resetRoute || scenarioChanged) {
    State.elapsedSecs = 0;
    State.debriefAcknowledgment = null;
    State.assessmentResult = null;
    State.scenarioNavChecks = null;
  }

  // Check if there is an existing persisted record for this scenario
  const existingRecord = (!skipRecordLookup && isLoaded && scenario.scenarioId)
    ? loadSessionRecord(scenario.scenarioId, State.candidate)
    : null;

  if (existingRecord && existingRecord.isSubmitted) {
    hydrateStateFromRecord(existingRecord);
    if (typeof scenarioUiHooks.onSessionRestoredLocked === 'function') {
      scenarioUiHooks.onSessionRestoredLocked(existingRecord);
    }
    showToast(`"${scenario.title}": your submitted route is back (locked).`, 'info', 3400);
  } else if (existingRecord && !preserveAutosave && (
    existingRecord.startedAtMs ||
    (Array.isArray(existingRecord.waypoints) && existingRecord.waypoints.length > 0)
  )) {
    hydrateStateFromRecord(existingRecord);
    if (typeof scenarioUiHooks.onSubmissionReset === 'function') {
      scenarioUiHooks.onSubmissionReset();
    }
    showToast(`"${scenario.title}": your unfinished route is back.`, 'info', 3200);
  } else if (resetRoute) {
    State.isSubmitted = false;
    State.timerRunning = false;
    syncTimerPlayPauseIconUI(false);
    State.session = {
      ...createInitialSessionState(),
      scenarioId: scenario.scenarioId || '',
      timeLimitSecs
    };
    if (typeof scenarioUiHooks.onSubmissionReset === 'function') {
      scenarioUiHooks.onSubmissionReset();
    }
    State.waypoints = [];
    State.noGoAreas = [];
    State.navMarkers = [];
    State.parallelIndexLines = [];
    State.appraisal = createEmptyAppraisal();
    State.pendingPiLeg = null;
    State.selectedWaypointIndex = null;
    State.selectedLegIndex = null;
    State.undoStack = [];
    State.redoStack = [];
    State.scenarioNavChecks = null;
    State.assessmentResult = null;
    if (!preserveAutosave) {
      clearSessionStorage(scenario.scenarioId || '__FREE_PLOT__', State.candidate);
    }
    updateRouteHazardOverlay([]);
  }

  updateHistoryButtons();
  applyDepthRecolor();
  renderRoute();
  renderNoGoAreas();
  renderNavMarkers();
  renderParallelIndexLines();
  clearPiPreview();
  renderPassageTable();
  renderSelectedWaypointPanel();
  syncAppraisalUI();

  if (State.waypoints.length > 0 || resetRoute) {
    runAutomatedSafetyCheck();
  }

  if (typeof scenarioUiHooks.syncTimerFromClock === 'function') {
    scenarioUiHooks.syncTimerFromClock();
  } else if (typeof scenarioUiHooks.updateTimerDisplay === 'function') {
    scenarioUiHooks.updateTimerDisplay();
  }

  if (isLoaded) {
    State.currentScenario.mapConstraints = deriveScenarioMapConstraints(State.currentScenario, State.chartData);
  } else {
    resetMapConstraints();
  }

  if (map && !skipFlyTo && isLoaded) {
    centerMapOnFeaturesOrScenario(State.currentScenario, State.chartData, State.currentScenario.mapConstraints);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mist:chart-updated'));
  }
}

/**
 * Loads the current trainee's own attempt on the loaded exercise (restoring it, or starting a fresh
 * one), without reloading the chart. Called when the trainee changes on the welcome screen, so a
 * trainee never sees another trainee's route or results on a shared computer.
 */
export function loadAttemptForCurrentTrainee() {
  const onScreen = State.currentScenario;
  if (!onScreen?.isLoaded) return;
  // The exercise on screen may be another trainee's saved copy (e.g. with an older time limit),
  // and so may the rubric: a new attempt gets the exercise's rubric as it is now
  const definition = currentExerciseDefinition(onScreen.scenarioId) || onScreen;
  const rubricNow = currentExerciseRubric(onScreen.scenarioId);
  if (rubricNow) State.rubric = rubricNow;
  applyScenario(scenarioForTrainee(definition), true, { preserveChart: true, preserveRubric: true, skipFlyTo: true });
}

/**
 * The exercise to show the current trainee: their own started or submitted attempt keeps the
 * exercise as it was when they started it (time limit included); a new attempt gets `definition`,
 * the exercise as the instructor has it now.
 */
function scenarioForTrainee(definition) {
  const own = loadSessionRecord(definition.scenarioId, State.candidate);
  const ownStarted = own && (own.isSubmitted || own.startedAtMs || own.waypoints?.length > 0);
  return ownStarted && own.scenario?.isLoaded ? own.scenario : definition;
}

// The exercise as the instructor has it now (not a saved attempt's copy), by scenario ID.
const exerciseDefinitions = new Map();

const exerciseRubrics = new Map();

function rememberExerciseDefinition(scenario, rubric) {
  if (!scenario?.isLoaded || !scenario.scenarioId) return;
  exerciseDefinitions.set(scenario.scenarioId, JSON.parse(JSON.stringify(scenario)));
  if (rubric) exerciseRubrics.set(scenario.scenarioId, JSON.parse(JSON.stringify(rubric)));
}

/** The exercise's rubric as the instructor has it now (not a saved attempt's copy), or null. */
function currentExerciseRubric(scenarioId) {
  if (scenarioId && scenarioId === ESTI_MAR_0065_TEMPLATE_SCENARIO.scenarioId) {
    return JSON.parse(JSON.stringify(ESTI_MAR_0065_RUBRIC));
  }
  const r = exerciseRubrics.get(scenarioId);
  return r ? JSON.parse(JSON.stringify(r)) : null;
}

function currentExerciseDefinition(scenarioId) {
  if (scenarioId && scenarioId === ESTI_MAR_0065_TEMPLATE_SCENARIO.scenarioId) {
    return { ...JSON.parse(JSON.stringify(ESTI_MAR_0065_TEMPLATE_SCENARIO)), isLoaded: true };
  }
  const def = exerciseDefinitions.get(scenarioId);
  return def ? JSON.parse(JSON.stringify(def)) : null;
}

export function startFreshAttempt() {
  const scenarioId = State.currentScenario?.scenarioId || '__FREE_PLOT__';
  clearSessionStorage(scenarioId, State.candidate);
  State.isSubmitted = false;
  State.session = createInitialSessionState();
  State.assessmentResult = null;
  State.debriefAcknowledgment = null;
  State.timerRunning = false;
  if (typeof scenarioUiHooks.onSubmissionReset === 'function') {
    scenarioUiHooks.onSubmissionReset();
  }
  applyScenario(State.currentScenario || EMPTY_SCENARIO, true, {
    preserveChart: true,
    preserveRubric: true,
    skipRecordLookup: true
  });
  showToast('New attempt started.', 'info', 2600);
}

/** A berth's harbour-area radius (NM) from a package point, kept only when it is a sensible number. */
function berthRadiusOf(point) {
  const r = Number(point?.berthRadiusNM);
  return Number.isFinite(r) && r > 0 && r <= 3 ? { berthRadiusNM: r } : {};
}

export function buildLocalScenarioPackage(scenarioObj, rubricObj, chartGeoJson) {
  const s = JSON.parse(JSON.stringify(scenarioObj));
  const icStart = s.passageBounds?.startPoint || { name: 'START POINT', lat: 0, lon: 0 };
  const icDest = s.passageBounds?.destinationPoint || icStart;
  const resolvedRubric = rubricObj
    ? JSON.parse(JSON.stringify(rubricObj))
    : JSON.parse(JSON.stringify(STCW_DEFAULT_RUBRIC));

  return {
    examId: s.scenarioId,
    title: s.title,
    chartRegion: s.chartRegion || 'custom',
    examDurationMinutes: s.examDurationMinutes || 60,
    departureTime: s.departureTime || '08:00',
    instructions: s.instructions || '',
    mapView: s.mapView || null,
    mapConstraints: s.mapConstraints ? JSON.parse(JSON.stringify(s.mapConstraints)) : null,
    vessel: JSON.parse(JSON.stringify(s.vesselParticulars || {})),
    initialCondition: {
      startPoint: icStart,
      destinationPoint: icDest,
      departureTime: s.departureTime || '08:00',
      serviceSpeed: s.vesselParticulars?.serviceSpeed || 10.0,
      safetyDepth: s.safetyParameters?.safetyDepth || 10.0,
      defaultXte: s.safetyParameters?.defaultXte || 0.25,
      maxAllowedXte: s.safetyParameters?.maxAllowedXte || 0.50,
      requiredWaypoints: JSON.parse(JSON.stringify(s.requiredWaypoints || [])),
      referenceLandmarks: JSON.parse(JSON.stringify(s.referenceLandmarks || []))
    },
    safetyParameters: JSON.parse(JSON.stringify(s.safetyParameters || {})),
    rubricCriteria: resolvedRubric,
    chartData: JSON.parse(JSON.stringify(chartGeoJson || State.chartData))
  };
}

export function downloadTemplateScenario() {
  const pkg = buildLocalScenarioPackage(ESTI_MAR_0065_TEMPLATE_SCENARIO, ESTI_MAR_0065_RUBRIC, GIBRALTAR_CHART_GEOJSON);
  downloadTextFileUI(JSON.stringify(pkg, null, 2), 'application/json', 'esti_mar_0065_template_scenario.json');
  showToast('Example scenario file downloaded (Gibraltar chart and 85-point rubric included).', 'success', 3500);
}

export function loadEstiMar0065Preset() {
  const map = getMap();
  State.rubric = JSON.parse(JSON.stringify(ESTI_MAR_0065_RUBRIC));
  State.chartData = normalizeChartGeoJson(JSON.parse(JSON.stringify(GIBRALTAR_CHART_GEOJSON)));
  // the exercise uses its own chart: a chart loaded earlier for Free plotting is no longer active
  clearActiveChart();
  if (map && map.getSource('chart-source')) {
    map.getSource('chart-source').setData(State.chartData);
  }
  updateChartSourceBanner(true, 'Strait of Gibraltar Chart');
  const scenario = { ...JSON.parse(JSON.stringify(ESTI_MAR_0065_TEMPLATE_SCENARIO)), isLoaded: true };
  applyScenario(scenarioForTrainee(scenario), true, { preserveChart: true, preserveRubric: true, skipFlyTo: true });
  centerMapOnFeaturesOrScenario(State.currentScenario, State.chartData, State.currentScenario.mapConstraints);
  populateScenarioModal(State.currentScenario);
  setLocalScenarioFeedback(`Loaded practice scenario: ${scenario.title}.`, 'success');
  if (!isRouteLocked(State)) {
    showToast('Loaded ESTI-MAR 0065 Gibraltar Strait Westbound scenario.', 'success', 3500);
  }
}

export function parseOptionalMapConstraints(rawConstraints) {
  if (rawConstraints === undefined || rawConstraints === null) {
    return { ok: true, constraints: null };
  }
  if (typeof rawConstraints !== 'object' || Array.isArray(rawConstraints)) {
    return { ok: false, error: 'mapConstraints (object with optional minZoom, maxZoom, maxBounds)' };
  }

  const minZoom = rawConstraints.minZoom !== undefined ? Number(rawConstraints.minZoom) : 9;
  const maxZoom = rawConstraints.maxZoom !== undefined ? Number(rawConstraints.maxZoom) : 15;
  if (!isFinite(minZoom) || minZoom < 0 || minZoom > 22) {
    return { ok: false, error: 'mapConstraints.minZoom (number between 0 and 22)' };
  }
  if (!isFinite(maxZoom) || maxZoom < 0 || maxZoom > 22) {
    return { ok: false, error: 'mapConstraints.maxZoom (number between 0 and 22)' };
  }
  if (minZoom > maxZoom) {
    return { ok: false, error: 'mapConstraints (minZoom must be <= maxZoom)' };
  }

  let normalizedBounds = null;
  if (rawConstraints.maxBounds !== undefined && rawConstraints.maxBounds !== null) {
    const b = rawConstraints.maxBounds;
    let west;
    let south;
    let east;
    let north;
    if (Array.isArray(b) && b.length === 2 && Array.isArray(b[0]) && Array.isArray(b[1])) {
      [west, south] = b[0].map(Number);
      [east, north] = b[1].map(Number);
    } else if (Array.isArray(b) && b.length === 4) {
      [west, south, east, north] = b.map(Number);
    } else {
      return { ok: false, error: 'mapConstraints.maxBounds (expected [[west, south], [east, north]])' };
    }
    const coordsValid = isFinite(west) && isFinite(south) && isFinite(east) && isFinite(north) &&
      west >= -180 && east <= 180 && west < east &&
      south >= -85 && north <= 85 && south < north;
    if (!coordsValid) {
      return { ok: false, error: 'mapConstraints.maxBounds (valid WGS84 [[west, south], [east, north]] bounds)' };
    }
    normalizedBounds = [[west, south], [east, north]];
  }

  return {
    ok: true,
    constraints: {
      minZoom,
      maxZoom,
      maxBounds: normalizedBounds,
      // true: the view may go past the chart's own coverage (the background map and overview
      // depths show around it), up to maxBounds. Default: held inside the chart.
      ...(rawConstraints.showBeyondChart === true ? { showBeyondChart: true } : {})
    }
  };
}

export function validateAndParseLocalScenario(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      error: 'Invalid scenario file: JSON root must be an object containing examId, vessel, initialCondition, and rubricCriteria.'
    };
  }

  const missingOrInvalid = [];

  if (typeof raw.examId !== 'string' || !raw.examId.trim()) {
    missingOrInvalid.push('examId (non-empty string)');
  }

  if (!raw.vessel || typeof raw.vessel !== 'object' || Array.isArray(raw.vessel)) {
    missingOrInvalid.push('vessel (object with vessel particulars)');
  } else {
    const hasVesselName = typeof (raw.vessel.name ?? raw.vessel.vesselName) === 'string' &&
      String(raw.vessel.name ?? raw.vessel.vesselName).trim().length > 0;
    const rawDraft = raw.vessel.draft ?? raw.vessel.staticDraft;
    const rawSpeed = raw.vessel.serviceSpeed ?? raw.vessel.speed;
    if (!hasVesselName) {
      missingOrInvalid.push('vessel.name (vessel name string)');
    }
    if (rawDraft !== undefined && (!isFinite(Number(rawDraft)) || Number(rawDraft) <= 0)) {
      missingOrInvalid.push('vessel.draft (positive number)');
    }
    if (rawSpeed !== undefined && (!isFinite(Number(rawSpeed)) || Number(rawSpeed) <= 0)) {
      missingOrInvalid.push('vessel.serviceSpeed (positive number)');
    }
  }

  if (!raw.initialCondition || typeof raw.initialCondition !== 'object' || Array.isArray(raw.initialCondition)) {
    missingOrInvalid.push('initialCondition (object with starting position/parameters)');
  } else {
    const ic = raw.initialCondition;
    const sp = ic.startPoint || ic.initialPosition || raw.passageBounds?.startPoint || {};
    const latCandidate = sp.lat ?? sp.latitude ?? ic.lat ?? ic.initialLat;
    const lonCandidate = sp.lon ?? sp.lng ?? sp.longitude ?? ic.lon ?? ic.initialLon;
    const hasCoords = latCandidate !== undefined && lonCandidate !== undefined &&
      isFinite(Number(latCandidate)) && isFinite(Number(lonCandidate));
    if (!hasCoords) {
      missingOrInvalid.push('initialCondition.startPoint (valid lat & lon coordinates)');
    }
  }

  const hasRubricObj = raw.rubricCriteria && typeof raw.rubricCriteria === 'object' && !Array.isArray(raw.rubricCriteria) &&
    ((Array.isArray(raw.rubricCriteria.criteria) && raw.rubricCriteria.criteria.length > 0) ||
     (Array.isArray(raw.rubricCriteria.items) && raw.rubricCriteria.items.length > 0));
  const hasRubricArr = Array.isArray(raw.rubricCriteria) && raw.rubricCriteria.length > 0;
  if (!hasRubricObj && !hasRubricArr) {
    missingOrInvalid.push('rubricCriteria (non-empty criteria array or rubric object)');
  }

  const rawDuration = raw.examDurationMinutes ?? raw.initialCondition?.timeLimitMinutes ?? raw.initialCondition?.durationMinutes;
  if (rawDuration !== undefined && rawDuration !== null) {
    const numDur = Number(rawDuration);
    if (!isFinite(numDur) || numDur <= 0) {
      missingOrInvalid.push('examDurationMinutes (positive number of minutes)');
    }
  }

  if (raw.mapConstraints !== undefined && raw.mapConstraints !== null) {
    const mcRes = parseOptionalMapConstraints(raw.mapConstraints);
    if (!mcRes.ok) {
      missingOrInvalid.push(mcRes.error);
    }
  }

  if (missingOrInvalid.length > 0) {
    return {
      ok: false,
      error: `Invalid scenario file. Missing or corrupted field(s): ${missingOrInvalid.join(', ')}.`
    };
  }

  if (raw.chartData !== undefined && raw.chartData !== null) {
    if (!isValidFeatureCollection(raw.chartData)) {
      return {
        ok: false,
        error: 'Corrupted embedded chartData: expected a valid GeoJSON FeatureCollection with valid Feature geometries.'
      };
    }
  }

  const ic = raw.initialCondition;
  const v = raw.vessel;
  const spRaw = raw.safetyParameters || {};

  const startRaw = ic.startPoint || ic.initialPosition || raw.passageBounds?.startPoint || {};
  const startLat = Number(startRaw.lat ?? startRaw.latitude ?? ic.lat ?? ic.initialLat ?? 0);
  const startLon = Number(startRaw.lon ?? startRaw.lng ?? startRaw.longitude ?? ic.lon ?? ic.initialLon ?? 0);
  const rawHeading = startRaw.heading ?? startRaw.initialHeading ?? ic.initialHeading ?? raw.initialHeading;
  const startHeading = (rawHeading !== undefined && rawHeading !== null && isFinite(Number(rawHeading)))
    ? ((Number(rawHeading) % 360) + 360) % 360
    : (raw.chartRegion === 'gibraltar' ? 236 : null);
  const startPoint = {
    name: startRaw.name || ic.startName || 'INITIAL POSITION',
    lat: startLat,
    lon: startLon,
    ...(startHeading !== null ? { heading: startHeading } : {}),
    ...berthRadiusOf(startRaw)
  };

  const destRaw = ic.destinationPoint || ic.destination || raw.passageBounds?.destinationPoint || {};
  const destLat = Number(destRaw.lat ?? destRaw.latitude ?? ic.destLat ?? startPoint.lat);
  const destLon = Number(destRaw.lon ?? destRaw.lng ?? destRaw.longitude ?? ic.destLon ?? startPoint.lon);
  const destinationPoint = {
    name: destRaw.name || ic.destinationName || 'DESTINATION TERMINAL',
    lat: isFinite(destLat) ? destLat : startPoint.lat,
    lon: isFinite(destLon) ? destLon : startPoint.lon,
    ...berthRadiusOf(destRaw)
  };

  const draftVal = Number(v.draft ?? v.staticDraft ?? ic.draft ?? 7.5);
  const speedVal = Number(v.serviceSpeed ?? v.speed ?? ic.serviceSpeed ?? ic.speed ?? 12.0);
  const parsedConstraints = parseOptionalMapConstraints(raw.mapConstraints).constraints;

  const scenario = {
    scenarioId: raw.examId.trim(),
    isLoaded: true,
    title: String(raw.title || raw.examTitle || raw.examId).trim(),
    chartRegion: raw.chartRegion || 'custom',
    mapView: raw.mapView && Array.isArray(raw.mapView.center) ? raw.mapView : null,
    mapConstraints: parsedConstraints,
    instructions: raw.instructions || raw.briefing || ic.instructions || 'Conduct voyage appraisal and passage planning strictly in accordance with the uploaded local assessment package.',
    examDurationMinutes: (() => {
      const val = Number(raw.examDurationMinutes ?? ic.timeLimitMinutes ?? ic.durationMinutes ?? 60);
      return isFinite(val) && val > 0 ? Math.round(val) : 60;
    })(),
    departureTime: raw.departureTime || ic.departureTime || '08:00',
    vesselParticulars: {
      name: String(v.name || v.vesselName).trim(),
      callSign: v.callSign || 'CALLSIGN',
      type: v.type || v.vesselType || 'Commercial Vessel',
      draft: isFinite(draftVal) && draftVal > 0 ? draftVal : 7.5,
      beam: Number(v.beam ?? 28.0) || 28.0,
      loa: Number(v.loa ?? 180.0) || 180.0,
      serviceSpeed: isFinite(speedVal) && speedVal > 0 ? speedVal : 12.0,
      maxManeuveringSpeed: Number(v.maxManeuveringSpeed ?? speedVal) || 10.0
    },
    safetyParameters: {
      safetyDepth: Number(spRaw.safetyDepth ?? ic.safetyDepth ?? (draftVal + 2.0)) || 9.8,
      defaultXte: Number(spRaw.defaultXte ?? ic.defaultXte ?? 0.25) || 0.25,
      maxAllowedXte: Number(spRaw.maxAllowedXte ?? ic.maxAllowedXte ?? 0.50) || 0.50,
      ukcEnabled: spRaw.ukcEnabled !== undefined ? !!spRaw.ukcEnabled : true,
      ukcConfig: spRaw.ukcConfig || {
        policy: 'percent',
        requiredPercent: 15,
        fixedMarginMeters: Number((draftVal * 0.15).toFixed(2)),
        estimatedSquat: 0.60,
        catzocCategory: '0.50',
        catzocAllowance: 0.50,
        heightOfTide: 0.00
      }
    },
    passageBounds: { startPoint, destinationPoint },
    requiredWaypoints: JSON.parse(JSON.stringify(ic.requiredWaypoints || raw.requiredWaypoints || [])),
    referenceLandmarks: JSON.parse(JSON.stringify(ic.referenceLandmarks || raw.referenceLandmarks || []))
  };

  let rubric;
  if (Array.isArray(raw.rubricCriteria)) {
    const usesPointsAwarded = raw.rubricCriteria.some(c => typeof c.maxPoints === 'number' || Boolean(c.rule));
    const totalPts = raw.rubricCriteria.reduce((acc, c) => acc + (Number(c.maxPoints) || 0), 0);
    rubric = {
      rubricId: `${scenario.scenarioId}-RUBRIC`,
      title: `${scenario.title} Rubric`,
      description: 'Loaded from local scenario package.',
      evaluationMode: usesPointsAwarded ? 'points_awarded' : 'deduction',
      maxScore: raw.maxScore || (usesPointsAwarded ? totalPts : 100) || 100,
      passingScore: raw.passingScore || 60,
      excludedItemNote: raw.excludedItemNote || '',
      criteria: JSON.parse(JSON.stringify(raw.rubricCriteria)),
      gradeBands: Array.isArray(raw.gradeBands) ? JSON.parse(JSON.stringify(raw.gradeBands)) : []
    };
  } else {
    const rc = raw.rubricCriteria;
    const criteriaArr = rc.criteria || rc.items || [];
    const usesPointsAwarded = rc.evaluationMode === 'points_awarded' || criteriaArr.some(c => typeof c.maxPoints === 'number' || Boolean(c.rule));
    const totalPts = criteriaArr.reduce((acc, c) => acc + (Number(c.maxPoints) || 0), 0);
    rubric = {
      rubricId: rc.rubricId || `${scenario.scenarioId}-RUBRIC`,
      title: rc.title || `${scenario.title} Rubric`,
      description: rc.description || 'Loaded from local scenario package.',
      evaluationMode: rc.evaluationMode || (usesPointsAwarded ? 'points_awarded' : 'deduction'),
      maxScore: rc.maxScore || (usesPointsAwarded ? totalPts : 100) || 100,
      passingScore: rc.passingScore || 60,
      excludedItemNote: rc.excludedItemNote || '',
      criteria: JSON.parse(JSON.stringify(criteriaArr)),
      gradeBands: Array.isArray(rc.gradeBands) ? JSON.parse(JSON.stringify(rc.gradeBands)) : []
    };
  }

  return {
    ok: true,
    scenario,
    rubric,
    embeddedChartData: raw.chartData ? JSON.parse(JSON.stringify(raw.chartData)) : null
  };
}

export function setLocalScenarioFeedback(message, type) {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('localScenarioFeedback');
  if (!el) return;
  if (!message) {
    el.className = 'upload-feedback';
    el.textContent = '';
    return;
  }
  el.className = `upload-feedback ${type}`;
  el.textContent = message;
}

export function deriveScenarioMapConstraints(scenario, chartGeoJson) {
  if (scenario?.mapConstraints && typeof scenario.mapConstraints === 'object') {
    const parsed = parseOptionalMapConstraints(scenario.mapConstraints);
    if (parsed.ok && parsed.constraints) {
      return parsed.constraints;
    }
  }

  if (scenario?.chartRegion === 'gibraltar') {
    return JSON.parse(JSON.stringify(ESTI_MAR_0065_TEMPLATE_SCENARIO.mapConstraints));
  }

  let bbox = null;
  if (chartGeoJson && Array.isArray(chartGeoJson.features) && chartGeoJson.features.length > 0) {
    try {
      const candidate = turf.bbox(chartGeoJson);
      if (candidate.every(isFinite)) bbox = candidate;
    } catch {
      bbox = null;
    }
  }
  if (!bbox && scenario?.passageBounds) {
    const sp = scenario.passageBounds.startPoint;
    const dp = scenario.passageBounds.destinationPoint;
    if (sp && dp && isFinite(sp.lon) && isFinite(sp.lat) && isFinite(dp.lon) && isFinite(dp.lat)) {
      bbox = [
        Math.min(sp.lon, dp.lon),
        Math.min(sp.lat, dp.lat),
        Math.max(sp.lon, dp.lon),
        Math.max(sp.lat, dp.lat)
      ];
    }
  }

  let maxBounds = null;
  if (bbox) {
    // Chart data: exactly its coverage (no padding, so the chart edge never shows).
    // Passage points only: pad so the area around the route is visible.
    const pad = chartGeoJson?.features?.length ? 0 : 0.45;
    const west = Math.max(-180, Number((bbox[0] - pad).toFixed(4)));
    const south = Math.max(-85, Number((bbox[1] - pad).toFixed(4)));
    const east = Math.min(180, Number((bbox[2] + pad).toFixed(4)));
    const north = Math.min(85, Number((bbox[3] + pad).toFixed(4)));
    if (west < east && south < north) {
      maxBounds = [[west, south], [east, north]];
    }
  }

  return {
    minZoom: 8,
    maxZoom: 16,
    maxBounds
  };
}

function scheduleScenarioConstraintLock(constraints, target = null) {
  const map = getMap();
  if (!map || !constraints) return;

  scenarioTransitionToken++;
  const token = scenarioTransitionToken;
  if (pendingConstraintTimer) {
    clearTimeout(pendingConstraintTimer);
    pendingConstraintTimer = null;
  }

  let applied = false;
  const finalizeLock = () => {
    if (applied || token !== scenarioTransitionToken) return;
    applied = true;
    if (pendingConstraintTimer) {
      clearTimeout(pendingConstraintTimer);
      pendingConstraintTimer = null;
    }
    if (State.currentScenario?.isLoaded) {
      // If the fly-in is still running (slow or background window), finish it at its target
      // first: locking mid-flight would clamp the camera to whichever edge it is passing
      if (target && map.isMoving()) {
        map.stop();
        map.jumpTo(target);
      }
      applyScenarioMapConstraints(constraints);
    }
  };

  map.once('moveend', finalizeLock);
  pendingConstraintTimer = setTimeout(finalizeLock, 950);
}

export function centerMapOnFeaturesOrScenario(scenario, chartGeoJson, constraintsOverride = null) {
  const map = getMap();
  if (!map) return;
  const padding = getMapFitPadding();
  const resolvedConstraints = constraintsOverride || (scenario?.isLoaded ? deriveScenarioMapConstraints(scenario, chartGeoJson) : null);

  if (scenario?.isLoaded) {
    clearMapConstraintsTemporarily();
  }

  const fitMaxZoom = resolvedConstraints?.maxZoom || 16;

  // A scenario's own starting view (mapView: the instructor's chosen centre and zoom) wins over
  // fitting its start, destination and landmarks
  if (scenario?.mapView && Array.isArray(scenario.mapView.center)) {
    let targetZoom = scenario.mapView.zoom || 10.6;
    if (resolvedConstraints) {
      targetZoom = Math.max(resolvedConstraints.minZoom, Math.min(resolvedConstraints.maxZoom, targetZoom));
    }
    map.flyTo({ center: scenario.mapView.center, zoom: targetZoom, duration: 800 });
    if (scenario.isLoaded) scheduleScenarioConstraintLock(resolvedConstraints, { center: scenario.mapView.center, zoom: targetZoom });
    return;
  }

  if (scenario) {
    const scenarioBounds = buildScenarioFitBounds(scenario);
    if (!scenarioBounds.isEmpty()) {
      const sw = scenarioBounds.getSouthWest();
      const ne = scenarioBounds.getNorthEast();
      if (sw.lng === ne.lng && sw.lat === ne.lat) {
        const singleZoom = resolvedConstraints
          ? Math.max(resolvedConstraints.minZoom, Math.min(resolvedConstraints.maxZoom, 11.5))
          : 11.5;
        map.flyTo({ center: [sw.lng, sw.lat], zoom: singleZoom, padding, duration: 800 });
      } else {
        map.fitBounds(scenarioBounds, { padding, duration: 800, maxZoom: fitMaxZoom });
      }
      if (scenario.isLoaded) scheduleScenarioConstraintLock(resolvedConstraints);
      return;
    }
  }

  if (chartGeoJson && Array.isArray(chartGeoJson.features) && chartGeoJson.features.length > 0) {
    try {
      const bbox = turf.bbox(chartGeoJson);
      if (isFinite(bbox[0]) && isFinite(bbox[1]) && isFinite(bbox[2]) && isFinite(bbox[3])) {
        if (bbox[0] === bbox[2] && bbox[1] === bbox[3]) {
          const singleZoom = resolvedConstraints ? Math.max(resolvedConstraints.minZoom, Math.min(resolvedConstraints.maxZoom, 11.5)) : 11.5;
          map.flyTo({ center: [bbox[0], bbox[1]], zoom: singleZoom, padding, duration: 800 });
        } else {
          map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding, duration: 800, maxZoom: fitMaxZoom });
        }
        if (scenario?.isLoaded) scheduleScenarioConstraintLock(resolvedConstraints);
        return;
      }
    } catch {
      // Fall through to mapView
    }
  }

  if (scenario?.mapView && Array.isArray(scenario.mapView.center)) {
    let targetZoom = scenario.mapView.zoom || 10.6;
    if (resolvedConstraints) {
      targetZoom = Math.max(resolvedConstraints.minZoom, Math.min(resolvedConstraints.maxZoom, targetZoom));
    }
    map.flyTo({ center: scenario.mapView.center, zoom: targetZoom, padding, duration: 800 });
    if (scenario?.isLoaded) scheduleScenarioConstraintLock(resolvedConstraints);
  } else if (scenario?.isLoaded && resolvedConstraints) {
    applyScenarioMapConstraints(resolvedConstraints);
  }
}

export function clearScenario() {
  scenarioTransitionToken++;
  if (pendingConstraintTimer) {
    clearTimeout(pendingConstraintTimer);
    pendingConstraintTimer = null;
  }

  State.timerRunning = false;
  syncTimerPlayPauseIconUI(false);

  // Note: preserves submitted scenario archives on disk while returning active view to free-plot mode
  State.chartMeta.isCustom = false;
  applyScenario(EMPTY_SCENARIO, true, { preserveAutosave: true });
  resetMapConstraints();
  setLocalScenarioFeedback('', '');
  populateScenarioModal(State.currentScenario);

  const map = getMap();
  if (map) {
    // Behind the welcome window (blurred over the map) an animation redraws the whole screen
    // every frame and makes the picker feel stuck: jump there, as exercises do.
    const welcomeOpen = typeof document !== 'undefined' && document.body?.classList.contains('welcome-open');
    if (welcomeOpen) map.jumpTo({ center: [122.0, 12.5], zoom: 5 });
    else map.flyTo({ center: [122.0, 12.5], zoom: 5, duration: 700 });
  }
  showToast('Back to free plotting. Submitted attempts are kept.', 'info', 3000);
}

/**
 * Applies an already-parsed local scenario package (from a file upload or the JSON Library).
 * Returns { ok, error? }.
 */
export function applyLocalScenarioPackage(parsed, sourceName = 'scenario.json') {
  const result = validateAndParseLocalScenario(parsed);
  if (!result.ok) {
    setLocalScenarioFeedback(result.error, 'error');
    showToast(result.error, 'danger', 5500);
    return { ok: false, error: result.error };
  }

  const { scenario, rubric, embeddedChartData } = result;
  const map = getMap();

  State.rubric = JSON.parse(JSON.stringify(rubric));

  let preserveChart = false;
  if (embeddedChartData) {
    preserveChart = true;
    State.chartData = normalizeChartGeoJson(JSON.parse(JSON.stringify(embeddedChartData)));
    if (map && map.getSource('chart-source')) {
      map.getSource('chart-source').setData(State.chartData);
    }
    updateChartSourceBanner(true, `${sourceName} (Embedded)`);
    saveActiveChart({
      name: `${sourceName} (Embedded)`,
      chartData: embeddedChartData,
      source: 'scenario',
      scenarioId: scenario.scenarioId
    });
  } else if (State.chartMeta.isCustom && State.chartData?.features?.length > 0) {
    preserveChart = true;
  }

  rememberExerciseDefinition(scenario, rubric);
  applyScenario(scenarioForTrainee(scenario), true, {
    preserveChart,
    preserveRubric: true,
    skipFlyTo: true
  });

  centerMapOnFeaturesOrScenario(
    State.currentScenario,
    embeddedChartData || State.chartData,
    State.currentScenario.mapConstraints
  );
  populateScenarioModal(State.currentScenario);

  const chartMsg = embeddedChartData
    ? `Embedded Chart: ${embeddedChartData.features.length} features loaded.`
    : (State.chartData?.features?.length > 0
        ? `Using separately uploaded chart (${State.chartData.features.length} chart objects).`
        : 'No embedded chartData — upload a separate .geojson chart if needed.');
  const successMsg = `Loaded "${scenario.title}" (${scenario.scenarioId}) · Rubric: ${rubric.title} (${rubric.maxScore || 100} pts) · ${chartMsg}`;
  setLocalScenarioFeedback(successMsg, 'success');
  if (!isRouteLocked(State)) {
    showToast(`Loaded scenario "${scenario.title}"`, 'success', 3500);
  }
  return { ok: true };
}

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // same cap as the JSON Library

function rejectOversizedFile(file) {
  if (file && file.size > MAX_UPLOAD_BYTES) {
    const msg = `"${file.name}" is larger than the 15 MB limit.`;
    setLocalScenarioFeedback(msg, 'error');
    showToast(msg, 'danger', 5000);
    return true;
  }
  return false;
}

export function restoreDefaultBaseChart() {
  if (!ensureChartEditable('restore the base chart')) return false;
  clearActiveChart();
  State.chartData = normalizeChartGeoJson(JSON.parse(JSON.stringify(MARINDUQUE_BASE_CHART_GEOJSON)));
  const map = getMap();
  if (map && map.getSource('chart-source')) {
    map.getSource('chart-source').setData(State.chartData);
    applyDepthRecolor();
  }
  updateChartSourceBanner(false, 'Base Chart: Marinduque / Tayabas Bay');
  if (!State.currentScenario?.isLoaded && map) {
    map.flyTo({ center: [122.0, 12.5], zoom: 5, duration: 700 });
  }
  if (State.waypoints.length >= 2) {
    runAutomatedSafetyCheck();
  }
  showToast('Back to the Marinduque / Tayabas Bay chart.', 'info');
}

/**
 * Makes a parsed GeoJSON FeatureCollection the active chart (file upload, JSON Library,
 * or startup restore). Respects the exam chart lock unless `restoring` is set (startup
 * re-applies the chart that was already active, which is not a swap).
 * Returns true when applied.
 */
export function applyCustomChart(geojson, name = 'Custom chart', { restoring = false, persist = true, silent = false } = {}) {
  if (!restoring && !ensureChartEditable('import a different chart')) return false;
  if (!isValidFeatureCollection(geojson)) {
    if (!silent) showToast('This is not a chart file MIST can read (.geojson chart expected).', 'danger');
    return false;
  }
  State.chartData = normalizeChartGeoJson(JSON.parse(JSON.stringify(geojson)));
  const map = getMap();
  if (map && map.getSource('chart-source')) {
    map.getSource('chart-source').setData(State.chartData);
    applyDepthRecolor();
  }
  updateChartSourceBanner(true, name);
  if (persist) saveActiveChart({ name, chartData: geojson, source: 'upload' });
  if (!restoring) {
    centerMapOnFeaturesOrScenario(State.currentScenario?.mapView ? null : State.currentScenario, State.chartData);
  }
  if (State.waypoints.length >= 2) {
    runAutomatedSafetyCheck();
  }
  if (!silent) showToast(`Chart "${name}" loaded (${State.chartData.features.length} objects).`, 'success');
  return true;
}

export function handleGeoJsonChartFile(file) {
  if (!file) return false;
  if (!ensureChartEditable('import a different chart')) return false;
  if (rejectOversizedFile(file)) return false;
  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      applyCustomChart(JSON.parse(event.target.result), file.name);
    } catch (err) {
      showToast('The chart file is damaged: ' + err.message, 'danger');
    }
  };
  reader.onerror = () => {
    showToast(`Unable to read chart file "${file.name}".`, 'danger');
  };
  reader.readAsText(file);
  return true;
}

export function wireScenarioAndChartEvents(actions = {}) {
  const { startPlanningTimerAndPlot, openBriefingScreen } = actions;

  // Separate Custom GeoJSON Chart Upload (within Step 1: Scenario Selection)
  const fileInput = document.getElementById('chartFileInput');
  const importChartBtn = document.getElementById('scenImportChartBtn');
  const clearChartBtn = document.getElementById('scenClearChartBtn');
  if (importChartBtn && fileInput) {
    importChartBtn.addEventListener('click', () => fileInput.click());
  }
  if (clearChartBtn) {
    clearChartBtn.addEventListener('click', restoreDefaultBaseChart);
  }
  if (fileInput) {
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) {
        handleGeoJsonChartFile(file);
      }
      e.target.value = '';
    });
  }

  // Download Template Scenario (.json), in the instructor's Create-scenario view
  const downloadBtn = document.getElementById('downloadTemplateScenarioBtn');
  if (downloadBtn) {
    downloadBtn.addEventListener('click', downloadTemplateScenario);
  }

  // Start Planning Timer & Plot Route CTA + Clear Scenario inside Briefing tab
  const briefingStartTimerBtn = document.getElementById('briefingStartTimerBtn');
  // Before the exam this opens the full briefing (whose Start exam button starts it); once the
  // exam is running it resumes plotting.
  if (briefingStartTimerBtn && typeof startPlanningTimerAndPlot === 'function') {
    briefingStartTimerBtn.addEventListener('click', () => {
      const notStarted = State.currentScenario?.isLoaded && !isRouteLocked(State) && !State.session?.startedAtMs;
      if (notStarted && typeof openBriefingScreen === 'function') openBriefingScreen();
      else startPlanningTimerAndPlot();
    });
  }
}
