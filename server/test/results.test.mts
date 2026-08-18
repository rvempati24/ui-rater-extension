// Tests for the per-participant sharded store.
//
// This replaced a single results.json that every write re-read and re-serialised
// in full. The properties that matter, and that this pins down:
//   - writes for one participant serialise (no lost updates)
//   - writes for different participants don't block or corrupt each other
//   - a failed write doesn't wedge the participant's queue
//   - a shard is never left half-written, and no .tmp files survive
//   - participant ids can't escape the data directory
//
// Written as .mts: server/ is CommonJS, and the top-level await used to set
// STUDY_DATA_DIR before importing paths.ts needs an ES module.
//
//   node --import tsx --test test/*.test.mts

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// paths.ts reads STUDY_DATA_DIR at import time, so it must be set first.
const DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), 'ui-rater-store-'));
process.env.STUDY_DATA_DIR = DATA_DIR;

const { withParticipant, withExistingParticipant, getParticipant, readAllParticipants,
  deleteAllParticipants, isSafeParticipantId } = await import('../lib/results');
const { PARTICIPANTS_DIR } = await import('../lib/paths');

function trial(index: number, interactions: number[] = []) {
  return {
    index,
    slug: 's', group: 'g', task_app: 'a', task_prompt: 'p', plain_app: 'a',
    defect_app: '', defect_principle: '', defect_descriptions: [], suggested_flows: [],
    plain_side: 'left', selected_side: null, is_correct: null, agrees_with_defect: null,
    completed: false, timestamp: null, view_start: null, duration_ms: null,
    interactions: interactions.map((ts) => ({ kind: 'mousemove', side: 'left', ts })),
    feedback: null,
  };
}

async function seed(pid: string) {
  await withParticipant(pid, async () => ({ data: { trials: [trial(1)] } as any, result: null }));
}

test('creates a shard and reads it back', async () => {
  await seed('P900-aaaa1111');
  const p = await getParticipant('P900-aaaa1111');
  assert.equal(p?.trials.length, 1);
  const onDisk = await fs.readFile(path.join(PARTICIPANTS_DIR, 'P900-aaaa1111.json'), 'utf-8');
  assert.doesNotThrow(() => JSON.parse(onDisk));
});

test('concurrent writes to one participant all land (no lost updates)', async () => {
  const pid = 'P901-bbbb2222';
  await seed(pid);

  // 50 writers racing on the same shard. Without serialisation these would
  // read-modify-write over each other and most appends would vanish.
  await Promise.all(
    Array.from({ length: 50 }, (_, i) =>
      withExistingParticipant(pid, (data) => {
        data.trials[0].interactions.push({ kind: 'mousemove', side: 'left', ts: i });
      })),
  );

  const p = await getParticipant(pid);
  assert.equal(p?.trials[0].interactions.length, 50);
  const seen = new Set(p!.trials[0].interactions.map((e) => e.ts));
  assert.equal(seen.size, 50, 'every writer must be represented exactly once');
});

test('writes to different participants do not interfere', async () => {
  const pids = ['P902-cccc3333', 'P903-dddd4444', 'P904-eeee5555'];
  await Promise.all(pids.map(seed));

  await Promise.all(pids.flatMap((pid, p) =>
    Array.from({ length: 20 }, (_, i) =>
      withExistingParticipant(pid, (data) => {
        data.trials[0].interactions.push({ kind: 'mousemove', side: 'left', ts: p * 100 + i });
      }))));

  for (const [p, pid] of pids.entries()) {
    const data = await getParticipant(pid);
    const ts = data!.trials[0].interactions.map((e) => e.ts).sort((a, b) => a - b);
    assert.equal(ts.length, 20);
    assert.ok(ts.every((t) => t >= p * 100 && t < p * 100 + 20), `${pid} saw another participant's events`);
  }
});

test('a throwing write rejects but leaves the queue usable', async () => {
  const pid = 'P905-ffff6666';
  await seed(pid);

  await assert.rejects(
    withExistingParticipant(pid, () => { throw new Error('boom'); }),
    /boom/,
  );

  // The next write must still go through — a rejected promise must not poison
  // the participant's lock chain.
  await withExistingParticipant(pid, (data) => {
    data.trials[0].interactions.push({ kind: 'mousemove', side: 'left', ts: 7 });
  });
  const p = await getParticipant(pid);
  assert.equal(p?.trials[0].interactions.length, 1);
});

test('withExistingParticipant rejects an unknown participant without creating a shard', async () => {
  await assert.rejects(withExistingParticipant('P906-9999zzzz', () => {}), /not found/);
  assert.equal(await getParticipant('P906-9999zzzz'), null);
});

test('leaves no .tmp files behind', async () => {
  const files = await fs.readdir(PARTICIPANTS_DIR);
  assert.deepEqual(files.filter((f) => f.includes('.tmp')), []);
});

test('readAllParticipants merges every shard', async () => {
  const all = await readAllParticipants();
  assert.ok(Object.keys(all).length >= 5);
  assert.ok(all['P900-aaaa1111']);
});

test('rejects participant ids that would escape the data directory', async () => {
  assert.equal(isSafeParticipantId('../../etc/passwd'), false);
  assert.equal(isSafeParticipantId('P001/../../x'), false);
  assert.equal(isSafeParticipantId(''), false);
  assert.equal(isSafeParticipantId('P001-a1b2c3d4'), true);
  await assert.rejects(withParticipant('../escape', async () => ({ data: null, result: null })), /Unsafe/);
});

test('deleteAllParticipants clears the store', async () => {
  const removed = await deleteAllParticipants();
  assert.ok(removed >= 5);
  assert.deepEqual(await readAllParticipants(), {});
});

test.after(async () => {
  await fs.rm(DATA_DIR, { recursive: true, force: true });
});
