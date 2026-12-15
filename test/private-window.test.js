// Synthetic tabs only. Run the real worker and, for metadata, the offscreen player
// with stand-ins for audio, Media Session and every fetch.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeChrome } from './helpers/fake-chrome.js';
import { fakeIndexedDB } from './fake-chrome.js';
import { createMessageExportClient } from '../src/export-client.js';

const { chrome, location, send, senders, runtimeMessages } = fakeChrome();
const { local, session } = chrome.storage;
const hidden = { id: 8, incognito: true, title: 'Synthetic private title', url: 'https://private.example.test/story' };
const regular = { id: 9, incognito: false, title: 'Ordinary article', url: 'https://public.example.test/story' };
const from = (tab) => ({ ...senders.tab(tab.id), tab, url: tab.url });

before(async () => {
  Object.assign(globalThis, { chrome, location, indexedDB: fakeIndexedDB() });
  await local.set({ readingDataVersion: 1, settings: { engine: 'kokoro' } });
  globalThis.fetch = async (url) => {
    if (url === chrome.runtime.getURL('models.json')) return new Response(readFileSync(new URL('../src/models.json', import.meta.url)));
    if (url === 'icons/icon-128.png') return new Response();
    if (url === 'http://localhost:8880/v1/audio/speech') return new Response('synthetic audio', { headers: { 'Content-Type': 'audio/mpeg' } });
    throw new Error('Unexpected fetch');
  };
  chrome.tabs.get = async (id) => {
    if (id === hidden.id) return hidden;
    if (id === regular.id) return regular;
    throw new Error('Tab closed');
  };
  await import('../src/background.js');
});

test('private placement stays in the document, including presets and resets on a site with a regular placement', async () => {
  const save = (tab, placement) => send({ type: 'save-player-placement', placement }, from(tab));
  const load = (tab) => send({ type: 'player-placement' }, from(tab));
  const spot = { cx: 0.3, cy: 0.5 };
  await save(regular, spot);
  const saved = local.peek('playerPlacements');
  assert.deepEqual((await load(regular)).placement, spot);
  for (const tab of [hidden, { ...hidden, url: regular.url }]) {
    assert.deepEqual(await load(tab), { placement: null, shared: null });
    for (const placement of [spot, { ...spot, preset: 'bottom-center' }, null]) {
      await save(tab, placement);
      assert.deepEqual(local.peek('playerPlacements'), saved);
    }
  }
});

test('private exports are denied before extraction, preserving an existing ordinary quote and cancellation', async (t) => {
  const messages = t.mock.method(chrome.tabs, 'sendMessage', async (id, msg) =>
    msg.type === 'ping' ? { pong: true } : { sentences: [{ text: 'An ordinary article.' }] });
  const scripts = t.mock.method(chrome.scripting, 'executeScript');
  const options = (msg) => send(msg, senders.options);
  const client = createMessageExportClient({ runtime: { sendMessage: options } });
  const { quote } = await client.quote({ tabId: regular.id });
  assert.ok(quote?.id);
  const saved = session.peek('exportQuote');
  assert.equal(saved.id, quote.id);
  assert.equal((await client.quote({ tabId: hidden.id })).code, 'private-export');
  assert.equal((await client.quote({ tabId: 404 })).code, 'unreadable');
  const sentences = [{ text: 'Private sentences.' }];
  assert.equal((await options({ type: 'export-quote', tabId: hidden.id, sentences })).code, 'private-export');
  const sender = { ...senders.options, tab: hidden };
  for (const msg of [{ type: 'export-quote', sentences }, { type: 'export-quote', remainderOf: 'old' },
    { type: 'export-start', quoteId: quote.id }]) {
    assert.equal((await send(msg, sender)).code, 'private-export');
  }
  assert.deepEqual(messages.mock.calls.map(({ arguments: [id, msg] }) => [id, msg.type]),
    [[regular.id, 'ping'], [regular.id, 'reading-sentences']]);
  assert.equal(scripts.mock.callCount(), 0);
  assert.deepEqual(session.peek('exportQuote'), saved);
  assert.equal(session.peek('exportFiles'), undefined);
  assert.ok(!runtimeMessages.some((msg) => msg.cmd?.startsWith('export-')));
  await client.dismiss(quote);
  assert.equal(session.peek('exportQuote'), undefined);
});

test('reader state and Media Session use the same safe title through play, resume and a voice change', async (t) => {
  const titles = [];
  globalThis.Audio = class { async play() {} pause() {} removeAttribute(key) { delete this[key]; } };
  globalThis.MediaMetadata = class { constructor({ title }) { titles.push(title); } };
  Object.defineProperty(navigator, 'mediaSession', { value: { setActionHandler() {}, setPositionState() {} }, configurable: true });
  await import('../src/offscreen.js');
  const worker = { id: chrome.runtime.id, url: chrome.runtime.getURL('background.js') };
  t.mock.method(chrome.runtime, 'sendMessage', async (msg) => {
    runtimeMessages.push(msg);
    if (msg.target === 'offscreen') return send(msg, worker);
    if (msg.type === 'budget-check') return { allow: true };
    return { ok: true };
  });
  const voice = (name) => local.set({ settings: { engine: 'localServer', localServer: {
    baseUrl: 'http://localhost:8880/v1', model: 'test', voice: name,
  } } });
  const play = async (tab, seq, type = 'speak') => {
    const title = tab.incognito ? 'Private page' : tab.title;
    const count = titles.length;
    await send({ type: 'reader-state', status: 'playing' }, from(tab));
    assert.equal(session.peek('readerState').title, title);
    const result = await send({ type, seq, text: 'Example text.' }, from(tab));
    assert.ok(type === 'resume' ? result.resumed : result.ok, JSON.stringify(result));
    assert.equal(runtimeMessages.findLast((msg) => msg.cmd === 'speak').title, title);
    await t.waitFor(() => assert.ok(titles.length > count), { timeout: 1500 });
    assert.deepEqual(titles.slice(count), ['Tellry: ' + title]);
  };
  await voice('first');
  await play(hidden, 1);
  await send({ type: 'pause' }, from(hidden));
  await play(hidden, 1, 'resume');
  await voice('second');
  await play(hidden, 2);
  await play(regular, 3);
  await send({ type: 'stop' }, from(regular));
  assert.ok(!JSON.stringify(runtimeMessages).includes(hidden.title));
});
