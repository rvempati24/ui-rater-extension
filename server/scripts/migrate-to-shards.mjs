#!/usr/bin/env node
//
// One-time migration: split the legacy single data/results.json into
// data/participants/<PID>.json shards.
//
// Safe to re-run: existing shards are skipped unless --force. The original
// results.json is renamed to results.json.pre-shard rather than deleted.
//
// Usage:
//   STUDY_DATA_DIR=/home/ubuntu/ui-rater-extension/data \
//     node scripts/migrate-to-shards.mjs [--force] [--dry-run]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// Mirrors lib/paths.ts: STUDY_DATA_DIR wins, else the repo-level data/ dir.
const DATA_DIR = process.env.STUDY_DATA_DIR
  ? path.resolve(process.env.STUDY_DATA_DIR)
  : path.resolve(here, '..', '..', 'data');

const RESULTS = path.join(DATA_DIR, 'results.json');
const SHARDS = path.join(DATA_DIR, 'participants');
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const force = process.argv.includes('--force');
const dryRun = process.argv.includes('--dry-run');

if (!fs.existsSync(RESULTS)) {
  console.log(`Nothing to migrate: ${RESULTS} does not exist.`);
  process.exit(0);
}

const store = JSON.parse(fs.readFileSync(RESULTS, 'utf-8'));
const entries = Object.entries(store);
console.log(`Read ${entries.length} participant(s) from ${RESULTS}`);

if (!dryRun) fs.mkdirSync(SHARDS, { recursive: true });

let written = 0;
let skipped = 0;
for (const [pid, data] of entries) {
  if (!SAFE_ID.test(pid)) {
    console.warn(`  ! skipping unsafe participant id: ${JSON.stringify(pid)}`);
    skipped++;
    continue;
  }
  const dest = path.join(SHARDS, `${pid}.json`);
  if (fs.existsSync(dest) && !force) {
    console.log(`  = ${pid} (shard exists, skipping)`);
    skipped++;
    continue;
  }
  const real = data?.trials?.length ?? 0;
  const synth = data?.synthetic_trials?.length ?? 0;
  console.log(`  ${dryRun ? '?' : '+'} ${pid} (${real} real, ${synth} synthetic trials)`);
  if (!dryRun) fs.writeFileSync(dest, `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
  written++;
}

if (dryRun) {
  console.log(`\nDry run: would write ${written} shard(s), skip ${skipped}.`);
  process.exit(0);
}

// Move the legacy file aside so readAllParticipants() stops falling back to it.
const archived = `${RESULTS}.pre-shard`;
fs.renameSync(RESULTS, archived);
console.log(`\nWrote ${written} shard(s) to ${SHARDS} (skipped ${skipped}).`);
console.log(`Legacy store preserved at ${archived}`);
