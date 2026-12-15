import { openReading } from '../src/reading-crypto.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { fingerprint, findPosition, pageKey, savePosition, loadPosition, clearPosition, removePosition, writePosition } from '../src/positions.js';

const s = (...texts) => texts.map((text) => ({ text }));
const memoryStorage = (initial = {}) => {
  const store = structuredClone(initial);
  return { store, get: async (key) => ({ [key]: structuredClone(store[key]) }), set: async (values) => Object.assign(store, structuredClone(values)) };
};

test('fingerprints ignore case, spacing and punctuation, and differ for different sentences', () => {
  assert.equal(fingerprint('Boats left early.'), fingerprint('  boats LEFT early!'));
  assert.notEqual(fingerprint('Boats left early.'), fingerprint('Boats left late.'));
});

test('positions ignore article anchors, keep Gmail routes and use the book on Kindle', () => {
  assert.equal(pageKey(new URL('https://example.com/a?id=1#part'), null), 'https://example.com/a?id=1');
  for (const thread of ['threadA', 'threadB']) {
    const url = `https://mail.google.com/mail/u/0/#inbox/${thread}`;
    assert.equal(pageKey(new URL(url)), url);
  }
  assert.equal(pageKey(new URL('https://read.amazon.in/?asin=B0X'), 'B0X'), 'kindle:B0X');
});

test('the saved sentence is found by fingerprint, nearest the saved index', () => {
  const sentences = s('Chorus.', 'Verse one.', 'Chorus.', 'Verse two.', 'Chorus.');
  const saved = { sentence: fingerprint('Chorus.'), index: 3 };
  assert.equal(findPosition(sentences, saved), 2);
  assert.equal(findPosition(sentences, { sentence: fingerprint('Gone.'), index: 1 }), -1);
  assert.equal(findPosition(sentences, { sentence: fingerprint('Gone.'), index: 1 }, { allowIndex: true }), 1, 'websites fall back to the index');
  assert.equal(findPosition(sentences, null), -1);
});

test('positions are saved, loaded, cleared and capped at 200 pages', async () => {
  const storage = memoryStorage();
  const sentences = s('One.', 'Two.', 'Three.');
  await savePosition(storage, 'page-a', sentences, 1);
  assert.deepEqual((({ sentence, index }) => ({ sentence, index }))(await loadPosition(storage, 'page-a')), { sentence: fingerprint('Two.'), index: 1 });
  assert.equal(JSON.stringify(storage.store).includes('Two'), false, 'sentence text is not stored');
  await clearPosition(storage, 'page-a');
  assert.equal(await loadPosition(storage, 'page-a'), null);
  for (let i = 0; i < 205; i++) await savePosition(storage, `page-${i}`, sentences, 0);
  assert.equal(Object.keys(await openReading('positions', storage.store.positions)).length, 200);
});

test('concurrent saves and removals from different tabs keep every change', async () => {
  for (const removeFirst of [true, false]) {
    const storage = memoryStorage();
    const save = (key) => savePosition(storage, key, s('Test.'), 0);
    await save('a');
    const remove = () => removePosition(storage, 'a');
    await Promise.all(removeFirst ? [remove(), save('b')] : [save('b'), remove()]);
    await Promise.all([save('c'), save('d')]);
    assert.deepEqual(Object.keys(await openReading('positions', storage.store.positions)).sort(), ['b', 'c', 'd']);
  }
});

// --- In the page: a web article ---

const bundle = (await build({ entryPoints: ['src/content.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116' })).outputFiles[0].text;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function article(storage, url = 'https://example.com/article#intro') {
  const dom = new JSDOM('<!doctype html><html><head></head><body><p>Boats left early. Gulls stayed behind. Wind rose by noon. Rain came later.</p></body></html>', {
    url, runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window } = dom;
  const listeners = new Set();
  const messages = [];
  window.structuredClone = structuredClone;
  window.CSS = { highlights: new Map() };
  window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
  window.Range.prototype.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 10, right: 200, width: 190, height: 20 });
  window.Range.prototype.getClientRects = () => [window.Range.prototype.getBoundingClientRect()];
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) { return attachShadow.call(this, { ...options, mode: 'open' }); };
  window.chrome = {
    runtime: {
      id: 'narro',
      onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === 'read-position') return loadPosition(storage, message.key);
        if (message.type === 'write-position') return { changed: await writePosition(storage, message.key, message.entry) };
        return { ok: true };
      },
    },
    storage: { local: storage, onChanged: { addListener() {} } },
  };
  window.eval(bundle);
  const message = (value) => {
    let reply;
    for (const listener of listeners) listener(value, {}, result => { reply = result; });
    return reply;
  };
  const speaks = () => messages.filter((m) => m.type === 'speak');
  const info = () => window.document.getElementById('ai-reader-host').shadowRoot.querySelector('.info .text').textContent;
  return { dom, message, speaks, info };
}

