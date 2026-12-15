import { test } from 'node:test';
import assert from 'node:assert/strict';

const settings = {
  engine: 'openai', openai: { model: 'gpt-4o-mini-tts', voice: 'nova', apiKey: 'test' },
  budget: { monthlyLimit: 0, whenReached: 'warn' }, rate: 1,
};
const sample = { settings, sampleUrl: 'https://sample.test/voice.mp3' };
const flush = () => new Promise((resolve) => setImmediate(resolve));

// Run the actual offscreen message handler with a fresh cache and audio elements per test.
async function player(t, check, respond) {
  const messages = [];
  const requests = [];
  const players = [];
  let receive;
  globalThis.Audio = class {
    constructor() { players.push(this); }
    async play() { this.paused = false; }
    pause() { this.paused = true; }
    removeAttribute(key) { delete this[key]; }
  };
  globalThis.chrome = { runtime: {
    id: 'test', onMessage: { addListener(listener) { receive = listener; } },
    async sendMessage(msg) {
      messages.push(msg);
      return msg.type === 'budget-check' ? check(msg) : { ok: true };
    },
  } };
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url === 'icons/icon-128.png') return new Response();
    requests.push(url);
    return respond();
  });
  await import(`../src/offscreen.js?test=${encodeURIComponent(t.name)}`);
  const send = (cmd, fields) => new Promise((resolve) => {
    receive({ target: 'offscreen', cmd, tabId: 5, seq: 1, ...fields }, { id: 'test' }, resolve);
  });
  const ofType = (type) => messages.filter((msg) => msg.type === type);
  return { send, ofType, requests, preview: players.at(-1) };
}

test('reading checks after each retry delay and counts only attempts sent before the new limit', async (t) => {
  let reached = false;
  const { send, ofType, requests } = await player(t,
    () => reached ? { allow: false, whenReached: 'fallback', notice: 'Limit reached.' } : { allow: true },
    () => new Response('Busy', { status: 503 }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await send('speak', { settings, text: 'Read.' });
  await flush();
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(requests.length, 2);
  reached = true;
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(requests.length, 2);
  assert.deepEqual(ofType('budget-check').map((msg) => msg.quiet), [false, false, false]);
  assert.deepEqual(ofType('usage-record').map((msg) => msg.record.attempts), [2]);
  const events = ofType('tts-event');
  assert.equal(events.at(-2).status, 'Limit reached.');
  assert.equal(events.at(-1).code, 'budget-reached');
  assert.equal(events.at(-1).reason, 'budget');
});

test('a preview retry stays quiet and fails closed if the worker times out after a policy change', async (t) => {
  let allowed = true;
  const { send, ofType, requests } = await player(t,
    () => allowed ? { allow: true } : new Promise(() => {}),
    () => new Response('Busy', { status: 429 }));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const result = send('preview', { settings });
  await flush();
  allowed = false;
  t.mock.timers.tick(1000);
  await flush();
  assert.deepEqual(ofType('budget-check').map((msg) => msg.quiet), [true, true]);
  t.mock.timers.tick(3000);
  assert.equal((await result).code, 'budget-unavailable');
  assert.equal(requests.length, 1);
});

test('a timed-out first check cannot use the old warn policy to buy a prefetched clip', async (t) => {
  const { send, ofType, requests } = await player(t, () => new Promise(() => {}), () => new Response());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await send('prefetch', { settings, texts: ['Next.'] });
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(ofType('budget-check').length, 1);
  assert.equal(requests.length, 0);
  assert.equal(ofType('usage-record').length, 0);
});

test('resume clears the picker once, including when the worker has already stopped the preview', async (t) => {
  const { send, ofType, preview } = await player(t, () => ({ allow: true }), () => new Promise(() => {}));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await send('speak', { settings, text: 'Reading.' });
  for (const stopFirst of [false, true]) {
    await send('pause');
    assert.ok((await send('preview', sample)).ok);
    if (stopFirst) {
      await send('preview-stop', { interrupted: true });
      assert.equal(ofType('preview-ended').length, 2, 'system voices resume outside the offscreen document');
    }
    assert.deepEqual(await send('resume'), { resumed: true });
    assert.ok(preview.paused);
    await send('resume');
    assert.equal(ofType('preview-ended').length, stopFirst ? 2 : 1);
  }
});

test('replacing a preview leaves the new picker button pressed until its own audio ends', async (t) => {
  const { send, ofType, preview } = await player(t);
  await send('preview', sample);
  const oldEnd = preview.onended;
  await send('preview-stop');
  await send('preview', sample);
  oldEnd();
  assert.equal(ofType('preview-ended').length, 0);
  preview.onended();
  await send('resume');
  assert.deepEqual(ofType('preview-ended'), [{ target: 'pages', type: 'preview-ended' }]);
});

test('an interrupted play promise cannot tell the picker the preview started', async (t) => {
  const { send, ofType, preview } = await player(t);
  let started;
  preview.play = () => new Promise((resolve) => { started = resolve; });
  const pending = send('preview', sample);
  await new Promise((resolve) => setImmediate(resolve)); // allow the privacy check to finish
  await send('resume');
  started();
  assert.equal((await pending).code, 'cancelled');
  assert.equal(ofType('preview-ended').length, 0, 'the pending request itself tells the picker');
});

test('late playback failure and new speech each release a started preview exactly once', async (t) => {
  const { send, ofType, preview } = await player(t, () => ({ allow: false, whenReached: 'stop' }));
  await send('preview', sample);
  preview.onerror();
  assert.equal(ofType('preview-ended').length, 1);
  await send('preview', sample);
  await send('speak', { settings, text: 'Read.' });
  assert.ok(preview.paused);
  assert.equal(ofType('preview-ended').length, 2);
});

test('resuming while a preview awaits permission cancels its result even if the worker times out', async (t) => {
  const { send, requests } = await player(t, () => new Promise(() => {}));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = send('preview', { settings });
  await send('preview-stop');
  await send('resume');
  t.mock.timers.tick(3000);
  assert.equal((await pending).code, 'cancelled');
  assert.equal(requests.length, 0);
});
