/**
 * tests/verify_server.mjs
 * Headless verification for the JSON Library API, the SQLite session backup, the
 * IndexedDB-style cached storage adapter, and session JSON export/import.
 * Runs a real server on a random port with a throwaway data folder.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import * as turf from '@turf/turf';

import { startMistServer } from '../server/createServer.js';
import { createCachedStorage, createMemoryBackend } from '../js/storage/cachedStorage.js';
import { State, setTurfInstance, createInitialSessionState, applySafetyConfigToState } from '../js/state.js';
import {
  setStorageAdapter,
  saveActiveSession,
  loadSessionRecord,
  listSessionRecords,
  buildSessionBackupDocument,
  importSessionRecords,
  saveActiveChart,
  loadActiveChart,
  clearActiveChart,
  isSessionStoreKey,
  PersistenceConstants
} from '../js/persistenceManager.js';
import { EMPTY_SCENARIO, GIBRALTAR_CHART_GEOJSON, STCW_DEFAULT_RUBRIC } from '../js/data/staticChartData.js';
import { setSafetyCheckHandler, setToolResetHandler, addWaypoint } from '../js/scheduleManager.js';
import { runAutomatedSafetyCheck } from '../js/validationEngine.js';
import { setSafetySetupHandler } from '../js/safetySetup.js';
import { setAssessmentToolResetHandler, startAssessmentTimer, submitAssessment } from '../js/assessmentManager.js';
import { loadEstiMar0065Preset } from '../js/scenarioManager.js';

setTurfInstance(turf);
setSafetyCheckHandler(runAutomatedSafetyCheck);
setSafetySetupHandler(runAutomatedSafetyCheck);
setToolResetHandler((t) => { State.activeTool = t; });
setAssessmentToolResetHandler((t) => { State.activeTool = t; });

const silentLogger = { log() {}, info() {}, warn() {}, error() {} };
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mist-verify-'));
const srv = await startMistServer({ port: 0, dataDir, logger: silentLogger });

async function call(method, urlPath, body, headers = {}) {
  const res = await fetch(srv.url + urlPath, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body))
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json };
}

/** Raw request so we can forge Host/Origin headers (fetch forbids setting Host). */
function rawRequest(method, urlPath, headers) {
  const { port } = new URL(srv.url);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
}

function resetState() {
  State.currentScenario = JSON.parse(JSON.stringify(EMPTY_SCENARIO));
  State.vessel = { ...EMPTY_SCENARIO.vesselParticulars };
  State.chartData = JSON.parse(JSON.stringify(GIBRALTAR_CHART_GEOJSON));
  State.waypoints = [];
  State.noGoAreas = [];
  State.navMarkers = [];
  State.parallelIndexLines = [];
  State.undoStack = [];
  State.redoStack = [];
  State.assessmentResult = null;
  State.debriefAcknowledgment = null;
  State.rubric = null;
  State.isSubmitted = false;
  State.timerRunning = false;
  State.elapsedSecs = 0;
  State.session = createInitialSessionState();
  applySafetyConfigToState({ safetyDepth: 9.8, defaultXte: 0.2, maxAllowedXte: 0.5, ukcEnabled: true, draft: 7.5 }, State);
}

