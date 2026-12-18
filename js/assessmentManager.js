/**
 * js/assessmentManager.js
 * Assessment lifecycle manager: authoritative wall-clock exam timer, submission locking,
 * immutable route snapshot recording, GPX/rubric/report payload generation, and
 * debrief acknowledgment persistence. Presentation lives in js/ui/assessmentUI.js.
 */

import {
  ESTI_MAR_0065_RUBRIC,
  STCW_DEFAULT_RUBRIC
} from './data/staticChartData.js';

import {
  State,
  isRouteLocked,
  isExamNotStarted,
  EXAM_NOT_STARTED_MESSAGE,
  computeChartFingerprint,
  getAuthoritativeSafetyConfig,
  showToast,
  escapeHtml,
  formatMaritimeLat,
  formatMaritimeLon
} from './state.js';

import { getMap } from './chartEngine.js';
import {
  computePassage,
  renderPassageTable,
  renderSelectedWaypointPanel
} from './scheduleManager.js';
import { runAutomatedSafetyCheck } from './validationEngine.js';
import { evaluateAssessment } from './evaluationEngine.js';
import { normalizeAppraisal } from './appraisal.js';
import { syncAppraisalUI } from './ui/appraisalUI.js';
import { syncSafetySetupInputsFromState } from './safetySetup.js';
import { updateHistoryButtons } from './tools/historyManager.js';
import {
  saveActiveSession,
  recordFinalizedSubmission,
  updateFinalizedMetadata
} from './persistenceManager.js';
import {
  updateTimerDisplayUI,
  syncTimerStartChromeUI,
  syncTimerPlayPauseIconUI,
  bindTimerVisibilityEvents,
  syncSubmissionLockDOM,
  openSubmitConfirmModalUI,
  closeSubmitConfirmModalUI,
  openAssessmentModalUI,
  renderAssessmentModalUI,
  readDebriefFormValues,
  syncDebriefAckStatusUI,
  renderPrintableReportModalUI,
  downloadTextFileUI,
  wireAssessmentUIEvents
} from './ui/assessmentUI.js';

let toolResetCallback = null;

export function setAssessmentToolResetHandler(fn) {
  toolResetCallback = fn;
}

function getActiveScenarioKey() {
  return State.currentScenario?.scenarioId || '__FREE_PLOT__';
}

function buildSubmittedSnapshot() {
  const waypoints = JSON.parse(JSON.stringify(State.waypoints || []));
  const safetyConfig = JSON.parse(JSON.stringify(getAuthoritativeSafetyConfig(State)));
  const passage = computePassage(
    waypoints,
    State.currentScenario?.departureTime,
    State.vessel?.serviceSpeed
  );

  return {
    capturedAtMs: Date.now(),
    chartFingerprint: computeChartFingerprint(State.chartData),
    waypoints,
    noGoAreas: (State.noGoAreas || []).map((ng) => ({
      id: ng.id,
      name: ng.name,
      desc: ng.desc,
      polygon: JSON.parse(JSON.stringify(ng.polygon || ng.feature || null))
    })),
    navMarkers: JSON.parse(JSON.stringify(State.navMarkers || [])),
    parallelIndexLines: JSON.parse(JSON.stringify(State.parallelIndexLines || [])),
    appraisal: normalizeAppraisal(State.appraisal),
    safetyConfig,
    passageSummary: {
      totalDistNM: passage.totalDistNM,
      totalHours: passage.totalHours,
      totalMinutes: passage.totalMinutes,
      finalEtaText: passage.finalEtaText
    }
  };
}

function getEffectiveElapsedSecs(nowMs = Date.now()) {
  if (isRouteLocked(State)) {
    return Math.max(0, Math.floor(Number(State.session?.elapsedAtSubmitSecs ?? State.elapsedSecs) || 0));
  }
  if (State.session?.startedAtMs) {
    return Math.max(0, Math.floor((nowMs - State.session.startedAtMs) / 1000));
  }
  return Math.max(0, Math.floor(Number(State.elapsedSecs) || 0));
}

export function updateTimerDisplay() {
  updateTimerDisplayUI({
    remainingSecs: State.timerRemainingSecs || 0,
    isTimedWarning: Boolean(State.currentScenario?.isLoaded && State.timerRemainingSecs <= 300)
  });
}

