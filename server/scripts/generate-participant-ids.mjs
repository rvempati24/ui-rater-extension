#!/usr/bin/env node
//
// Regenerate config/participants.json with unguessable participant IDs.
//
// The allowlist is the ONLY thing gating the participant-facing write routes
// (complete-task, partial-save, upload-recording POST) — the extension carries no
// token. Sequential P001…P050 IDs are trivially enumerable, so anyone who found
// the server could overwrite a real participant's trace. A random suffix makes the
// ID itself the credential.
//
// Usage:
//   node scripts/generate-participant-ids.mjs [--participants 50] [--tests 5] [--force]
//
// Refuses to overwrite an existing file without --force: regenerating mid-study
// would lock out every participant already holding an ID.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..', 'config', 'participants.json');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : Number(process.argv[i + 1]);
}

const participants = arg('participants', 50);
const tests = arg('tests', 5);
const force = process.argv.includes('--force');

if (fs.existsSync(OUT) && !force) {
  console.error(`Refusing to overwrite ${OUT} without --force.`);
  console.error('Regenerating invalidates every ID already handed out.');
  process.exit(1);
}

const suffix = () => crypto.randomBytes(4).toString('hex');
const pad = (n) => String(n).padStart(3, '0');

const ids = [
  ...Array.from({ length: participants }, (_, i) => `P${pad(i + 1)}-${suffix()}`),
  ...Array.from({ length: tests }, (_, i) => `T${pad(i + 1)}-${suffix()}`),
];

fs.writeFileSync(OUT, `${JSON.stringify(ids, null, 2)}\n`, 'utf-8');
console.log(`Wrote ${ids.length} participant IDs to ${OUT}`);
console.log('Hand each participant exactly one ID. Keep this file out of version control notes.');
