import { NextRequest, NextResponse } from 'next/server';
import { withExistingParticipant, isSafeParticipantId } from '@/lib/results';
import { InteractionEvent } from '@/types';

// Incremental trace save, called by the extension every ~10s during a task.
//
// The extension sends only the events it hasn't had acknowledged yet, along with
// `offset` — how many events it believes the server already has. The response
// echoes the authoritative count so the client can resync in either direction:
//
//   offset === stored   -> append (the normal path)
//   offset  <  stored   -> the client is replaying after a failed POST; truncate
//                          to offset and re-append so the trace stays consistent
//   offset  >  stored   -> the client is ahead (a save was lost); keep what we
//                          have and report the real count so it rewinds and
//                          resends the gap on its next flush
//
// Older extension builds omit `offset` and send the full cumulative array; that
// still works and is treated as a wholesale replace.
export async function POST(req: NextRequest) {
  try {
    const body = JSON.parse(await req.text());
    const { participantId, trialIndex, websiteMode, view_start, interactions, offset } = body;
    const mode = websiteMode === 'synthetic' ? 'synthetic' : 'real';

    if (!isSafeParticipantId(participantId) || typeof trialIndex !== 'number') {
      return NextResponse.json({ ok: true });
    }

    const incoming: InteractionEvent[] = Array.isArray(interactions) ? interactions : [];
    const hasOffset = typeof offset === 'number' && Number.isInteger(offset) && offset >= 0;

    const count = await withExistingParticipant(participantId, (data) => {
      const trials = mode === 'synthetic' ? data.synthetic_trials : data.trials;
      const trial = trials?.find(t => t.index === trialIndex);
      if (!trial) return -1;

      if (view_start && !trial.view_start) {
        trial.view_start = view_start;
      }

      if (!Array.isArray(trial.interactions)) trial.interactions = [];

      if (!hasOffset) {
        // Legacy client: the payload is the full trace.
        if (incoming.length > 0) trial.interactions = incoming;
      } else if (offset <= trial.interactions.length) {
        trial.interactions.length = offset;
        trial.interactions.push(...incoming);
      }
      // offset > stored: drop the chunk rather than leaving a hole; the echoed
      // count makes the client resend from where we actually are.

      return trial.interactions.length;
    });

    if (count < 0) return NextResponse.json({ ok: true });
    return NextResponse.json({ ok: true, count });
  } catch {
    // Best-effort: a failed partial save must never surface to the participant.
    return NextResponse.json({ ok: true });
  }
}
