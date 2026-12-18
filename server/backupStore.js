/**
 * server/backupStore.js
 * On-disk SQLite backup of every MIST session record (<dataDir>/mist.db), using Node's
 * built-in node:sqlite (no native dependency). Survives clearing browser data.
 *
 * Tables
 *   sessions         latest accepted record per (scenarioId, sessionId)
 *   session_history  append-only log of every write attempt, accepted or rejected
 *
 * Integrity rules (mirroring js/persistenceManager.js):
 *   - records must pass the same structural + checksum validation as the client store;
 *   - once a session is submitted, its submitted route snapshot, submission time and
 *     waypoints can never change; only metadata (rubric, assessmentResult, debrief) may;
 *   - an older record never replaces a newer one.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isValidSessionRecord } from "../js/persistenceManager.js";

let sqliteModule = null;
let sqliteLoadError = null;
try {
  sqliteModule = await import("node:sqlite");
} catch (err) {
  sqliteLoadError = err;
}

export function isSqliteAvailable() {
  return Boolean(sqliteModule?.DatabaseSync);
}

function recordKey(record) {
  return `${record.scenarioId}::${record.sessionId}`;
}

function sameJson(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export function createBackupStore(dataDir, { logger = console } = {}) {
  if (!isSqliteAvailable()) {
    logger.warn?.(
      `MIST: SQLite backup disabled (node:sqlite unavailable: ${sqliteLoadError?.message || "unknown"}).`
    );
    return createDisabledStore(sqliteLoadError?.message || "node:sqlite unavailable");
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "mist.db");
  const db = new sqliteModule.DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS sessions (
      record_key    TEXT PRIMARY KEY,
      scenario_id   TEXT NOT NULL,
      session_id    TEXT NOT NULL,
      status        TEXT NOT NULL,
      is_submitted  INTEGER NOT NULL,
      trainee_name  TEXT,
      student_id    TEXT,
      saved_at_ms   INTEGER NOT NULL,
      checksum      TEXT NOT NULL,
      record_json   TEXT NOT NULL,
      received_at_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS session_history (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      record_key    TEXT NOT NULL,
      saved_at_ms   INTEGER,
      status        TEXT,
      checksum      TEXT,
      accepted      INTEGER NOT NULL,
      reason        TEXT,
      record_json   TEXT,
      received_at_ms INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_history_key ON session_history(record_key, id);
  `);

  const stmt = {
    get: db.prepare("SELECT * FROM sessions WHERE record_key = ?"),
    upsert: db.prepare(`
      INSERT INTO sessions (record_key, scenario_id, session_id, status, is_submitted, trainee_name,
        student_id, saved_at_ms, checksum, record_json, received_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(record_key) DO UPDATE SET
        status = excluded.status, is_submitted = excluded.is_submitted,
        trainee_name = excluded.trainee_name, student_id = excluded.student_id,
        saved_at_ms = excluded.saved_at_ms, checksum = excluded.checksum,
        record_json = excluded.record_json, received_at_ms = excluded.received_at_ms
    `),
    history: db.prepare(`
      INSERT INTO session_history (record_key, saved_at_ms, status, checksum, accepted, reason,
        record_json, received_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `),
    list: db.prepare(`
      SELECT record_key, scenario_id, session_id, status, is_submitted, trainee_name, student_id,
        saved_at_ms, received_at_ms, length(record_json) AS size_bytes
      FROM sessions ORDER BY saved_at_ms DESC
    `),
    count: db.prepare("SELECT count(*) AS n FROM sessions"),
    historyCount: db.prepare("SELECT count(*) AS n FROM session_history"),
  };

  function logHistory(key, record, accepted, reason) {
    stmt.history.run(
      key,
      Number(record?.savedAtMs) || null,
      record?.status ?? null,
      record?.checksum ?? null,
      accepted ? 1 : 0,
      reason || null,
      record ? JSON.stringify(record) : null,
      Date.now()
    );
  }

  return {
    enabled: true,
    dbPath,

    /** Saves (or ignores/rejects) one session record. Returns { ok, status, reason?, stale? }. */
    save(record) {
      if (!isValidSessionRecord(record)) {
        const key =
          record && typeof record === "object" && record.scenarioId && record.sessionId
            ? recordKey(record)
            : "(invalid)";
        logHistory(key, null, false, "INVALID_RECORD");
        return { ok: false, status: 422, reason: "INVALID_RECORD" };
      }
      const key = recordKey(record);
      const row = stmt.get.get(key);
      if (row) {
        const existing = JSON.parse(row.record_json);
        if (row.is_submitted) {
          const tampered =
            !record.isSubmitted ||
            record.submittedAtMs !== existing.submittedAtMs ||
            !sameJson(record.submittedRouteSnapshot, existing.submittedRouteSnapshot) ||
            !sameJson(record.waypoints, existing.waypoints);
          if (tampered) {
            logHistory(key, record, false, "FINALIZED_RECORD_IMMUTABLE");
            return { ok: false, status: 409, reason: "FINALIZED_RECORD_IMMUTABLE" };
          }
        }
        if (Number(record.savedAtMs) < Number(row.saved_at_ms)) {
          return { ok: true, status: 200, stale: true, key };
        }
        if (row.checksum === record.checksum) {
          return { ok: true, status: 200, unchanged: true, key };
        }
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        stmt.upsert.run(
          key,
          record.scenarioId,
          record.sessionId,
          record.status,
          record.isSubmitted ? 1 : 0,
          record.candidate?.traineeName || null,
          record.candidate?.studentId || null,
          Number(record.savedAtMs) || Date.now(),
          record.checksum,
          JSON.stringify(record),
          Date.now()
        );
        logHistory(key, record, true, null);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return { ok: true, status: 200, key };
    },

    list() {
      return stmt.list.all().map((r) => ({
        key: r.record_key,
        scenarioId: r.scenario_id,
        sessionId: r.session_id,
        status: r.status,
        isSubmitted: Boolean(r.is_submitted),
        traineeName: r.trainee_name || "",
        studentId: r.student_id || "",
        savedAtMs: r.saved_at_ms,
        receivedAtMs: r.received_at_ms,
        sizeBytes: r.size_bytes,
      }));
    },

    get(key) {
      const row = stmt.get.get(String(key));
      return row ? JSON.parse(row.record_json) : null;
    },

    status() {
      return {
        enabled: true,
        dbFile: path.basename(dbPath),
        sessions: stmt.count.get().n,
        historyEntries: stmt.historyCount.get().n,
      };
    },

    close() {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    },
  };
}

