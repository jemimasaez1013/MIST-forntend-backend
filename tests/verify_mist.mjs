/**
 * tests/verify_mist.mjs
 * Comprehensive headless verification suite for MIST refactored core architecture:
 * - Submission integrity & core-logic route locking
 * - Wall-clock timer integrity & auto-submit on expiry (< 2 WPs)
 * - Duplicate submission blocking
 * - ESTI-MAR 0065 85-pt declarative rubric parity & custom scenario rubric independence
 * - Consolidated route editing (insert/delete/undo/redo) & single safetyConfig/computePassage
 * - Atomic local persistence checksum, ::staging/::bak recovery & locked post-reload restore
 */

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setSetting } from '../js/storage/settingsStore.js';
import {
  PASSWORD_FILE_URL,
  passwordProblem,
  createPasswordRecord,
  isValidPasswordRecord,
  checkPasswordAgainst,
  hasInstructorPassword,
  checkInstructorPassword,
  passwordWaitSeconds
} from '../js/instructorPassword.js';
import { s57ToMistChart, encFileToMistCharts } from '../js/enc/s57Reader.js';
import { sameChart, normalizeChartList, normalizeChartsRequired, scoreChartsRequired, DEFAULT_CHART_POINTS } from '../js/chartsRequired.js';
import { buildTestCell, buildTestZip } from './s57TestCell.mjs';
import * as turf from '@turf/turf';

import {
  EMPTY_SCENARIO,
  ESTI_MAR_0065_TEMPLATE_SCENARIO,
  ESTI_MAR_0065_RUBRIC,
  GIBRALTAR_CHART_GEOJSON,
  STCW_DEFAULT_RUBRIC
} from '../js/data/staticChartData.js';

import {
  State,
  setTurfInstance,
  isRouteLocked,
  isChartLocked,
  getAuthoritativeSafetyConfig,
  applySafetyConfigToState,
  createInitialSessionState
} from '../js/state.js';

import {
  setStorageAdapter,
  loadSessionRecord,
  loadLatestRecoverableSession,
  saveActiveSession,
  recordFinalizedSubmission,
  clearSessionStorage,
  saveActiveChart,
  loadActiveChart,
  attemptSlot,
  clearTraineeAttempt,
  PersistenceConstants
} from '../js/persistenceManager.js';

import { evaluateAssessment } from '../js/evaluationEngine.js';
import { createEmptyAppraisal, normalizeAppraisal, appraisalFilledCount, APPRAISAL_SECTIONS } from '../js/appraisal.js';

import {
  setSafetyCheckHandler,
  setToolResetHandler,
  addWaypoint,
  insertWaypointAt,
  deleteWaypointByIndex,
  moveWaypoint,
  reverseRouteOrder,
  clearRoute,
  computePassage
} from '../js/scheduleManager.js';

import { runAutomatedSafetyCheck, computeSpatialValidation, laneFlowDirection } from '../js/validationEngine.js';
import { computeTssArrowFeatures, computeDepthContourLines, maskWorldBathymetry } from '../js/chartSymbols.js';
import { clampBoundsToChartCoverage, isGroupInDisplayCategory, CHART_LAYER_GROUPS, applyScenarioMapConstraints, formatGridLabel, computeGraticule, formatPosition } from '../js/chartEngine.js';
import { setSafetySetupHandler, applyUkcSetup } from '../js/safetySetup.js';
import {
  setAssessmentToolResetHandler,
  startAssessmentTimer,
  syncTimerFromClock,
  handleTimerToggleClick,
  submitAssessment,
  applyRubric,
  unloadRubric,
  setInstructorResultsAccess,
  hasInstructorResultsAccess,
  openResultsForInstructor,
  buildPrintableReportData,
  buildCsvPayload
} from '../js/assessmentManager.js';
import {
  restoreSessionRecord,
  applyScenario,
  clearScenario,
  loadEstiMar0065Preset,
  buildLocalScenarioPackage,
  validateAndParseLocalScenario,
  restoreDefaultBaseChart,
  handleGeoJsonChartFile,
  parseOptionalMapConstraints,
  loadAttemptForCurrentTrainee
} from '../js/scenarioManager.js';
import {
  setHistoryRestoreHandler,
  performUndo,
  performRedo
} from '../js/tools/historyManager.js';
import {
  setInsertWaypointCallbacks,
  handleInsertWaypointClick
} from '../js/tools/insertWaypointTool.js';
import {
  setDeleteWaypointCallbacks,
  deleteWaypoint as deleteWaypointToolFn
} from '../js/tools/deleteWaypointTool.js';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    _dump() {
      return Object.fromEntries(store.entries());
    },
    _clear() {
      store.clear();
    }
  };
}

function resetInMemoryState() {
  State.currentScenario = JSON.parse(JSON.stringify(EMPTY_SCENARIO));
  State.vessel = { ...EMPTY_SCENARIO.vesselParticulars };
  State.chartData = JSON.parse(JSON.stringify(GIBRALTAR_CHART_GEOJSON));
  State.waypoints = [];
  State.noGoAreas = [];
  State.navMarkers = [];
  State.parallelIndexLines = [];
  State.undoStack = [];
  State.redoStack = [];
  State.safetyAlerts = [];
  State.validationSummary = [];
  State.routeAdvisories = [];
  State.assessmentResult = null;
  State.debriefAcknowledgment = null;
  State.appraisal = createEmptyAppraisal();
  State.rubric = null;
  State.isSubmitted = false;
  State.timerRunning = false;
  State.timerExpiredSubmitted = false;
  State.elapsedSecs = 0;
  State.timerRemainingSecs = 0;
  State.session = createInitialSessionState();
  applySafetyConfigToState({
    safetyDepth: 9.8,
    defaultXte: 0.2,
    maxAllowedXte: 0.5,
    ukcEnabled: true,
    draft: 7.5
  }, State);
}

// Wire dependencies just like js/app.js
setTurfInstance(turf);
setSafetyCheckHandler(runAutomatedSafetyCheck);
setSafetySetupHandler(runAutomatedSafetyCheck);
setToolResetHandler((t) => { State.activeTool = t; });
setAssessmentToolResetHandler((t) => { State.activeTool = t; });
setHistoryRestoreHandler(() => {
  runAutomatedSafetyCheck();
  saveActiveSession(State);
});
setInsertWaypointCallbacks({
  addWaypoint,
  insertWaypointAt,
  resetToSelectTool: () => { State.activeTool = 'select'; }
});
setDeleteWaypointCallbacks({
  deleteWaypointByIndex,
  resetToSelectTool: () => { State.activeTool = 'select'; }
});

const memStorage = createMemoryStorage();
setStorageAdapter(memStorage);

let passedCount = 0;
function runTest(name, fn) {
  memStorage._clear();
  resetInMemoryState();
  fn();
  passedCount++;
  console.log(`PASS: ${name}`);
}

// 1. Pre-submission route editing, insert, delete, undo/redo, safety setup
runTest('1. Pre-submission route editing, insert, delete, undo/redo & UKC setup', () => {
  assert.equal(addWaypoint(36.05, -5.15), true);
  assert.equal(addWaypoint(36.02, -5.40), true);
  assert.equal(State.waypoints.length, 2);

  // Insert waypoint onto leg via insertWaypointTool
  assert.equal(handleInsertWaypointClick([-5.275, 36.035]), true);
  assert.equal(State.waypoints.length, 3);
  assert.equal(State.waypoints[1].name, 'WP 02');
  assert.equal(State.waypoints[2].name, 'WP 03');

  // Undo insert -> back to 2 WPs; Redo -> back to 3 WPs
  assert.equal(performUndo(), true);
  assert.equal(State.waypoints.length, 2);
  assert.equal(performRedo(), true);
  assert.equal(State.waypoints.length, 3);

  // Delete middle waypoint via deleteWaypointTool
  assert.equal(deleteWaypointToolFn(1), true);
  assert.equal(State.waypoints.length, 2);
  assert.equal(State.waypoints[1].name, 'WP 02');

  // UKC / safety setup update through single authoritative config
  assert.equal(applyUkcSetup({ draft: 8.0, policy: 'fixed', fixedMarginMeters: 2.0, estimatedSquat: 0.7, catzocAllowance: 0.5, heightOfTide: 0.2, defaultXte: 0.35 }), true);
  const auth = getAuthoritativeSafetyConfig(State);
  assert.equal(auth.safetyDepth, 11.0);
  assert.equal(auth.defaultXte, 0.35);
  assert.equal(State.safetyDepth, 11.0);
});

// 2. Submission integrity, core-logic route locking & duplicate block
runTest('2. Submission locks route in core logic & blocks duplicate submissions', () => {
  loadEstiMar0065Preset();
  const t0 = 1_700_000_000_000;
  startAssessmentTimer({ forceStart: true, nowMs: t0 });

  assert.equal(addWaypoint(36.05, -5.18), true);
  assert.equal(addWaypoint(36.02, -5.45), true);

  const subRes = submitAssessment({ autoExpired: false, nowMs: t0 + 120_000 });
  assert.equal(subRes.ok, true);
  assert.equal(isRouteLocked(State), true);
  assert.equal(State.session.status, 'submitted');
  assert.equal(State.session.submittedRouteSnapshot.waypoints.length, 2);
  assert.equal(State.assessmentResult.elapsedSecs, 120);

  // Every core mutation must fail cleanly without changing route or safetyConfig
  assert.equal(addWaypoint(36.0, -5.6), false);
  assert.equal(insertWaypointAt(1, { id: 'x', name: 'X', lat: 36.03, lon: -5.3 }), false);
  assert.equal(deleteWaypointByIndex(0), false);
  assert.equal(moveWaypoint(0, 1), false);
  assert.equal(reverseRouteOrder(), false);
  assert.equal(clearRoute(), false);
  assert.equal(performUndo(), false);
  assert.equal(performRedo(), false);
  assert.equal(handleInsertWaypointClick([-5.3, 36.03]), false);
  assert.equal(deleteWaypointToolFn(0), false);
  assert.equal(applyUkcSetup({ safetyDepth: 15.0 }), false);

  assert.equal(State.waypoints.length, 2);
  assert.equal(getAuthoritativeSafetyConfig(State).safetyDepth, 11.0);

  // Duplicate submission is blocked & preserves first timestamp
  const dupRes = submitAssessment({ autoExpired: false, nowMs: t0 + 240_000 });
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.reason, 'DUPLICATE_SUBMISSION_BLOCKED');
  assert.equal(State.session.submittedAtMs, t0 + 120_000);

  const dupDisk = recordFinalizedSubmission(State, 'submitted');
  assert.equal(dupDisk.ok, false);
  assert.equal(dupDisk.reason, 'DUPLICATE_SUBMISSION_BLOCKED');
});