export function startAssessmentTimer({ forceStart = false, nowMs = Date.now() } = {}) {
  if (isRouteLocked(State)) return false;

  const isTimedScenario = Boolean(State.currentScenario?.isLoaded);
  const limitSecs = isTimedScenario
    ? Math.max(60, Math.round((Number(State.currentScenario.examDurationMinutes) || 60) * 60))
    : 0;

  if (!State.session.startedAtMs || (forceStart && State.session.status === 'idle')) {
    const scenarioId = getActiveScenarioKey();
    State.session.sessionId = State.session.sessionId || `sess-${scenarioId}-${nowMs}`;
    State.session.scenarioId = scenarioId;
    State.session.status = 'in_progress';
    State.session.startedAtMs = nowMs;
    State.session.timeLimitSecs = limitSecs;
    State.session.deadlineAtMs = limitSecs > 0 ? nowMs + limitSecs * 1000 : null;
    State.elapsedSecs = 0;
    State.timerRemainingSecs = limitSecs;
    saveActiveSession(State);
  }

  State.timerRunning = true;
  syncTimerStartChromeUI({ isTimedScenario });
  syncTimerFromClock(nowMs);
  return true;
}

export function syncTimerFromClock(nowMs = Date.now()) {
  if (isRouteLocked(State)) {
    const lockedElapsed = getEffectiveElapsedSecs(nowMs);
    State.elapsedSecs = lockedElapsed;
    if (State.session?.timeLimitSecs > 0) {
      State.timerRemainingSecs = Math.max(0, State.session.timeLimitSecs - lockedElapsed);
    }
    updateTimerDisplay();
    return;
  }

  if (State.session?.startedAtMs && State.session.status === 'in_progress') {
    const elapsed = Math.max(0, Math.floor((nowMs - State.session.startedAtMs) / 1000));
    State.elapsedSecs = elapsed;

    if (State.session.deadlineAtMs) {
      const remainingMs = State.session.deadlineAtMs - nowMs;
      State.timerRemainingSecs = Math.max(0, Math.ceil(remainingMs / 1000));
      updateTimerDisplay();

      if (remainingMs <= 0 && !State.timerExpiredSubmitted) {
        State.timerExpiredSubmitted = true;
        showToast('Assessment Time Expired! Route snapshot has been locked and submitted.', 'warning', 4500);
        submitAssessment({ autoExpired: true, nowMs });
      }
      return;
    }
  }

  updateTimerDisplay();
}

export function startCountdownTimer() {
  if (State.timerInterval) clearInterval(State.timerInterval);
  State.timerInterval = setInterval(() => {
    syncTimerFromClock();
  }, 500);

  bindTimerVisibilityEvents(() => {
    syncTimerFromClock();
  });
  syncTimerFromClock();
}

export function handleTimerToggleClick() {
  if (isRouteLocked(State)) {
    showToast('Submission finalized — timer is locked.', 'info', 2200);
    return;
  }

  // Timed assessment sessions cannot be paused or reset once started
  if (State.currentScenario?.isLoaded && State.session?.status === 'in_progress' && State.session?.startedAtMs) {
    showToast('Exam countdown cannot be paused or reset during an active timed assessment.', 'warning', 2800);
    return;
  }

  if (State.currentScenario?.isLoaded && State.session?.status === 'idle') {
    startAssessmentTimer({ forceStart: true });
    showToast('Assessment countdown started.', 'info', 2200);
    return;
  }

  // Free-plot mode non-exam toggle
  State.timerRunning = !State.timerRunning;
  if (State.timerRunning && !State.session.startedAtMs) {
    startAssessmentTimer({ forceStart: true });
  }
  syncTimerPlayPauseIconUI(State.timerRunning);
}

export function applySubmissionLockUI(locked = isRouteLocked(State)) {
  const isLocked = Boolean(locked);
  State.isSubmitted = isLocked;
  if (isLocked) {
    State.timerRunning = false;
    if (typeof toolResetCallback === 'function' && ![
      'select',
      'coord-inspect',
      'measure-dist',
      'measure-brg',
      'measure',
      'inspect-feature'
    ].includes(State.activeTool)) {
      toolResetCallback('select');
    }
  }

  syncSubmissionLockDOM(isLocked);
  updateHistoryButtons();
  renderPassageTable();
  renderSelectedWaypointPanel();
  syncSafetySetupInputsFromState();
  syncAppraisalUI();
}

