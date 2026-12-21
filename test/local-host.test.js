import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocalHost, idleDelay, workerQueue } from '../src/local-host.js';
import { DEFAULT_SETTINGS, speechFields } from '../src/settings.js';

// A worker the test answers by hand, and timers the test fires by hand.
function harness() {
  const workers = [];
  const timers = new Map();
  let nextTimer = 0;
  const host = createLocalHost({
    createWorker: () => {
      const worker = {
        posted: [],
        terminated: false,
        postMessage(message) { this.posted.push(message); },
        terminate() { this.terminated = true; },
        answer(id, extra = {}) { this.onmessage({ data: { type: 'result', id, samples: [], sampleRate: 24000, ...extra } }); },
      };
      workers.push(worker);
      return worker;
    },
    setTimer: (fn, ms) => {
      const id = ++nextTimer;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
  });
  const fireTimers = () => {
    const pending = [...timers.values()];
    timers.clear();
    for (const { fn } of pending) fn();
  };
  return { host, workers, timers, fireTimers };
}

test('worker download checks use fresh host settings, never the speech snapshot or a site flag', async (t) => {
  const old = globalThis.chrome;
  t.after(() => { globalThis.chrome = old; });
  let strictOffline = false;
  globalThis.chrome = { storage: { local: { get: async () => ({ settings: { strictOffline } }) } } };
  const { host, workers } = harness();
  const pending = host.request({ engine: 'piper', options: { strictOffline: false, explicit: true } });
  const check = () => new Promise((resolve) => workers[0].onmessage({ data: {
    type: 'model-download-check', port: { postMessage: resolve, close() {} },
  } }));
  assert.equal(await check(), true);
  strictOffline = true;
  assert.equal(await check(), false);
  globalThis.chrome = { runtime: { sendMessage: async (msg) => {
    assert.deepEqual(msg, { target: 'background', type: 'model-download-allowed' });
    return { allowed: true };
  } } };
  assert.equal(await check(), true);
  globalThis.chrome.runtime.sendMessage = async () => undefined;
  assert.equal(await check(), false);
  workers[0].answer(1);
  await pending;
});

const lastId = (worker) => worker.posted.filter((m) => m.type !== 'cancel').at(-1).id;

test('the idle time comes from the setting in minutes, 0 meaning never', () => {
  assert.equal(DEFAULT_SETTINGS.modelIdleMinutes, 5);
  assert.equal(idleDelay(5), 300_000);
  assert.equal(idleDelay('10'), 300_000);
  assert.equal(idleDelay(0.5), 30_000);
  assert.equal(idleDelay(0), null);
  for (const bad of [undefined, null, -1, NaN, Infinity, 'soon', '', 24 * 60 + 1, {}]) assert.equal(idleDelay(bad), 300_000, String(bad));
});

test('the idle setting never changes the clip cache key', () => {
  const a = { ...structuredClone(DEFAULT_SETTINGS), engine: 'kokoro' };
  const b = { ...a, modelIdleMinutes: 30 };
  assert.deepEqual(speechFields(a), speechFields(b));
});

test('the worker is ended after the idle time, and the next request starts a new one', async () => {
  const { host, workers, timers, fireTimers } = harness();
  const speech = host.request({ text: 'one' }, { idleMinutes: 5 });
  assert.equal(workers.length, 1);
  assert.equal(timers.size, 0, 'no countdown while a request is outstanding');
  workers[0].answer(lastId(workers[0]));
  await speech;
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 300_000);
  fireTimers();
  assert.equal(workers[0].terminated, true);
  assert.equal(host.state.running, false);

  const again = host.request({ text: 'two' });
  assert.equal(workers.length, 2, 'a fresh worker loads the model again');
  workers[1].answer(lastId(workers[1]));
  await again;
});

test('queued and running requests keep the worker; the countdown starts after the last answer', async () => {
  const { host, workers, timers } = harness();
  const first = host.request({ text: 'one' });
  const second = host.request({ text: 'two' });
  const [a, b] = workers[0].posted.map((m) => m.id);
  workers[0].answer(a);
  await first;
  assert.equal(timers.size, 0, 'the second is still queued');
  workers[0].answer(b);
  await second;
  assert.equal(timers.size, 1);
  assert.equal(workers.length, 1);
});

test('a request during the countdown stops it, and a late timer leaves a busy worker alone', async () => {
  const { host, workers, timers } = harness();
  const first = host.request({ text: 'one' });
  workers[0].answer(lastId(workers[0]));
  await first;
  const [{ fn: late }] = [...timers.values()];
  const second = host.request({ text: 'two' });
  assert.equal(timers.size, 0, 'the countdown was cleared');
  late(); // a timer that fires anyway
  assert.equal(workers[0].terminated, false);
  workers[0].answer(lastId(workers[0]));
  await second;
  assert.equal(workers.length, 1);
});

test('cancelling a queued request settles it at once and tells the worker; idle waits for its answer', async () => {
  const { host, workers, timers } = harness();
  const running = host.request({ text: 'one' });
  const controller = new AbortController();
  const queued = host.request({ text: 'two' }, { signal: controller.signal });
  const [a, b] = workers[0].posted.map((m) => m.id);
  controller.abort();
  await assert.rejects(queued, { cancelled: true });
  assert.deepEqual(workers[0].posted.at(-1), { type: 'cancel', id: b });
  workers[0].answer(a);
  await running;
  assert.equal(timers.size, 0, 'the cancelled one is not answered yet');
  workers[0].answer(b, { cancelled: true });
  assert.equal(timers.size, 1);
});