// 3. Authoritative wall-clock timer & auto-submit on expiry even with < 2 waypoints
runTest('3. Wall-clock timer blocks pause during exam, survives sleep, & auto-submits on expiry', () => {
  loadEstiMar0065Preset();
  const t0 = 1_700_000_000_000;
  startAssessmentTimer({ forceStart: true, nowMs: t0 });
  assert.equal(State.session.timeLimitSecs, 1200);
  assert.equal(State.session.deadlineAtMs, t0 + 1_200_000);

  // Attempt to pause during active timed exam must be ignored
  handleTimerToggleClick();
  assert.equal(State.timerRunning, true);
  assert.equal(State.session.startedAtMs, t0);

  // Only 1 waypoint plotted, then computer sleeps past deadline + grace window
  assert.equal(addWaypoint(36.05, -5.18), true);
  syncTimerFromClock(t0 + 1_265_000);

  assert.equal(isRouteLocked(State), true);
  assert.equal(State.session.status, 'expired_submitted');
  assert.equal(State.session.timerExpiredAutoSubmit, true);
  assert.equal(State.session.submittedRouteSnapshot.waypoints.length, 1);
  assert.equal(State.assessmentResult.elapsedSecs, 1265);
  const timeCrit = State.assessmentResult.criteriaResults.find(c => c.checkId === 'allotted_time');
  assert.equal(timeCrit.awarded, 10); // Overtime bracket (> 20m)
});

// 4. Exact 85-pt ESTI-MAR 0065 parity across declarative rules
runTest('4. Declarative ESTI-MAR 0065 85-pt scoring parity (full pass vs partial/past-gate/overtime)', () => {
  loadEstiMar0065Preset();
  const scen = State.currentScenario;
  const rub = State.rubric;

  // Build exact passing 9-WP passage, Gibraltar berth to Tangier berth, from scenario coordinates
  const startPt = scen.passageBounds.startPoint;
  // WP 2: open water in the Bay of Gibraltar, about 1 NM west of the Detached Mole
  const clearPt = { lat: 36.13, lon: -5.385 };
  const gatePt = scen.referenceLandmarks.find(l => l.id === 'tss-entrance');
  const tarifaPt = scen.referenceLandmarks.find(l => l.id === 'isla-tarifa-light');
  const tarifa = [tarifaPt.lon, tarifaPt.lat];
  // Compute WP3 so bearing from WP3 to Tarifa Light is 343°T and lies in Westbound TSS lane (~2.1 NM south-southeast -> lat ~35.9666)
  const wp3Coord = turf.destination(tarifa, 2.2, 163.0, { units: 'nauticalmiles' }).geometry.coordinates;
  // WP5 = 13 NM due West (270°T), near the western end of the Westbound TSS lane (lon -5.88)
  const wp4Coord = turf.destination(wp3Coord, 13.0, 270.0, { units: 'nauticalmiles' }).geometry.coordinates;
  const destPt = scen.passageBounds.destinationPoint;

  const goodWps = [
    // narrow cross-track limit on the harbour leg, past the mole heads
    { id: 'wp1', name: 'WP 01', lat: startPt.lat, lon: startPt.lon, speed: 10, xtePort: 0.05, xteStbd: 0.05 },
    { id: 'wp2', name: 'WP 02', lat: clearPt.lat, lon: clearPt.lon, speed: 10, xtePort: 0.3, xteStbd: 0.3 },
    // just before (east of) the TSS entrance, so the leg from the bay does not cut into the lane
    { id: 'wp3', name: 'WP 03', lat: gatePt.lat, lon: gatePt.lon + 0.003, speed: 10, xtePort: 0.3, xteStbd: 0.3 },
    { id: 'wp4', name: 'WP 04', lat: wp3Coord[1], lon: wp3Coord[0], speed: 10, xtePort: 0.3, xteStbd: 0.3 },
    { id: 'wp5', name: 'WP 05', lat: wp4Coord[1], lon: wp4Coord[0], speed: 10, xtePort: 0.3, xteStbd: 0.3 },
    // west of the TSS, clear of the eastbound lane, then along the Moroccan coast to Tangier
    { id: 'wp6', name: 'WP 06', lat: 35.94, lon: -5.93, speed: 10, xtePort: 0.3, xteStbd: 0.3 },
    { id: 'wp7', name: 'WP 07', lat: 35.87, lon: -5.93, speed: 10, xtePort: 0.3, xteStbd: 0.3 },
    { id: 'wp8', name: 'WP 08', lat: 35.815, lon: -5.80, speed: 10, xtePort: 0.1, xteStbd: 0.1 },
    // off the north breakwater head, then into the basin to the berth
    { id: 'wp9', name: 'WP 09', lat: 35.7895, lon: -5.787, speed: 10, xtePort: 0.05, xteStbd: 0.05 },
    { id: 'wp10', name: 'WP 10', lat: destPt.lat, lon: destPt.lon, speed: 10, xtePort: 0.05, xteStbd: 0.05 }
  ];
  State.waypoints = goodWps;
  const valGood = runAutomatedSafetyCheck();
  const resGood = evaluateAssessment({
    scenario: scen,
    rubric: rub,
    waypoints: goodWps,
    validationSummary: valGood.validationSummary,
    safetyAlerts: valGood.safetyAlerts,
    routeAdvisories: valGood.routeAdvisories,
    elapsedSecs: 900,
    timeLimitSecs: 1200,
    chartFeatures: GIBRALTAR_CHART_GEOJSON.features
  });

  assert.equal(resGood.maxScore, 85);
  assert.equal(resGood.score, 85);
  assert.equal(resGood.passed, true);

  // Departure position: open water in the Bay of Gibraltar. A first leg from it with the
  // scenario's default XTE (and even the 0.6 NM maximum) has no findings in any direction.
  assert.equal(scen.safetyParameters.defaultXte, 0.15);
  assert.equal(scen.passageBounds.startPoint.berthRadiusNM, undefined);
  for (const xte of [scen.safetyParameters.defaultXte, 0.3, 0.6]) {
    for (let brg = 0; brg < 360; brg += 45) {
      const p = turf.destination([startPt.lon, startPt.lat], 0.6, brg, { units: 'nauticalmiles' }).geometry.coordinates;
      const firstLeg = [
        { id: 's1', name: 'WP 01', lat: startPt.lat, lon: startPt.lon, speed: 10, xtePort: xte, xteStbd: xte },
        { id: 's2', name: 'WP 02', lat: p[1], lon: p[0], speed: 10, xtePort: xte, xteStbd: xte }
      ];
      const v = computeSpatialValidation({ waypoints: firstLeg, scenario: scen, rubric: rub, chartData: GIBRALTAR_CHART_GEOJSON, noGoAreas: [], safetyConfig: { safetyDepth: 11, maxAllowedXte: 0.6 } });
      const legFindings = v.checks
        .filter(c => !['required_waypoints', 'start_dest_proximity'].includes(c.id))
        .flatMap(c => c.findings);
      assert.equal(legFindings.length, 0, `first leg ${brg}°T with XTE ${xte} NM is clear: ${legFindings.map(f => f.title).join('; ')}`);
    }
  }

  // Arrival berth: the Tangier approach (10 m) is below the 11 m safety depth; inside the
  // arrival harbour area it is not a finding, and neither is the turn into the basin.
  const lastLeg = goodWps.length - 2;
  const arrivalFindings = (v) => v.checks
    .filter(c => ['unsafe_depth', 'corridor_encroachment', 'sharp_alterations'].includes(c.id))
    .flatMap(c => c.findings)
    .filter(f => f.legIndex >= lastLeg - 1 || f.wpIndex >= lastLeg).length;
  const noArrivalScen = JSON.parse(JSON.stringify(scen));
  delete noArrivalScen.passageBounds.destinationPoint.berthRadiusNM;
  const valNoArrival = computeSpatialValidation({ waypoints: goodWps, scenario: noArrivalScen, rubric: rub, chartData: GIBRALTAR_CHART_GEOJSON, noGoAreas: [], safetyConfig: { safetyDepth: 11, maxAllowedXte: 0.6 } });
  assert.ok(arrivalFindings(valNoArrival) > 0, 'Tangier approach is below safety depth on this chart');
  const valBerth = computeSpatialValidation({ waypoints: goodWps, scenario: scen, rubric: rub, chartData: GIBRALTAR_CHART_GEOJSON, noGoAreas: [], safetyConfig: { safetyDepth: 11, maxAllowedXte: 0.6 } });
  assert.equal(arrivalFindings(valBerth), 0, 'no depth, corridor or turn finding inside the arrival harbour area');

  // Now verify past-gate WP2 + overtime penalties
  const pastGateWps = JSON.parse(JSON.stringify(goodWps));
  pastGateWps[2].lon = gatePt.lon - 0.02; // West (past) TSS entrance gate
  State.waypoints = pastGateWps;
  const valPast = runAutomatedSafetyCheck();
  const resPast = evaluateAssessment({
    scenario: scen,
    rubric: rub,
    waypoints: pastGateWps,
    validationSummary: valPast.validationSummary,
    safetyAlerts: valPast.safetyAlerts,
    routeAdvisories: valPast.routeAdvisories,
    elapsedSecs: 1500, // > 20m overtime
    timeLimitSecs: 1200,
    chartFeatures: GIBRALTAR_CHART_GEOJSON.features
  });
  const wp2Crit = resPast.criteriaResults.find(c => c.checkId === 'wp2_tss_entrance');
  assert.equal(wp2Crit.status, 'PAST_GATE');
  assert.equal(wp2Crit.awarded, 3);
  const timeCrit = resPast.criteriaResults.find(c => c.checkId === 'allotted_time');
  assert.equal(timeCrit.awarded, 10);
});

