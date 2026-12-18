#!/usr/bin/env node
/**
 * Sets the one instructor password used by every copy of MIST:
 *   npm run set-instructor-password
 * Asks for the password twice (typing is hidden) and writes js/data/instructorPassword.json, which
 * holds only a salt and a hash. Commit that file and update MIST on the PCs: they all use the new
 * password. Running it again replaces the old password.
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPasswordRecord, passwordProblem } from '../js/instructorPassword.js';

const OUT_FILE = fileURLToPath(new URL('../js/data/instructorPassword.json', import.meta.url));

/** Reads one line, showing a * for each character typed (never the characters themselves). */
function askHidden(question) {
  return new Promise((resolve) => {
    const input = process.stdin;
    process.stdout.write(question);
    let value = '';
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          input.setRawMode(false);
          input.pause();
          input.removeListener('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          // Ctrl+C: stop without saving
          input.setRawMode(false);
          process.stdout.write('\nStopped. Nothing was saved.\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        if (ch < ' ') continue; // other control keys (arrows etc.) are ignored
        value += ch;
        process.stdout.write('*');
      }
    };
    input.on('data', onData);
  });
}

async function main() {
  if (!process.stdin.isTTY) {
    console.error('Run this in a terminal: npm run set-instructor-password');
    process.exit(1);
  }
  console.log('MIST: set the instructor password (the same on every PC).');
  console.log('Use at least 6 characters. Each character shows as *. Press Enter when done.\n');
  for (;;) {
    const first = await askHidden('New instructor password: ');
    const problem = passwordProblem(first);
    if (problem) {
      console.log(`${problem} Try again.\n`);
      continue;
    }
    const second = await askHidden('Type it again: ');
    if (first.trim() !== second.trim()) {
      console.log("The two passwords don't match. Try again.\n");
      continue;
    }
    const record = await createPasswordRecord(first);
    writeFileSync(OUT_FILE, `${JSON.stringify({ ...record, setAt: new Date().toISOString() }, null, 2)}\n`);
    console.log('\nSaved to js/data/instructorPassword.json.');
    console.log('Commit it and update MIST on the other PCs: they will all use this password.');
    return;
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
