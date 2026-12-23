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
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'icons/icon-128.png') return new Response();
    requests.push(url);
    return respond(init);
  });
  await import(`../src/offscreen.js?test=${encodeURIComponent(t.name)}`);
  const send = (cmd, fields) => new Promise((resolve) => {
    receive({ target: 'offscreen', cmd, tabId: 5, seq: 1, ...fields }, { id: 'test' }, resolve);
  });
  const ofType = (type) => messages.filter((msg) => msg.type === type);
  return { send, ofType, requests, audio: players[0], preview: players.at(-1) };
}

// Small synthetic WAVs. The mock decoder also accepts a non-WAV byte stream
// with a known sample count, to exercise measured usage without a real codec.
function wav(ms) {
  const bytes = Buffer.alloc(44 + ms);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + ms, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  for (const [at, value] of [[20, 1], [22, 1], [32, 1], [34, 8]]) bytes.writeUInt16LE(value, at);
  bytes.writeUInt32LE(1000, 24);
  bytes.writeUInt32LE(1000, 28);
  bytes.write('data', 36);
  bytes.writeUInt32LE(ms, 40);
  return new Response(bytes);
}

async function reading(t, allowed = () => true) {
  const pending = [];
  const work = { decodes: 0, renders: 0 };
  globalThis.MediaMetadata = class {};
  const actions = {};
  navigator.mediaSession = { setActionHandler(key, handler) { actions[key] = handler; }, setPositionState() {} };
  globalThis.OfflineAudioContext = class {
    constructor(_, length, sampleRate) { Object.assign(this, { length, sampleRate }); }
    async decodeAudioData(bytes) {
      work.decodes++;
      if (!bytes.byteLength) throw new Error('bad audio');
      return { sampleRate: 3000, length: bytes.byteLength === 1 ? 15001 : (bytes.byteLength - 44) * 3 };
    }
    createBufferSource() { return { connect: (filter) => filter, start() {} }; }
    createChannelMerger() { return { connect() {} }; }
    createBiquadFilter() { return { frequency: {}, Q: {}, connect() {} }; }
    async startRendering() {
      work.renders++;
      return { sampleRate: this.sampleRate, getChannelData: () => new Float32Array(this.length).fill(0.5) };
    }
  };
  t.after(() => {
    delete globalThis.MediaMetadata;
    delete navigator.mediaSession;
    delete globalThis.OfflineAudioContext;
  });
  const p = await player(t, async () => ({ allow: await allowed(), whenReached: 'stop' }), ({ body, signal }) =>
    new Promise((resolve, reject) => {
      const payload = JSON.parse(body);
      pending.push({ text: payload.input ?? payload.text ?? payload.contents[0].parts[0].text, signal, resolve });
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
  const events = (name) => p.ofType('tts-event').filter((e) => e.event === name);
  async function answer(index, response) {
    pending[index].resolve(response);
    await flush();
  }
  return { ...p, pending, work, events, answer, actions };
}

test('long cold clip starts during serial prefetch, sharing measurements and preserving order and visuals', async (t) => {
  const { send, pending, events, work, ofType, answer } = await reading(t);
  await send('speak', { settings, text: 'one', prefetch: ['two', 'three'] });
  await flush();
  await answer(0, wav(5000));
  assert.equal(events('started').length, 1);
  assert.deepEqual(pending.map((p) => p.text), ['one', 'two']);
  const levels = events('levels')[0].levels;
  assert.equal(levels.data.length, 750);
  assert.ok(levels.data.every((v) => v === 255));
  assert.equal(events('words').length, 1);
  await answer(1, wav(750));
  await answer(2, new Response(new Uint8Array([1])));
  assert.deepEqual(pending.map((p) => p.text), ['one', 'two', 'three']);
  assert.deepEqual(work, { decodes: 2, renders: 1 }, 'unplayed WAV skips decode, compressed clip skips filters');
  assert.equal(events('buffer').at(-1).ready, 2);
  assert.equal(events('buffer').at(-1).seconds, 0.75 + 151 / 30);
  assert.deepEqual(ofType('usage-record').map(({ record: r }) => [r.ms, r.msEstimated, r.attempts]),
    [[5000, false, 1], [750, false, 1], [5033, false, 1]]);
  await send('speak', { settings, seq: 2, text: 'two' });
  await flush();
  await send('speak', { settings, seq: 3, text: 'one' });
  await flush();
  assert.deepEqual(events('started').map((e) => e.seq), [1, 2, 3]);
  assert.equal(work.renders, 2, 'replay keeps the waveform');
  assert.equal(ofType('budget-check').length, 3);
  assert.equal(pending.length, 3);
});

async function downloadedVoice(t) {
  const { send, events } = await reading(t);
  const work = [];
  const original = globalThis.Worker;
  chrome.runtime.getURL = path => path;
  let worker;
  globalThis.Worker = class {
    constructor() { worker = this; }
    terminate() {}
    postMessage({ id, text, type, urgent }) {
      if (type === 'cancel') {
        work.find(w => w.id === id).cancelled = true;
        return;
      }
      work.push({ id, text, urgent, finish: (seconds = 1) => this.onmessage({ data: {
        type: 'result', id, samples: new Float32Array(1000 * seconds), sampleRate: 1000,
      } }) });
    }
  };
  t.after(() => {
    // The engine module keeps a warm worker between requests.
    worker?.onerror({ message: 'End of test' });
    if (original) globalThis.Worker = original;
    else delete globalThis.Worker;
  });
  const voice = { engine: 'kokoro', kokoro: { voice: 'af_heart' }, modelIdleMinutes: 0, rate: 1 };
  return { send, events, voice, work };
}

test('a short local table row plays while the worker is still making the next row', async t => {
  const { send, events, voice, work } = await downloadedVoice(t);
  await send('speak', { settings: voice, tablePlayback: true, text: 'Day; Count', prefetch: ['Monday; 12'] });
  await flush();
  work[0].finish();
  await flush();
  assert.deepEqual(work.map(w => w.text), ['Day; Count', 'Monday; 12']);
  assert.equal(events('started').length, 1);
  work[1].finish();
  await flush();
  await send('speak', { settings: voice, tablePlayback: true, seq: 2, text: 'Monday; 12' });
  await flush();
  assert.equal(events('started').length, 2);
  assert.equal(work.length, 2, 'the prefetched row is reused');
});

test('five minutes of measured short clips stay available for jumps beyond the old cache limit', async t => {
  const { send, events, voice, work } = await downloadedVoice(t);
  const prefetch = Array.from({ length: 180 }, (_, i) => 'Row ' + i);
  await send('speak', { settings: voice, tablePlayback: true, text: 'Header', prefetch });
  await flush();
  work[0].finish();
  await flush();
  // 120 clips alternating 2 and 3 seconds, with a single synthesis outstanding.
  for (let i = 0; i < 120; i++) {
    assert.equal(work.length, i + 2);
    assert.equal(work[i + 1].text, prefetch[i]);
    work[i + 1].finish(2 + i % 2);
    await flush();
  }
  assert.equal(work.length, 121, 'stops at five minutes without starting another clip');
  const buffer = events('buffer').at(-1);
  assert.deepEqual([buffer.ready, buffer.total, buffer.seconds, buffer.targetSeconds], [120, 120, 300, 300]);
  for (const index of [0, 105]) {
    const { index: hit } = await send('cached', { settings: voice, texts: [prefetch[index]] });
    assert.equal(hit, 0);
  }
  await send('speak', { settings: voice, seq: 2, text: prefetch[105], prefetch: prefetch.slice(106) });
  await flush();
  assert.equal(events('started').at(-1).seq, 2, 'the jump plays from the cache');
  assert.equal(work[121].text, prefetch[120], 'read-ahead resumes at the first missing row');
  await send('stop');
  work[121].finish();
  await flush();
  assert.equal(work.length, 122, 'no further synthesis after stop');
});

test('a longer target and speed changes refill the local buffer without replaying or duplicating work', async t => {
  const { send, events, voice, work } = await downloadedVoice(t);
  await send('speak', { settings: { ...voice, readAheadMinutes: 1 }, text: 'Now', prefetch: ['A', 'B', 'C', 'D', 'E'] });
  await flush();
  for (const seconds of [12, 60]) {
    work.at(-1).finish(seconds);
    await flush();
  }
  assert.equal(work.length, 2);
  assert.equal(events('buffer').at(-1).targetSeconds, 60);
  await send('rate', { rate: 2 });
  await flush();
  assert.equal(work.at(-1).text, 'B');
  await send('read-ahead', { readAheadMinutes: 15 });
  await send('rate', { rate: 1 });
  await flush();
  assert.equal(work.length, 3, 'a single active fill');
  work[2].finish(540);
  await flush();
  assert.equal(events('buffer').at(-1).targetSeconds, 900);
  assert.equal(work[3].text, 'C');
  await send('read-ahead', { readAheadMinutes: 10 });
  work[3].finish(10);
  await flush();
  assert.equal(work.length, 4, 'a shorter target takes effect before the next job');
  const buffer = events('buffer').at(-1);
  assert.deepEqual([buffer.targetSeconds, buffer.seconds], [600, 610]);
  assert.equal(events('started').length, 1);
  await send('clear-cache');
  await send('rate', { rate: 3 });
  await flush();
  assert.equal(work.length, 4, 'invalidated work cannot be restarted');
});

test('local playback prioritises the immediate gap, shares pending audio and resumes before the next short clip', async t => {
  const { send, events, voice, work } = await downloadedVoice(t);
  await send('speak', { settings: voice, text: 'Heading', prefetch: ['Line', 'Body', 'Later'] });
  await flush();
  work[0].finish(12);
  await flush();
  assert.equal(events('started').length, 1);
  await send('speak', { seq: 2, settings: voice, text: 'Line', prefetch: ['Body', 'Later'] });
  await flush();
  assert.equal(work.length, 2);
  assert.ok(!work[1].cancelled);
  work[1].finish(1);
  await flush();
  assert.equal(events('started').at(-1).seq, 2, 'no second buffering gate');
  work[2].finish(12);
  await flush();
  assert.deepEqual(work.map(w => [w.text, w.urgent]), [
    ['Heading', true], ['Line', true], ['Body', true], ['Later', false],
  ]);
  work[3].finish(2);
  await flush();
});

test('a jump overrides pending local read-ahead and the new speed sets the target', async t => {
  const { send, events, voice, work } = await downloadedVoice(t);
  await send('speak', { settings: voice, text: 'Reading', prefetch: ['Old next', 'Never requested'] });
  await flush();
  work[0].finish(10);
  await flush();
  await send('speak', { settings: { ...voice, rate: 2 }, seq: 2, text: 'Jump', prefetch: ['A', 'B', 'C', 'D'] });
  await flush();
  work[1].finish();
  await flush();
  assert.deepEqual(work.map(w => w.text), ['Reading', 'Old next', 'Jump']);
  assert.equal(work[1].cancelled, true, 'stale work gives way to a cold jump');
  for (const seconds of [1, 250, 230, 125]) {
    work.at(-1).finish(seconds);
    await flush();
  }
  assert.deepEqual(work.slice(3).map(w => w.text), ['A', 'B', 'C']);
  const buffer = events('buffer').at(-1);
  assert.deepEqual([buffer.targetSeconds, buffer.seconds, buffer.ready, buffer.total], [600, 605, 3, 3]);
});

for (const [name, ms, rate, elapsed] of [['heading', 500, 1, 0], ['fast reading', 5000, 2, 0], ['slow synthesis', 5000, 1, 4000], ['unknown length', null, 1, 0]]) {
  test(name + ' waits for the next clip, preserving a pause during buffering', async (t) => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const { send, answer, events } = await reading(t);
    await send('speak', { settings, text: 'one', prefetch: ['two'] });
    await flush();
    now = elapsed;
    await send('rate', { rate });
    await answer(0, ms ? wav(ms) : new Response());
    assert.equal(events('started').length, 0);
    await send('pause');
    await answer(1, wav(500));
    assert.equal(events('started').length, 0);
    await send('resume');
    await flush();
    assert.equal(events('started').length, 1);
  });
}

test('stop after early start aborts the next request and suppresses later prefetch', async (t) => {
  const { send, pending, answer, events, work, ofType } = await reading(t);
  await send('speak', { settings, text: 'one', prefetch: ['two', 'three'] });
  await flush();
  await answer(0, new Response(new Uint8Array([1])));
  assert.deepEqual(work, { decodes: 1, renders: 1 });
  assert.equal(events('started').length, 1);
  await send('stop');
  await flush();
  assert.equal(pending[1].signal.aborted, true);
  assert.equal(pending.length, 2);
  assert.equal(ofType('usage-record').length, 1);
  assert.equal(events('error').length, 0);
  assert.deepEqual(await send('cached', { settings, texts: ['two'] }), { index: -1 });
});

test('live spending limit rejects prefetch and later playback without another paid attempt', async (t) => {
  let allow = true;
  const { send, answer, pending, ofType, events } = await reading(t, () => allow);
  await send('speak', { settings, text: 'one', prefetch: ['two'] });
  await flush();
  allow = false;
  await answer(0, wav(5000));
  assert.equal(events('started').length, 1);
  await send('speak', { settings, seq: 2, text: 'two' });
  await flush();
  assert.equal(events('error')[0].code, 'budget-reached');
  assert.equal(ofType('budget-check').length, 3);
  assert.equal(pending.length, 1);
  assert.equal(ofType('usage-record').length, 1);
});

test('clear-cache drops sizes, durations and queued work even when an old request finishes later', async (t) => {
  const { send, answer, pending, events } = await reading(t);
  await send('speak', { settings, text: 'one', prefetch: ['two', 'three', 'four'] });
  await flush();
  await answer(0, wav(5000));
  await answer(1, wav(2000));
  assert.equal(events('buffer').at(-1).seconds, 2);
  await send('clear-cache');
  await answer(2, wav(1000));
  assert.equal(pending.length, 3);
  assert.deepEqual(await send('cached', { settings, texts: ['one', 'two', 'three'] }), { index: -1 });
  assert.equal(events('buffer').at(-1).ready, 0);
  assert.equal(events('buffer').at(-1).seconds, 0);
  await send('speak', { settings, seq: 2, text: 'one', prefetch: ['two'] });
  await flush();
  await answer(3, wav(500));
  assert.equal(events('started').length, 1, 'fresh heading buffers again');
  await answer(4, wav(900));
  assert.equal(events('buffer').at(-1).seconds, 0.9);
  assert.equal(events('started').length, 2);
});

test('a late pre-clear result cannot remove a replacement from synchronous stop cleanup', async (t) => {
  const { send, answer, pending } = await reading(t);
  await send('prefetch', { settings, texts: ['same'] });
  await flush();
  await send('clear-cache');
  await send('prefetch', { settings, texts: ['same'] });
  await flush();
  await answer(0, wav(500));
  const stopped = send('stop');
  const cached = send('cached', { settings, texts: ['same'] });
  await stopped;
  assert.equal(pending[1].signal.aborted, true);
  assert.deepEqual(await cached, { index: -1 });
  await flush();
});

test('a potentially billed failure during early playback is reported before any repurchase', async (t) => {
  const { send, answer, pending, events, ofType } = await reading(t);
  const voice = { ...settings, engine: 'elevenlabs', elevenlabs: { apiKey: 'test', voiceId: 'test', model: 'eleven_multilingual_v2' } };
  await send('speak', { settings: voice, text: 'one', prefetch: ['two'] });
  await flush();
  await answer(0, wav(5000));
  assert.equal(events('started').length, 1);
  await answer(1, new Response('Busy', { status: 503 }));
  await send('speak', { settings: voice, seq: 2, text: 'two' });
  await flush();
  assert.equal(events('error')[0].status, 503);
  assert.deepEqual(pending.map((p) => p.text), ['one', 'two']);
  assert.deepEqual(ofType('usage-record').map((msg) => msg.record.ok), [true, false]);
});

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

// --- Google's limits per minute: the clip being played waits, clips fetched ahead don't ------------

const geminiVoice = { ...settings, engine: 'gemini', gemini: { apiKey: 'test', model: 'gemini-3.8-flash-tts', voice: 'Kore' } };
const speech = async (ms) => Response.json({ candidates: [{ content: { parts: [{ inlineData: {
  mimeType: 'audio/wav', data: Buffer.from(await wav(ms).arrayBuffer()).toString('base64'),
} }] } }] });
const tooFast = (retryDelay, quotaId = 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier') => Response.json({ error: {
  code: 429, message: 'You exceeded your current quota, please check your plan and billing details.', status: 'RESOURCE_EXHAUSTED',
  details: [{ violations: [{ quotaId, quotaValue: '10' }] }, { retryDelay }],
} }, { status: 429 });

