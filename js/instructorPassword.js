/**
 * js/instructorPassword.js
 * One instructor password for every copy of MIST. It is set once with
 *   npm run set-instructor-password
 * which writes js/data/instructorPassword.json (a random salt and a PBKDF2-SHA256 hash; the password
 * itself is never stored). That file ships with the app, so every PC that has this version of MIST
 * accepts the same password. Changing it = run the command again and update MIST on the PCs.
 *
 * Works in the browser/Electron and in Node (both have crypto.subtle).
 */

export const PASSWORD_FILE_URL = '/js/data/instructorPassword.json';
export const PASSWORD_FORMAT = 'mist-instructor-password';
const ITERATIONS = 310000; // PBKDF2-SHA256, OWASP 2023 guidance

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));

/** Spaces around it don't count (easy to type by mistake). */
const clean = (password) => String(password ?? '').trim();

/** Why a new password can't be used, or null when it is fine. */
export function passwordProblem(password) {
  const p = clean(password);
  if (p.length < 6) return 'Use at least 6 characters.';
  if (p.length > 128) return 'Use at most 128 characters.';
  return null;
}

export async function hashPassword(password, saltHex, iterations = ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(clean(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations },
    key,
    256
  );
  return toHex(bits);
}

/** The contents of js/data/instructorPassword.json for a new password. */
export async function createPasswordRecord(password) {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)));
  return {
    format: PASSWORD_FORMAT,
    version: 1,
    algorithm: 'PBKDF2-SHA256',
    iterations: ITERATIONS,
    salt,
    hash: await hashPassword(password, salt, ITERATIONS),
  };
}

export function isValidPasswordRecord(r) {
  return Boolean(
    r && typeof r === 'object' &&
    r.format === PASSWORD_FORMAT &&
    r.algorithm === 'PBKDF2-SHA256' &&
    Number.isInteger(r.iterations) && r.iterations >= 100000 && r.iterations <= 10000000 &&
    typeof r.salt === 'string' && /^[0-9a-f]{32,128}$/.test(r.salt) &&
    typeof r.hash === 'string' && /^[0-9a-f]{64}$/.test(r.hash)
  );
}

export async function checkPasswordAgainst(record, password) {
  if (!isValidPasswordRecord(record) || !clean(password)) return false;
  return (await hashPassword(password, record.salt, record.iterations)) === record.hash;
}

// ---- In the app ---------------------------------------------------------------

let recordPromise = null;

/** The password file of this copy of MIST, or null when none is set (or it is damaged). */
export function loadPasswordRecord() {
  if (!recordPromise) {
    recordPromise = fetch(PASSWORD_FILE_URL, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((r) => (isValidPasswordRecord(r) ? r : null))
      .catch(() => null);
  }
  return recordPromise;
}

export async function hasInstructorPassword() {
  return Boolean(await loadPasswordRecord());
}

// Wrong passwords: after 5 in a row, wait 30 s before the next try (slows guessing at a lab PC)
const MAX_TRIES = 5;
const WAIT_MS = 30000;
let wrongTries = 0;
let waitUntilMs = 0;

/** Seconds left before another try is allowed (0 = may try now). */
export function passwordWaitSeconds(nowMs = Date.now()) {
  return waitUntilMs > nowMs ? Math.ceil((waitUntilMs - nowMs) / 1000) : 0;
}

export async function checkInstructorPassword(password, nowMs = Date.now()) {
  if (passwordWaitSeconds(nowMs) > 0) return false;
  const ok = await checkPasswordAgainst(await loadPasswordRecord(), password);
  if (ok) {
    wrongTries = 0;
  } else if (++wrongTries >= MAX_TRIES) {
    wrongTries = 0;
    waitUntilMs = nowMs + WAIT_MS;
  }
  return ok;
}
