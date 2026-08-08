import { NextRequest, NextResponse } from 'next/server';
import { withResultsLock } from '@/lib/results';
import { InteractionEvent } from '@/types';

export async function POST(req: NextRequest) {
  try {
    const body = JSON.parse(await req.text());
    const { participantId, trialIndex, websiteMode, view_start, interactions } = body;
    const mode = websiteMode === 'synthetic' ? 'synthetic' : 'real';

    if (!participantId || typeof trialIndex !== 'number') {
      return NextResponse.json({ ok: true });
    }

    await withResultsLock(async (data) => {
      const trials = mode === 'synthetic'
        ? data[participantId]?.synthetic_trials
        : data[participantId]?.trials;
      const trial = trials?.find(t => t.index === trialIndex);
      if (!trial) return;

      if (view_start && !trial.view_start) {
        trial.view_start = view_start;
      }
      if (Array.isArray(interactions) && interactions.length > 0) {
        trial.interactions = interactions as InteractionEvent[];
      }
    });
  } catch {
    // Best-effort
  }

  return NextResponse.json({ ok: true });
}