// Timers and the clock move only with `pass(ms)`.
async function geminiReading(t) {
  // `holdCheck()` keeps the next check of the spending limit waiting until it's released.
  let held = null;
  const p = await reading(t, () => {
    const waiting = held;
    held = null;
    return waiting ?? true;
  });
  const holdCheck = () => {
    let release;
    held = new Promise((resolve) => { release = () => resolve(true); });
    return release;
  };
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const asked = () => p.pending.map(({ text }) => text);
  const statuses = () => p.events('status').map(({ status }) => status);
  async function answer(index, response) {
    await p.answer(index, await response);
    await flush();
  }
  async function pass(ms) {
    now += ms;
    t.mock.timers.tick(ms);
    await flush();
    await flush();
  }
  const say = async (cmd, fields) => {
    const result = await p.send(cmd, { settings: geminiVoice, ...fields });
    await flush();
    return result;
  };
  return { ...p, asked, statuses, answer, pass, say, holdCheck };
}

test('a Gemini limit per minute holds the clip being played until it can be read, and says so', async (t) => {
  const { say, answer, pass, asked, statuses, events } = await geminiReading(t);
  await say('speak', { text: 'one', prefetch: ['two'] });
  await answer(0, tooFast('32s'));
  assert.deepEqual(statuses(), ['Buffering…', 'Gemini asked for a pause of up to a minute…']);
  await pass(34_999);
  assert.deepEqual(asked(), ['one'], 'nothing is sent before the wait is over, the next clip included');
  await pass(1);
  assert.deepEqual(asked(), ['one', 'one']);
  await pass(2000);
  await answer(1, speech(5000));
  assert.equal(events('started').length, 1, "it starts at once: the wait doesn't make this a slow voice");
  assert.deepEqual(asked(), ['one', 'one', 'two'], 'the next clip is on its way');
  assert.equal(events('error').length, 0);
});

