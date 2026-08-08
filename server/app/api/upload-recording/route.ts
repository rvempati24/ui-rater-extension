import { NextRequest, NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs/promises';
import { RECORDINGS_DIR } from '@/lib/paths';

function recordingFilename(participantId: string, taskIndex: string, mode: string): string {
  // Real keeps its legacy name; synthetic is namespaced so the two runs' videos
  // don't overwrite each other.
  return mode === 'synthetic'
    ? `${participantId}_synthetic_task${taskIndex}.webm`
    : `${participantId}_task${taskIndex}.webm`;
}

export async function POST(req: NextRequest) {
  const participantId = req.nextUrl.searchParams.get('participantId');
  const taskIndex = req.nextUrl.searchParams.get('taskIndex');
  const mode = req.nextUrl.searchParams.get('websiteMode') === 'synthetic' ? 'synthetic' : 'real';

  if (!participantId || !taskIndex) {
    return NextResponse.json({ error: 'Missing participantId or taskIndex' }, { status: 400 });
  }

  const recordingsDir = RECORDINGS_DIR;
  await fs.mkdir(recordingsDir, { recursive: true });

  const filename = recordingFilename(participantId, taskIndex, mode);
  const filepath = path.join(recordingsDir, filename);

  const buffer = Buffer.from(await req.arrayBuffer());
  await fs.writeFile(filepath, buffer);

  return NextResponse.json({ ok: true, filename, size: buffer.length });
}

// Serve a previously uploaded recording back to the annotation editor.
export async function GET(req: NextRequest) {
  const participantId = req.nextUrl.searchParams.get('participantId');
  const taskIndex = req.nextUrl.searchParams.get('taskIndex');
  const mode = req.nextUrl.searchParams.get('websiteMode') === 'synthetic' ? 'synthetic' : 'real';

  if (!participantId || !taskIndex) {
    return NextResponse.json({ error: 'Missing participantId or taskIndex' }, { status: 400 });
  }
  // Guard against path traversal in the filename components.
  if (!/^[A-Za-z0-9_-]+$/.test(participantId) || !/^\d+$/.test(taskIndex)) {
    return NextResponse.json({ error: 'Invalid participantId or taskIndex' }, { status: 400 });
  }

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