export function buildSubmitConfirmSummary() {
  runAutomatedSafetyCheck();
  const passage = computePassage();
  const critCount = State.safetyAlerts.filter((a) => a.severity === 'CRITICAL').length;
  const warnCount = State.safetyAlerts.filter((a) => a.severity === 'WARNING').length;

  return {
    wpCount: State.waypoints.length,
    totalDistNM: passage.totalDistNM,
    totalMinutes: passage.totalMinutes,
    critCount,
    warnCount
  };
}

// Scores and the results report are for the instructor only. The instructor area (PIN-protected, on
// the welcome screen) turns this on while it shows a trainee's results; a trainee never sees them.
let instructorResultsAccess = false;

export function setInstructorResultsAccess(on) {
  instructorResultsAccess = Boolean(on);
}

export function hasInstructorResultsAccess() {
  return instructorResultsAccess;
}

const SUBMITTED_FOR_REVIEW_MESSAGE = 'Your route is submitted and locked. Your instructor will review your results.';

/** Instructor only: renders and opens the results report for the attempt currently loaded. */
export function openResultsForInstructor() {
  if (!instructorResultsAccess || !isRouteLocked(State) || !State.assessmentResult) return false;
  renderAssessmentModal(State.assessmentResult);
  openAssessmentModalUI();
  return true;
}

export function openSubmitConfirmModal() {
  if (isRouteLocked(State)) {
    if (!openResultsForInstructor()) showToast(SUBMITTED_FOR_REVIEW_MESSAGE, 'info', 3200);
    return;
  }

  if (isExamNotStarted(State)) {
    showToast(EXAM_NOT_STARTED_MESSAGE, 'warning', 3200);
    return;
  }

  if (State.waypoints.length < 2) {
    showToast('Cannot submit assessment. Route requires at least 2 waypoints.', 'warning');
    return;
  }

  openSubmitConfirmModalUI(buildSubmitConfirmSummary());
}

export function submitAssessment({ autoExpired = false, nowMs = Date.now() } = {}) {
  if (isRouteLocked(State)) {
    showToast('Duplicate submission blocked — assessment is already finalized.', 'warning', 2600);
    return {
      ok: false,
      reason: 'DUPLICATE_SUBMISSION_BLOCKED',
      result: State.assessmentResult
    };
  }

  // A scenario exam must be started before it can be submitted (otherwise the route was planned
  // outside the timed window and would score full time points).
  if (!autoExpired && isExamNotStarted(State)) {
    showToast(EXAM_NOT_STARTED_MESSAGE, 'warning', 3200);
    return { ok: false, reason: 'EXAM_NOT_STARTED' };
  }

  if (!autoExpired && State.waypoints.length < 2) {
    showToast('Cannot submit assessment. Route requires at least 2 waypoints.', 'warning');
    return { ok: false, reason: 'INSUFFICIENT_WAYPOINTS' };
  }

  closeSubmitConfirmModalUI();

  const elapsedSecs = getEffectiveElapsedSecs(nowMs);
  const validation = runAutomatedSafetyCheck();
  const snapshot = buildSubmittedSnapshot();

  const assessmentResult = evaluateAssessment({
    scenario: State.currentScenario,
    rubric: State.rubric,
    waypoints: snapshot.waypoints,
    validationSummary: validation.validationSummary,
    safetyAlerts: validation.safetyAlerts,
    routeAdvisories: validation.routeAdvisories,
    elapsedSecs,
    timeLimitSecs: State.session?.timeLimitSecs,
    chartFeatures: State.chartData?.features || [],
    submittedAtMs: nowMs,
    appraisal: snapshot.appraisal
  });

  const scenarioId = getActiveScenarioKey();
  const finalStatus = autoExpired ? 'expired_submitted' : 'submitted';

  State.session = {
    sessionId: State.session?.sessionId || `sess-${scenarioId}-${nowMs}`,
    scenarioId,
    status: finalStatus,
    startedAtMs: State.session?.startedAtMs || nowMs,
    timeLimitSecs: Number(State.session?.timeLimitSecs || 0),
    deadlineAtMs: State.session?.deadlineAtMs || null,
    submittedAtMs: nowMs,
    elapsedAtSubmitSecs: elapsedSecs,
    submittedRouteSnapshot: snapshot,
    assessmentResult,
    timerExpiredAutoSubmit: Boolean(autoExpired)
  };
  State.assessmentResult = assessmentResult;
  State.elapsedSecs = elapsedSecs;
  State.timerExpiredSubmitted = Boolean(autoExpired);

  applySubmissionLockUI(true);
  const persistRes = recordFinalizedSubmission(State, finalStatus);
  if (persistRes && !persistRes.ok && persistRes.reason === 'DUPLICATE_SUBMISSION_BLOCKED') {
    showToast('Existing finalized submission preserved from offline store.', 'warning', 2800);
    return {
      ok: false,
      reason: persistRes.reason,
      result: persistRes.record?.assessmentResult || assessmentResult
    };
  }

  // The trainee sees only that the route is submitted; the score is for the instructor.
  showToast(
    autoExpired
      ? 'Time is up. Your route is submitted and locked. Your instructor will review your results.'
      : SUBMITTED_FOR_REVIEW_MESSAGE,
    'success',
    4200
  );

  return { ok: true, result: assessmentResult };
}

