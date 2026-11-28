/**
 * js/storage/serverBackupBridge.js
 * Implements window.mistDesktopBridge (the hook js/persistenceManager.js already calls on
 * every committed write) by sending session records to the MIST server's SQLite backup
 * (POST /api/backup/sessions). Works the same in the browser and in the Electron app.
 *
 * - In-progress autosaves are debounced per session; submissions are sent immediately.
 * - Failed sends stay queued and are retried with backoff; pending sends are attempted
 *   again when the page is hidden/closed.
 */

const API = "/api/backup";
const DEBOUNCE_MS = 1500;
const RETRY_MS = [5000, 15000, 60000];

const pending = new Map(); // key -> record
let timer = null;
let retryIndex = 0;
let inFlight = false;
const status = {
  available: null, // null = unknown, true/false after first contact
  lastSavedAtMs: null,
  lastError: null,
  pendingCount: 0,
};
const listeners = new Set();

function keyOf(record) {
  return `${record.scenarioId}::${record.sessionId}`;
}

function notify() {
  status.pendingCount = pending.size;
  for (const fn of listeners) {
    try {
      fn({ ...status });
    } catch {
      /* ignore */
    }
  }
}

function schedule(delay) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(flush, delay);
}

async function postRecord(record, { keepalive = false } = {}) {
  const body = JSON.stringify({ record });
  const res = await fetch(`${API}/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    // keepalive bodies are capped at 64 KB by browsers
    keepalive: keepalive && body.length < 60000,
  });
  let json = {};
  try {
    json = await res.json();
  } catch {
    /* ignore */
  }
  return { status: res.status, json };
}

export async function flush({ keepalive = false } = {}) {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (inFlight || pending.size === 0) return;
  inFlight = true;
  try {
    for (const [key, record] of [...pending.entries()]) {
      try {
        const { status: code, json } = await postRecord(record, { keepalive });
        status.available = code !== 503;
        if (code >= 200 && code < 300) {
          if (pending.get(key) === record) pending.delete(key);
          status.lastSavedAtMs = Date.now();
          status.lastError = null;
          retryIndex = 0;
        } else if (code === 409 || code === 422 || code === 503) {
          // Rejected for integrity/validation reasons, or backup disabled: retrying won't help.
          if (pending.get(key) === record) pending.delete(key);
          status.lastError = json.reason || json.error || `HTTP ${code}`;
        } else {
          throw new Error(json.error || `HTTP ${code}`);
        }
      } catch (err) {
        status.available = false;
        status.lastError = err.message || "Server unreachable";
        schedule(RETRY_MS[Math.min(retryIndex++, RETRY_MS.length - 1)]);
        break;
      }
    }
  } finally {
    inFlight = false;
    notify();
  }
}

export function getBackupStatus() {
  return { ...status, pendingCount: pending.size };
}

export function onBackupStatusChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function fetchServerBackupList() {
  const res = await fetch(`${API}/sessions`, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Backup list failed (HTTP ${res.status})`);
  return (await res.json()).items || [];
}

export async function fetchServerBackupRecord(key) {
  const res = await fetch(`${API}/sessions/${encodeURIComponent(key)}`);
  if (!res.ok) throw new Error(`Backup fetch failed (HTTP ${res.status})`);
  return (await res.json()).record;
}

export async function fetchServerBackupStatus() {
  const res = await fetch(`${API}/status`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Installs window.mistDesktopBridge unless something else (e.g. a future native bridge) did. */
export function installServerBackupBridge() {
  if (typeof window === "undefined" || typeof fetch !== "function") return false;
  if (!/^https?:$/.test(window.location?.protocol || "")) return false;
  if (window.mistDesktopBridge) return false;

  window.mistDesktopBridge = Object.freeze({
    kind: "server-sqlite",
    saveSession(record) {
      if (!record || !record.scenarioId || !record.sessionId) return;
      pending.set(keyOf(record), record);
      notify();
      schedule(record.isSubmitted ? 0 : DEBOUNCE_MS);
    },
    flush,
    getStatus: getBackupStatus,
  });

  const flushOnHide = () => {
    if (pending.size > 0) flush({ keepalive: true });
  };
  window.addEventListener("pagehide", flushOnHide);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushOnHide();
  });
  window.addEventListener("online", () => flush());
  return true;
}
