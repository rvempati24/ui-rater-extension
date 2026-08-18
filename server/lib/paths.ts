import path from 'path';
import fs from 'fs';

// Where the study store lives. On a VPS, set STUDY_DATA_DIR explicitly in
// .env.production so the location never depends on the process's cwd.
//
// Without it we fall back to the historical heuristic: prefer the repo-level
// data/ directory (so recordings and results stay outside server/ even when the
// app is started from server/), else a local data/ next to the cwd.
function resolveDataDir(): string {
  const explicit = process.env.STUDY_DATA_DIR?.trim();
  if (explicit) return path.resolve(explicit);

  const cwd = process.cwd();
  const serverDir = path.basename(cwd) === 'server' ? cwd : path.join(cwd, 'server');
  const repoDataDir = path.resolve(serverDir, '..', 'data');
  const localDataDir = path.join(cwd, 'data');
  return fs.existsSync(repoDataDir) || !fs.existsSync(localDataDir) ? repoDataDir : localDataDir;
}

export const DATA_DIR = resolveDataDir();

// Per-participant shards. One file per participant so concurrent participants
// never contend on (or corrupt) a single shared document.
export const PARTICIPANTS_DIR = path.join(DATA_DIR, 'participants');

// Legacy single-file store. Still read by the migration script and by
// readAllParticipants() as a fallback until a deployment has been migrated.
export const RESULTS_PATH = path.join(DATA_DIR, 'results.json');

export const RECORDINGS_DIR = path.join(DATA_DIR, 'recordings');
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
export const SYNTHETIC_WEBSITES_DIR = path.join(DATA_DIR, 'synthetic-websites');

// Config files live in server/config/, not in data/
const cwd = process.cwd();
const configCandidate = path.join(cwd, 'config');
const configFallback = path.join(cwd, 'server', 'config');
const CONFIG_DIR = fs.existsSync(configCandidate) ? configCandidate : configFallback;

export const PARTICIPANTS_PATH = path.join(CONFIG_DIR, 'participants.json');
export const TRIALS_CONFIG_PATH = path.join(CONFIG_DIR, 'trials-config.json');
export const SYNTHETIC_SITES_CONFIG_PATH = path.join(CONFIG_DIR, 'synthetic-sites.json');