/** The appraisal to score: the submitted one once the route is locked, otherwise the live one. */
function appraisalForScoring() {
  const snap = isRouteLocked(State) ? State.session?.submittedRouteSnapshot : null;
  return normalizeAppraisal(snap?.appraisal || State.appraisal);
}

function buildCurrentAssessmentResult() {
  if (isRouteLocked(State) && State.assessmentResult) {
    return State.assessmentResult;
  }
  const validation = runAutomatedSafetyCheck();
  return evaluateAssessment({
    scenario: State.currentScenario,
    rubric: State.rubric,
    waypoints: State.waypoints,
    validationSummary: validation.validationSummary,
    safetyAlerts: validation.safetyAlerts,
    routeAdvisories: validation.routeAdvisories,
    elapsedSecs: getEffectiveElapsedSecs(),
    timeLimitSecs: State.session?.timeLimitSecs,
    chartFeatures: State.chartData?.features || [],
    submittedAtMs: State.session?.submittedAtMs || Date.now(),
    appraisal: appraisalForScoring()
  });
}

export function renderAssessmentModal(resultOverride = null) {
  const result = resultOverride || buildCurrentAssessmentResult();
  if (!result) return;

  const hasCustomCriterionRules = Array.isArray(State.rubric?.criteria) &&
    State.rubric.criteria.some((c) => Boolean(c.rule));
  const isGibraltarPreset = State.currentScenario?.chartRegion === 'gibraltar' || hasCustomCriterionRules;

  renderAssessmentModalUI(result, {
    isGibraltarPreset,
    debriefAcknowledgment: State.debriefAcknowledgment,
    candidate: State.candidate,
    onFlyToHazard: (coord) => {
      const map = getMap();
      if (map && coord) {
        map.flyTo({ center: coord, zoom: 14.5 });
      }
    }
  });
}

/**
 * After submission, re-scoring is only allowed against the exact chart the attempt was
 * graded on. Snapshots from before fingerprinting existed cannot be verified and are allowed.
 */
function ensureRescoreChartMatchesSubmission() {
  if (!isRouteLocked(State)) return true;
  const expected = State.session?.submittedRouteSnapshot?.chartFingerprint;
  if (!expected) return true;
  if (computeChartFingerprint(State.chartData) === expected) return true;
  showToast('Chart differs from the one this attempt was submitted on — re-scoring blocked; finalized result kept.', 'danger', 5000);
  return false;
}

export function applyRubric(rubricObj) {
  if (!rubricObj || !Array.isArray(rubricObj.criteria)) {
    showToast('Invalid rubric format.', 'danger');
    return;
  }
  if (!ensureRescoreChartMatchesSubmission()) {
    return { ok: false, reason: 'CHART_CHANGED_SINCE_SUBMISSION' };
  }
  State.rubric = JSON.parse(JSON.stringify(rubricObj));

  const snapshot = isRouteLocked(State) ? State.session?.submittedRouteSnapshot : null;
  const waypoints = snapshot?.waypoints || State.waypoints;
  const validation = runAutomatedSafetyCheck();
  const reEvaluated = evaluateAssessment({
    scenario: State.currentScenario,
    rubric: State.rubric,
    waypoints,
    validationSummary: validation.validationSummary,
    safetyAlerts: validation.safetyAlerts,
    routeAdvisories: validation.routeAdvisories,
    elapsedSecs: getEffectiveElapsedSecs(),
    timeLimitSecs: State.session?.timeLimitSecs,
    chartFeatures: State.chartData?.features || [],
    submittedAtMs: State.session?.submittedAtMs || Date.now(),
    appraisal: appraisalForScoring()
  });

  if (isRouteLocked(State)) {
    State.assessmentResult = reEvaluated;
    State.session.assessmentResult = reEvaluated;
    updateFinalizedMetadata(getActiveScenarioKey(), {
      rubric: State.rubric,
      assessmentResult: reEvaluated
    }, State.candidate);
  } else {
    State.assessmentResult = reEvaluated;
  }

  renderAssessmentModal(reEvaluated);
  showToast(`Applied instructor rubric: "${State.rubric.title}"`, 'success');
  return { ok: true, result: reEvaluated };
}

