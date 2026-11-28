/**
 * js/storage/persistenceBootstrap.js
 * Runs once at startup, before any session is restored:
 *   1. Opens IndexedDB and loads it into the synchronous cached store.
 *   2. Moves any session data still in localStorage (older MIST versions) into IndexedDB,
 *      then removes it from localStorage (which keeps only small settings).
 *   3. Installs the server SQLite backup bridge.
 *   4. If the browser has no sessions at all (e.g. browser data was cleared), restores the
 *      latest record per scenario from the server backup.
 * Falls back to plain localStorage if IndexedDB cannot be opened.
 */

import { createCachedStorage, openIndexedDbBackend } from "./cachedStorage.js";
import {
  installServerBackupBridge,
  fetchServerBackupList,
  fetchServerBackupRecord,
} from "./serverBackupBridge.js";
import {
  setStorageAdapter,
  isSessionStoreKey,
  hasAnySessionRecord,
  importSessionRecords,
} from "../persistenceManager.js";

let storageInfo = { mode: "localStorage", reason: "not initialised" };
let activeStore = null;

export function getStorageInfo() {
  return { ...storageInfo };
}

/** Resolves when every pending IndexedDB write has been committed. */
export async function flushLocalStore() {
  if (activeStore) await activeStore.flush();
}

function migrateFromLocalStorage(store) {
  let moved = 0;
  let ls;
  try {
    ls = window.localStorage;
  } catch {
    return 0;
  }
  if (!ls) return 0;
  const keys = [];
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i);
    if (k && isSessionStoreKey(k)) keys.push(k);
  }
  for (const k of keys) {
    if (store.getItem(k) === null) {
      store.setItem(k, ls.getItem(k));
      moved += 1;
    }
  }
  return { moved, keys };
}

async function restoreFromServerIfEmpty() {
  if (hasAnySessionRecord()) return 0;
  let items;
  try {
    items = await fetchServerBackupList();
  } catch {
    return 0;
  }
  // newest record per scenario slot
  const latest = new Map();
  for (const it of items) {
    const prev = latest.get(it.scenarioId);
    if (!prev || it.savedAtMs > prev.savedAtMs) latest.set(it.scenarioId, it);
  }
  const records = [];
  for (const it of latest.values()) {
    try {
      records.push(await fetchServerBackupRecord(it.key));
    } catch {
      /* skip */
    }
  }
  return importSessionRecords(records).imported;
}

export async function initPersistence({ onWriteError } = {}) {
  installServerBackupBridge();

  try {
    const backend = await openIndexedDbBackend();
    const store = createCachedStorage(backend, { onError: onWriteError });
    await store.hydrate();

    const migration = migrateFromLocalStorage(store);
    setStorageAdapter(store);
    activeStore = store;

    if (migration && migration.keys.length > 0) {
      const err = await store.flush();
      if (!err) {
        for (const k of migration.keys) {
          try {
            window.localStorage.removeItem(k);
          } catch {
            /* ignore */
          }
        }
      }
    }

    const restored = await restoreFromServerIfEmpty();
    await store.flush();
    storageInfo = {
      mode: "indexedDB",
      migratedFromLocalStorage: migration ? migration.moved : 0,
      restoredFromServer: restored,
    };
  } catch (err) {
    setStorageAdapter(null); // persistenceManager falls back to window.localStorage
    activeStore = null;
    storageInfo = { mode: "localStorage", reason: err?.message || String(err) };
  }
  return getStorageInfo();
}