test('with a backup voice set, a long Gemini wait goes straight to the backup', async (t) => {
  const { say, answer, pass, asked, events } = await geminiReading(t);
  await say('speak', { backupReady: true, text: 'one' });
  await answer(0, tooFast('32s'));
  const [failed] = events('error');
  assert.deepEqual([failed.code, failed.status, failed.reason], ['rate-limit', 429, 'rate-limit']);
  await pass(60_000);
  assert.deepEqual(asked(), ['one']);

  // A short wait is still worth it: the voice doesn't change for a few seconds' sake.
  await say('speak', { backupReady: true, seq: 2, text: 'two' });
  await answer(1, tooFast('3s'));
  assert.equal(events('error').length, 1);
  await pass(5000);
  assert.deepEqual(asked(), ['one', 'two', 'two']);
});

test('backups that cannot read now leave the clip waiting for its own voice', async (t) => {
  const { say, answer, pass, asked, events } = await geminiReading(t);
  // The worker decides whether one can (background.js): only that counts here, not what's in the list.
  await say('speak', { settings: { ...geminiVoice, fallbacks: [{ engine: 'gemini', options: { model: 'gemini-3.8-flash-tts', voice: 'Kore' } }] }, text: 'one' });
  await answer(0, tooFast('32s'));
  await pass(35_000);
  assert.deepEqual(asked(), ['one', 'one']);
  assert.equal(events('error').length, 0);
});