export function unloadRubric() {
  if (!ensureRescoreChartMatchesSubmission()) {
    return { ok: false, reason: 'CHART_CHANGED_SINCE_SUBMISSION' };
  }
  State.rubric = null;
  const snapshot = isRouteLocked(State) ? State.session?.submittedRouteSnapshot : null;
  const waypoints = snapshot?.waypoints || State.waypoints;
  const validation = runAutomatedSafetyCheck();
  const reEvaluated = evaluateAssessment({
    scenario: State.currentScenario,
    rubric: null,
    waypoints,
    validationSummary: validation.validationSummary,
    safetyAlerts: validation.safetyAlerts,
    routeAdvisories: validation.routeAdvisories,
    elapsedSecs: getEffectiveElapsedSecs(),
    timeLimitSecs: State.session?.timeLimitSecs,
    chartFeatures: State.chartData?.features || [],
    submittedAtMs: State.session?.submittedAtMs || Date.now(),
    appraisal: appraisalForScoring()
  });

  if (isRouteLocked(State)) {
    State.assessmentResult = reEvaluated;
    State.session.assessmentResult = reEvaluated;
    updateFinalizedMetadata(getActiveScenarioKey(), {
      rubric: null,
      assessmentResult: reEvaluated
    }, State.candidate);
  } else {
    State.assessmentResult = reEvaluated;
  }

  renderAssessmentModal(reEvaluated);
  showToast('Rubric unloaded. Switched to raw validation findings.', 'info');
  return { ok: true, result: reEvaluated };
}

export function exportRubricJSON() {
  const rubricToExport = State.rubric || STCW_DEFAULT_RUBRIC;
  const filename = `rubric_${(rubricToExport.rubricId || 'standard').toLowerCase().replace(/[^a-z0-9]/g, '_')}.json`;
  downloadTextFileUI(JSON.stringify(rubricToExport, null, 2), 'application/json', filename);
  showToast('Instructor rubric exported as .JSON', 'success');
}