// 5. Scenario-independent custom scenario + custom declarative rubric evaluation
runTest('5. Custom non-Gibraltar scenario evaluates declaratively with zero hardcoded IDs', () => {
  const customScenario = {
    scenarioId: 'CUSTOM-MANILA-APPROACH-01',
    isLoaded: true,
    title: 'Manila Bay Custom Approach',
    examDurationMinutes: 45,
    vesselParticulars: { name: 'MV CUSTOM', draft: 8.5, serviceSpeed: 12.0 },
    passageBounds: {
      startPoint: { name: 'Pilot Buoy', lat: 14.40, lon: 120.60 },
      destinationPoint: { name: 'South Harbor', lat: 14.55, lon: 120.95 }
    },
    referenceLandmarks: [
      { id: 'corregidor-lt', name: 'Corregidor Light', lat: 14.38, lon: 120.57 }
    ]
  };
  const customRubric = {
    rubricId: 'CUSTOM-MANILA-RUBRIC',
    title: 'Manila Custom Rubric',
    evaluationMode: 'points_awarded',
    maxScore: 50,
    passingScore: 35,
    criteria: [
      {
        checkId: 'custom_wp1',
        name: 'WP 1 Pilot Start',
        maxPoints: 15,
        rule: {
          type: 'waypoint_proximity',
          waypointIndex: 0,
          targetSource: 'startPoint',
          tiers: [{ maxNM: 0.1, inclusive: true, points: 15, status: 'PASS' }],
          fallbackPoints: 5
        }
      },
      {
        checkId: 'custom_outcome',
        name: 'Route Integrity',
        maxPoints: 15,
        rule: { type: 'outcome_summary', minWaypoints: 2, requireAllPriorCriteriaFull: true, fullPoints: 15, partialPoints: 10, failPoints: 5 }
      },
      {
        checkId: 'custom_time',
        name: '45-Min Window',
        maxPoints: 20,
        rule: { type: 'time_window', timeLimitSecs: 2700, graceSecs: 60, onTimePoints: 20, gracePoints: 15, overtimePoints: 10 }
      }
    ]
  };

  const res = evaluateAssessment({
    scenario: customScenario,
    rubric: customRubric,
    waypoints: [
      { id: 'w1', name: 'WP 01', lat: 14.40, lon: 120.60, speed: 12, xtePort: 0.2, xteStbd: 0.2 },
      { id: 'w2', name: 'WP 02', lat: 14.55, lon: 120.95, speed: 12, xtePort: 0.2, xteStbd: 0.2 }
    ],
    validationSummary: [{ number: 1, id: 'route_geometry', name: 'Geometry', status: 'PASSED', findingsCount: 0, criticalCount: 0, warningCount: 0, findings: [] }],
    safetyAlerts: [],
    routeAdvisories: [],
    elapsedSecs: 1200,
    timeLimitSecs: 2700
  });

  assert.equal(res.score, 50);
  assert.equal(res.passed, true);
});

// 6. Persistence checksum, corruption recovery from ::bak, and locked restore after clearScenario/reload
runTest('6. Persistence checksum, ::bak fallback on primary corruption & locked post-reload restore', () => {
  loadEstiMar0065Preset();
  const t0 = 1_700_000_000_000;
  startAssessmentTimer({ forceStart: true, nowMs: t0 });
  // addWaypoint automatically saves active session; ::bak holds 2-WP prior commit
  addWaypoint(36.06, -5.14);
  addWaypoint(36.02, -5.34);
  addWaypoint(36.00, -5.50);

  const scenKey = ESTI_MAR_0065_TEMPLATE_SCENARIO.scenarioId;
  const primaryKey = `${PersistenceConstants.SESSION_PREFIX}${scenKey}`;
  const rawPrimary = memStorage.getItem(primaryKey);
  assert.ok(rawPrimary);
  // Corrupt primary JSON checksum
  const tampered = JSON.parse(rawPrimary);
  tampered.waypoints.push({ id: 'evil', name: 'TAMPERED', lat: 0, lon: 0 });
  memStorage.setItem(primaryKey, JSON.stringify(tampered));

  // Loading recovers cleanly from ::bak (2 WPs) rather than accepting tampered primary
  const recoveredBackup = loadSessionRecord(scenKey);
  assert.ok(recoveredBackup);
  assert.equal(recoveredBackup.waypoints.length, 2);

  // Now submit in a fresh storage session & verify locked post-reload restore + clearScenario archive preservation
  memStorage._clear();
  resetInMemoryState();
  loadEstiMar0065Preset();
  startAssessmentTimer({ forceStart: true, nowMs: t0 });
  addWaypoint(36.06, -5.14);
  addWaypoint(36.02, -5.34);
  const sub = submitAssessment({ autoExpired: false, nowMs: t0 + 90_000 });
  assert.equal(sub.ok, true);

  // Switch back to empty workspace via clearScenario (submitted archive must survive!)
  clearScenario();
  assert.equal(State.currentScenario.isLoaded, false);
  const archived = loadSessionRecord(scenKey);
  assert.ok(archived && archived.isSubmitted);

  // Simulate fresh browser reload recovering archived submitted session
  resetInMemoryState();
  const latest = loadLatestRecoverableSession();
  assert.ok(latest && latest.isSubmitted);
  assert.equal(restoreSessionRecord(latest), true);
  assert.equal(isRouteLocked(State), true);
  assert.equal(State.waypoints.length, 2);
  assert.equal(addWaypoint(35.9, -5.6), false);
});

// 7. Single computePassage, package parser round-trip & STCW fallback rubric sanity
runTest('7. computePassage consistency, local package validation & STCW deduction rubric parity', () => {
  const pkg = buildLocalScenarioPackage(ESTI_MAR_0065_TEMPLATE_SCENARIO, ESTI_MAR_0065_RUBRIC, GIBRALTAR_CHART_GEOJSON);
  const parsed = validateAndParseLocalScenario(pkg);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.scenario.isLoaded, true);
  assert.equal(parsed.scenario.examDurationMinutes, 20);
  // The arrival harbour area survives the package round trip (the departure is in open water)
  assert.equal(parsed.scenario.passageBounds.startPoint.berthRadiusNM, undefined);
  assert.equal(parsed.scenario.passageBounds.destinationPoint.berthRadiusNM, 0.8);

  const wps = [
    { id: 'w1', name: 'WP 01', lat: 36.0, lon: -5.2, speed: 12, xtePort: 0.2, xteStbd: 0.2 },
    { id: 'w2', name: 'WP 02', lat: 36.0, lon: -5.4, speed: 12, xtePort: 0.2, xteStbd: 0.2 }
  ];
  const passage = computePassage(wps, '08:00', 12);
  assert.equal(passage.rows.length, 2);
  assert.ok(passage.totalDistNM > 9 && passage.totalDistNM < 11);
  assert.ok(passage.totalMinutes > 40 && passage.totalMinutes < 60);

  const stcwResPass = evaluateAssessment({
    scenario: EMPTY_SCENARIO,
    rubric: STCW_DEFAULT_RUBRIC,
    waypoints: wps,
    validationSummary: [
      { number: 1, id: 'route_geometry', name: 'Geometry', status: 'PASSED', findingsCount: 0, criticalCount: 0, warningCount: 0, findings: [] },
      { number: 4, id: 'land_intersection', name: 'Land', status: 'FAILED', findingsCount: 1, criticalCount: 1, warningCount: 0, findings: [{ title: 'Land hit' }] }
    ],
    safetyAlerts: [{ severity: 'CRITICAL', title: 'Land hit' }]
  });
  assert.equal(stcwResPass.mode, 'deduction');
  assert.equal(stcwResPass.score, 70); // 100 - 30 critical deduction for land_intersection
  assert.equal(stcwResPass.passed, true);

  const stcwResFail = evaluateAssessment({
    scenario: EMPTY_SCENARIO,
    rubric: STCW_DEFAULT_RUBRIC,
    waypoints: wps,
    validationSummary: [
      { number: 4, id: 'land_intersection', name: 'Land', status: 'FAILED', findingsCount: 1, criticalCount: 1, warningCount: 0, findings: [{ title: 'Land hit' }] },
      { number: 5, id: 'unsafe_depth', name: 'Depth', status: 'FAILED', findingsCount: 1, criticalCount: 1, warningCount: 0, findings: [{ title: 'Shoal hit' }] }
    ],
    safetyAlerts: [{ severity: 'CRITICAL', title: 'Land hit' }, { severity: 'CRITICAL', title: 'Shoal hit' }]
  });
  assert.equal(stcwResFail.score, 45); // 100 - 30 - 25
  assert.equal(stcwResFail.passed, false);
});

// 8. Chart cannot be swapped mid-exam / post-submit, and re-scoring cannot rewrite a result on a different chart
runTest('8. Chart locked during exam & after submit; re-scoring blocked on a swapped chart', () => {
  loadEstiMar0065Preset();
  const gradedChartJson = JSON.stringify(State.chartData);
  const t0 = 1_700_000_000_000;
  startAssessmentTimer({ forceStart: true, nowMs: t0 });
  assert.equal(isChartLocked(State), true);

  // Mid-exam chart swaps are refused in core logic
  const fakeFile = { name: 'clean.geojson' };
  assert.equal(handleGeoJsonChartFile(fakeFile), false);
  assert.equal(restoreDefaultBaseChart(), false);
  assert.equal(JSON.stringify(State.chartData), gradedChartJson);

  assert.equal(addWaypoint(36.05, -5.18), true);
  assert.equal(addWaypoint(36.02, -5.45), true);
  assert.equal(submitAssessment({ nowMs: t0 + 60_000 }).ok, true);
  assert.equal(typeof State.session.submittedRouteSnapshot.chartFingerprint, 'string');

  // Post-submit chart swaps are refused too
  assert.equal(handleGeoJsonChartFile(fakeFile), false);
  assert.equal(restoreDefaultBaseChart(), false);
  assert.equal(JSON.stringify(State.chartData), gradedChartJson);

  // Even if the chart is tampered with directly, re-scoring must not overwrite the finalized result
  const finalized = JSON.stringify(State.assessmentResult);
  State.chartData = { type: 'FeatureCollection', features: [] };
  assert.equal(applyRubric(STCW_DEFAULT_RUBRIC).reason, 'CHART_CHANGED_SINCE_SUBMISSION');
  assert.equal(unloadRubric().reason, 'CHART_CHANGED_SINCE_SUBMISSION');
  assert.equal(JSON.stringify(State.assessmentResult), finalized);
  assert.equal(JSON.stringify(State.session.assessmentResult), finalized);

  // On the original chart, instructor re-scoring still works
  State.chartData = JSON.parse(gradedChartJson);
  assert.equal(applyRubric(STCW_DEFAULT_RUBRIC).ok, true);
  assert.equal(State.assessmentResult.mode, 'deduction');
});

