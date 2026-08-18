import fs from 'fs/promises';
import path from 'path';
import { ParticipantData, ResultsStore, Trial, WebsiteMode } from '@/types';
import { PARTICIPANTS_DIR, RESULTS_PATH } from './paths';

// One JSON file per participant, under data/participants/<PID>.json.
//
// The store used to be a single data/results.json that every write re-parsed and
// re-serialised in full. With ~25 trials of interaction traces per participant
// that document reaches tens of megabytes, and partial-save rewrites it every
// ~10s per active participant — so concurrent participants serialised behind one
// another and a crash mid-write risked the whole study. Sharding scopes both the
// I/O and the blast radius to a single participant.

// Participant IDs land in a filesystem path, so keep them to a conservative set.
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isSafeParticipantId(id: unknown): id is string {
  return typeof id === 'string' && SAFE_ID.test(id);
}

function shardPath(participantId: string): string {
  if (!isSafeParticipantId(participantId)) {
    throw new Error(`Unsafe participant id: ${String(participantId)}`);
  }
  return path.join(PARTICIPANTS_DIR, `${participantId}.json`);
}

async function readShard(participantId: string): Promise<ParticipantData | null> {
  try {
    return JSON.parse(await fs.readFile(shardPath(participantId), 'utf-8')) as ParticipantData;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

async function writeShard(participantId: string, data: ParticipantData): Promise<void> {
  const dest = shardPath(participantId);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  // Unique tmp name so two writers for different participants (or a retry after a
  // crash) can never collide on the same scratch file.
  const tmp = `${dest}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf-8');
    await fs.rename(tmp, dest);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

// Per-participant write lock. Writes for one participant serialise; writes for
// different participants run concurrently.
const locks = new Map<string, Promise<unknown>>();

/**
 * Read a participant's record, hand it to `fn` to mutate, then write it back.
 * `fn` receives null when the participant has no record yet; return a
 * ParticipantData to create one, or null to leave it absent.
 */
export function withParticipant<T>(
  participantId: string,
  fn: (data: ParticipantData | null) => Promise<{ data: ParticipantData | null; result: T }>,
): Promise<T> {
  const previous = locks.get(participantId) ?? Promise.resolve();
  const next = previous.then(async () => {
    const current = await readShard(participantId);
    const { data, result } = await fn(current);
    if (data) await writeShard(participantId, data);
    return result;
  });
  // Keep the chain alive past a rejection so one failed write doesn't wedge the
  // participant, and drop the entry once the queue drains.
  const settled = next.then(() => {}, () => {});
  locks.set(participantId, settled);
  void settled.then(() => {
    if (locks.get(participantId) === settled) locks.delete(participantId);
  });
  return next;
}

/**
 * Mutate an existing participant record in place. Convenience wrapper over
 * `withParticipant` for the common case where the record must already exist and
 * `fn` mutates it directly.
 */
export function withExistingParticipant<T>(
  participantId: string,
  fn: (data: ParticipantData) => Promise<T> | T,
): Promise<T> {
  return withParticipant(participantId, async (current) => {
    if (!current) throw new Error(`Participant "${participantId}" not found`);
    const result = await fn(current);
    return { data: current, result };
  });
}

export async function getParticipant(participantId: string): Promise<ParticipantData | null> {
  if (!isSafeParticipantId(participantId)) return null;
  return readShard(participantId);
}

export async function getParticipantTrials(
  participantId: string,
  mode: WebsiteMode = 'real',
): Promise<Trial[] | null> {
  const participant = await getParticipant(participantId);
  if (!participant) return null;
  return (mode === 'synthetic' ? participant.synthetic_trials : participant.trials) ?? null;
}

/**
 * Merge every shard into the legacy `{ [participantId]: ParticipantData }` shape
 * that /api/export and the analysis pipeline consume.
 *
 * Falls back to the pre-shard results.json when no shards exist, so a server
 * pointed at an un-migrated data directory still exports its data.
 */
export async function readAllParticipants(): Promise<ResultsStore> {
  let files: string[];
  try {
    files = await fs.readdir(PARTICIPANTS_DIR);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    files = [];
  }

  const shards = files.filter((f) => f.endsWith('.json'));
  if (shards.length === 0) {
    try {
      return JSON.parse(await fs.readFile(RESULTS_PATH, 'utf-8')) as ResultsStore;
    } catch {
      return {};
    }
  }

  const store: ResultsStore = {};
  for (const file of shards.sort()) {
    const participantId = file.slice(0, -'.json'.length);
    if (!isSafeParticipantId(participantId)) continue;
    try {
      store[participantId] = JSON.parse(
        await fs.readFile(path.join(PARTICIPANTS_DIR, file), 'utf-8'),
      ) as ParticipantData;
    } catch (err) {
      // A single unreadable shard must not sink the whole export.
      console.error(`[results] Skipping unreadable shard ${file}:`, err);
    }
  }
  return store;
}

/** Delete every shard. Used by the (admin-gated) reset route. */
export async function deleteAllParticipants(): Promise<number> {
  let files: string[];
  try {
    files = await fs.readdir(PARTICIPANTS_DIR);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return 0;
  }
  const shards = files.filter((f) => f.endsWith('.json'));
  await Promise.all(shards.map((f) => fs.rm(path.join(PARTICIPANTS_DIR, f), { force: true })));
  return shards.length;
}
