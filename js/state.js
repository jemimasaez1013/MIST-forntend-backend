/**
 * js/state.js
 * Authoritative runtime ECDIS & assessment session state store, route-lock enforcement helpers,
 * safety parameter synchronization, and maritime geodetic formatting/calculation utilities.
 */

import { createEmptyAppraisal } from "./appraisal.js";
import {
  EMPTY_SCENARIO,
  MARINDUQUE_BASE_CHART_GEOJSON,
} from "./data/staticChartData.js";

export const maplibregl =
  typeof window !== "undefined" ? window.maplibregl : undefined;

let runtimeTurf = typeof window !== "undefined" ? window.turf : undefined;

export function setTurfInstance(turfInstance) {
  runtimeTurf = turfInstance;
}

export function getTurf() {
  if (typeof window !== "undefined" && window.turf) return window.turf;
  if (typeof globalThis !== "undefined" && globalThis.__MIST_TURF__) {
    return globalThis.__MIST_TURF__;
  }
  return runtimeTurf;
}

export const turf = new Proxy(
  {},
  {
    get(_target, prop) {
      const impl = getTurf();
      if (!impl) return undefined;
      const val = impl[prop];
      return typeof val === "function" ? val.bind(impl) : val;
    },
  }
);

export function createInitialSessionState() {
  return {
    sessionId: null,
    scenarioId: "",
    status: "idle", // 'idle' | 'in_progress' | 'submitted' | 'expired_submitted'
    startedAtMs: null,
    timeLimitSecs: 0,
    deadlineAtMs: null,
    submittedAtMs: null,
    elapsedAtSubmitSecs: 0,
    submittedRouteSnapshot: null,
    assessmentResult: null,
    timerExpiredAutoSubmit: false,
  };
}

export function createDefaultSafetyConfig(scenario = EMPTY_SCENARIO) {
  const sp = scenario?.safetyParameters || {};
  const cfg = sp.ukcConfig || {};
  const draft = Number(scenario?.vesselParticulars?.draft) || 0;
  return {
    safetyDepth: Number(sp.safetyDepth ?? 10.0) || 10.0,
    defaultXte: Number(sp.defaultXte ?? 0.25) || 0.25,
    maxAllowedXte: Number(sp.maxAllowedXte ?? 0.5) || 0.5,
    ukcEnabled: Boolean(sp.ukcEnabled),
    draft,
    policy: cfg.policy || "percent",
    requiredPercent: Number(cfg.requiredPercent ?? 15) || 15,
    fixedMarginMeters: Number(cfg.fixedMarginMeters ?? 1.5) || 1.5,
    estimatedSquat: Number(cfg.estimatedSquat ?? 0.6) || 0.6,
    catzocCategory: String(cfg.catzocCategory ?? "0.50"),
    catzocAllowance: Number(cfg.catzocAllowance ?? 0.5) || 0.5,
    heightOfTide: Number(cfg.heightOfTide ?? 0.0) || 0.0,
  };
}

// GLOBAL STATE STORE
export const State = {
  currentScenario: JSON.parse(JSON.stringify(EMPTY_SCENARIO)),
  candidate: {
    traineeName: "",
    studentId: "",
  },
  chartMeta: {
    isCustom: false,
    name: "Base Chart: Marinduque / Tayabas Bay",
    featureCount: MARINDUQUE_BASE_CHART_GEOJSON.features.length,
  },
  vessel: {
    name: "NO SCENARIO LOADED",
    draft: 0,
    serviceSpeed: 0,
  },
  safetyConfig: createDefaultSafetyConfig(EMPTY_SCENARIO),
  safetyDepth: 10.0,
  defaultXte: 0.25,
  palette: "day",
  displayCategory: "standard",
  activeTool: "select",
  activeTab: "schedule",
  activeSafetyFilter: "all",
  isSubmitted: false,
  session: createInitialSessionState(),
  rubric: null,
  validationSummary: [],
  scenarioNavChecks: null,
  assessmentResult: null,
  debriefAcknowledgment: null,
  waypoints: [],
  noGoAreas: [],
  navMarkers: [],
  parallelIndexLines: [],
  appraisal: createEmptyAppraisal(), // passage appraisal (Appraisal tab), saved with the attempt
  selectedWaypointIndex: null,
  selectedLegIndex: null,
  layerVisibility: {
    depthAreas: true,
    depthContours: true,
    soundings: true,
    atons: true,
    hazards: true,
    land: true,
    tss: true,
  },
  undoStack: [],
  redoStack: [],
  maxHistorySize: 60,
  safetyAlerts: [],
  routeAdvisories: [],
  measureStart: null,
  measurePinned: false,
  pendingMarkerCoord: null,
  pendingNoGoVertices: null,
  currentNoGoVertices: [],
  pendingPiLeg: null,
  plottingLastCoord: null,
  timerRemainingSecs: 0,
  elapsedSecs: 0,
  timerRunning: false,
  timerInterval: null,
  timerExpiredSubmitted: false,
  activeMapConstraints: {
    minZoom: 3,
    maxZoom: 18,
    maxBounds: null,
    isScenarioLocked: false,
  },
  chartData: JSON.parse(JSON.stringify(MARINDUQUE_BASE_CHART_GEOJSON)),
};

