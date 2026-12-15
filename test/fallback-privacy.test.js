import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome } from './helpers/fake-chrome.js';
import { fakeIndexedDB } from './fake-chrome.js';
import { exportReceipt, authorizeClip } from '../src/export-authority.js';
import { quoteExport } from '../src/export-quote.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { setServerCost } from '../src/local-profiles.js';
import { fallbackQuestion } from '../src/fallback.js';

// Drive the real worker. Treat every speech/cache command to the fake offscreen
// provider and every call to Chrome TTS as disclosure, even on a cache hit.
const fake = fakeChrome();
const { chrome, send, senders, runtimeMessages, spoken, sentToTabs } = fake;
const { local, session } = chrome.storage;
const tab = senders.tab(7);
const network = [];
const server = { id: 'mock', name: 'Test server', baseUrl: 'https://speech.example:8443/v1', model: 'kokoro', voice: 'af_heart' };
setServerCost(server, 'free');
const custom = { engine: 'localServer', profile: 'mock', options: {} };
const system = { engine: 'system', options: {} };
const config = (...fallbacks) => ({
  engine: 'kokoro', fallbacks, localServerProfiles: [server], activeLocalProfile: server.id,
  fallbackPrefs: { askPaid: false, notify: false, goBack: 'manual' },
});
const read = (msg, fallbackScope = 'first') => send({ ...msg, fallbackScope }, tab);
const speak = (seq, scope) => read({ type: 'speak', text: 'Example sentence.', prefetch: ['Next sentence.'], seq }, scope);
const decide = (ask, choice, scope) => read({ type: 'fallback-decision', ask, choice }, scope);
const speculative = async (scope) => {
  await read({ type: 'cached', texts: ['Cached?'] }, scope);
  await read({ type: 'prefetch', texts: ['Upcoming.'] }, scope);
};
const requests = () => runtimeMessages.filter(m => ['speak', 'prefetch', 'cached'].includes(m.cmd));
function nothingSent() {
  assert.deepEqual(requests(), []);
  assert.deepEqual(spoken, []);
  assert.deepEqual(network, []);
}

before(async () => {
  globalThis.chrome = chrome;
  globalThis.location = fake.location;
  globalThis.indexedDB = fakeIndexedDB();
  await local.set({ readingDataVersion: 1 });
  globalThis.fetch = async () => {
    network.push('unexpected fetch');
    throw new Error('Network disabled');
  };
  await import('../src/background.js');
});

beforeEach(async () => {
  await session.remove(['readerTab', 'readingFallback', 'readingSpeech']);
  runtimeMessages.length = spoken.length = sentToTabs.length = network.length = 0;
});

async function failure(t, seq = 1) {
  await speak(seq);
  assert.equal(requests().at(-1).settings.engine, 'kokoro');
  runtimeMessages.length = 0;
  await send({ type: 'tts-event', target: 'background', tabId: 7, seq, event: 'error', reason: 'unavailable' }, senders.offscreen);
  await t.waitFor(() => assert.equal(sentToTabs.at(-1)?.msg.seq, seq));
  const question = sentToTabs.at(-1).msg;
  assert.equal(question.event, 'fallback-ask');
  return question;
}

for (const [label, target, recipient] of [
  ['changeable default', system, /default system speech service.*default can change/],
  ['named system voice', { engine: 'system', options: { voiceName: 'Mock Online' } }, /Mock Online.*provider/],
  ['free custom server', custom, /speech\.example:8443/],
]) {
  test(`${label} waits for sharing consent even with price prompts and notices off`, async t => {
    await local.set({ settings: config(target) });
    const question = await failure(t);
    assert.equal(question.tier, 'free');
    const { body } = fallbackQuestion(question);
    assert.match(body, recipient);
    assert.match(body, /message or document text.*upcoming passages/);
    assert.doesNotMatch(body, /cost|charge|price/);
    await speculative();
    nothingSent();
    assert.equal((await decide(question.ask, 'skip')).event, 'error');
    assert.equal((await decide(question.ask, 'use')).event, 'fallback-void');
    nothingSent();

    const again = await failure(t, 2);
    assert.equal((await decide(again.ask, 'use', 'different')).event, 'fallback-void');
    await speculative();
    nothingSent();
    assert.equal((await decide(again.ask, 'use')).event, 'fallback');
    await speak(3);
    await speculative();
    if (target.engine === 'system') {
      assert.equal(spoken.length, 1);
      assert.equal(spoken[0].options.voiceName, target.options.voiceName);
      assert.deepEqual(requests(), []);
    } else {
      assert.deepEqual(requests().map(m => m.cmd), ['speak', 'cached', 'prefetch']);
      assert.ok(requests().every(m => m.settings.localServer.baseUrl === server.baseUrl));
      assert.deepEqual(requests()[0].prefetch, ['Next sentence.']);
    }
    assert.deepEqual(network, []);
    runtimeMessages.length = spoken.length = 0;
    // Same tab, a fresh reading even if Stop was overtaken.
    await speculative('second');
    await speak(4, 'second');
    assert.deepEqual(requests().map(m => m.settings.engine), ['kokoro', 'kokoro', 'kokoro']);
    assert.deepEqual(spoken, []);
    await read({ type: 'stop' });
    assert.equal(session.peek('readingFallback'), undefined);
  });
}

test('skipping a system voice still requires consent for the next server and a changed endpoint voids it', async t => {
  const settings = config(system, custom);
  await local.set({ settings });
  const first = await failure(t);
  const second = await decide(first.ask, 'skip');
  assert.equal(second.event, 'fallback-ask');
  assert.equal(second.receiver, 'speech.example:8443');
  await speculative();
  await local.set({ settings: { ...settings, localServerProfiles: [{ ...server, baseUrl: 'https://other.example/v1' }] } });
  assert.equal((await decide(second.ask, 'use')).event, 'fallback-void');
  nothingSent();
});

test('automatic chat cannot prefetch through a remote primary or activate its backups on failure', async t => {
  await local.set({ settings: { ...config(custom), engine: 'openai' } });
  await read({ type: 'speak', localChat: 'local', text: 'Synthetic chat.', seq: 1 });
  assert.equal(requests().at(-1).settings.engine, 'kokoro');
  runtimeMessages.length = 0;
  await speculative();
  await send({ type: 'tts-event', target: 'background', tabId: 7, seq: 1, event: 'error', reason: 'unavailable' }, senders.offscreen);
  await t.waitFor(() => assert.equal(sentToTabs.at(-1)?.msg.event, 'error'));
  assert.equal(session.peek('readingFallback'), undefined);
  nothingSent();
});

test('an export stays bound to its quoted voice regardless of a manual backup approval', async t => {
  const settings = { ...structuredClone(DEFAULT_SETTINGS), ...config(custom) };
  await local.set({ settings });
  const question = await failure(t);
  assert.equal((await decide(question.ask, 'use')).event, 'fallback');
  const receipt = await exportReceipt(settings, quoteExport(settings, ['Example.']), 'example');
  const deps = { getSettings: async () => settings, hydrate: async voice => voice, priceTable: async () => ({}) };
  const speech = await authorizeClip(receipt, deps);
  assert.equal(speech.engine, 'kokoro');
  assert.equal(speech.fallbacks, undefined);
  await assert.rejects(authorizeClip(receipt, {
    ...deps, getSettings: async () => ({ ...settings, engine: 'localServer', localServer: server }),
  }), { code: 'stale-quote' });
  nothingSent();
});
