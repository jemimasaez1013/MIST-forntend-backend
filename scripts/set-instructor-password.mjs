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
import readline from 'node:readline';
import { createPasswordRecord, passwordProblem } from '../js/instructorPassword.js';

const OUT_FILE = fileURLToPath(new URL('../js/data/instructorPassword.json', import.meta.url));

/** Reads one line without showing what is typed. */
function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    rl._writeToOutput = (s) => {
      if (!muted) process.stdout.write(s);
    };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
    muted = true;
  });
}

async function main() {
  if (!process.stdin.isTTY) {
    console.error('Run this in a terminal: npm run set-instructor-password');
    process.exit(1);
  }
  console.log('MIST: set the instructor password (the same on every PC).');
  console.log('Use at least 6 characters. Typing is hidden.\n');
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
