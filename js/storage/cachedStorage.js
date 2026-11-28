/**
 * js/storage/cachedStorage.js
 * Synchronous Storage-like adapter (getItem/setItem/removeItem) backed by an async
 * key/value backend (IndexedDB in the browser, in-memory in tests).
 *
 * - Reads come from an in-memory cache filled once by hydrate().
 * - All writes made in the same synchronous turn are committed to the backend in ONE
 *   transaction, so persistenceManager's staging → backup → primary sequence lands
 *   atomically in IndexedDB.
 * - Commits run strictly in order; flush() resolves when everything queued so far is stored.
 */

export function createCachedStorage(backend, { onError } = {}) {
  const cache = new Map();
  let pendingOps = null; // Map<key, string|null> (null = delete)
  let chain = Promise.resolve();
  let lastError = null;

  function scheduleCommit() {
    if (pendingOps) return;
    pendingOps = new Map();
    queueMicrotask(() => {
      const ops = pendingOps;
      pendingOps = null;
      chain = chain
        .then(() => backend.commit(ops))
        .catch((err) => {
          lastError = err;
          if (typeof onError === "function") onError(err);
        });
    });
  }

  return {
    async hydrate() {
      const entries = await backend.getAll();
      for (const [k, v] of entries) cache.set(k, v);
      return cache.size;
    },
    getItem(key) {
      return cache.has(key) ? cache.get(key) : null;
    },
    setItem(key, value) {
      const v = String(value);
      cache.set(key, v);
      scheduleCommit();
      pendingOps.set(key, v);
    },
    removeItem(key) {
      cache.delete(key);
      scheduleCommit();
      pendingOps.set(key, null);
    },
    keys() {
      return [...cache.keys()];
    },
    /** Resolves once every write queued so far has been committed (or failed). */
    async flush() {
      await Promise.resolve(); // let a just-scheduled microtask enqueue its commit
      await chain;
      return lastError;
    },
    get lastError() {
      return lastError;
    },
    get isCachedStorage() {
      return true;
    },
  };
}

/** In-memory backend (tests / fallback). */
export function createMemoryBackend(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    async getAll() {
      return [...data.entries()];
    },
    async commit(ops) {
      for (const [k, v] of ops) {
        if (v === null) data.delete(k);
        else data.set(k, v);
      }
    },
  };
}

/** IndexedDB backend: database "mist_store_v3", object store "kv" (string keys/values). */
export function openIndexedDbBackend({ dbName = "mist_store_v3", storeName = "kv" } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available."));
      return;
    }
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
    };
    req.onerror = () => reject(req.error || new Error("Could not open IndexedDB."));
    req.onblocked = () => reject(new Error("IndexedDB open was blocked by another tab."));
    req.onsuccess = () => {
      const db = req.result;
      resolve({
        db,
        getAll() {
          return new Promise((res, rej) => {
            const out = [];
            const tx = db.transaction(storeName, "readonly");
            const cursorReq = tx.objectStore(storeName).openCursor();
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (cursor) {
                out.push([String(cursor.key), String(cursor.value)]);
                cursor.continue();
              }
            };
            tx.oncomplete = () => res(out);
            tx.onerror = () => rej(tx.error);
          });
        },
        commit(ops) {
          return new Promise((res, rej) => {
            const tx = db.transaction(storeName, "readwrite", { durability: "strict" });
            const store = tx.objectStore(storeName);
            for (const [k, v] of ops) {
              if (v === null) store.delete(k);
              else store.put(v, k);
            }
            tx.oncomplete = () => res();
            tx.onerror = () => rej(tx.error || new Error("IndexedDB write failed."));
            tx.onabort = () => rej(tx.error || new Error("IndexedDB write aborted (storage full?)."));
          });
        },
      });
    };
  });
}
