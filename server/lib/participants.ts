import fs from 'fs/promises';
import { PARTICIPANTS_PATH } from './paths';

/**
 * The allowlist is deliberately NOT in version control: participants receive a
 * copy of this repo, and the ids are the only credential guarding the write
 * routes. Generate it on the server with scripts/generate-participant-ids.mjs.
 */
export async function isValidParticipant(id: string): Promise<boolean> {
  let raw: string;
  try {
    raw = await fs.readFile(PARTICIPANTS_PATH, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      console.error(
        `[participants] No allowlist at ${PARTICIPANTS_PATH}. ` +
        'Run: node scripts/generate-participant-ids.mjs',
      );
      return false;
    }
    throw err;
  }

  const list: unknown = JSON.parse(raw);
  if (!Array.isArray(list)) return false;
  return list.includes(id);
}
