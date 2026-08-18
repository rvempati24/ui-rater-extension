// Regression test for the incremental trace upload in extension/background.js.
//
// The worker sends only the events the server hasn't acknowledged, keyed by an
// `offset`. The failure mode this guards against is silent data loss: if the ack
// bookkeeping advances on a request that never landed, those events are dropped
// from the participant's trace and nothing surfaces it.
//
// Runs the real background.js under a stubbed chrome API and a fake server, so
// no network or Chrome install is needed.
//
//   node --test tests/background-flush.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const EXT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
const SERVER = 'https://collection.test';
const PID = 'T001-testtest';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const events = (n) => Array.from({ length: n }, (_, i) => ({ kind: 'mousemove', ts: i }));

/** Boot background.js in a sandbox with a fake chrome API and a fake server. */
function bootWorker() {
  // Stand-in for the collection server: stores one trial's interactions and
  // implements the same offset semantics as app/api/partial-save.
  const server = { interactions: [], offline: false, requests: 0 };

  const store = {
    participantId: PID,
    tasks: Array.from({ length: 10 }, (_, i) => ({ task_prompt: `t${i}`, site_url: '' })),
    currentTaskIndex: 3,
    websiteMode: 'real',
  };

  const listeners = [];
  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => listeners.push(fn) },
      onInstalled: { addListener: () => {} },
      getContexts: async () => [],
      getURL: (p) => p,
      sendMessage: (_m, cb) => cb && cb({ ok: true }),
      lastError: null,
    },
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          for (const k of keys) if (k in store) out[k] = store[k];
          return cb ? (cb(out), undefined) : Promise.resolve(out);
        },
        set: (obj, cb) => {
          Object.assign(store, obj);
          return cb ? (cb(), undefined) : Promise.resolve();
        },
        remove: (keys, cb) => {
          for (const k of keys) delete store[k];
          return cb ? (cb(), undefined) : Promise.resolve();
        },
      },
    },
    tabs: { query: async () => [], get: async () => null, sendMessage: () => {}, update: async () => {} },
    offscreen: { createDocument: async () => {} },
    tabCapture: { getMediaStreamId: (_o, cb) => cb('fake') },
    scripting: { executeScript: async () => {} },
    commands: { onCommand: { addListener: () => {} } },
    windows: { create: async () => {} },
  };

  async function fakeFetch(url, init) {
    server.requests++;
    if (server.offline) throw new Error('network error');
    assert.ok(String(url).startsWith(`${SERVER}/api/partial-save`), `unexpected url: ${url}`);
    const body = JSON.parse(init.body);
    if (body.offset <= server.interactions.length) {
      server.interactions.length = body.offset;
      server.interactions.push(...body.interactions);
    }
    return { ok: true, json: async () => ({ ok: true, count: server.interactions.length }) };
  }

  const ctx = vm.createContext({
    chrome, console, setTimeout, clearTimeout, Promise, JSON, Math, Date, URL,
    fetch: fakeFetch,
    importScripts: (p) => {
      const file = p.replace(/^\/extension\//, '');
      const src = file === 'config.js'
        ? `const UI_RATER_SERVER = ${JSON.stringify(SERVER)}; const UI_RATER_SERVER_URL_VERSION = 2;`
        : fs.readFileSync(path.join(EXT, file), 'utf8');
      vm.runInContext(src, ctx, { filename: file });
    },
  });

  vm.runInContext(fs.readFileSync(path.join(EXT, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });

  return {
    server,
    append: (n, viewStart) =>
      listeners.forEach((fn) => fn({ type: 'APPEND_INTERACTIONS', interactions: events(n), viewStart }, {}, () => {})),
    acked: () => vm.runInContext('ackedInteractions', ctx),
    buffered: () => vm.runInContext('collectedInteractions.length', ctx),
  };
}

test('successive flushes send only new events and the server receives all of them', async () => {
  const w = bootWorker();

  w.append(5, '2026-08-18T10:00:00Z');
  await sleep(20);
  assert.equal(w.acked(), 5);
  assert.equal(w.server.interactions.length, 5);

  w.append(3);
  await sleep(20);
  assert.equal(w.acked(), 8);
  assert.equal(w.server.interactions.length, 8);

  w.append(4);
  await sleep(20);
  assert.equal(w.buffered(), 12);
  assert.equal(w.server.interactions.length, 12, 'server must hold the full trace');
});

test('a flush is not acknowledged while the server is unreachable', async () => {
  const w = bootWorker();

  w.append(5);
  await sleep(20);
  assert.equal(w.acked(), 5);

  w.server.offline = true;
  w.append(6);
  await sleep(20);
  assert.equal(w.acked(), 5, 'ack must not advance on a failed request');
  assert.equal(w.server.interactions.length, 5);
});

test('events buffered during an outage are resent once the server returns', async () => {
  const w = bootWorker();

  w.append(5);
  await sleep(20);

  w.server.offline = true;
  w.append(6);
  await sleep(20);
  assert.equal(w.server.interactions.length, 5);

  w.server.offline = false;
  w.append(2);
  await sleep(20);
  assert.equal(w.acked(), 13);
  assert.equal(w.server.interactions.length, 13, 'no events lost across the outage');
});

test('nothing is sent when there are no new events', async () => {
  const w = bootWorker();

  w.append(4);
  await sleep(20);
  const before = w.server.requests;

  w.append(0);
  await sleep(20);
  assert.equal(w.server.requests, before, 'an empty flush must not hit the network');
});
