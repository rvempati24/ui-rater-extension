import path from 'path';
import fs from 'fs/promises';
import { uploadToDrive } from './gdrive';
import { PARTICIPANTS_DIR, BACKUPS_DIR } from './paths';

/**
 * Snapshot a participant's shard once they finish their final trial.
 *
 * Writes a timestamped copy into data/backups/ and, when Google credentials are
 * configured, uploads it to Drive. Fire-and-forget: errors are logged, never
 * thrown, so a backup problem can't fail the participant's submission.
 */
export async function backupParticipant(participantId: string): Promise<void> {
  try {
    const source = path.join(PARTICIPANTS_DIR, `${participantId}.json`);
    await fs.mkdir(BACKUPS_DIR, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `${participantId}_${ts}.json`;
    const dest = path.join(BACKUPS_DIR, filename);
    await fs.copyFile(source, dest);
    console.log(`[backup] ${participantId} complete → ${dest}`);

    uploadToDrive(dest, filename).catch(err =>
      console.error('[backup] Google Drive upload failed:', err)
    );
  } catch (err) {
    console.error('[backup] Failed:', err);
  }
}
