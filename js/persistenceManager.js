/**
 * js/persistenceManager.js
 * Offline-first local persistence manager with atomic two-phase staging/backup writes,
 * checksum verification, interrupted-write recovery, finalized submission immutability,
 * and an optional backup bridge (window.mistDesktopBridge → server SQLite backup).
 *
 * Storage backend: whatever setStorageAdapter() installed. In the browser that is the
 * IndexedDB-backed cached store (js/storage/cachedStorage.js, set up by
 * js/storage/persistenceBootstrap.js); localStorage is only the fallback when IndexedDB
 * is unavailable. Small UI settings live separately in js/storage/settingsStore.js.
 */

import {
  createDefaultSafetyConfig,
  getAuthoritativeSafetyConfig,
  isRouteLocked,
  fnv1aHex,
} from "./state.js";
import { getSetting, setSetting } from "./storage/settingsStore.js";

const SCHEMA_VERSION = 2;
const INDEX_KEY = "mist_assessment_index_v2";
const SESSION_PREFIX = "mist_assessment_session_v2::";
const LEGACY_AUTOSAVE_KEY = "mist_student_route_autosave_v1";
const ACTIVE_CHART_KEY = "mist_active_chart_v1";

let customStorageAdapter = null;

/**
 * Allows headless/Node verification suites to plug in an in-memory or fault-injecting storage backend.
 */
export function setStorageAdapter(adapter) {
  customStorageAdapter = adapter || null;
}