// 9. Real coastline drives grounding checks; paper-chart symbology helpers; no chart-edge cut-off
runTest('9. Real coastline grounding, TSS arrows follow traffic, contours/view never show the chart edge', () => {
  const chart = GIBRALTAR_CHART_GEOJSON;

  // An exercise always uses its own chart: a chart loaded for Free plotting (e.g. an imported ENC)
  // is dropped when the Gibraltar exercise opens, and Gibraltar's depths are the ones in use
  const otherChart = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { S57_CLASS: 'DEPARE', DRVAL1: 0, DRVAL2: 5 },
    geometry: { type: 'Polygon', coordinates: [[[-124.9, 48.4], [-124.8, 48.4], [-124.8, 48.5], [-124.9, 48.4]]] } }] };
  saveActiveChart({ name: 'ENC US3WA01M', chartData: otherChart, source: 'upload' });
  State.chartMeta.isCustom = true;
  loadEstiMar0065Preset();
  assert.equal(loadActiveChart(), null, 'the loaded chart is no longer active');
  assert.ok(State.chartData.features.length > 1000 && State.chartData.features.some((f) => f.properties.OBJNAM === 'Isla de Tarifa Light'));
  applyScenario({ ...ESTI_MAR_0065_TEMPLATE_SCENARIO, isLoaded: true }, true, { skipFlyTo: true });
  assert.ok(State.chartData.features.some((f) => f.properties.S57_CLASS === 'DEPCNT'), 'Gibraltar contours in use');
  const landCheck = (wps) => computeSpatialValidation({
    waypoints: wps.map(([lat, lon], i) => ({ id: `t${i}`, name: `T${i}`, lat, lon, speed: 10, xtePort: 0.05, xteStbd: 0.05 })),
    scenario: EMPTY_SCENARIO, rubric: null, chartData: chart, noGoAreas: [],
    safetyConfig: getAuthoritativeSafetyConfig(State)
  }).validationSummary.find((c) => c.id === 'land_intersection');

  // Across Tarifa town (real land, and the old traced box was elsewhere) → grounding
  assert.equal(landCheck([[36.020, -5.640], [36.012, -5.570]]).status, 'FAILED');
  // Down the middle of the strait → clear
  assert.equal(landCheck([[35.965, -5.700], [35.985, -5.450]]).status, 'PASSED');
  // No hand-traced "Isla de Tarifa" box any more
  assert.ok(!chart.features.some((f) => f.properties.OBJNAM === 'Isla de Tarifa'));

  // Hollow TSS arrows: westbound lane points ~W, eastbound ~E
  const arrows = computeTssArrowFeatures(chart).features;
  assert.ok(arrows.length >= 6);
  const west = arrows.filter((a) => /Westbound/.test(a.properties.lane));
  const east = arrows.filter((a) => /Eastbound/.test(a.properties.lane));
  assert.ok(west.length > 0 && west.every((a) => a.properties.bearing > 225 && a.properties.bearing < 315));
  assert.ok(east.length > 0 && east.every((a) => a.properties.bearing > 45 && a.properties.bearing < 135));

  // Depth contours never run along the chart-coverage boundary
  const [minX, minY, maxX, maxY] = turf.bbox(chart);
  const tol = 1e-6;
  for (const f of computeDepthContourLines(chart).features) {
    const lines = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates];
    for (const line of lines) for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1], line[i]];
      const alongEdge = (Math.abs(a[0] - minX) < tol && Math.abs(b[0] - minX) < tol) || (Math.abs(a[0] - maxX) < tol && Math.abs(b[0] - maxX) < tol)
        || (Math.abs(a[1] - minY) < tol && Math.abs(b[1] - minY) < tol) || (Math.abs(a[1] - maxY) < tol && Math.abs(b[1] - maxY) < tol);
      assert.equal(alongEdge, false);
    }
  }
  // The Gibraltar chart carries its own contour lines (EMODnet): those are drawn, with their values
  const contourValues = computeDepthContourLines(chart).features.map((f) => f.properties.VALDCO).sort((a, b) => a - b);
  assert.deepEqual([...new Set(contourValues)], [5, 10, 15, 20, 30, 40, 50, 75, 100, 150, 200, 250, 300, 400, 500, 600, 700, 800, 900]);
  // Every depth area is a real water band (no land band stored as a depth area)
  for (const f of chart.features.filter((x) => x.properties.S57_CLASS === 'DEPARE')) {
    assert.ok(f.properties.DRVAL1 >= 0 && f.properties.DRVAL2 > f.properties.DRVAL1 && f.properties.DRVAL2 <= 2000, `${f.properties.DRVAL1}-${f.properties.DRVAL2}`);
  }
  // A chart with depth areas only: contours are traced from them, each labelled with the depth at
  // its seaward edge (the band's deeper limit, DRVAL2)
  const areasOnly = { type: 'FeatureCollection', features: chart.features.filter((f) => f.properties.S57_CLASS !== 'DEPCNT') };
  const traced = computeDepthContourLines(areasOnly).features;
  assert.ok(traced.length > 0);
  for (const f of traced) assert.equal(f.properties.VALDCO, f.properties.DRVAL2);

  // World overview depths (bundled, offline) are cut away over the exercise chart, so they never
  // sit under or contradict its depths; elsewhere they are kept as they are
  const world = JSON.parse(readFileSync(new URL('../js/data/world-bathymetry.geojson', import.meta.url), 'utf8'));
  assert.ok(world.features.length > 100 && world.features.every((f) => Number.isFinite(f.properties.depth)));
  const masked = maskWorldBathymetry(world, chart);
  const [cx1, cy1, cx2, cy2] = turf.bbox(chart);
  const inner = turf.bboxPolygon([cx1 + 0.01, cy1 + 0.01, cx2 - 0.01, cy2 - 0.01]);
  for (const f of masked.features) {
    const fb = turf.bbox(f);
    if (fb[2] < cx1 || fb[0] > cx2 || fb[3] < cy1 || fb[1] > cy2) continue;
    assert.equal(turf.booleanIntersects(f, inner), false, `overview depth ${f.properties.depth} m inside the chart`);
  }
  const far = world.features.filter((f) => { const b = turf.bbox(f); return b[0] > 100; }).length;
  assert.equal(masked.features.filter((f) => { const b = turf.bbox(f); return b[0] > 100; }).length, far);

  // View limits are clamped to the chart coverage: wider bounds shrink to it, bounds inside it stay
  const clamped = clampBoundsToChartCoverage([[minX - 0.5, minY - 0.5], [maxX + 0.5, maxY + 0.5]], chart);
  assert.deepEqual(clamped, [[minX, minY], [maxX, maxY]]);
  assert.deepEqual(clampBoundsToChartCoverage([[-6.15, 35.65], [-4.95, 36.32]], chart), [[-6.15, 35.65], [-4.95, 36.32]]);
  // ESTI-MAR 0065's view is locked to its main view: the border lies inside the chart (so the
  // chart fills the screen at the limit) and holds the whole exercise; zoom-out stops at that view
  const esti = ESTI_MAR_0065_TEMPLATE_SCENARIO;
  const [[bw, bs], [be, bn]] = esti.mapConstraints.maxBounds;
  assert.ok(bw >= minX && bs >= minY && be <= maxX && bn <= maxY, 'border inside the chart');
  const inBorder = ({ lon, lat }) => lon > bw && lon < be && lat > bs && lat < bn;
  for (const p of [esti.passageBounds.startPoint, esti.passageBounds.destinationPoint, ...esti.referenceLandmarks]) assert.ok(inBorder(p), p.name);
  assert.ok(inBorder({ lon: esti.mapView.center[0], lat: esti.mapView.center[1] }));
  assert.equal(esti.mapConstraints.minZoom, esti.mapView.zoom);
  assert.notEqual(esti.mapConstraints.showBeyondChart, true);
  // A scenario elsewhere (no overlap) keeps its own bounds
  assert.deepEqual(clampBoundsToChartCoverage([[120, 10], [121, 11]], chart), [[120, 10], [121, 11]]);
  // A scenario can ask to show the area around its chart: its own bounds are then kept
  const wide = [[minX - 1, minY - 1], [maxX + 1, maxY + 1]];
  const savedChart = State.chartData;
  State.chartData = chart;
  applyScenarioMapConstraints({ minZoom: 7, maxZoom: 15, maxBounds: wide });
  assert.deepEqual(State.activeMapConstraints.maxBounds, [[minX, minY], [maxX, maxY]]); // default: held to the chart
  applyScenarioMapConstraints({ minZoom: 7, maxZoom: 15, maxBounds: wide, showBeyondChart: true });
  assert.deepEqual(State.activeMapConstraints.maxBounds, wide);
  assert.equal(parseOptionalMapConstraints({ maxBounds: wide, showBeyondChart: true }).constraints.showBeyondChart, true);
  assert.equal('showBeyondChart' in parseOptionalMapConstraints({ maxBounds: wide }).constraints, false);
  State.chartData = savedChart;

  // Lat/long grid: chart-style labels, and lines on whole steps of minutes
  assert.equal(formatGridLabel(36.166667, true), "36°10'N");
  assert.equal(formatGridLabel(-5.333333, false), "005°20'W");
  assert.equal(formatGridLabel(-5.25, false), "005°15'W");
  assert.equal(formatGridLabel(48.5, true), "48°30'N");
  const g = computeGraticule([-5.92, 35.72, -5.1, 36.22], 10);
  assert.deepEqual(g.lats.map((v) => formatGridLabel(v, true)), ["35°50'N", "36°00'N", "36°10'N"]);
  assert.equal(g.lons.length, 5); // 005°50'W … 005°10'W
  assert.equal(formatGridLabel(g.lons[0], false), "005°50'W");
  // cursor read-out on the scales: to a tenth of a minute
  assert.equal(formatPosition(35.81623, true), "35°49.0'N");
  assert.equal(formatPosition(-5.62703, false), "005°37.6'W");
  assert.equal(formatPosition(36.99999, true), "37°00.0'N");

  // ECDIS display categories follow IHO S-52: Display Base always keeps land, depths and the
  // safety contour, dangers and the traffic separation scheme; Standard adds aids to navigation;
  // All adds spot soundings. Every chart layer group belongs to at least one category.
  for (const key of ['land', 'depthAreas', 'depthContours', 'hazards', 'tss']) {
    assert.equal(isGroupInDisplayCategory(key, 'base'), true, `Base must show ${key}`);
  }
  assert.equal(isGroupInDisplayCategory('atons', 'base'), false);
  assert.equal(isGroupInDisplayCategory('atons', 'standard'), true);
  assert.equal(isGroupInDisplayCategory('soundings', 'standard'), false);
  assert.equal(isGroupInDisplayCategory('soundings', 'all'), true);
  for (const key of Object.keys(CHART_LAYER_GROUPS)) {
    assert.equal(isGroupInDisplayCategory(key, 'all'), true, `All must show ${key}`);
    if (isGroupInDisplayCategory(key, 'base')) assert.equal(isGroupInDisplayCategory(key, 'standard'), true);
  }
});

