/**
 * js/instructorPin.js
 * Instructor PIN for Manage, kept in the settings store as salted SHA-256 hashes (the PIN and the
 * recovery code themselves are never stored).
 *
 * Recovery code: made when a PIN is saved and shown once. It is the only way to set a new PIN when
 * the old one is forgotten; using it gives a new code (each code works once).
 */

import { getSetting, setSetting } from './storage/settingsStore.js';

// No 0/O, 1/I/L: easy to read back from paper
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function randomHex(bytes = 16) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hashPin(pin, salt) {
  return sha256Hex(`mist-instructor-pin|${salt}|${pin}`);
}

function hashCode(code, salt) {
  return sha256Hex(`mist-instructor-recovery|${salt}|${code}`);
}

/** "k7qm 2xtp-9wra" -> "K7QM2XTP9WRA" (spaces, dashes and case don't matter when typing it back) */
export function normalizeRecoveryCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function newRecoveryCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const raw = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export const isValidPin = (pin) => /^\d{4,12}$/.test(String(pin || ''));

export function hasInstructorPin() {
  return Boolean(getSetting('instructorPin')?.hash);
}

/** True when this PC's PIN has a recovery code (PINs saved before recovery codes existed have none). */
export function hasRecoveryCode() {
  return Boolean(getSetting('instructorPin')?.recoveryHash);
}

async function savePin(pin) {
  if (!isValidPin(pin)) throw new Error('The PIN is 4 to 12 digits.');
  const code = newRecoveryCode();
  const salt = randomHex();
  const recoverySalt = randomHex();
  const ok = setSetting('instructorPin', {
    salt,
    hash: await hashPin(pin, salt),
    recoverySalt,
    recoveryHash: await hashCode(normalizeRecoveryCode(code), recoverySalt)
  });
  if (!ok) throw new Error('Could not save the PIN on this computer. Try again.');
  return code;
}

/** Saves a new PIN and returns its recovery code (shown to the instructor once). */
export function setInstructorPin(pin) {
  return savePin(pin);
}

export async function checkInstructorPin(pin) {
  const saved = getSetting('instructorPin');
  if (!saved?.hash || !saved?.salt) return false;
  return (await hashPin(String(pin || ''), saved.salt)) === saved.hash;
}

/**
 * Forgot PIN: the recovery code sets a new PIN. Returns the NEW recovery code (the old one stops
 * working), or throws when the code is wrong.
 */
export async function resetInstructorPin(code, newPin) {
  const saved = getSetting('instructorPin');
  if (!saved?.recoveryHash || !saved?.recoverySalt) {
    throw new Error('This PIN has no recovery code. Ask whoever set it to open Manage once: MIST then shows a code.');
  }
  if (!isValidPin(newPin)) throw new Error('The new PIN is 4 to 12 digits.');
  if ((await hashCode(normalizeRecoveryCode(code), saved.recoverySalt)) !== saved.recoveryHash) {
    throw new Error('That recovery code is not correct.');
  }
  return savePin(newPin);
}

/**
 * A PIN saved before recovery codes existed gets one after the next correct PIN (returns the code to
 * show, or null when it already has one). Call only after checkInstructorPin(pin) passed.
 */
export async function addRecoveryCodeIfMissing(pin) {
  if (hasRecoveryCode() || !(await checkInstructorPin(pin))) return null;
  return savePin(pin);
}