function getSyncStorage() {
  if (customStorageAdapter) return customStorageAdapter;
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

function computeChecksum(payloadObj) {
  const clone = { ...payloadObj };
  delete clone.checksum;
  return fnv1aHex(JSON.stringify(clone));
}

function verifyChecksum(record) {
  if (!record || typeof record !== "object") return false;
  if (record.schemaVersion !== SCHEMA_VERSION) return false;
  if (typeof record.scenarioId !== "string") return false;
  if (typeof record.checksum !== "string") return false;
  return computeChecksum(record) === record.checksum;
}

function normalizeScenarioKey(scenarioId) {
  return scenarioId && String(scenarioId).trim()
    ? String(scenarioId).trim()
    : "__FREE_PLOT__";
}

function sessionKey(slot, suffix = "") {
  return `${SESSION_PREFIX}${normalizeScenarioKey(slot)}${suffix}`;
}

/** "name|student id", lower-case; "" when no trainee is set. */
function traineeKeyOf(candidate) {
  const name = String(candidate?.traineeName || "").trim().toLowerCase();
  const id = String(candidate?.studentId || "").trim().toLowerCase();
  return name || id ? `${name}|${id}` : "";
}

/**
 * Storage slot of one attempt: the exercise plus the trainee, so each trainee on a shared
 * computer has their own attempt. Without a trainee the slot is the exercise alone (as before).
 */
export function attemptSlot(scenarioId, candidate) {
  const scen = normalizeScenarioKey(scenarioId);
  const trainee = traineeKeyOf(candidate);
  return trainee ? `${scen}@@${trainee}` : scen;
}

function slotOfRecord(record) {
  return attemptSlot(record?.scenarioId, record?.candidate);
}

function deepClone(val) {
  if (val === undefined) return undefined;
  return JSON.parse(JSON.stringify(val));
}

function serializeNoGoAreas(noGoAreas = []) {
  return (Array.isArray(noGoAreas) ? noGoAreas : []).map((ng) => ({
    id: ng.id,
    name: ng.name,
    desc: ng.desc,
    polygon: ng.polygon || ng.feature || null,
    feature:
      ng.feature ||
      (ng.polygon
        ? {
            type: "Feature",
            properties: { id: ng.id, name: ng.name, desc: ng.desc },
            geometry: ng.polygon.geometry,
          }
        : null),
  }));
}

function serializeStateToRecord(stateObj, overrideStatus = null) {
  const scenarioId = normalizeScenarioKey(stateObj?.currentScenario?.scenarioId);
  const status =
    overrideStatus ||
    stateObj?.session?.status ||
    (stateObj?.isSubmitted ? "submitted" : "in_progress");

  const record = {
    schemaVersion: SCHEMA_VERSION,
    scenarioId,
    sessionId:
      stateObj?.session?.sessionId ||
      `sess-${scenarioId}-${stateObj?.session?.startedAtMs || Date.now()}`,
    savedAtMs: Date.now(),
    status,
    isSubmitted: status === "submitted" || status === "expired_submitted",
    scenario: deepClone(stateObj?.currentScenario || null),
    rubric: deepClone(stateObj?.rubric || null),
    candidate: deepClone(stateObj?.candidate || { traineeName: "", studentId: "" }),
    safetyConfig: deepClone(getAuthoritativeSafetyConfig(stateObj)),
    startedAtMs: stateObj?.session?.startedAtMs ?? null,
    timeLimitSecs: Number(stateObj?.session?.timeLimitSecs || 0),
    deadlineAtMs: stateObj?.session?.deadlineAtMs ?? null,
    submittedAtMs: stateObj?.session?.submittedAtMs ?? null,
    elapsedAtSubmitSecs: Number(stateObj?.session?.elapsedAtSubmitSecs || 0),
    waypoints: deepClone(stateObj?.waypoints || []),
    noGoAreas: serializeNoGoAreas(stateObj?.noGoAreas || []),
    navMarkers: deepClone(stateObj?.navMarkers || []),
    parallelIndexLines: deepClone(stateObj?.parallelIndexLines || []),
    appraisal: deepClone(stateObj?.appraisal || null),
    submittedRouteSnapshot: deepClone(
      stateObj?.session?.submittedRouteSnapshot || null
    ),
    assessmentResult: deepClone(
      stateObj?.assessmentResult || stateObj?.session?.assessmentResult || null
    ),
    debriefAcknowledgment: deepClone(stateObj?.debriefAcknowledgment || null),
  };

  record.checksum = computeChecksum(record);
  return record;
}

function validateSessionRecord(record) {
  if (!verifyChecksum(record)) return false;
  if (!Array.isArray(record.waypoints)) return false;
  if (!Array.isArray(record.noGoAreas)) return false;
  if (!Array.isArray(record.navMarkers)) return false;
  if (!Array.isArray(record.parallelIndexLines)) return false;
  if (
    !["idle", "in_progress", "submitted", "expired_submitted"].includes(
      record.status
    )
  ) {
    return false;
  }
  if (record.isSubmitted) {
    if (!record.submittedAtMs || !record.submittedRouteSnapshot) {
      return false;
    }
  }
  return true;
}

/** Public structural + checksum validation (shared with the server backup store). */
export function isValidSessionRecord(record) {
  return validateSessionRecord(record);
}

function readAndValidateSlot(storage, key) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return validateSessionRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function mirrorToElectronBridge(action, payload) {
  if (
    typeof window !== "undefined" &&
    window.mistDesktopBridge &&
    typeof window.mistDesktopBridge[action] === "function"
  ) {
    try {
      window.mistDesktopBridge[action](payload);
    } catch {
      // Non-fatal fallback to browser offline store
    }
  }
}

function updateIndex(storage, scenarioId) {
  if (!storage) return;
  const key = normalizeScenarioKey(scenarioId);
  let index = { activeScenarioId: key, scenarios: [] };
  try {
    const raw = storage.getItem(INDEX_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        index = {
          activeScenarioId: key,
          scenarios: Array.isArray(parsed.scenarios) ? parsed.scenarios : [],
        };
      }
    }
  } catch {
    index = { activeScenarioId: key, scenarios: [] };
  }
  if (!index.scenarios.includes(key)) {
    index.scenarios.push(key);
  }
  index.activeScenarioId = key;
  index.updatedAtMs = Date.now();
  try {
    storage.setItem(INDEX_KEY, JSON.stringify(index));
  } catch {
    // Ignore quota errors
  }
}

/** Removes the old exercise-only copy of this same attempt once it lives in its trainee slot. */
function retireLegacySlot(storage, record, slot) {
  const legacy = normalizeScenarioKey(record.scenarioId);
  if (slot === legacy) return;
  const old = readAndValidateSlot(storage, sessionKey(legacy));
  if (old && old.sessionId === record.sessionId) {
    storage.removeItem(sessionKey(legacy));
    storage.removeItem(sessionKey(legacy, "::bak"));
    storage.removeItem(sessionKey(legacy, "::staging"));
  }
}