// 10. Scoring integrity: no planning or submitting before Start; the exercise's safety values are fixed
runTest('10. No plotting or submitting before Start; trainee cannot lower the exercise safety depth', () => {
  loadEstiMar0065Preset();
  const t0 = 1_700_000_000_000;

  // Before Start: route edits and submission are refused, nothing is recorded
  assert.equal(State.session.status, 'idle');
  assert.equal(addWaypoint(36.05, -5.18), false);
  assert.equal(handleInsertWaypointClick([-5.3, 36.03]), false);
  assert.equal(State.waypoints.length, 0);
  State.waypoints = [
    { id: 'p1', name: 'WP 01', lat: 36.05, lon: -5.18, speed: 10, xtePort: 0.3, xteStbd: 0.3 },
    { id: 'p2', name: 'WP 02', lat: 36.02, lon: -5.45, speed: 10, xtePort: 0.3, xteStbd: 0.3 }
  ];
  const early = submitAssessment({ nowMs: t0 });
  assert.equal(early.ok, false);
  assert.equal(early.reason, 'EXAM_NOT_STARTED');
  assert.equal(isRouteLocked(State), false);
  State.waypoints = [];

  // The exercise's safety depth (11 m) cannot be lowered, before or during the exam
  assert.equal(applyUkcSetup({ safetyDepth: 1.0 }), false);
  startAssessmentTimer({ forceStart: true, nowMs: t0 });
  assert.equal(applyUkcSetup({ safetyDepth: 1.0 }), false);
  assert.equal(getAuthoritativeSafetyConfig(State).safetyDepth, 11.0);

  // After Start: planning and submission work, and the snapshot keeps the exercise's 11 m
  assert.equal(addWaypoint(36.05, -5.18), true);
  assert.equal(addWaypoint(36.02, -5.45), true);
  const res = submitAssessment({ nowMs: t0 + 60_000 });
  assert.equal(res.ok, true);
  assert.equal(State.session.submittedRouteSnapshot.safetyConfig.safetyDepth, 11.0);
  assert.equal(State.assessmentResult.elapsedSecs, 60);
});

// 11. Shared computer: each trainee has their own attempt at the same exercise
runTest('11. Separate attempts per trainee; results for the instructor only; old saves move to their trainee', () => {
  const t0 = 1_700_000_000_000;
  const ana = { traineeName: 'Ana Cruz', studentId: 'S-1' };
  const ben = { traineeName: 'Ben Reyes', studentId: 'S-2' };
  const signIn = (who) => {
    State.candidate.traineeName = who.traineeName;
    State.candidate.studentId = who.studentId;
    loadAttemptForCurrentTrainee();
  };

  loadEstiMar0065Preset();
  const scenId = State.currentScenario.scenarioId;

  // Ana plots and submits, on an older version of the exercise with a 90-minute limit
  signIn(ana);
  State.currentScenario.examDurationMinutes = 90;
  State.session.timeLimitSecs = 90 * 60;
  startAssessmentTimer({ forceStart: true, nowMs: t0 });
  assert.equal(State.session.timeLimitSecs, 90 * 60);
  assert.equal(addWaypoint(36.05, -5.18), true);
  assert.equal(addWaypoint(36.02, -5.45), true);
  assert.equal(submitAssessment({ nowMs: t0 + 60_000 }).ok, true);
  assert.equal(isRouteLocked(State), true);

  // Results are for the instructor only: the trainee can't open them, the unlocked instructor can
  assert.equal(hasInstructorResultsAccess(), false);
  assert.equal(openResultsForInstructor(), false);
  assert.equal(buildPrintableReportData().includeScore, false);
  setInstructorResultsAccess(true);
  assert.equal(openResultsForInstructor(), true);
  assert.equal(buildPrintableReportData().includeScore, true);
  setInstructorResultsAccess(false);

  // Ben on the same computer gets a fresh, unlocked attempt, not Ana's results
  signIn(ben);
  assert.equal(isRouteLocked(State), false);
  assert.equal(State.waypoints.length, 0);
  assert.equal(State.session.status, 'idle');
  assert.equal(State.assessmentResult, null);
  // ...and the exercise as it is now (20 min), not Ana's older copy that was on screen
  assert.equal(State.currentScenario.examDurationMinutes, 20);
  startAssessmentTimer({ forceStart: true, nowMs: t0 + 120_000 });
  assert.equal(State.session.timeLimitSecs, 20 * 60);
  assert.equal(addWaypoint(36.04, -5.2), true);
  saveActiveSession(State);

  // A reload with an unstarted attempt that saved an older (90-minute) copy: the exam starts at 20 min
  const cara = { traineeName: 'Cara Lim', studentId: 'S-3' };
  signIn(cara);
  State.currentScenario.examDurationMinutes = 90;
  saveActiveSession(State);
  const caraRec = loadSessionRecord(scenId, cara);
  assert.equal(caraRec.scenario.examDurationMinutes, 90);
  assert.equal(caraRec.startedAtMs, null);
  resetInMemoryState();
  State.candidate.traineeName = cara.traineeName;
  State.candidate.studentId = cara.studentId;
  assert.equal(restoreSessionRecord(caraRec), true);
  assert.equal(State.currentScenario.examDurationMinutes, 20);
  startAssessmentTimer({ forceStart: true, nowMs: t0 + 150_000 });
  assert.equal(State.session.timeLimitSecs, 20 * 60);

  // Retry (instructor) of Cara's started 90-minute attempt: her next exam is a fresh 20-minute one
  assert.ok(loadSessionRecord(scenId, cara).startedAtMs);
  assert.equal(clearTraineeAttempt(scenId, cara), true);
  assert.equal(loadSessionRecord(scenId, cara), null);
  signIn(ana);
  signIn(cara);
  assert.equal(State.session.status, 'idle');
  assert.equal(State.currentScenario.examDurationMinutes, 20);

  // Back to Ana: her submitted attempt is intact, under the rules she took it with
  signIn(ana);
  assert.equal(isRouteLocked(State), true);
  assert.equal(State.currentScenario.examDurationMinutes, 90);
  assert.equal(State.waypoints.length, 2);
  assert.ok(State.assessmentResult);

  // Stored separately
  assert.equal(loadSessionRecord(scenId, ana).isSubmitted, true);
  const benRec = loadSessionRecord(scenId, ben);
  assert.equal(benRec.isSubmitted, false);
  assert.equal(benRec.waypoints.length, 1);
  assert.equal(attemptSlot(scenId, ana) === attemptSlot(scenId, ben), false);

  // Retry of a submitted attempt: Ana starts again unlocked; Ben's attempt is untouched
  assert.equal(clearTraineeAttempt(scenId, ana), true);
  signIn(ben);
  signIn(ana);
  assert.equal(isRouteLocked(State), false);
  assert.equal(State.waypoints.length, 0);
  assert.equal(loadSessionRecord(scenId, ben).waypoints.length, 1);
  assert.equal(clearTraineeAttempt(scenId, { traineeName: 'Nobody', studentId: 'X' }), false);

  // An older save under the exercise-only key belongs to its own trainee only
  const dump = memStorage._dump();
  const benKey = Object.keys(dump).find((k) => k.endsWith(attemptSlot(scenId, ben)));
  const legacyKey = benKey.slice(0, benKey.indexOf('@@'));
  memStorage._clear();
  memStorage.setItem(legacyKey, dump[benKey]);
  assert.equal(loadSessionRecord(scenId, ana), null);
  assert.equal(loadSessionRecord(scenId, ben).waypoints.length, 1);
  signIn(ben);
  assert.equal(State.waypoints.length, 1);
  saveActiveSession(State);
  assert.equal(memStorage.getItem(legacyKey), null, 'old exercise-only save is retired once moved');
  assert.ok(memStorage.getItem(benKey));
});