const SQLITE_HEADER = "SQLite format 3\u0000";

/**
 * Reads the session records out of ANOTHER MIST's backup database (a mist.db copied from another
 * PC), read-only, so an instructor can gather every PC's results in one place. Only records that
 * pass the same checksum validation as the app are returned.
 * @param {Buffer} bytes  the file's contents
 * @returns {{ records: object[], found: number, invalid: number }}
 * @throws {Error & { code: string }} NOT_SQLITE | NOT_MIST_DB | BACKUP_DISABLED
 */
export function readSessionsFromDbBytes(bytes) {
  const fail = (code, message) => Object.assign(new Error(message), { code });
  if (!isSqliteAvailable()) throw fail("BACKUP_DISABLED", "SQLite is not available in this MIST.");
  if (!Buffer.isBuffer(bytes) || bytes.length < 100 || bytes.subarray(0, 16).toString("latin1") !== SQLITE_HEADER) {
    throw fail("NOT_SQLITE", "That file is not a MIST database (mist.db).");
  }
  // node:sqlite opens files, not buffers: a private temporary copy, removed afterwards
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mist-import-"));
  const file = path.join(dir, "import.db");
  let db = null;
  try {
    fs.writeFileSync(file, bytes);
    db = new sqliteModule.DatabaseSync(file, { readOnly: true });
    const hasTable = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get();
    if (!hasTable) throw fail("NOT_MIST_DB", "That database has no MIST results in it.");
    const rows = db.prepare("SELECT record_json FROM sessions").all();
    const records = [];
    let invalid = 0;
    for (const row of rows) {
      let rec = null;
      try {
        rec = JSON.parse(row.record_json);
      } catch {
        /* counted below */
      }
      if (rec && isValidSessionRecord(rec)) records.push(rec);
      else invalid += 1;
    }
    return { records, found: rows.length, invalid };
  } catch (err) {
    if (err?.code === "NOT_MIST_DB" || err?.code === "NOT_SQLITE") throw err;
    throw fail("NOT_MIST_DB", "That file could not be read as a MIST database.");
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function createDisabledStore(reason) {
  const fail = () => ({ ok: false, status: 503, reason: "BACKUP_DISABLED" });
  return {
    enabled: false,
    dbPath: null,
    save: fail,
    list: () => [],
    get: () => null,
    status: () => ({ enabled: false, reason }),
    close: () => {},
  };
}
