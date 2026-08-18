import { NextResponse } from 'next/server';
import { deleteAllParticipants } from '@/lib/results';

// Admin-gated (see middleware.ts). Destructive: drops every participant shard.
export async function POST() {
  const removed = await deleteAllParticipants();
  return NextResponse.json({ ok: true, removed, message: `Deleted ${removed} participant shard(s)` });
}