test('a cancelled running request settles at once, and its late result is dropped', async () => {
  const { host, workers, timers } = harness();
  const controller = new AbortController();
  const speech = host.request({ text: 'one' }, { signal: controller.signal });
  const id = lastId(workers[0]);
  controller.abort();
  await assert.rejects(speech, { cancelled: true });
  assert.equal(host.state.waiting, 0);
  assert.equal(timers.size, 0, 'still busy until the worker answers');
  workers[0].answer(id); // finished anyway
  assert.equal(timers.size, 1);
});

test('cancelAll settles everything waiting, as when reading stops', async () => {
  const { host, workers } = harness();
  const all = [host.request({ text: 'one' }), host.request({ text: 'two' }), host.request({ text: 'three' })];
  host.cancelAll();
  for (const p of all) await assert.rejects(p, { cancelled: true });
  assert.equal(workers[0].posted.filter((m) => m.type === 'cancel').length, 3);
});

test('an already-cancelled signal never starts a worker', async () => {
  const { host, workers } = harness();
  await assert.rejects(host.request({ text: 'one' }, { signal: AbortSignal.abort() }), { cancelled: true });
  assert.equal(workers.length, 0);
});

test('0 minutes keeps the worker loaded', async () => {
  const { host, workers, timers } = harness();
  const speech = host.request({ text: 'one' }, { idleMinutes: 0 });
  workers[0].answer(lastId(workers[0]));
  await speech;
  assert.equal(timers.size, 0);
  assert.equal(host.state.running, true);
});

test('a crashed worker fails its requests and is replaced; its stray messages are ignored', async () => {
  const { host, workers } = harness();
  const speech = host.request({ text: 'one' });
  const crashed = workers[0];
  const id = lastId(crashed);
  crashed.onerror({ message: 'boom' });
  await assert.rejects(speech, /boom/);
  assert.equal(crashed.terminated, true);
  const next = host.request({ text: 'two' });
  assert.equal(workers.length, 2);
  crashed.answer(id); // must not disturb the new worker's bookkeeping
  assert.equal(host.state.outstanding, 1);
  workers[1].answer(lastId(workers[1]));
  await next;
});

test('status from the worker reaches every waiting caller', async () => {
  const { host, workers } = harness();
  const seen = [];
  const speech = host.request({ text: 'one' }, { onStatus: (s) => seen.push(s) });
  workers[0].onmessage({ data: { type: 'status', status: 'Loading Kokoro…' } });
  workers[0].answer(lastId(workers[0]));
  await speech;
  assert.deepEqual(seen, ['Loading Kokoro…']);
});

// --- The host with the worker's real queue between them ------------------------------------------

test('playback can overtake speculative work without interrupting inference or losing cancellations', async () => {
  const ran = [], replies = [];
  const busy = Promise.withResolvers(), idle = Promise.withResolvers();
  const queue = workerQueue(async ({ id }) => {
    ran.push(id);
    if (id === 1) await busy.promise;
    if (id === 6) idle.resolve();
  }, result => replies.push(result));
  queue({ data: { id: 1 } });
  await Promise.resolve();
  for (const id of [2, 3, 4, 5, 6]) queue({ data: { id, urgent: [3, 4, 5].includes(id) } });
  queue({ data: { type: 'cancel', id: 4 } });
  assert.deepEqual(ran, [1]);
  busy.resolve();
  await idle.promise;
  assert.deepEqual(ran, [1, 3, 5, 2, 6]);
  assert.deepEqual(replies, [{ type: 'result', id: 4, cancelled: true }]);
});

test('with the real queue: a cancelled queued request never runs, and the worker is reclaimed after', async () => {
  const ran = [];
  let release; // holds the first request "running" until released
  const timers = [];
  let worker;
  const host = createLocalHost({
    createWorker: () => {
      worker = { terminated: false, terminate() { this.terminated = true; } };
      const post = (data) => queueMicrotask(() => worker.onmessage({ data }));
      const onmessage = workerQueue(async ({ id, text }) => {
        ran.push(text);
        if (text === 'one') await new Promise((r) => { release = r; });
        post({ type: 'result', id, samples: [], sampleRate: 1 });
      }, post);
      worker.postMessage = (data) => queueMicrotask(() => onmessage({ data }));
      return worker;
    },
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => {},
  });
  const controller = new AbortController();
  const one = host.request({ text: 'one' });
  const two = host.request({ text: 'two' }, { signal: controller.signal });
  const three = host.request({ text: 'three' });
  await new Promise((r) => setTimeout(r, 0));
  controller.abort();
  await assert.rejects(two, { cancelled: true });
  release();
  await one;
  await three;
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(ran, ['one', 'three'], 'the cancelled request was skipped');
  assert.equal(host.state.outstanding, 0);
  assert.equal(timers.length, 1, 'one countdown, after the last answer');
  timers[0]();
  assert.equal(worker.terminated, true);
});