/**
 * Authoritative core-logic submission lock check.
 * Once submitted or expired-submitted, route/hazard/safety state is immutable for the active session.
 */
export function isRouteLocked(stateObj = State) {
  const status = stateObj?.session?.status;
  return Boolean(
    stateObj?.isSubmitted ||
      status === "submitted" ||
      status === "expired_submitted"
  );
}

/**
 * A scenario exam that is loaded but not started yet. Planning waits for "Start Assessment &
 * Plot Route", so the route cannot be drawn (or submitted) outside the timed window.
 * Free plotting (no scenario loaded) is never affected.
 */
export function isExamNotStarted(stateObj = State) {
  return Boolean(
    stateObj?.currentScenario?.isLoaded &&
      !isRouteLocked(stateObj) &&
      !stateObj?.session?.startedAtMs
  );
}

export const EXAM_NOT_STARTED_MESSAGE =
  "Start the exam first: open Instructions in the top bar and press Start exam.";

/**
 * Guard helper for core mutation entry points. Returns true if editable, false if locked
 * (submitted) or if a scenario exam has not been started yet.
 */
export function ensureRouteEditable(actionDescription = "modify route") {
  if (isRouteLocked(State)) {
    if (typeof document !== "undefined") {
      showToast(`Your route is submitted and locked: you can't ${actionDescription}.`, "warning", 2400);
    }
    return false;
  }
  if (isExamNotStarted(State)) {
    if (typeof document !== "undefined") showToast(EXAM_NOT_STARTED_MESSAGE, "warning", 3200);
    return false;
  }
  return true;
}

/**
 * Safety depth, XTE and UKC values of a loaded scenario are the instructor's: a trainee may view
 * them but not change them (a lower safety depth would hide depth alerts and raise the score).
 * They stay editable in free plotting.
 */
export function isSafetyLocked(stateObj = State) {
  return Boolean(isRouteLocked(stateObj) || stateObj?.currentScenario?.isLoaded);
}

/**
 * Chart lock: the evaluated chart may not be swapped while a timed scenario exam is
 * in progress or after submission (a hazard-free chart would otherwise yield a clean score).
 */
export function isChartLocked(stateObj = State) {
  if (isRouteLocked(stateObj)) return true;
  const session = stateObj?.session;
  return Boolean(
    stateObj?.currentScenario?.isLoaded &&
      session?.status === "in_progress" &&
      session?.startedAtMs
  );
}

export function ensureChartEditable(actionDescription = "change the chart") {
  if (!isChartLocked(State)) return true;
  if (typeof document !== "undefined") {
    showToast(
      isRouteLocked(State)
        ? `Your route is submitted and locked: you can't ${actionDescription}.`
        : `The exam is running: you can't ${actionDescription}.`,
      "warning",
      2800
    );
  }
  return false;
}

