import { NextRequest, NextResponse } from 'next/server';
import { withExistingParticipant, isSafeParticipantId } from '@/lib/results';
import { backupParticipant } from '@/lib/backup';
import { InteractionEvent, IssueMarker } from '@/types';

function str(item: object, key: string, max = 2000): string | undefined {
  const v = (item as Record<string, unknown>)[key];
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
}

function normalizeMarkers(raw: unknown): IssueMarker[] | null {
  if (!Array.isArray(raw)) return null;
  const markers: IssueMarker[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const ts = (item as { ts_ms?: unknown }).ts_ms;
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts < 0) continue;
    const createdRaw = (item as { created_at?: unknown }).created_at;
    const sevRaw = (item as { severity?: unknown }).severity;
    const marker: IssueMarker = {
      ts_ms: Math.round(ts),
      created_at: typeof createdRaw === 'string' ? createdRaw : new Date().toISOString(),
    };
    const where = str(item, 'where');
    const what = str(item, 'what');
    const expected = str(item, 'expected');
    const category = str(item, 'category', 100);
    const note = str(item, 'note');
    if (where) marker.where = where;
    if (what) marker.what = what;
    if (expected) marker.expected = expected;
    if (category) marker.category = category;
    if (sevRaw === 'minor' || sevRaw === 'major') marker.severity = sevRaw;
    if (note) marker.note = note;
    markers.push(marker);
  }
  markers.sort((a, b) => a.ts_ms - b.ts_ms);
  return markers;
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const { participantId, trialIndex, websiteMode, view_start, duration_ms, interactions, feedback, issue_markers } = body;
  const mode = websiteMode === 'synthetic' ? 'synthetic' : 'real';

  if (!isSafeParticipantId(participantId)) {
    return NextResponse.json({ error: 'Missing or malformed participantId' }, { status: 400 });
  }
  if (typeof trialIndex !== 'number') {
    return NextResponse.json({ error: 'Missing trialIndex' }, { status: 400 });
  }

  try {
    const runComplete = await withExistingParticipant(participantId, (participant) => {
      const trials = mode === 'synthetic' ? participant.synthetic_trials : participant.trials;
      if (!trials) throw new Error(`No ${mode} trials for participant "${participantId}"`);
      const trial = trials.find(t => t.index === trialIndex);
      if (!trial) throw new Error(`Trial ${trialIndex} not found in ${mode} run`);

      trial.completed = true;
      trial.timestamp = new Date().toISOString();

      if (view_start && !trial.view_start) {
        trial.view_start = view_start;
      }
      if (typeof duration_ms === 'number' && duration_ms > 0) {
        trial.duration_ms = duration_ms;
      } else if (trial.view_start) {
        trial.duration_ms = Date.now() - new Date(trial.view_start).getTime();
      }
      // The client sends its full in-memory trace as the authoritative final
      // write, but the MV3 service worker can be evicted mid-task and lose that
      // buffer — in which case the incrementally saved copy on disk is the more
      // complete one. Keep whichever has more events.
      if (Array.isArray(interactions) && interactions.length >= (trial.interactions?.length ?? 0)) {
        trial.interactions = interactions as InteractionEvent[];
      }
      if (typeof feedback === 'string' && feedback.trim()) {
        trial.feedback = feedback.trim();
      }
      const markers = normalizeMarkers(issue_markers);
      if (markers) {
        trial.issue_markers = markers;
      }

      return trials.every(t => t.completed);
    });

    // Snapshot the participant's shard once their run is done. Fire-and-forget.
    if (runComplete) void backupParticipant(participantId);

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 404 });
  }
}