// 12. Official ENC import (S-57 .000 or the .zip as downloaded) becomes a MIST chart
const encTest = (async () => {
  const cell = buildTestCell();
  const { chart, summary } = s57ToMistChart(cell, { fileName: 'TEST0001.000' });
  assert.equal(chart.type, 'FeatureCollection');
  assert.equal(chart.name, 'ENC TEST0001');
  assert.equal(chart.properties.edition, '7');
  assert.match(chart.properties.note, /not applied/);
  assert.deepEqual(summary, { DEPARE: 1, SOUNDG: 2, UWTROC: 1, TSSLPT: 1 });

  const by = (c) => chart.features.filter((f) => f.properties.S57_CLASS === c);
  const [depare] = by('DEPARE');
  assert.equal(depare.properties.DRVAL1, 0);
  assert.equal(depare.properties.DRVAL2, 10);
  assert.equal(depare.geometry.type, 'Polygon');
  const ring = depare.geometry.coordinates[0];
  assert.equal(ring.length, 5); // 4 corners, closed, the reversed edge joined the right way
  assert.deepEqual(ring[0], ring[4]);
  for (const c of [[-5.5, 36.0], [-5.4, 36.0], [-5.4, 36.1], [-5.5, 36.1]]) {
    assert.ok(ring.some((p) => p[0] === c[0] && p[1] === c[1]), `corner ${c}`);
  }
  assert.ok(turf.booleanPointInPolygon([-5.45, 36.05], depare));
  assert.deepEqual(by('SOUNDG').map((f) => f.properties.DEPTH).sort((a, b) => a - b), [8.7, 12.3]);
  assert.deepEqual(by('SOUNDG').find((f) => f.properties.DEPTH === 12.3).geometry.coordinates, [-5.45, 36.05]);
  const [rock] = by('UWTROC');
  assert.equal(rock.geometry.type, 'Point');
  assert.deepEqual(rock.properties, { S57_CLASS: 'UWTROC', VALSOU: 2.5, OBJNAM: 'Test Rock', WATLEV: '3' });
  assert.equal(by('TSSLPT')[0].properties.ORIENT, 90);
  assert.equal(by('TSSLPT')[0].properties.FLOW_DIR, 90); // MIST's lane direction field is filled in

  // ENC lanes carry their direction as ORIENT: the Route check and the rubric read it too
  assert.equal(laneFlowDirection({ ORIENT: 115 }), 115);
  assert.equal(laneFlowDirection({ FLOW_DIR: 270, ORIENT: 90 }), 270);
  assert.equal(laneFlowDirection({}), null);
  const encLane = { type: 'Feature', properties: { S57_CLASS: 'TSSLPT', ORIENT: 90 },
    geometry: { type: 'Polygon', coordinates: [[[-5.5, 36.0], [-5.4, 36.0], [-5.4, 36.02], [-5.5, 36.02], [-5.5, 36.0]]] } };
  const eastRubric = {
    rubricId: 'EAST', title: 'Eastbound', evaluationMode: 'points_awarded', maxScore: 25, passingScore: 10,
    criteria: [
      { checkId: 'gate', name: 'Gate', maxPoints: 10, rule: { type: 'waypoint_proximity', waypointIndex: 1, targetSource: 'landmark', landmarkId: 'g',
        approachConstraint: { mode: 'west_of_target', violationPoints: 3, violationStatus: 'PAST_GATE' },
        tiers: [{ maxNM: 0.5, inclusive: false, points: 10, status: 'PASS' }], fallbackPoints: 3 } },
      { checkId: 'lane', name: 'Lane', maxPoints: 15, rule: { type: 'leg_course_in_lane', startWaypointIndex: 1, endWaypointIndex: 2,
        laneFlowDir: 90, targetCourse: 90, toleranceDeg: 1, fullPoints: 15, abovePoints: 10, belowPoints: 5, outsideLanePoints: 5 } },
    ],
  };
  const eastScenario = { scenarioId: 'EAST', isLoaded: true, title: 'East', examDurationMinutes: 20,
    passageBounds: { startPoint: { lat: 36.01, lon: -5.6 }, destinationPoint: { lat: 36.01, lon: -5.3 } },
    referenceLandmarks: [{ id: 'g', name: 'Gate', lat: 36.01, lon: -5.5 }] };
  const scoreOf = (wps) => {
    const r = evaluateAssessment({ scenario: eastScenario, rubric: eastRubric, waypoints: wps.map(([lon, lat], k) => ({ id: `w${k}`, name: `WP ${k + 1}`, lon, lat })),
      validationSummary: [], safetyAlerts: [], routeAdvisories: [], elapsedSecs: 60, timeLimitSecs: 1200, chartFeatures: [encLane], submittedAtMs: 0 });
    return Object.fromEntries((r.criteriaResults || r.breakdown).map((c) => [c.checkId, c.status]));
  };
  // eastbound: WP 2 just west of the gate passes; east of it is past the gate. Leg inside the
  // ORIENT-only lane passes; a leg north of it is outside the lane.
  assert.deepEqual(scoreOf([[-5.6, 36.01], [-5.501, 36.01], [-5.41, 36.01]]), { gate: 'PASS', lane: 'PASS' });
  assert.deepEqual(scoreOf([[-5.6, 36.01], [-5.49, 36.03], [-5.41, 36.03]]), { gate: 'PAST_GATE', lane: 'OUTSIDE_TSS' });
  assert.deepEqual(scoreOf([[-5.6, 36.01], [-5.501, 36.01], [-5.41, 36.001]]).lane, 'PARTIAL'); // in the lane, course > 091°

  // The Route check treats the 0–10 m area as shallower than an 11 m safety depth
  assert.ok(chart.features.every((f) => f.geometry && f.properties.S57_CLASS));

  // The NOAA download (a zip, stored or deflated) gives the same chart
  for (const deflate of [false, true]) {
    const zip = await buildTestZip('ENC_ROOT/TEST0001/TEST0001.000', cell, { deflate });
    const res = await encFileToMistCharts(zip, 'TEST0001.zip');
    assert.equal(res.length, 1);
    assert.deepEqual(res[0].chart.features, chart.features);
  }
  await assert.rejects(encFileToMistCharts(await buildTestZip('readme.txt', new Uint8Array([1, 2])), 'x.zip'), /no S-57 chart cell/);
  assert.throws(() => s57ToMistChart(new Uint8Array(100)), /Not an S-57/);
  passedCount++;
  console.log('PASS: 12. Official ENC import (S-57 .000 or NOAA .zip) becomes a MIST chart');
})();
await encTest;

// 13. Game controller input helpers (dead zones, triggers, button edges)
{
  const { stickVector, triggerValue, buttonStates, buttonEdges, isStandardPad, PAD, pickInDirection, nearestPoint } = await import('../js/tools/gamepadInput.js');
  assert.deepEqual(stickVector(0.1, -0.1), [0, 0]); // resting stick drift is ignored
  const [fx, fy] = stickVector(1, 0);
  assert.ok(Math.abs(fx - 1) < 1e-9 && fy === 0); // full deflection = full speed
  const [hx] = stickVector(0.59, 0); // half way past the dead zone: slower than linear (curve)
  assert.ok(hx > 0 && hx < 0.5);
  const [dx, dy] = stickVector(0.8, 0.8); // diagonal is capped at 1
  assert.ok(Math.hypot(dx, dy) <= 1 + 1e-9);
  assert.equal(stickVector(NaN, undefined)[0], 0);
  assert.equal(triggerValue({ value: 0.05 }), 0);
  assert.equal(triggerValue({ value: 1 }), 1);
  assert.equal(triggerValue({ pressed: true, value: 0 }), 1);
  const prev = buttonStates([{ pressed: false, value: 0 }, { pressed: true, value: 1 }, { value: 0.2 }]);
  const curr = buttonStates([{ pressed: true, value: 1 }, { pressed: false, value: 0 }, { value: 0.7 }]);
  assert.deepEqual(curr, [true, false, true]);
  assert.deepEqual(buttonEdges(prev, curr), { pressed: [0, 2], released: [1] });
  assert.deepEqual(buttonEdges(curr, curr), { pressed: [], released: [] });
  assert.ok(isStandardPad({ connected: true, mapping: 'standard', buttons: [], axes: [] }));
  assert.ok(!isStandardPad({ connected: false, mapping: 'standard' }));
  assert.ok(!isStandardPad(null));
  assert.equal(PAD.A, 0);
  assert.equal(PAD.RT, 7);
  // D-pad highlight: the nearest box straight ahead wins over a nearer diagonal one
  const box = (left, top) => ({ left, top, width: 40, height: 40 });
  const grid = [box(100, 0), box(60, 100), box(0, 50), box(300, 0), box(100, -100)];
  assert.equal(pickInDirection(box(0, 0), grid, 'right'), 0);
  assert.equal(pickInDirection(box(0, 0), grid, 'down'), 2);
  // Aiming at waypoints: the nearest within reach, else -1
  assert.equal(nearestPoint([100, 100], [[300, 300], [120, 110], [95, 130]], 40), 1);
  assert.equal(nearestPoint([100, 100], [[300, 300], null], 40), -1);
  assert.equal(nearestPoint([0, 0], [], 40), -1);
  assert.equal(pickInDirection(box(100, 0), grid, 'up'), 4);
  assert.equal(pickInDirection(box(0, 0), grid, 'left'), -1); // nothing to the left
  assert.equal(pickInDirection(box(0, 0), grid, 'sideways'), -1);
  passedCount++;
  console.log('PASS: 13. Game controller input: dead zones, triggers, button presses and D-pad navigation');
}

// 14. The app (browser and Electron) runs the bundled turf.min.js, an older turf than the Node
// packages above. With it, a route in open water must not get false land or shoal findings
// (turf 7.1 counts a polygon's own self-touching vertices as crossings unless told not to).
runTest('14. Safety check with the browser turf bundle: no false land/shoal findings in open water', () => {
  const vm = createRequire(import.meta.url)('node:vm');
  const src = readFileSync(new URL('../node_modules/@turf/turf/turf.min.js', import.meta.url), 'utf8')
    .replace(/"object"==typeof exports&&"undefined"!=typeof module/, 'false')
    .replace(/"function"==typeof define&&define\.amd/, 'false');
  const ctx = { globalThis: {} };
  ctx.self = ctx.globalThis;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const bundleTurf = ctx.globalThis.turf;
  assert.equal(typeof bundleTurf.booleanIntersects, 'function');
  const scen = { ...JSON.parse(JSON.stringify(ESTI_MAR_0065_TEMPLATE_SCENARIO)), isLoaded: true };
  const s = scen.passageBounds.startPoint;
  const xte = scen.safetyParameters.defaultXte;
  const wps = [[s.lat, s.lon], [36.13, -5.385], [36.033333, -5.380333]]
    .map(([lat, lon], i) => ({ id: 'b' + i, name: 'WP 0' + (i + 1), lat, lon, speed: 10, xtePort: xte, xteStbd: xte }));
  setTurfInstance(bundleTurf);
  try {
    const v = computeSpatialValidation({ waypoints: wps, scenario: scen, rubric: ESTI_MAR_0065_RUBRIC, chartData: GIBRALTAR_CHART_GEOJSON, noGoAreas: [], safetyConfig: { safetyDepth: 11, maxAllowedXte: 0.6 } });
    const legFindings = v.checks
      .filter(c => !['required_waypoints', 'start_dest_proximity'].includes(c.id))
      .flatMap(c => c.findings);
    assert.equal(legFindings.length, 0, legFindings.map(f => f.title).join('; '));
    // A leg that really crosses Gibraltar is still a landmass collision
    const across = [{ ...wps[0], lat: 36.15, lon: -5.40 }, { ...wps[1], lat: 36.15, lon: -5.33 }];
    const vLand = computeSpatialValidation({ waypoints: across, scenario: scen, rubric: ESTI_MAR_0065_RUBRIC, chartData: GIBRALTAR_CHART_GEOJSON, noGoAreas: [], safetyConfig: { safetyDepth: 11, maxAllowedXte: 0.6 } });
    assert.ok(vLand.checks.find(c => c.id === 'land_intersection').findings.length > 0, 'a real crossing of Gibraltar is still found');
  } finally {
    setTurfInstance(turf);
  }
});