/** 32-bit FNV-1a hash of a string as 8 hex digits (session checksums, chart fingerprints). */
export function fnv1aHex(text) {
  const str = String(text);
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Stable FNV-1a fingerprint of chart features, recorded at submission so later
 * re-scoring can prove it runs against the same chart the trainee was graded on.
 */
export function computeChartFingerprint(chartData) {
  const serialized = JSON.stringify(chartData?.features || []);
  return `${fnv1aHex(serialized)}:${serialized.length}`;
}

/** True for a GeoJSON FeatureCollection whose every feature has a geometry. */
export function isValidFeatureCollection(obj) {
  return Boolean(
    obj &&
      typeof obj === "object" &&
      !Array.isArray(obj) &&
      obj.type === "FeatureCollection" &&
      Array.isArray(obj.features) &&
      obj.features.every(
        (f) => f && typeof f === "object" && f.type === "Feature" && f.geometry
      )
  );
}

/**
 * Single authoritative reader/updater for live UKC & XTE safety parameters.
 */
export function getAuthoritativeSafetyConfig(stateObj = State) {
  const sc = stateObj.safetyConfig || createDefaultSafetyConfig(stateObj.currentScenario);
  const scenarioSp = stateObj.currentScenario?.safetyParameters || {};
  return {
    safetyDepth: Number(stateObj.safetyDepth ?? sc.safetyDepth ?? scenarioSp.safetyDepth ?? 10.0) || 10.0,
    defaultXte: Number(stateObj.defaultXte ?? sc.defaultXte ?? scenarioSp.defaultXte ?? 0.25) || 0.25,
    maxAllowedXte: Number(sc.maxAllowedXte ?? scenarioSp.maxAllowedXte ?? 0.5) || 0.5,
    ukcEnabled: Boolean(sc.ukcEnabled ?? scenarioSp.ukcEnabled),
    draft: Number(sc.draft ?? stateObj.vessel?.draft ?? 0) || 0,
    policy: sc.policy || scenarioSp.ukcConfig?.policy || "percent",
    requiredPercent: Number(sc.requiredPercent ?? scenarioSp.ukcConfig?.requiredPercent ?? 15) || 15,
    fixedMarginMeters: Number(sc.fixedMarginMeters ?? scenarioSp.ukcConfig?.fixedMarginMeters ?? 1.5) || 1.5,
    estimatedSquat: Number(sc.estimatedSquat ?? scenarioSp.ukcConfig?.estimatedSquat ?? 0.6) || 0.6,
    catzocCategory: String(sc.catzocCategory ?? scenarioSp.ukcConfig?.catzocCategory ?? "0.50"),
    catzocAllowance: Number(sc.catzocAllowance ?? scenarioSp.ukcConfig?.catzocAllowance ?? 0.5) || 0.5,
    heightOfTide: Number(sc.heightOfTide ?? scenarioSp.ukcConfig?.heightOfTide ?? 0.0) || 0.0,
  };
}

export function applySafetyConfigToState(patch = {}, stateObj = State) {
  const merged = {
    ...getAuthoritativeSafetyConfig(stateObj),
    ...patch,
  };
  stateObj.safetyConfig = merged;
  stateObj.safetyDepth = merged.safetyDepth;
  stateObj.defaultXte = merged.defaultXte;
  if (stateObj.currentScenario?.safetyParameters) {
    stateObj.currentScenario.safetyParameters.safetyDepth = merged.safetyDepth;
    stateObj.currentScenario.safetyParameters.defaultXte = merged.defaultXte;
    stateObj.currentScenario.safetyParameters.maxAllowedXte = merged.maxAllowedXte;
    stateObj.currentScenario.safetyParameters.ukcEnabled = merged.ukcEnabled;
    stateObj.currentScenario.safetyParameters.ukcConfig = {
      policy: merged.policy,
      requiredPercent: merged.requiredPercent,
      fixedMarginMeters: merged.fixedMarginMeters,
      estimatedSquat: merged.estimatedSquat,
      catzocCategory: merged.catzocCategory,
      catzocAllowance: merged.catzocAllowance,
      heightOfTide: merged.heightOfTide,
    };
  }
  return merged;
}

// SHARED MARITIME & COORDINATE FORMATTING UTILITIES
export function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return str
    .toString()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

let toastHandler = null;

export function setToastHandler(fn) {
  toastHandler = typeof fn === "function" ? fn : null;
}

let uniqueIdCounter = 0;

export function createUniqueId(prefix = "id") {
  uniqueIdCounter = (uniqueIdCounter + 1) % 1000000;
  return `${prefix}-${Date.now()}-${uniqueIdCounter}`;
}

export function showToast(message, type = "info", duration = 3000) {
  if (typeof toastHandler === "function") {
    toastHandler(message, type, duration);
  }
}

export function formatMaritimeLat(lat) {
  if (typeof lat !== "number" || isNaN(lat)) return "00° 00.000' N";
  const latHem = lat >= 0 ? "N" : "S";
  const absLat = Math.abs(lat);
  const latDeg = Math.floor(absLat);
  const latMin = ((absLat - latDeg) * 60).toFixed(3);
  return `${latDeg.toString().padStart(2, "0")}° ${latMin}' ${latHem}`;
}

export function formatMaritimeLon(lon) {
  if (typeof lon !== "number" || isNaN(lon)) return "000° 00.000' E";
  const lonHem = lon >= 0 ? "E" : "W";
  const absLon = Math.abs(lon);
  const lonDeg = Math.floor(absLon);
  const lonMin = ((absLon - lonDeg) * 60).toFixed(3);
  return `${lonDeg.toString().padStart(3, "0")}° ${lonMin}' ${lonHem}`;
}

export function formatMaritimeCoord(lat, lon) {
  return `${formatMaritimeLat(lat)}, ${formatMaritimeLon(lon)}`;
}

// Pure spherical fallback if Turf is unavailable in headless/isolated execution
function toRad(deg) {
  return (deg * Math.PI) / 180;
}
function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

export function calculateBearing(p1, p2) {
  const t = getTurf();
  if (t && typeof t.bearing === "function") {
    const bearing = t.bearing(p1, p2);
    return (bearing + 360) % 360;
  }
  const lon1 = toRad(p1[0]);
  const lat1 = toRad(p1[1]);
  const lon2 = toRad(p2[0]);
  const lat2 = toRad(p2[1]);
  const dLon = lon2 - lon1;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return ((toDeg(Math.atan2(y, x)) % 360) + 360) % 360;
}

export function calculateDistanceNM(p1, p2) {
  const t = getTurf();
  if (t && typeof t.distance === "function") {
    return t.distance(p1, p2, { units: "nauticalmiles" });
  }
  const R_NM = 3440.065; // Mean Earth radius in nautical miles (WGS84 ~6371km / 1.852)
  const dLat = toRad(p2[1] - p1[1]);
  const dLon = toRad(p2[0] - p1[0]);
  const lat1 = toRad(p1[1]);
  const lat2 = toRad(p2[1]);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function formatElapsedDuration(totalSecs) {
  const secs = Math.max(0, Math.floor(totalSecs || 0));
  const mins = Math.floor(secs / 60);
  const remSecs = secs % 60;
  return `${mins}m ${remSecs.toString().padStart(2, "0")}s`;
}