test('a local file keeps an old position only when both sentence count and text agree', async t => {
  const legacy = 'reader:' + 'b'.repeat(32);
  const key = 'reader:' + 'a'.repeat(32);
  for (const [sentenceCount, text, matches] of [[4, 'Wind rose by noon.', true], [5, 'Wind rose by noon.', false], [4, 'Different.', false]]) {
    const positions = { [legacy]: { index: 2, sentence: fingerprint(text), sentenceCount, time: Date.now() } };
    const storage = memoryStorage({ settings: { engine: 'system' }, positions });
    const page = article(storage, 'chrome-extension://narro/reader.html?open');
    t.after(() => page.dom.window.close());
    Object.assign(page.dom.window.document.documentElement.dataset, { narroDocKey: key, narroLegacyDocKey: legacy });
    page.message({ type: 'control', action: 'toggle' });
    await t.waitFor(() => assert.equal(page.speaks().length, 1));
    assert.equal(page.speaks()[0].text, matches ? text : 'Boats left early.');
    await t.waitFor(async () => {
      assert.equal((await loadPosition(storage, key))?.index, matches ? 2 : 0);
      assert.equal(!!await loadPosition(storage, legacy), !matches);
    });
  }
});

test('a queued start cannot read a different route in the same document', async t => {
  const p = article(memoryStorage({ settings: { engine: 'system' } }));
  t.after(() => p.dom.window.close());
  const expectedUrl = p.dom.window.location.href;
  p.dom.window.history.pushState({}, '', '/inbox');
  const start = () => p.message({ type: 'control', action: 'start', expectedUrl });
  assert.equal(start().code, 'page-changed');
  assert.equal(p.speaks().length, 0);
  p.dom.window.history.pushState({}, '', '/article#second');
  assert.equal(start().ok, true);
  await t.waitFor(() => assert.equal(p.speaks().length, 1));
});

test('a recent item can resume a paused page but never start it or read a different route', async t => {
  const p = article(memoryStorage({ settings: { engine: 'system' } }));
  t.after(() => p.dom.window.close());
  const expectedUrl = p.dom.window.location.href;
  const resume = () => p.message({ type: 'control', action: 'resume-recent', expectedUrl });
  assert.equal(resume().code, 'reading-changed');
  assert.equal(p.speaks().length, 0);
  p.message({ type: 'control', action: 'toggle' });
  await t.waitFor(() => assert.equal(p.speaks().length, 1));
  assert.equal(resume().code, 'reading-changed');
  p.message({ type: 'control', action: 'pause' });
  p.dom.window.history.pushState({}, '', '/other');
  assert.equal(resume().code, 'reading-changed');
  p.dom.window.history.pushState({}, '', '/article#other');
  assert.equal(resume().ok, true);
  assert.equal(resume().code, 'reading-changed');
  await t.waitFor(() => assert.equal(p.speaks().length, 2));
});

test('reading resumes where it stopped on the page, and finishing clears it', async () => {
  const storage = memoryStorage({ settings: { engine: 'system' } });
  let page = article(storage);
  page.message({ type: 'control', action: 'toggle' });
  await wait(50);
  let spoken = page.speaks().at(-1);
  page.message({ type: 'tts-event', event: 'ended', seq: spoken.seq });
  await wait(20);
  spoken = page.speaks().at(-1);
  page.message({ type: 'tts-event', event: 'ended', seq: spoken.seq });
  await wait(20);
  assert.equal(page.speaks().at(-1).text, 'Wind rose by noon.');
  page.message({ type: 'control', action: 'stop' });
  page.dom.window.close();

  // Later: the same page (different #fragment) resumes at the saved sentence.
  page = article(storage);
  page.message({ type: 'control', action: 'toggle' });
  await wait(50);
  assert.equal(page.speaks().at(-1).text, 'Wind rose by noon.');
  await wait(400); // status text is coalesced and cross-faded
  assert.equal(page.info(), 'Resuming where you left off');

  // Read to the end: the saved position is cleared.
  for (let i = 0; i < 2; i++) {
    page.message({ type: 'tts-event', event: 'ended', seq: page.speaks().at(-1).seq });
    await wait(20);
  }
  assert.equal(await loadPosition(storage, 'https://example.com/article'), null);
  page.message({ type: 'control', action: 'stop' });
  page.dom.window.close();
});