export function buildGpxPayload() {
  const waypoints = (isRouteLocked(State) && State.session?.submittedRouteSnapshot?.waypoints)
    ? State.session.submittedRouteSnapshot.waypoints
    : State.waypoints;

  if (!waypoints || waypoints.length === 0) {
    return null;
  }

  let gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="MIST Voyage Planning System" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>Voyage Plan - ${escapeHtml(State.vessel.name)}</name>
    <desc>Scenario: ${escapeHtml(State.currentScenario.title)}</desc>
    <time>${new Date().toISOString()}</time>
  </metadata>
  <rte>
    <name>${escapeHtml(State.currentScenario.scenarioId || 'BASE-CHART-PLAN')}</name>
`;

  waypoints.forEach((wp) => {
    gpx += `    <rtept lat="${Number(wp.lat).toFixed(6)}" lon="${Number(wp.lon).toFixed(6)}">
      <name>${escapeHtml(wp.name)}</name>
      <desc>Leg Speed: ${escapeHtml(wp.speed)} kts, XTE Port: ${escapeHtml(wp.xtePort)} NM, XTE Stbd: ${escapeHtml(wp.xteStbd)} NM</desc>
      <extensions>
        <speed>${escapeHtml(wp.speed)}</speed>
        <xte_port>${escapeHtml(wp.xtePort)}</xte_port>
        <xte_stbd>${escapeHtml(wp.xteStbd)}</xte_stbd>
      </extensions>
    </rtept>
`;
  });

  gpx += `  </rte>
</gpx>`;

  const filename = `passage_plan_${State.vessel.name.toLowerCase().replace(/[^a-z0-9]/g, '_')}.gpx`;
  return { gpx, filename };
}

export function exportGPX() {
  const payload = buildGpxPayload();
  if (!payload) {
    showToast('Cannot export empty route. Add waypoints first.', 'warning');
    return;
  }

  downloadTextFileUI(payload.gpx, 'application/gpx+xml', payload.filename);
  showToast('Nautical route exported as standard .GPX file', 'success');
}

/**
 * The route as an RTZ file (IEC 61174 Annex S, RTZ 1.0), the route exchange format ECDIS and
 * bridge simulators read. MIST keeps speed and XTE on the leg LEAVING each waypoint; RTZ puts a
 * leg's data on the waypoint the leg ENDS at, so waypoint k carries the values of MIST waypoint k-1
 * and the first waypoint has no leg. Planned speeds go in the schedule. No dates or times: a MIST
 * exercise has a departure time but no date.
 */
export function buildRtzPayload() {
  const waypoints = (isRouteLocked(State) && State.session?.submittedRouteSnapshot?.waypoints)
    ? State.session.submittedRouteSnapshot.waypoints
    : State.waypoints;
  if (!waypoints || waypoints.length === 0) return null;

  const x = (v) => escapeHtml(v);
  const num = (v, digits) => {
    const n = Number(v);
    return Number.isFinite(n) ? n.toFixed(digits) : null;
  };
  const inScenario = Boolean(State.currentScenario?.isLoaded);
  // free plotting has placeholder names ("NO SCENARIO LOADED"): use plain ones instead
  const vesselName = inScenario && State.vessel?.name ? State.vessel.name : 'MIST TRAINING VESSEL';
  const routeName = inScenario
    ? `${State.currentScenario.scenarioId || 'MIST'} ${vesselName}`
    : 'MIST free plotting route';
  const safetyDepth = num(getAuthoritativeSafetyConfig(State)?.safetyDepth, 1);
  const draft = num(State.vessel?.draft, 1);
  const legAttrs = (from) => {
    const a = [];
    const stbd = num(from.xteStbd, 3);
    const port = num(from.xtePort, 3);
    if (stbd !== null) a.push(`starboardXTD="${stbd}"`);
    if (port !== null) a.push(`portsideXTD="${port}"`);
    if (safetyDepth !== null) a.push(`safetyDepth="${safetyDepth}"`);
    if (draft !== null) a.push(`draughtForward="${draft}" draughtAft="${draft}"`);
    a.push('geometryType="Loxodrome"');
    return a.join(' ');
  };

  const wpXml = waypoints
    .map((wp, k) => {
      const lat = num(wp.lat, 6);
      const lon = num(wp.lon, 6);
      const leg = k > 0 ? `\n      <leg ${legAttrs(waypoints[k - 1])}/>` : '';
      return `    <waypoint id="${k + 1}" name="${x(wp.name || `WP ${String(k + 1).padStart(2, '0')}`)}">
      <position lat="${lat}" lon="${lon}"/>${leg}
    </waypoint>`;
    })
    .join('\n');

  // planned speed of the leg arriving at each waypoint (the first: the speed it leaves at)
  const speedOf = (k) => num(waypoints[Math.max(0, k - 1)]?.speed ?? State.vessel?.serviceSpeed, 1);
  const schedXml = waypoints
    .map((wp, k) => {
      const sp = speedOf(k);
      return `        <scheduleElement waypointId="${k + 1}"${sp !== null ? ` speed="${sp}"` : ''}/>`;
    })
    .join('\n');

  const rtz = `<?xml version="1.0" encoding="UTF-8"?>
<route version="1.0" xmlns="http://www.cirm.org/RTZ/1/0">
  <routeInfo routeName="${x(routeName)}" routeAuthor="MIST Maritime Interactive Simulation Training" routeStatus="Training plan - not for navigation" vesselName="${x(vesselName)}"${inScenario && State.currentScenario?.title ? ` vesselVoyage="${x(State.currentScenario.title)}"` : ''}/>
  <waypoints>
${wpXml}
  </waypoints>
  <schedules>
    <schedule id="1" name="Planned speeds">
      <calculated>
${schedXml}
      </calculated>
    </schedule>
  </schedules>
</route>
`;
  const filename = inScenario
    ? `passage_plan_${vesselName.toLowerCase().replace(/[^a-z0-9]/g, '_')}.rtz`
    : 'passage_plan_free_plotting.rtz';
  return { rtz, filename };
}

export function exportRTZ() {
  const payload = buildRtzPayload();
  if (!payload) {
    showToast('Cannot export empty route. Add waypoints first.', 'warning');
    return;
  }
  downloadTextFileUI(payload.rtz, 'application/xml', payload.filename);
  showToast('Route exported as .RTZ for ECDIS and bridge simulators', 'success');
}

/** One CSV cell: quoted when needed; text that Excel would run as a formula is made plain text. */
function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * The passage plan's waypoint table as CSV, which Excel, LibreOffice and Google Sheets open
 * directly. A few heading lines (exercise, vessel, departure, totals), a blank line, then one
 * row per waypoint: position (as on the chart and in decimal degrees), the leg leaving it
 * (course, distance, speed, time, XTE), ETA and the turn. UTF-8 with a byte-order mark so Excel
 * shows the degree signs; Windows line endings.
 */
export function buildCsvPayload() {
  const locked = isRouteLocked(State) && State.session?.submittedRouteSnapshot?.waypoints;
  const waypoints = locked ? State.session.submittedRouteSnapshot.waypoints : State.waypoints;
  if (!waypoints || waypoints.length === 0) return null;

  const inScenario = Boolean(State.currentScenario?.isLoaded);
  const vesselName = inScenario && State.vessel?.name ? State.vessel.name : 'MIST TRAINING VESSEL';
  const passage = computePassage(waypoints, State.currentScenario?.departureTime, State.vessel?.serviceSpeed);
  const r = (v, digits) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(Number(v).toFixed(digits)) : null);
  const hm = (mins) => `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}`;
  const dep = `${String(passage.departureHour).padStart(2, '0')}:${String(passage.departureMin).padStart(2, '0')}`;
  const safety = getAuthoritativeSafetyConfig(State);
  const trainee = State.candidate || {};

  const lines = [
    ['Passage plan', inScenario ? State.currentScenario?.title || State.currentScenario?.scenarioId || '' : 'Free plotting'],
    ['Vessel', vesselName],
    ...(inScenario && State.vessel?.draft ? [['Draft (m)', r(State.vessel.draft, 1)]] : []),
    ...(trainee.traineeName ? [['Trainee', `${trainee.traineeName}${trainee.studentId ? ` (${trainee.studentId})` : ''}`]] : []),
    ...(Number.isFinite(Number(safety?.safetyDepth)) ? [['Safety depth (m)', r(safety.safetyDepth, 1)]] : []),
    ['Departure', dep],
    ['Total distance (NM)', r(passage.totalDistNM, 2)],
    ['Total time (h:mm)', hm(passage.totalMinutes)],
    ['Final ETA', passage.finalEtaText],
    ['Status', locked ? 'Submitted' : 'Draft'],
    ['Note', 'Training plan - not for navigation'],
    [],
    ['WP', 'Name', 'Latitude', 'Longitude', 'Lat (decimal)', 'Lon (decimal)', 'Course to next (°T)',
      'Distance to next (NM)', 'Speed (kn)', 'Leg time (h:mm)', 'ETA', 'Turn (°)', 'Turn to',
      'XTE port (NM)', 'XTE stbd (NM)'],
    ...passage.rows.map((row, i) => {
      const wp = waypoints[i];
      const last = i === waypoints.length - 1;
      return [
        i + 1,
        wp.name || `WP ${String(i + 1).padStart(2, '0')}`,
        formatMaritimeLat(Number(wp.lat)),
        formatMaritimeLon(Number(wp.lon)),
        r(wp.lat, 6),
        r(wp.lon, 6),
        row.courseDeg !== null ? r(row.courseDeg, 1) : null,
        row.distanceNM !== null ? r(row.distanceNM, 2) : null,
        last ? null : r(row.speedKts, 1),
        last ? null : hm(row.legMinutes),
        row.etaText,
        row.turnAngleDeg !== null && row.turnDir ? r(row.turnAngleDeg, 1) : null,
        row.turnDir || null,
        last ? null : r(wp.xtePort, 3),
        last ? null : r(wp.xteStbd, 3),
      ];
    }),
  ];
  const csv = '﻿' + lines.map((cells) => cells.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const filename = inScenario
    ? `passage_plan_${vesselName.toLowerCase().replace(/[^a-z0-9]/g, '_')}.csv`
    : 'passage_plan_free_plotting.csv';
  return { csv, filename };
}

export function exportCSV() {
  const payload = buildCsvPayload();
  if (!payload) {
    showToast('Cannot export empty route. Add waypoints first.', 'warning');
    return;
  }
  downloadTextFileUI(payload.csv, 'text/csv;charset=utf-8', payload.filename);
  showToast('Waypoint table exported as .CSV (opens in Excel)', 'success');
}

export function buildPrintableReportData(resultOverride = null) {
  const result = resultOverride || buildCurrentAssessmentResult();
  const snapshot = isRouteLocked(State) ? State.session?.submittedRouteSnapshot : null;
  const waypoints = snapshot?.waypoints || State.waypoints;
  const piList = snapshot?.parallelIndexLines || State.parallelIndexLines || [];
  const safetyCfg = snapshot?.safetyConfig || getAuthoritativeSafetyConfig(State);
  const passage = computePassage(waypoints, State.currentScenario?.departureTime, State.vessel?.serviceSpeed);

  return {
    result,
    waypoints,
    passage,
    piList,
    safetyCfg,
    vessel: { ...State.vessel },
    scenarioId: State.currentScenario?.scenarioId || 'BASE-PLAN',
    candidate: { ...State.candidate },
    debriefAcknowledgment: State.debriefAcknowledgment ? { ...State.debriefAcknowledgment } : null,
    // The appraisal is part of an exercise's plan (free plotting has none)
    appraisal: State.currentScenario?.isLoaded ? normalizeAppraisal(snapshot?.appraisal || State.appraisal) : null,
    // A trainee's printout has the route and checks but no score or debrief
    includeScore: instructorResultsAccess
  };
}

/**
 * Generates printable IMO A.893(21) Passage Plan Report strictly from structured
 * AssessmentResult + computePassage() + getAuthoritativeSafetyConfig() (zero DOM scraping).
 */
export function openPrintableReport(resultOverride = null) {
  const reportData = buildPrintableReportData(resultOverride);
  renderPrintableReportModalUI(reportData);
}

export function recordDebriefAcknowledgment({
  traineeName = '',
  assessorName = '',
  notes = '',
  acknowledged = false
} = {}) {
  if (!acknowledged) {
    return { ok: false, reason: 'NOT_ACKNOWLEDGED' };
  }

  const timestamp = new Date().toISOString().replace('T', ' ').slice(0, 16) + 'Z';
  State.debriefAcknowledgment = {
    traineeName: traineeName || 'Candidate',
    assessorName: assessorName || 'Assessor',
    notes,
    acknowledged,
    timestamp
  };

  if (isRouteLocked(State)) {
    updateFinalizedMetadata(getActiveScenarioKey(), {
      debriefAcknowledgment: State.debriefAcknowledgment
    }, State.candidate);
  } else {
    saveActiveSession(State);
  }

  return { ok: true, acknowledgment: State.debriefAcknowledgment };
}

export function saveDebriefAcknowledgment() {
  const values = readDebriefFormValues();
  const res = recordDebriefAcknowledgment(values);
  if (!res.ok) {
    showToast('Check the acknowledgment box to confirm debriefing sign-off.', 'warning');
    return;
  }

  syncDebriefAckStatusUI(res.acknowledgment.timestamp);
  showToast('Exercise Debriefing Acknowledgment recorded.', 'success');
}

export function wireExportAndAssessmentEvents() {
  wireAssessmentUIEvents({
    onConfirmSubmit: () => submitAssessment({ autoExpired: false }),
    onExportGpx: exportGPX,
    onExportRtz: exportRTZ,
    onExportCsv: exportCSV,
    onOpenReport: () => openPrintableReport(),
    onOpenSubmitConfirm: openSubmitConfirmModal,
    onViewResults: openResultsForInstructor,
    onPrintFromAssessment: () => openPrintableReport(State.assessmentResult),
    onLoadDefaultRubric: () => {
      if (State.currentScenario?.chartRegion === 'gibraltar') {
        applyRubric(ESTI_MAR_0065_RUBRIC);
      } else {
        applyRubric(STCW_DEFAULT_RUBRIC);
      }
    },
    onSaveDebrief: saveDebriefAcknowledgment,
    onUnloadRubric: unloadRubric,
    onExportRubric: exportRubricJSON,
    onImportRubricText: (rawText) => {
      const importedRubric = JSON.parse(rawText);
      if (importedRubric.criteria && Array.isArray(importedRubric.criteria)) {
        applyRubric(importedRubric);
      } else {
        showToast('Invalid rubric file: missing "criteria" array.', 'danger');
      }
    },
    onImportRubricError: (err) => {
      showToast('Error reading rubric file: ' + err.message, 'danger');
    }
  });
}