/**
 * Atomic two-phase write:
 * 1. Write & verify in ::staging
 * 2. Preserve previous valid primary in ::bak
 * 3. Commit verified record to primary
 * 4. Remove ::staging
 */
function writeRecordAtomically(record) {
  const storage = getSyncStorage();
  if (!storage) return { ok: false, reason: "NO_STORAGE" };

  if (!validateSessionRecord(record)) {
    return { ok: false, reason: "INVALID_RECORD" };
  }

  const slot = slotOfRecord(record);
  const primaryKey = sessionKey(slot);
  const stagingKey = sessionKey(slot, "::staging");
  const backupKey = sessionKey(slot, "::bak");
  const serialized = JSON.stringify(record);

  try {
    const existingPrimary = readAndValidateSlot(storage, primaryKey);
    storage.setItem(stagingKey, serialized);
    const stagedVerified = readAndValidateSlot(storage, stagingKey);
    if (!stagedVerified) {
      return { ok: false, reason: "STAGING_VERIFICATION_FAILED" };
    }
    if (existingPrimary) {
      storage.setItem(backupKey, JSON.stringify(existingPrimary));
    }
    storage.setItem(primaryKey, serialized);
    storage.removeItem(stagingKey);
    retireLegacySlot(storage, record, slot);
    updateIndex(storage, slot);
    setSetting("lastScenarioId", slot);
    mirrorToElectronBridge("saveSession", record);
    return { ok: true, record };
  } catch (err) {
    return { ok: false, reason: "STORAGE_WRITE_ERROR", error: err?.message };
  }
}

/**
 * Loads an attempt. With a `candidate` it is that trainee's attempt on the exercise `scenarioId`;
 * without one, `scenarioId` is read as a storage slot (exercise only, or exercise@@trainee).
 */
export function loadSessionRecord(scenarioId = "__FREE_PLOT__", candidate = undefined) {
  if (candidate !== undefined) {
    const slot = attemptSlot(scenarioId, candidate);
    const own = loadSlotRecord(slot);
    if (own || slot === normalizeScenarioKey(scenarioId)) return own;
    // An attempt saved before per-trainee slots existed belongs to the trainee named in it
    const legacy = loadSlotRecord(normalizeScenarioKey(scenarioId));
    return legacy && traineeKeyOf(legacy.candidate) === traineeKeyOf(candidate) ? legacy : null;
  }
  return loadSlotRecord(scenarioId);
}

function loadSlotRecord(scenarioId = "__FREE_PLOT__") {
  const storage = getSyncStorage();
  const key = normalizeScenarioKey(scenarioId);
  if (!storage) return null;

  const primaryKey = sessionKey(key);
  const stagingKey = sessionKey(key, "::staging");
  const backupKey = sessionKey(key, "::bak");

  // 1. Try primary committed record
  const primary = readAndValidateSlot(storage, primaryKey);
  if (primary) {
    return primary;
  }

  // 2. Recover from interrupted staging or backup slot
  const staged = readAndValidateSlot(storage, stagingKey);
  const backup = readAndValidateSlot(storage, backupKey);
  const recovered =
    staged && backup
      ? staged.savedAtMs >= backup.savedAtMs
        ? staged
        : backup
      : staged || backup;

  if (recovered) {
    try {
      storage.setItem(primaryKey, JSON.stringify(recovered));
      storage.removeItem(stagingKey);
    } catch {
      // Ignore self-heal write failure
    }
    return recovered;
  }

  // 3. Migrate legacy v1 autosave if present for matching scenarioId
  try {
    const legacyRaw = storage.getItem(LEGACY_AUTOSAVE_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw);
      const legacyScen = normalizeScenarioKey(parsed?.scenarioId);
      if (parsed && legacyScen === key) {
        const migrated = {
          schemaVersion: SCHEMA_VERSION,
          scenarioId: key,
          sessionId: `migrated-${key}-${parsed.savedAt || Date.now()}`,
          savedAtMs: parsed.savedAt || Date.now(),
          status: parsed.isSubmitted ? "submitted" : "in_progress",
          isSubmitted: Boolean(parsed.isSubmitted),
          scenario: null,
          rubric: null,
          candidate: parsed.candidate || { traineeName: "", studentId: "" },
          safetyConfig: {
            ...createDefaultSafetyConfig(),
            safetyDepth: Number(parsed.safetyDepth ?? 10.0) || 10.0,
            defaultXte: Number(parsed.defaultXte ?? 0.25) || 0.25,
          },
          startedAtMs: null,
          timeLimitSecs: 0,
          deadlineAtMs: null,
          submittedAtMs: parsed.isSubmitted ? parsed.savedAt || Date.now() : null,
          elapsedAtSubmitSecs: 0,
          waypoints: Array.isArray(parsed.waypoints) ? parsed.waypoints : [],
          noGoAreas: serializeNoGoAreas(parsed.noGoAreas),
          navMarkers: Array.isArray(parsed.navMarkers) ? parsed.navMarkers : [],
          parallelIndexLines: Array.isArray(parsed.parallelIndexLines)
            ? parsed.parallelIndexLines
            : [],
          submittedRouteSnapshot: parsed.isSubmitted
            ? {
                waypoints: Array.isArray(parsed.waypoints)
                  ? parsed.waypoints
                  : [],
                noGoAreas: serializeNoGoAreas(parsed.noGoAreas),
                navMarkers: Array.isArray(parsed.navMarkers)
                  ? parsed.navMarkers
                  : [],
                parallelIndexLines: Array.isArray(parsed.parallelIndexLines)
                  ? parsed.parallelIndexLines
                  : [],
              }
            : null,
          assessmentResult: null,
          debriefAcknowledgment: null,
        };
        migrated.checksum = computeChecksum(migrated);
        return migrated;
      }
    }
  } catch {
    // Ignore malformed legacy entry
  }

  return null;
}

