import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs/promises';
import { RECORDINGS_DIR } from '@/lib/paths';
import { isValidParticipant } from '@/lib/participants';

// Observed recordings run ~4-17MB. Cap well above that so a stray request can't
// fill the VPS disk, but not so tight that a long task is rejected.
const MAX_RECORDING_BYTES = 200 * 1024 * 1024;

function recordingFilename(participantId: string, taskIndex: string, mode: string): string {
  // Real keeps its legacy name; synthetic is namespaced so the two runs' videos
  // don't overwrite each other.
  return mode === 'synthetic'
    ? `${participantId}_synthetic_task${taskIndex}.webm`
    : `${participantId}_task${taskIndex}.webm`;
}

// Both handlers interpolate these into a filesystem path, so validate before use.
function parseParams(req: NextRequest) {
  const participantId = req.nextUrl.searchParams.get('participantId');
  const taskIndex = req.nextUrl.searchParams.get('taskIndex');
  const mode = req.nextUrl.searchParams.get('websiteMode') === 'synthetic' ? 'synthetic' : 'real';

  if (!participantId || !taskIndex) {
    return { error: 'Missing participantId or taskIndex' as const };
  }
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(participantId) || !/^\d{1,4}$/.test(taskIndex)) {
    return { error: 'Invalid participantId or taskIndex' as const };
  }
  return { participantId, taskIndex, mode };
}

export async function POST(req: NextRequest) {
  const params = parseParams(req);
  if ('error' in params) {
    return NextResponse.json({ error: params.error }, { status: 400 });
  }
  const { participantId, taskIndex, mode } = params;

  // Uploads are unauthenticated by design (the extension holds no token), so the
  // allowlist is the only thing standing between a public URL and an open
  // write-anything endpoint.
  if (!(await isValidParticipant(participantId))) {
    return NextResponse.json({ error: 'Invalid participant ID' }, { status: 404 });
  }

  const declared = Number(req.headers.get('content-length') || '0');
  if (declared > MAX_RECORDING_BYTES) {
    return NextResponse.json({ error: 'Recording too large' }, { status: 413 });
  }

  const buffer = Buffer.from(await req.arrayBuffer());
  if (buffer.length > MAX_RECORDING_BYTES) {
    return NextResponse.json({ error: 'Recording too large' }, { status: 413 });
  }
  if (buffer.length === 0) {
    return NextResponse.json({ error: 'Empty recording' }, { status: 400 });
  }

  await fs.mkdir(RECORDINGS_DIR, { recursive: true });
  const filename = recordingFilename(participantId, taskIndex, mode);
  await fs.writeFile(path.join(RECORDINGS_DIR, filename), buffer);

  return NextResponse.json({ ok: true, filename, size: buffer.length });
}

// Serve a previously uploaded recording back. Admin-token gated in middleware.ts
// — this returns a participant's screen capture, so it must not be reachable by
// anyone who can guess a participant ID.
export async function GET(req: NextRequest) {
  const params = parseParams(req);
  if ('error' in params) {
    return NextResponse.json({ error: params.error }, { status: 400 });
  }
  const { participantId, taskIndex, mode } = params;

  const filepath = path.join(RECORDINGS_DIR, recordingFilename(participantId, taskIndex, mode));

  try {
    const buffer = await fs.readFile(filepath);
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'video/webm',
        'Content-Length': String(buffer.length),
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'none',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Recording not found' }, { status: 404 });
  }
}