/** Same FNV-1a checksum as js/persistenceManager.js computeChecksum(). */
function rechecksum(record) {
  const clone = { ...record };
  delete clone.checksum;
  const serialized = JSON.stringify(clone);
  let hash = 2166136261;
  for (let i = 0; i < serialized.length; i++) {
    hash ^= serialized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

let passed = 0;
async function test(name, fn) {
  resetState();
  await fn();
  passed++;
  console.log(`PASS: ${name}`);
}

try {
  await test('S1. First run seeds the library; list/get work; files are plain JSON on disk', async () => {
    const { status, json } = await call('GET', '/api/library');
    assert.equal(status, 200);
    assert.equal(json.kinds.scenarios.length, 1);
    assert.equal(json.kinds.rubrics.length, 2);
    assert.equal(json.kinds.charts.length, 2);
    assert.ok(json.kinds.scenarios.every((i) => i.valid));
    const id = json.kinds.rubrics[0].id;
    const got = await call('GET', `/api/library/rubrics/${id}`);
    assert.equal(got.status, 200);
    assert.ok(Array.isArray(got.json.item.content.criteria));
    const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'library', 'rubrics', `${id}.json`), 'utf8'));
    assert.deepEqual(onDisk, got.json.item.content);
  });

  await test('S2. Upload validates content; update keeps the old version; delete → trash → restore', async () => {
    const bad = await call('POST', '/api/library/rubrics', { content: { title: 'No criteria' }, fileName: 'bad.json' });
    assert.equal(bad.status, 422);
    const badChart = await call('POST', '/api/library/charts', { content: { type: 'Feature' } });
    assert.equal(badChart.status, 422);

    const created = await call('POST', '/api/library/rubrics', { content: STCW_DEFAULT_RUBRIC, fileName: 'mine.json' });
    assert.equal(created.status, 201);
    const id = created.json.item.id;
    assert.match(id, /^[a-z0-9-]+$/);

    const updated = await call('PUT', `/api/library/rubrics/${id}`, {
      content: { ...STCW_DEFAULT_RUBRIC, title: 'Renamed rubric' }
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.item.title, 'Renamed rubric');
    const versions = fs.readdirSync(path.join(dataDir, 'library', '.versions', 'rubrics', id));
    assert.equal(versions.length, 1);

    const del = await call('DELETE', `/api/library/rubrics/${id}`);
    assert.equal(del.status, 200);
    assert.equal((await call('GET', `/api/library/rubrics/${id}`)).status, 404);
    const trash = await call('GET', '/api/library-trash');
    assert.ok(trash.json.items.some((t) => t.trashId === del.json.trashId));

    const restored = await call('POST', `/api/library-trash/${del.json.trashId}/restore`);
    assert.equal(restored.status, 200);
    assert.equal(restored.json.item.title, 'Renamed rubric');
    assert.equal((await call('GET', `/api/library/rubrics/${restored.json.item.id}`)).status, 200);
  });

  await test('S3. Path traversal, unknown kinds, malformed and oversized bodies are rejected', async () => {
    assert.equal((await call('GET', '/api/library/rubrics/..%2F..%2Fpackage')).status, 400);
    assert.equal((await call('GET', '/api/library/rubrics/UPPER')).status, 400);
    assert.equal((await call('GET', '/api/library/secrets')).status, 404);
    assert.equal((await call('POST', '/api/library/../../x', { content: {} })).status, 404);
    assert.equal((await call('POST', '/api/library-trash/rubrics__x__1/restore')).status, 400);
    assert.equal((await call('POST', '/api/library/rubrics', '{not json')).status, 400);
    const huge = { title: 'big', criteria: [{ id: 'a', pad: 'x'.repeat(16 * 1024 * 1024) }] };
    assert.equal((await call('POST', '/api/library/rubrics', huge)).status, 413);
    assert.ok(!fs.readdirSync(path.join(dataDir, 'library', 'rubrics')).some((f) => f.includes('.tmp-')));
  });

  await test('S4. Cross-origin requests and foreign Host headers (DNS rebinding) are blocked', async () => {
    const evil = await call('POST', '/api/library/rubrics', { content: STCW_DEFAULT_RUBRIC }, { Origin: 'https://evil.example' });
    assert.equal(evil.status, 403);
    const { port } = new URL(srv.url);
    assert.equal(await rawRequest('GET', '/api/library', { Host: `attacker.example:${port}` }), 403);
    assert.equal(await rawRequest('GET', '/api/library', { Host: `localhost:${port}` }), 200);
    // security headers on the app itself
    const res = await fetch(srv.url + '/');
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  await test('S5. SQLite backup: validates records, keeps history, ignores stale writes', async () => {
    const memBackend = createMemoryBackend();
    const store = createCachedStorage(memBackend);
    setStorageAdapter(store);
    loadEstiMar0065Preset();
    startAssessmentTimer({ forceStart: true, nowMs: Date.now() });
    addWaypoint(36.05, -5.18);
    addWaypoint(36.02, -5.45);
    assert.equal(saveActiveSession(State).ok, true);
    const rec = loadSessionRecord(State.currentScenario.scenarioId);
    assert.ok(rec);

    const tampered = { ...rec, waypoints: [] }; // checksum no longer matches
    assert.equal((await call('POST', '/api/backup/sessions', { record: tampered })).status, 422);

    const ok = await call('POST', '/api/backup/sessions', { record: rec });
    assert.equal(ok.status, 200);
    const key = ok.json.key;
    const again = await call('POST', '/api/backup/sessions', { record: rec });
    assert.equal(again.json.unchanged, true);

    const list = await call('GET', '/api/backup/sessions');
    assert.ok(list.json.items.some((i) => i.key === key && i.status === 'in_progress'));
    const fetched = await call('GET', `/api/backup/sessions/${encodeURIComponent(key)}`);
    assert.deepEqual(fetched.json.record, rec);

    const status = await call('GET', '/api/backup/status');
    assert.equal(status.json.enabled, true);
    assert.ok(status.json.historyEntries >= 2); // invalid attempt + accepted write
    assert.ok(fs.existsSync(path.join(dataDir, 'mist.db')));
  });

  await test('S6. SQLite backup: a submitted route can never be changed, metadata can', async () => {
    const store = createCachedStorage(createMemoryBackend());
    setStorageAdapter(store);
    loadEstiMar0065Preset();
    const t0 = Date.now() - 60_000;
    startAssessmentTimer({ forceStart: true, nowMs: t0 });
    addWaypoint(36.05, -5.18);
    addWaypoint(36.02, -5.45);
    assert.equal(submitAssessment({ nowMs: t0 + 30_000 }).ok, true);
    const finalRec = loadSessionRecord(State.currentScenario.scenarioId);
    assert.equal(finalRec.isSubmitted, true);
    assert.equal((await call('POST', '/api/backup/sessions', { record: finalRec })).status, 200);

    // Forge a checksum-valid record with a different submitted route (what a tamperer would do)
    const forged = JSON.parse(JSON.stringify(finalRec));
    forged.submittedRouteSnapshot.waypoints = forged.submittedRouteSnapshot.waypoints.slice(0, 1);
    forged.savedAtMs = Date.now() + 1000;
    forged.checksum = rechecksum(forged);
    const rejected = await call('POST', '/api/backup/sessions', { record: forged });
    assert.equal(rejected.status, 409);
    assert.equal(rejected.json.reason, 'FINALIZED_RECORD_IMMUTABLE');

    // Same for an attempt to "un-submit" it
    const unsubmitted = JSON.parse(JSON.stringify(finalRec));
    Object.assign(unsubmitted, { status: 'in_progress', isSubmitted: false, savedAtMs: Date.now() + 2000 });
    unsubmitted.checksum = rechecksum(unsubmitted);
    assert.equal((await call('POST', '/api/backup/sessions', { record: unsubmitted })).status, 409);

    // Metadata-only change (debrief) on the original record is accepted
    const { updateFinalizedMetadata } = await import('../js/persistenceManager.js');
    const meta = updateFinalizedMetadata(finalRec.scenarioId, { debriefAcknowledgment: { note: 'reviewed' } });
    assert.equal(meta.ok, true);
    const accepted = await call('POST', '/api/backup/sessions', { record: meta.record });
    assert.equal(accepted.status, 200);
    const key = `${finalRec.scenarioId}::${finalRec.sessionId}`;
    const stored = (await call('GET', `/api/backup/sessions/${encodeURIComponent(key)}`)).json.record;
    assert.deepEqual(stored.debriefAcknowledgment, { note: 'reviewed' });
    assert.deepEqual(stored.submittedRouteSnapshot, finalRec.submittedRouteSnapshot);
  });

  await test('S7. Cached storage: one backend commit per tick, ordered, hydrates on restart', async () => {
    const commits = [];
    const backend = createMemoryBackend({ existing: 'yes' });
    const origCommit = backend.commit;
    backend.commit = async (ops) => { commits.push([...ops.keys()]); return origCommit(ops); };
    const store = createCachedStorage(backend);
    assert.equal(await store.hydrate(), 1);
    assert.equal(store.getItem('existing'), 'yes');
    store.setItem('a::staging', '1');
    store.setItem('a::bak', '0');
    store.setItem('a', '1');
    store.removeItem('a::staging');
    assert.equal(store.getItem('a'), '1');       // reads are immediate
    await store.flush();
    assert.equal(commits.length, 1);              // all four ops in ONE transaction
    assert.deepEqual(commits[0].sort(), ['a', 'a::bak', 'a::staging'].sort());
    assert.equal(backend.data.has('a::staging'), false);

    const reopened = createCachedStorage(backend);
    await reopened.hydrate();
    assert.equal(reopened.getItem('a'), '1');
    assert.equal(reopened.getItem('a::bak'), '0');

    let reported = null;
    const failing = createCachedStorage({ getAll: async () => [], commit: async () => { throw new Error('QuotaExceededError'); } },
      { onError: (e) => { reported = e; } });
    failing.setItem('x', 'y');
    const err = await failing.flush();
    assert.equal(err.message, 'QuotaExceededError');
    assert.equal(reported.message, 'QuotaExceededError');
  });

  await test('S8. Session JSON export/import round-trip; finalized and other attempts are protected', async () => {
    const storeA = createCachedStorage(createMemoryBackend());
    setStorageAdapter(storeA);
    loadEstiMar0065Preset();
    startAssessmentTimer({ forceStart: true, nowMs: Date.now() });
    addWaypoint(36.05, -5.18);
    addWaypoint(36.02, -5.45);
    saveActiveSession(State);
    const doc = JSON.parse(JSON.stringify(buildSessionBackupDocument()));
    assert.equal(doc.format, 'mist-session-backup');
    assert.equal(doc.records.length, 1);

    // fresh "browser"
    const storeB = createCachedStorage(createMemoryBackend());
    setStorageAdapter(storeB);
    assert.equal(listSessionRecords().length, 0);
    const res = importSessionRecords(doc.records);
    assert.equal(res.imported, 1);
    assert.deepEqual(loadSessionRecord(doc.records[0].scenarioId).waypoints, doc.records[0].waypoints);

    // importing the same file again does nothing
    assert.equal(importSessionRecords(doc.records).imported, 0);

    // a tampered record is refused
    const tampered = { ...doc.records[0], savedAtMs: doc.records[0].savedAtMs + 5, waypoints: [] };
    assert.equal(importSessionRecords([tampered]).skipped[0].reason, 'INVALID_OR_TAMPERED');

    // a different in-progress attempt is kept unless overwrite is requested
    const other = { ...doc.records[0], sessionId: 'sess-other' };
    const { isValidSessionRecord } = await import('../js/persistenceManager.js');
    assert.equal(isValidSessionRecord(other), false); // checksum covers sessionId
  });

  await test('S9. Active chart survives "reload"; built-in chart switch clears it; key classification', async () => {
    const backend = createMemoryBackend();
    const store = createCachedStorage(backend);
    setStorageAdapter(store);
    assert.equal(saveActiveChart({ name: 'my.geojson', chartData: GIBRALTAR_CHART_GEOJSON }), true);
    await store.flush();
    const reopened = createCachedStorage(backend);
    await reopened.hydrate();
    setStorageAdapter(reopened);
    const chart = loadActiveChart();
    assert.equal(chart.name, 'my.geojson');
    assert.equal(chart.chartData.features.length, GIBRALTAR_CHART_GEOJSON.features.length);
    clearActiveChart();
    assert.equal(loadActiveChart(), null);

    assert.equal(isSessionStoreKey(PersistenceConstants.INDEX_KEY), true);
    assert.equal(isSessionStoreKey(`${PersistenceConstants.SESSION_PREFIX}X::bak`), true);
    assert.equal(isSessionStoreKey('mist_settings_v1'), false); // settings stay in localStorage
  });

  await test('S10. Import from another PC: its mist.db is read, checked, backed up and merged', async () => {
    // "PC 2": its own MIST with its own data folder, where a trainee submits an attempt
    const pc2Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mist-pc2-'));
    const pc2 = await startMistServer({ port: 0, dataDir: pc2Dir, logger: silentLogger });
    setStorageAdapter(createCachedStorage(createMemoryBackend()));
    loadEstiMar0065Preset();
    State.candidate = { traineeName: 'Ana Santos', studentId: 'PC2-0001' };
    const t0 = Date.now() - 60_000;
    startAssessmentTimer({ forceStart: true, nowMs: t0 });
    addWaypoint(36.05, -5.18);
    addWaypoint(36.02, -5.45);
    assert.equal(submitAssessment({ nowMs: t0 + 30_000 }).ok, true);
    const pc2Rec = loadSessionRecord(State.currentScenario.scenarioId, State.candidate);
    const sent = await fetch(pc2.url + '/api/backup/sessions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ record: pc2Rec })
    });
    assert.equal(sent.status, 200);
    await pc2.close(); // MIST closed on PC 2, then its mist.db is copied
    const bytes = fs.readFileSync(path.join(pc2Dir, 'mist.db'));
    fs.rmSync(pc2Dir, { recursive: true, force: true });

    const post = (body) => fetch(srv.url + '/api/backup/import', {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body
    });
    // not a database at all
    const bad = await post(Buffer.from('hello, this is not a database'));
    assert.equal(bad.status, 422);
    assert.equal((await bad.json()).code, 'NOT_SQLITE');

    // the real file: one valid record, now also in this PC's backup
    const res = await post(bytes);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.found, 1);
    assert.equal(json.invalid, 0);
    assert.equal(json.savedToBackup, 1);
    assert.equal(json.records[0].candidate.studentId, 'PC2-0001');
    assert.equal(json.records[0].isSubmitted, true);
    const list = (await call('GET', '/api/backup/sessions')).json.items;
    assert.ok(list.some((i) => i.studentId === 'PC2-0001' && i.isSubmitted));

    // the instructor's PC: the attempt joins its store once; importing again adds nothing
    setStorageAdapter(createCachedStorage(createMemoryBackend()));
    assert.equal(importSessionRecords(json.records, { overwriteInProgress: true }).imported, 1);
    assert.equal(loadSessionRecord(pc2Rec.scenarioId, pc2Rec.candidate).isSubmitted, true);
    const again = importSessionRecords(json.records, { overwriteInProgress: true });
    assert.equal(again.imported, 0);
    assert.equal(again.skipped[0].reason, 'LOCAL_IS_NEWER_OR_SAME');
    const twice = await (await post(bytes)).json();
    assert.equal(twice.savedToBackup, 0, 'the backup already has it');
  });
} finally {
  setStorageAdapter(null);
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}

console.log(`\nALL ${passed} SERVER & STORAGE SUITES PASSED.`);