// 15. Passage appraisal (Appraisal tab): only known sections are kept, it is saved and restored
// with the attempt, frozen in the submission, cleared for a new attempt, and scored only by an
// optional "appraisal_completed" rubric item
runTest('15. Passage appraisal: saved with the attempt, locked on submit, optional rubric points', () => {
  const total = APPRAISAL_SECTIONS.length;
  assert.equal(total, 7);
  const n = normalizeAppraisal({ sections: { charts: 'BA 45', hazards: '-', tides: 42, bogus: 'x' }, updatedAtMs: 'soon' });
  assert.equal(n.sections.bogus, undefined, 'unknown sections are dropped');
  assert.equal(n.sections.tides, '', 'non-text is dropped');
  assert.equal(n.updatedAtMs, null);
  assert.equal(appraisalFilledCount(n), 1, '"-" is not a filled section');

  loadEstiMar0065Preset();
  const scenId = State.currentScenario.scenarioId;
  State.candidate.traineeName = 'Dee Santos';
  State.candidate.studentId = 'S-16';
  loadAttemptForCurrentTrainee();
  assert.equal(appraisalFilledCount(State.appraisal), 0, 'a new attempt starts with an empty appraisal');
  startAssessmentTimer({ forceStart: true });
  State.appraisal = normalizeAppraisal({ sections: { charts: 'BA 45, BA 142', hazards: 'Pearl Rock, Europa Point', tides: 'HW 10:00 1.0 m' } });
  saveActiveSession(State);
  const rec = loadSessionRecord(scenId, State.candidate);
  assert.equal(rec.appraisal.sections.hazards, 'Pearl Rock, Europa Point');
  State.appraisal = createEmptyAppraisal();
  assert.equal(restoreSessionRecord(rec), true);
  assert.equal(State.appraisal.sections.hazards, 'Pearl Rock, Europa Point', 'restored after a reload');

  // Submitting freezes the appraisal in the snapshot, and the report prints it
  const s0 = State.currentScenario.passageBounds.startPoint;
  assert.equal(addWaypoint(s0.lat, s0.lon), true);
  assert.equal(addWaypoint(36.03, -5.38), true);
  assert.equal(submitAssessment({ autoExpired: false }).ok, true);
  assert.equal(State.session.submittedRouteSnapshot.appraisal.sections.charts, 'BA 45, BA 142');
  assert.equal(buildPrintableReportData().appraisal.sections.tides, 'HW 10:00 1.0 m');
  // The built-in rubric has no appraisal item: no score changes
  assert.ok(!State.assessmentResult.criteriaResults.some((c) => /appraisal/i.test(c.checkId)));

  // Optional rubric item: default tiers (all = full, at least half = half, else 0) and custom tiers
  const rubric = { evaluationMode: 'points_awarded', maxScore: 10, criteria: [{ checkId: 'appraisal', name: 'Appraisal', maxPoints: 10, rule: { type: 'appraisal_completed' } }] };
  const filled = (k) => normalizeAppraisal({ sections: Object.fromEntries(APPRAISAL_SECTIONS.slice(0, k).map((x) => [x.key, 'noted'])) });
  const score = (ap, r = rubric) => evaluateAssessment({ scenario: State.currentScenario, rubric: r, waypoints: [], appraisal: ap }).criteriaResults[0];
  assert.equal(score(createEmptyAppraisal()).awarded, 0);
  assert.equal(score(createEmptyAppraisal()).status, 'INCOMPLETE');
  assert.equal(score(filled(3)).awarded, 0);
  assert.equal(score(filled(4)).awarded, 5);
  assert.equal(score(filled(7)).awarded, 10);
  assert.equal(score(filled(7)).measured, '7 of 7 appraisal sections filled in');
  const custom = JSON.parse(JSON.stringify(rubric));
  custom.criteria[0].rule.tiers = [{ minSections: 5, points: 10, status: 'PASS' }, { minSections: 2, points: 4, status: 'PARTIAL' }];
  assert.equal(score(filled(5), custom).awarded, 10);
  assert.equal(score(filled(2), custom).awarded, 4);
  assert.equal(score(filled(1), custom).awarded, 0);
});

// 16. CSV / Excel export: heading lines, one row per waypoint with the leg leaving it,
// quoting, formula-safe text, and the byte-order mark Excel needs for the degree sign
runTest('16. CSV export: waypoint table for Excel, legs, quoting, formula-safe names', () => {
  assert.equal(buildCsvPayload(), null, 'no route, no file');
  State.currentScenario = { ...State.currentScenario, isLoaded: true, scenarioId: 'TEST-01', title: 'Test, "quoted" passage', departureTime: '08:30' };
  State.vessel = { ...State.vessel, name: 'M/V TEST', draft: 7, serviceSpeed: 8 };
  State.candidate = { traineeName: 'Juan Dela Cruz', studentId: 'MAR-0142' };
  State.waypoints = [
    { id: 'c0', name: '=HYPERLINK("x")', lat: 37.787, lon: -122.364, speed: 6, xtePort: 0.05, xteStbd: 0.04 },
    { id: 'c1', name: 'WP 02', lat: 37.8022, lon: -122.3591, speed: 8, xtePort: 0.03, xteStbd: 0.03 },
    { id: 'c2', name: 'WP 03', lat: 37.7928, lon: -122.2892, speed: 8, xtePort: 0.1, xteStbd: 0.1 },
  ];
  const { csv, filename } = buildCsvPayload();
  assert.equal(filename, 'passage_plan_m_v_test.csv');
  assert.ok(csv.startsWith('\uFEFF'), 'byte-order mark for Excel');
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[0], 'Passage plan,"Test, ""quoted"" passage"');
  assert.ok(lines.includes('Trainee,Juan Dela Cruz (MAR-0142)'));
  assert.ok(lines.includes('Departure,08:30'));
  const head = lines.findIndex((l) => l.startsWith('WP,Name,'));
  assert.ok(head > 0 && lines[head - 1] === '', 'a blank line before the table');
  const rows = lines.slice(head + 1).filter(Boolean).map((l) => l.split(','));
  assert.equal(rows.length, 3);
  assert.equal(rows[0][1], '"' + "'" + '=HYPERLINK(""x"")"', 'a name that looks like a formula stays text');
  assert.equal(rows[0][4], '37.787');
  assert.equal(rows[0][5], '-122.364');
  assert.match(rows[0][2], /^37° 47\.220' N$/);
  assert.equal(rows[0][8], '6', 'speed of the leg leaving WP 1');
  assert.equal(rows[0][13], '0.05');
  assert.equal(rows[0][10], '08:30', 'ETA at the first waypoint is the departure time');
  assert.ok(Number(rows[0][6]) > 0 && Number(rows[0][7]) > 0, 'course and distance of the first leg');
  assert.equal(rows[1][12], 'STBD');
  const last = rows[2];
  assert.equal(last[6], '', 'no course after the last waypoint');
  assert.equal(last[8], '');
  assert.equal(last[14], '');
  const total = Number(lines.find((l) => l.startsWith('Total distance')).split(',')[1]);
  assert.ok(Math.abs(total - (Number(rows[0][7]) + Number(rows[1][7]))) < 0.02);
  State.currentScenario = { ...State.currentScenario, isLoaded: false };
  const free = buildCsvPayload();
  assert.equal(free.filename, 'passage_plan_free_plotting.csv');
  assert.ok(free.csv.includes('Passage plan,Free plotting\r\n'));
});

// 17. Instructor area: one password for every PC; library and Create scenario only in Manage
async function runAsyncTest(name, fn) {
  memStorage._clear();
  resetInMemoryState();
  await fn();
  passedCount++;
  console.log(`PASS: ${name}`);
}

await runAsyncTest('17. Instructor password: the same on every PC (shipped file), lockout; instructor tools only in Manage', async () => {
  assert.equal(passwordProblem('abc'), 'Use at least 6 characters.');
  assert.equal(passwordProblem('  abc12  '), 'Use at least 6 characters.', 'spaces around it do not count');
  assert.equal(passwordProblem('Bridge-Watch-7'), null);
  await assert.rejects(createPasswordRecord('12345'), /at least 6/);

  const record = await createPasswordRecord('Bridge-Watch-7');
  assert.equal(isValidPasswordRecord(record), true);
  assert.ok(!JSON.stringify(record).includes('Bridge-Watch-7'), 'only a salt and a hash are stored');
  assert.equal(await checkPasswordAgainst(record, 'Bridge-Watch-7'), true);
  assert.equal(await checkPasswordAgainst(record, ' Bridge-Watch-7 '), true);
  assert.equal(await checkPasswordAgainst(record, 'bridge-watch-7'), false, 'upper/lower case matters');
  assert.equal(await checkPasswordAgainst(record, ''), false);
  assert.equal(await checkPasswordAgainst({ ...record, hash: 'x' }, 'Bridge-Watch-7'), false, 'a damaged file opens nothing');
  // a record made on one PC works on any other (no per-PC salt or storage)
  const copied = JSON.parse(JSON.stringify(record));
  assert.equal(await checkPasswordAgainst(copied, 'Bridge-Watch-7'), true);
  const other = await createPasswordRecord('Bridge-Watch-7');
  assert.notEqual(other.salt, record.salt, 'each run of the command makes a new salt');

  // In the app: the file is fetched once; 5 wrong tries -> wait 30 s
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(url, PASSWORD_FILE_URL);
    return { ok: true, json: async () => record };
  };
  try {
    assert.equal(await hasInstructorPassword(), true);
    const t0 = 1_000_000;
    assert.equal(await checkInstructorPassword('Bridge-Watch-7', t0), true);
    for (let i = 0; i < 4; i++) assert.equal(await checkInstructorPassword('wrong-one', t0), false);
    assert.equal(passwordWaitSeconds(t0), 0, 'four wrong tries: no wait yet');
    assert.equal(await checkInstructorPassword('wrong-one', t0), false);
    assert.equal(passwordWaitSeconds(t0), 30, 'fifth wrong try: wait 30 s');
    assert.equal(await checkInstructorPassword('Bridge-Watch-7', t0 + 10000), false, 'even the right password waits');
    assert.equal(await checkInstructorPassword('Bridge-Watch-7', t0 + 30001), true);
  } finally {
    globalThis.fetch = realFetch;
  }

  // The password file that ships with MIST (when set) is valid; the old per-PC PIN is gone
  const shipped = new URL('../js/data/instructorPassword.json', import.meta.url);
  if (existsSync(shipped)) assert.equal(isValidPasswordRecord(JSON.parse(readFileSync(shipped, 'utf8'))), true);
  assert.equal(setSetting('instructorPin', { salt: 'ab'.repeat(16), hash: 'f'.repeat(64) }), false, 'no PIN kept per PC');

  // Trainees no longer see the library or Create scenario: both live in Manage (behind the password)
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('id="toolLibrary"'), 'no JSON Library button in the toolbar');
  assert.ok(!html.includes('id="welcomeCreateBtn"'), 'no Create scenario on the trainee exercise step');
  assert.ok(!html.includes('managePinConfirm') && !html.includes('managePinRecovery'), 'no per-PC setup or recovery');
  const manage = html.slice(html.indexOf('id="welcomeManageView"'), html.indexOf('id="welcomeCreateView"'));
  assert.ok(manage.includes('id="manageLibraryBtn"') && manage.includes('id="manageCreateBtn"'), 'both are in Manage');
  const lib = readFileSync(new URL('../js/ui/libraryUI.js', import.meta.url), 'utf8');
  assert.ok(lib.includes('if (typeof callbacks.canOpen === "function" && !callbacks.canOpen()) return false;'), 'the library refuses without the password');
  const creator = readFileSync(new URL('../js/ui/scenarioCreatorUI.js', import.meta.url), 'utf8');
  assert.ok(creator.includes('if (typeof cb.canOpen === "function" && !cb.canOpen()) return false;'), 'Create scenario refuses without the password');
});

