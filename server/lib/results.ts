import fs from 'fs/promises';
import path from 'path';
import { Trial, ResultsStore, WebsiteMode } from '@/types';
import { RESULTS_PATH } from './paths';

const TMP_PATH = RESULTS_PATH + '.tmp';

async function readResults(): Promise<ResultsStore> {
  try {
    const raw = await fs.readFile(RESULTS_PATH, 'utf-8');
    return JSON.parse(raw);
  } catch {
    await fs.mkdir(path.dirname(RESULTS_PATH), { recursive: true });
    await fs.writeFile(RESULTS_PATH, '{}', 'utf-8');
    return {};
  }
}

async function writeResults(data: ResultsStore): Promise<void> {
  await fs.writeFile(TMP_PATH, JSON.stringify(data, null, 2), 'utf-8');
  await fs.rename(TMP_PATH, RESULTS_PATH);
}

let writeLock = Promise.resolve();

export function withResultsLock<T>(fn: (data: ResultsStore) => Promise<T>): Promise<T> {
  const next = writeLock.then(async () => {
    const data = await readResults();
    const result = await fn(data);
    await writeResults(data);
    return result;
  });
  writeLock = next.then(
    () => {},
    () => {}
  );
  return next;
}

export async function getParticipantTrials(
  participantId: string,
  mode: WebsiteMode = 'real'
): Promise<Trial[] | null> {
  const data = await readResults();
  const participant = data[participantId];
  if (!participant) return null;
  return (mode === 'synthetic' ? participant.synthetic_trials : participant.trials) ?? null;
}