for (const [name, wait, ms] of [['long', '32s', 35_000], ['short', '3s', 5000]]) {
  test(`a key removed or locked during a ${name} Gemini wait is not used again`, async (t) => {
    const { say, answer, pass, asked, events, ofType } = await geminiReading(t);
    await say('speak', { text: 'one', prefetch: ['two'] });
    await answer(0, tooFast(wait));
    await say('drop-keys');
    await pass(ms);
    assert.deepEqual(asked(), ['one']);
    const [stopped, ...more] = events('error');
    assert.deepEqual([stopped.code, stopped.reason, more.length], ['keys-changed', null, 0], 'no backup takes over: the page asks again');
    assert.deepEqual(ofType('usage-record').map(({ record }) => [record.ok, record.attempts]), [[false, 1]], 'only the try that was sent counts');

    // Asked for again, with the key there is now.
    await say('speak', { seq: 2, text: 'one', settings: { ...geminiVoice, gemini: { ...geminiVoice.gemini, apiKey: 'new' } } });
    assert.deepEqual(asked(), ['one', 'one']);
    await answer(1, speech(5000));
    assert.deepEqual(events('started').map(({ seq }) => seq), [2]);
  });
}

test('a key removed while a clip is on its way leaves that clip to finish', async (t) => {
  const { say, answer, events } = await geminiReading(t);
  await say('speak', { text: 'one' });
  await say('drop-keys');
  await answer(0, speech(5000));
  assert.equal(events('started').length, 1);
  assert.equal(events('error').length, 0);
});