export function loadLatestRecoverableSession() {
  const storage = getSyncStorage();
  if (!storage) return null;

  try {
    const rawIdx = storage.getItem(INDEX_KEY);
    if (rawIdx) {
      const idx = JSON.parse(rawIdx);
      if (idx?.activeScenarioId) {
        const active = loadSessionRecord(idx.activeScenarioId);
        if (active) return active;
      }
      if (Array.isArray(idx?.scenarios)) {
        for (let i = idx.scenarios.length - 1; i >= 0; i--) {
          const rec = loadSessionRecord(idx.scenarios[i]);
          if (rec) return rec;
        }
      }
    }
  } catch {
    // Fallback to settings pointer / legacy free-plot check below
  }

  const pointer = getSetting("lastScenarioId");
  if (pointer) {
    const rec = loadSessionRecord(pointer);
    if (rec) return rec;
  }

  return loadSessionRecord("__FREE_PLOT__");
}

/**
 * Persists an active in-progress session.
 * Refuses to overwrite an already finalized submission on disk.
 */
export function saveActiveSession(stateObj) {
  const scenarioId = normalizeScenarioKey(stateObj?.currentScenario?.scenarioId);
  const existing = loadSessionRecord(scenarioId, stateObj?.candidate || null);

  if (existing && existing.isSubmitted) {
    return {
      ok: false,
      reason: "FINALIZED_SESSION_LOCKED",
      record: existing,
    };
  }
  if (isRouteLocked(stateObj)) {
    return {
      ok: false,
      reason: "IN_MEMORY_SESSION_LOCKED",
      record: existing,
    };
  }

  const record = serializeStateToRecord(stateObj, stateObj?.session?.status || "in_progress");
  return writeRecordAtomically(record);
}

/**
 * Atomically records a finalized submission. Rejects duplicate submissions for an already
 * finalized session unless explicitly starting a fresh reset session.
 */
export function recordFinalizedSubmission(stateObj, status = "submitted") {
  const scenarioId = normalizeScenarioKey(stateObj?.currentScenario?.scenarioId);
  const existing = loadSessionRecord(scenarioId, stateObj?.candidate || null);

  if (
    existing &&
    existing.isSubmitted &&
    existing.sessionId === stateObj?.session?.sessionId
  ) {
    return {
      ok: false,
      reason: "DUPLICATE_SUBMISSION_BLOCKED",
      record: existing,
    };
  }

  const finalStatus =
    status === "expired_submitted" ? "expired_submitted" : "submitted";
  const record = serializeStateToRecord(stateObj, finalStatus);
  return writeRecordAtomically(record);
}

