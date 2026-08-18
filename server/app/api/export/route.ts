import { NextResponse } from 'next/server';
import { readAllParticipants } from '@/lib/results';

// Admin-gated (see middleware.ts). Merges the per-participant shards back into
// the single `{ [participantId]: ParticipantData }` document the analysis
// pipeline consumes.
export async function GET() {
  try {
    const all = await readAllParticipants();

    // Keep participants who have a run of either kind. (The old filter checked
    // only for `trials`, which would have silently dropped anyone who did the
    // synthetic run alone.)
    const filtered: Record<string, unknown> = {};
    for (const [pid, data] of Object.entries(all)) {
      if (data && (Array.isArray(data.trials) || Array.isArray(data.synthetic_trials))) {
        filtered[pid] = data;
      }
    }

    return new NextResponse(JSON.stringify(filtered, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="task-trace-results_${new Date().toISOString().slice(0, 10)}.json"`,
      },
    });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