test('a clip fetched ahead and told to wait more than a minute is not asked for again when it is needed', async (t) => {
  const { say, answer, pass, asked, events } = await geminiReading(t);
  await say('speak', { text: 'one', prefetch: ['two'] });
  await answer(0, speech(5000));
  await say('speak', { seq: 2, text: 'two' });
  await answer(1, tooFast('62s'));
  await pass(1000);
  assert.deepEqual(asked(), ['one', 'two']);
  assert.deepEqual(events('error').map(({ seq, code }) => [seq, code]), [[2, 'rate-limit']]);
});

test('a sentence skipped while the spending limit is checked after a wait is not sent', async (t) => {
  const { say, answer, pass, asked, events, holdCheck } = await geminiReading(t);
  await say('speak', { text: 'one' });
  await answer(0, tooFast('32s'));
  const release = holdCheck();
  await pass(35_000); // the wait is over, and the limit is being checked
  await say('speak', { seq: 2, text: 'nine' });
  release();
  await flush();
  await flush();
  assert.deepEqual(asked(), ['one', 'nine']);
  assert.equal(events('error').length, 0);
});

test("Gemini's daily limit is reported at once as what it is", async (t) => {
  const { say, answer, pass, asked, events } = await geminiReading(t);
  await say('speak', { text: 'one' });
  await answer(0, tooFast('34s', 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'));
  const [failed] = events('error');
  assert.deepEqual([failed.code, failed.status, failed.reason], ['daily-limit', 429, 'daily-limit']);
  await pass(60_000);
  assert.deepEqual(asked(), ['one']);
});

test('a Gemini clip refused ahead of time leaves the ready one playing, and nothing more is fetched ahead until the wait is over', async (t) => {
  const { say, answer, pass, asked, events } = await geminiReading(t);
  await say('speak', { text: 'one', prefetch: ['two', 'three'] });
  await answer(0, speech(5000));
  assert.equal(events('started').length, 1);
  await answer(1, tooFast('32s'));
  await say('prefetch', { texts: ['two', 'three'] });
  await pass(34_999);
  await say('prefetch', { texts: ['two'] });
  assert.deepEqual(asked(), ['one', 'two'], "what's left of the limit is for the clip being played");
  assert.equal(events('error').length, 0);

  // Needed now, it's asked for whatever was said before; so is the next one once the wait is over.
  await say('speak', { seq: 2, text: 'two' });
  assert.deepEqual(asked(), ['one', 'two', 'two']);
  await answer(2, speech(5000));
  assert.equal(events('started').length, 2);
  await pass(1);
  await say('prefetch', { texts: ['three'] });
  assert.deepEqual(asked(), ['one', 'two', 'two', 'three']);
});

test('a pause in fetching ahead is for the voice that asked for it', async (t) => {
  const { say, answer, asked } = await geminiReading(t);
  await say('prefetch', { texts: ['one'] });
  await answer(0, tooFast('32s'));
  await say('prefetch', { texts: ['two'] });
  assert.deepEqual(asked(), ['one']);
  await say('prefetch', { settings, texts: ['two'] });
  assert.deepEqual(asked(), ['one', 'two']);
});

test('playback catches up with a Gemini clip still being fetched ahead: refused then, it waits its turn', async (t) => {
  const { say, answer, pass, asked, events, statuses } = await geminiReading(t);
  await say('speak', { text: 'one', prefetch: ['two'] });
  await answer(0, speech(5000));
  await say('speak', { seq: 2, text: 'two' });
  assert.deepEqual(asked(), ['one', 'two'], 'the request on its way is shared');
  await answer(1, tooFast('32s'));
  assert.deepEqual(asked(), ['one', 'two', 'two']);
  await answer(2, tooFast('31s'));
  assert.equal(statuses().at(-1), 'Gemini asked for a pause of up to a minute…');
  await pass(35_000);
  await answer(3, speech(5000));
  assert.deepEqual(events('started').map(({ seq }) => seq), [1, 2]);
  assert.equal(events('error').length, 0);
});

test('moving on or stopping during a Gemini wait sends nothing more for the clip left behind', async (t) => {
  const { say, answer, pass, asked, events, pending } = await geminiReading(t);
  await say('speak', { text: 'one' });
  await answer(0, tooFast('32s'));
  await say('speak', { seq: 2, text: 'nine' });
  await answer(1, speech(5000));
  await pass(60_000);
  assert.deepEqual(asked(), ['one', 'nine']);
  assert.deepEqual(events('started').map(({ seq }) => seq), [2]);

  await say('speak', { seq: 3, text: 'ten' });
  await answer(2, tooFast('32s'));
  await say('stop');
  await pass(60_000);
  assert.deepEqual(asked(), ['one', 'nine', 'ten']);
  assert.equal(pending[2].signal.aborted, true);
  assert.equal(events('error').length, 0);
});

test('a Gemini clip left waiting is still fetched when playback is back on it, or it comes up next', async (t) => {
  const { say, answer, pass, asked, events } = await geminiReading(t);
  await say('speak', { text: 'one' });
  await answer(0, tooFast('32s'));
  await say('speak', { seq: 2, text: 'nine' });
  await say('speak', { seq: 3, text: 'one' });
  await pass(35_000);
  assert.deepEqual(asked(), ['one', 'nine', 'one']);
  await answer(2, speech(5000));
  assert.deepEqual(events('started').map(({ seq }) => seq), [3]);

  // Back one: the clip that was waiting is the next to play.
  await say('speak', { seq: 4, text: 'two' });
  await answer(3, tooFast('32s'));
  await say('speak', { seq: 5, text: 'one', prefetch: ['two'] });
  assert.equal(events('started').length, 2);
  await pass(35_000);
  assert.deepEqual(asked(), ['one', 'nine', 'one', 'two', 'two']);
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

test('headset buttons send explicit commands bound to the playing tab', async t => {
  const { actions, send, answer, ofType } = await reading(t);
  actions.play();
  assert.deepEqual(ofType('remote-control'), []);
  await send('speak', { settings, text: 'one' });
  await flush();
  await answer(0, wav(5000));
  actions.pause();
  actions.pause();
  actions.play();
  actions.nexttrack();
  actions.previoustrack();
  actions.stop();
  assert.deepEqual(ofType('remote-control').map(m => m.action), ['pause', 'pause', 'media-play', 'next', 'prev', 'stop']);
  assert.ok(ofType('remote-control').every(m => m.readingTab === 5));
});
