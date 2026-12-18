/**
 * js/storage/settingsStore.js
 * Small UI preferences only, kept in localStorage (fast, synchronous, survives reloads):
 *   palette          'day' | 'dusk' | 'night'
 *   displayCategory  'base' | 'standard' | 'all'
 *   lastScenarioId   pointer to the most recently saved session (recovery fallback
 *                    if the IndexedDB session index is ever missing)
 * Session records, submissions and charts live in IndexedDB (see storage/cachedStorage.js).
 */

const SETTINGS_KEY = "mist_settings_v1";

const ALLOWED = {
  palette: (v) => ["day", "dusk", "night"].includes(v),
  displayCategory: (v) => ["base", "standard", "all"].includes(v),
  lastScenarioId: (v) => typeof v === "string" && v.length > 0 && v.length <= 200,
  toolSet: (v) => ["route", "measure"].includes(v),
  // Lat/long grid on the chart (View menu)
  showGrid: (v) => typeof v === "boolean",
  // Trainees removed from the welcome list ("name|id", lower case); their saved attempts are kept
  hiddenTrainees: (v) => Array.isArray(v) && v.length <= 1000 && v.every((k) => typeof k === "string" && k.length <= 300),
  // Instructor PIN for Manage: a random salt and the SHA-256 of salt + PIN (the PIN itself is never stored),
  // plus the same for the one-time recovery code (see js/instructorPin.js; older PINs have none)
  instructorPin: (v) =>
    v !== null && typeof v === "object" &&
    typeof v.salt === "string" && /^[0-9a-f]{16,64}$/.test(v.salt) &&
    typeof v.hash === "string" && /^[0-9a-f]{64}$/.test(v.hash) &&
    (v.recoveryHash === undefined ||
      (typeof v.recoverySalt === "string" && /^[0-9a-f]{16,64}$/.test(v.recoverySalt) &&
        typeof v.recoveryHash === "string" && /^[0-9a-f]{64}$/.test(v.recoveryHash))),
  // Floating workspace panel position/size in px ({ left, top, width, height }; any may be null)
  panelRect: (v) =>
    v !== null &&
    typeof v === "object" &&
    ["left", "top", "width", "height"].every((k) => v[k] === null || v[k] === undefined || Number.isFinite(v[k])),
};

let memoryFallback = {};

function getLocalStorage() {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadSettings() {
  const ls = getLocalStorage();
  if (!ls) return { ...memoryFallback };
  try {
    const parsed = JSON.parse(ls.getItem(SETTINGS_KEY) || "{}");
    const clean = {};
    for (const [k, ok] of Object.entries(ALLOWED)) {
      if (parsed && ok(parsed[k])) clean[k] = parsed[k];
    }
    return clean;
  } catch {
    return {};
  }
}

export function getSetting(key) {
  return loadSettings()[key];
}

export function setSetting(key, value) {
  if (!ALLOWED[key] || !ALLOWED[key](value)) return false;
  const next = { ...loadSettings(), [key]: value };
  const ls = getLocalStorage();
  if (!ls) {
    memoryFallback = next;
    return true;
  }
  try {
    ls.setItem(SETTINGS_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export const SETTINGS_STORAGE_KEY = SETTINGS_KEY;