/**
 * Allows updating ONLY instructor debriefing acknowledgment (or raw->rubric assessor grade)
 * on an already finalized record without ever altering submitted route, waypoints, or timestamps.
 */
export function updateFinalizedMetadata(
  scenarioId,
  { debriefAcknowledgment, assessmentResult, rubric } = {},
  candidate = undefined
) {
  const existing = loadSessionRecord(scenarioId, candidate);
  if (!existing || !existing.isSubmitted) {
    return { ok: false, reason: "NO_FINALIZED_RECORD" };
  }

  const updated = deepClone(existing);
  updated.savedAtMs = Date.now();
  if (debriefAcknowledgment !== undefined) {
    updated.debriefAcknowledgment = deepClone(debriefAcknowledgment);
  }
  if (assessmentResult !== undefined) {
    updated.assessmentResult = deepClone(assessmentResult);
  }
  if (rubric !== undefined) {
    updated.rubric = deepClone(rubric);
  }
  updated.checksum = computeChecksum(updated);
  return writeRecordAtomically(updated);
}

export function clearSessionStorage(scenarioId = null, candidate = undefined) {
  const storage = getSyncStorage();
  if (!storage) return;
  if (scenarioId !== null && candidate !== undefined) {
    // Only this trainee's attempt; other trainees' attempts on the same exercise are kept
    scenarioId = attemptSlot(scenarioId, candidate);
  }
  try {
    if (scenarioId === null) {
      const rawIdx = storage.getItem(INDEX_KEY);
      if (rawIdx) {
        const idx = JSON.parse(rawIdx);
        (idx?.scenarios || []).forEach((sId) => {
          storage.removeItem(sessionKey(sId));
          storage.removeItem(sessionKey(sId, "::bak"));
          storage.removeItem(sessionKey(sId, "::staging"));
        });
      }
      storage.removeItem(INDEX_KEY);
      storage.removeItem(LEGACY_AUTOSAVE_KEY);
    } else {
      const key = normalizeScenarioKey(scenarioId);
      storage.removeItem(sessionKey(key));
      storage.removeItem(sessionKey(key, "::bak"));
      storage.removeItem(sessionKey(key, "::staging"));
    }
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Instructor "Let them retry": removes this trainee's attempt on this exercise from this computer
 * (including an older save under the exercise-only key, if it is theirs), so their next attempt
 * starts fresh. The server backup keeps every attempt by session ID, so the old one stays in Backups.
 * Returns true when an attempt was removed.
 */
export function clearTraineeAttempt(scenarioId, candidate) {
  const own = loadSessionRecord(scenarioId, candidate);
  if (!own) return false;
  clearSessionStorage(scenarioId, candidate);
  const legacy = loadSlotRecord(normalizeScenarioKey(scenarioId));
  if (legacy && traineeKeyOf(legacy.candidate) === traineeKeyOf(candidate)) {
    clearSessionStorage(normalizeScenarioKey(scenarioId));
  }
  return true;
}

// ---------------------------------------------------------------------------
// Active chart (uploaded / embedded GeoJSON) — survives reloads in the session store
// ---------------------------------------------------------------------------

export function saveActiveChart({ name, chartData, source = "upload", scenarioId = null }) {
  const storage = getSyncStorage();
  if (!storage || !chartData || !Array.isArray(chartData.features)) return false;
  try {
    storage.setItem(
      ACTIVE_CHART_KEY,
      JSON.stringify({ name: String(name || "Custom chart"), source, scenarioId, savedAtMs: Date.now(), chartData })
    );
    return true;
  } catch {
    return false; // quota (localStorage fallback mode) — chart simply won't survive reload
  }
}

export function loadActiveChart() {
  const storage = getSyncStorage();
  if (!storage) return null;
  try {
    const parsed = JSON.parse(storage.getItem(ACTIVE_CHART_KEY) || "null");
    return parsed && parsed.chartData && Array.isArray(parsed.chartData.features) ? parsed : null;
  } catch {
    return null;
  }
}

export function clearActiveChart() {
  const storage = getSyncStorage();
  if (!storage) return;
  try {
    storage.removeItem(ACTIVE_CHART_KEY);
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------------------
// Inventory, JSON export/import and migration
// ---------------------------------------------------------------------------

function readIndex(storage) {
  try {
    const parsed = JSON.parse(storage.getItem(INDEX_KEY) || "null");
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** Every valid saved session record (one per scenario slot), newest first. */
export function listSessionRecords() {
  const storage = getSyncStorage();
  if (!storage) return [];
  const ids = new Set(readIndex(storage)?.scenarios || []);
  if (typeof storage.keys === "function") {
    for (const k of storage.keys()) {
      if (k.startsWith(SESSION_PREFIX)) {
        ids.add(k.slice(SESSION_PREFIX.length).replace(/::(staging|bak)$/, ""));
      }
    }
  }
  return [...ids]
    .map((id) => loadSessionRecord(id))
    .filter((r) => r && r.schemaVersion === SCHEMA_VERSION)
    .sort((a, b) => (b.savedAtMs || 0) - (a.savedAtMs || 0));
}

export function hasAnySessionRecord() {
  return listSessionRecords().length > 0;
}

/** Builds a portable JSON backup document of all local session records. */
export function buildSessionBackupDocument() {
  return {
    format: "mist-session-backup",
    formatVersion: 1,
    schemaVersion: SCHEMA_VERSION,
    exportedAtMs: Date.now(),
    records: listSessionRecords(),
  };
}

/**
 * Imports session records (from a JSON backup file or the server backup).
 * Never alters a finalized submission's route; never replaces a different local attempt
 * unless `overwriteInProgress` is set and the local attempt is not submitted.
 * Keeps the currently active scenario pointer unchanged.
 * Returns { imported, skipped: [{ scenarioId, reason }] }.
 */
export function importSessionRecords(records, { overwriteInProgress = false } = {}) {
  const storage = getSyncStorage();
  const result = { imported: 0, skipped: [] };
  if (!storage || !Array.isArray(records)) return result;
  const prevActive = readIndex(storage)?.activeScenarioId || null;

  for (const rec of records) {
    const scenarioId = normalizeScenarioKey(rec?.scenarioId);
    if (!validateSessionRecord(rec)) {
      result.skipped.push({ scenarioId, reason: "INVALID_OR_TAMPERED" });
      continue;
    }
    const local = loadSessionRecord(rec.scenarioId, rec.candidate || null);
    if (local) {
      if (local.sessionId === rec.sessionId) {
        if ((rec.savedAtMs || 0) <= (local.savedAtMs || 0)) {
          result.skipped.push({ scenarioId, reason: "LOCAL_IS_NEWER_OR_SAME" });
          continue;
        }
        if (
          local.isSubmitted &&
          (!rec.isSubmitted ||
            rec.submittedAtMs !== local.submittedAtMs ||
            JSON.stringify(rec.submittedRouteSnapshot) !== JSON.stringify(local.submittedRouteSnapshot))
        ) {
          result.skipped.push({ scenarioId, reason: "FINALIZED_RECORD_IMMUTABLE" });
          continue;
        }
      } else if (local.isSubmitted || !overwriteInProgress) {
        result.skipped.push({
          scenarioId,
          reason: local.isSubmitted ? "LOCAL_SUBMISSION_KEPT" : "DIFFERENT_LOCAL_ATTEMPT_KEPT",
        });
        continue;
      }
    }
    const res = writeRecordAtomically(deepClone(rec));
    if (res.ok) result.imported += 1;
    else result.skipped.push({ scenarioId, reason: res.reason });
  }

  if (prevActive) {
    const idx = readIndex(storage);
    if (idx) {
      idx.activeScenarioId = prevActive;
      try {
        storage.setItem(INDEX_KEY, JSON.stringify(idx));
      } catch {
        // ignore
      }
    }
  }
  return result;
}

/** Keys that belong to the session store (used to migrate them out of localStorage). */
export function isSessionStoreKey(key) {
  return (
    key === INDEX_KEY ||
    key === LEGACY_AUTOSAVE_KEY ||
    key === ACTIVE_CHART_KEY ||
    String(key).startsWith(SESSION_PREFIX)
  );
}

export const PersistenceConstants = {
  SCHEMA_VERSION,
  INDEX_KEY,
  SESSION_PREFIX,
  LEGACY_AUTOSAVE_KEY,
  ACTIVE_CHART_KEY,
};