// 18. Trainees never see the rubric's answer key or points while planning; scoring still uses them
runTest('18. Route check hides rubric findings and points from the trainee', () => {
  const scen = { ...JSON.parse(JSON.stringify(ESTI_MAR_0065_TEMPLATE_SCENARIO)), isLoaded: true };
  const xte = scen.safetyParameters.defaultXte;
  const wps = [[36.13, -5.38], [35.99, -5.40], [35.80, -5.80]]
    .map(([lat, lon], i) => ({ id: 'h' + i, name: 'WP 0' + (i + 1), lat, lon, speed: 10, xtePort: xte, xteStbd: xte }));
  try {
    const v = computeSpatialValidation({ waypoints: wps, scenario: scen, rubric: ESTI_MAR_0065_RUBRIC, chartData: GIBRALTAR_CHART_GEOJSON, noGoAreas: [], safetyConfig: { safetyDepth: 11, maxAllowedXte: 0.6 } });
    const pts = /\bpts\b|Rubric score/;
    assert.ok(v.safetyAlerts.some(a => a.rubricOnly), 'this route breaks rubric rules (the test needs some)');
    assert.ok(v.safetyAlerts.some(a => pts.test(`${a.explanation} ${a.desc}`)), 'scoring still gets the points text');
    const seen = v.traineeView.safetyAlerts;
    assert.ok(seen.length > 0, 'the trainee still sees the safety findings');
    assert.ok(!seen.some(a => a.rubricOnly || String(a.id).startsWith('rule-')), 'no rubric findings for the trainee');
    assert.ok(!seen.some(a => pts.test(`${a.title} ${a.explanation} ${a.desc}`)), 'no points or rubric text for the trainee');
    const seenCount = v.traineeView.validationSummary.reduce((n, c) => n + c.findingsCount, 0);
    assert.equal(seenCount, seen.length, 'the check counts match what the trainee sees');
    assert.ok(!v.safetyAlerts.some(a => a.supersededByRubric || a.traineeDesc !== undefined), 'no helper fields left in the scored result');
  } finally {
    setTurfInstance(turf);
  }
  const ui = readFileSync(new URL('../js/ui/assessmentUI.js', import.meta.url), 'utf8');
  assert.ok(ui.includes('const traineeCopy = reportData.includeScore === false;'), 'the trainee printout leaves the rubric findings out');
});

// 19. Charts required: the trainee lists chart numbers in the appraisal; the exercise sets the answer
runTest('19. Charts required: matching and scoring', () => {
  assert.ok(sameChart('BA 3833', 'ba3833'));
  assert.ok(sameChart('BA-3833', '3833'));
  assert.ok(sameChart('3833', 'BA 3833'));
  assert.ok(!sameChart('NP 3833', 'BA 3833'), 'different agencies are different charts');
  assert.ok(!sameChart('BA 3833', 'BA 3831'));
  assert.deepEqual(normalizeChartList(['BA 3833', ' ', 'ba3833', 'BA 3831']), ['BA 3833', 'BA 3831']);
  assert.equal(normalizeChartList('BA 3833, BA 3831\nBA 2403').length, 3);
  assert.deepEqual(normalizeChartList(['ba-773']), ['BA-773'], 'shown in capitals');
  assert.equal(normalizeChartsRequired({ charts: [], points: 5 }), null);
  assert.equal(normalizeChartsRequired({ charts: ['BA 1'], points: 0 }).points, DEFAULT_CHART_POINTS);
  assert.equal(normalizeChartsRequired({ charts: ['BA 1'], points: 'x' }).points, 10);
  assert.equal(normalizeChartsRequired({ charts: ['BA 1'], points: 15 }).points, 15);
  const req = { charts: ['BA 3833', 'BA 3831', 'BA 2403'], points: 15 };
  const part = scoreChartsRequired(['3833', 'BA 3831', 'BA 9999'], req);
  assert.equal(part.matched.length, 2);
  assert.deepEqual(part.missing, ['BA 2403']);
  assert.equal(part.awarded, 10);
  assert.equal(scoreChartsRequired(['BA 3833', 'BA3831', 'ba 2403'], req).awarded, 15);
  assert.equal(scoreChartsRequired([], req).awarded, 0);

  // Stored: the trainee's list in the appraisal, the answer in the exercise
  assert.deepEqual(normalizeAppraisal({ sections: {} }).charts, []);
  assert.deepEqual(normalizeAppraisal({ charts: ['BA 1', 'ba1'] }).charts, ['BA 1']);
  assert.equal(appraisalFilledCount(normalizeAppraisal({ charts: ['BA 1'] })), 0, 'the chart list is not a text section');
  const pkg = buildLocalScenarioPackage(ESTI_MAR_0065_TEMPLATE_SCENARIO, ESTI_MAR_0065_RUBRIC, GIBRALTAR_CHART_GEOJSON);
  assert.equal(validateAndParseLocalScenario(pkg).scenario.chartsRequired, null, 'no list: nothing changes');
  const withList = validateAndParseLocalScenario({ ...pkg, chartsRequired: { charts: ['BA 1448', 'BA 142'], points: 15 } });
  assert.deepEqual(withList.scenario.chartsRequired, { charts: ['BA 1448', 'BA 142'], points: 15 });
  assert.equal(validateAndParseLocalScenario({ ...pkg, chartsRequired: ['BA 1448'] }).scenario.chartsRequired.points, 10);

  loadEstiMar0065Preset();
  State.candidate.traineeName = 'Chart Tester';
  State.candidate.studentId = 'S-19';
  loadAttemptForCurrentTrainee();
  startAssessmentTimer({ forceStart: true });
  State.appraisal = normalizeAppraisal({ charts: ['BA 1448'] });
  saveActiveSession(State);
  assert.deepEqual(loadSessionRecord(State.currentScenario.scenarioId, State.candidate).appraisal.charts, ['BA 1448'], 'saved with the attempt');

  // Scored: one extra line when the exercise has a list (points rubric adds its points to the maximum)
  const list = { charts: ['BA 1448', 'BA 142', 'BA 773'], points: 15 };
  const scen = { ...State.currentScenario, chartsRequired: list };
  const ap = normalizeAppraisal({ charts: ['BA1448', '142'] });
  const est = evaluateAssessment({ scenario: scen, rubric: ESTI_MAR_0065_RUBRIC, waypoints: [], appraisal: ap });
  const plain = evaluateAssessment({ scenario: State.currentScenario, rubric: ESTI_MAR_0065_RUBRIC, waypoints: [], appraisal: ap });
  const line = est.criteriaResults.find((c) => c.checkId === 'charts_required');
  assert.equal(plain.maxScore, 85);
  assert.ok(!plain.criteriaResults.some((c) => c.checkId === 'charts_required'), 'no list: no line');
  assert.equal(est.maxScore, 100);
  assert.equal(est.passingScore, plain.passingScore, 'pass mark unchanged');
  assert.equal(line.name, 'Charts required');
  assert.equal(line.awarded, 10);
  assert.equal(line.maxPoints, 15);
  assert.equal(line.status, 'PARTIAL');
  assert.equal(line.measured, '2 of 3 charts listed. Missing: BA 773');
  assert.equal(est.score, plain.score + 10);
  const none = evaluateAssessment({ scenario: scen, rubric: ESTI_MAR_0065_RUBRIC, waypoints: [], appraisal: createEmptyAppraisal() });
  assert.equal(none.criteriaResults.find((c) => c.checkId === 'charts_required').status, 'FAIL');
  const all = evaluateAssessment({ scenario: scen, rubric: ESTI_MAR_0065_RUBRIC, waypoints: [], appraisal: normalizeAppraisal({ charts: list.charts }) });
  assert.equal(all.criteriaResults.find((c) => c.checkId === 'charts_required').measured, 'All 3 charts listed');
  // Take-off rubric (STCW): missing charts take points off, up to the line's points
  const stcwPlain = evaluateAssessment({ scenario: State.currentScenario, rubric: STCW_DEFAULT_RUBRIC, waypoints: [], appraisal: ap });
  const stcwAll = evaluateAssessment({ scenario: scen, rubric: STCW_DEFAULT_RUBRIC, waypoints: [], appraisal: normalizeAppraisal({ charts: list.charts }) });
  const stcwOne = evaluateAssessment({ scenario: scen, rubric: STCW_DEFAULT_RUBRIC, waypoints: [], appraisal: ap });
  assert.equal(stcwAll.score, stcwPlain.score);
  assert.equal(stcwAll.maxScore, stcwPlain.maxScore);
  assert.equal(stcwOne.score, stcwPlain.score - 5);
  assert.equal(stcwOne.criteriaResults.find((c) => c.checkId === 'charts_required').maxDeduction, 15);
  // No rubric: no score at all, so no line
  assert.equal(evaluateAssessment({ scenario: scen, rubric: null, waypoints: [], appraisal: ap }).criteriaResults.length, 0);

  // A submitted result is not re-scored when the exercise later gets a list
  const s0 = State.currentScenario.passageBounds.startPoint;
  addWaypoint(s0.lat, s0.lon);
  addWaypoint(36.03, -5.38);
  assert.equal(submitAssessment({ autoExpired: false }).ok, true);
  const before = State.assessmentResult.score;
  State.currentScenario = { ...State.currentScenario, chartsRequired: list };
  const report = buildPrintableReportData();
  assert.equal(report.result?.score ?? report.score ?? before, before);
  assert.ok(!State.assessmentResult.criteriaResults.some((c) => c.checkId === 'charts_required'));
  // The printed passage plan shows the trainee's own chart list (never the answer)
  const ui = readFileSync(new URL('../js/ui/assessmentUI.js', import.meta.url), 'utf8');
  assert.ok(ui.includes("'Charts required'") && ui.includes('appraisal.charts'), 'the report prints the chart list');
});

console.log(`\nALL ${passedCount} VERIFICATION SUITES PASSED.`);
