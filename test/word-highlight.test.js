import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { wordSpans } from '../src/word-timing.js';
import { renderDoc } from '../src/reader-doc.js';
import { positionEntry } from '../src/positions.js';

// The content script as it ships, in a page, with the extension's messaging faked: what it would
// send to the service worker is recorded, and the player's events are delivered as Chrome would.
const bundle = (await build({ entryPoints: ['src/content.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116' })).outputFiles[0].text;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (const end = Date.now() + 5000; !check();) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await wait(10);
  }
}

const SENTENCES = ['One sentence here.', 'Then a second.', 'A third follows.', 'The fourth one.', 'And the fifth, last.'];

function fixture(settings, { bodyStyle = '', url = 'https://example.com/article', loading = false, body = `<p>${SENTENCES.join(' ')}</p>` } = {}) {
  const dom = new JSDOM(`<!doctype html><html lang="en"${loading ? ' data-narro-loading' : ''}><head></head><body style="${bodyStyle}">${body}</body></html>`, {
    url, runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window } = dom;
  const listeners = new Set();
  const changeListeners = new Set();
  const messages = [];
  window.structuredClone = structuredClone;
  // Media queries, none matching, that a test can change (as the system's settings would).
  const queries = new Map();
  window.matchMedia = (query) => {
    if (!queries.has(query)) {
      const listeners = new Set();
      queries.set(query, { matches: false, media: query, listeners, addEventListener: (_, listener) => listeners.add(listener), removeEventListener: (_, listener) => listeners.delete(listener) });
    }
    return queries.get(query);
  };
  const media = (query, matches) => {
    const list = window.matchMedia(query);
    list.matches = matches;
    for (const listener of list.listeners) listener({ matches, media: query });
  };
  window.CSS = { highlights: new Map() };
  // A highlight holds a set of ranges (in insertion order, as Chrome's does).
  window.Highlight = class {
    constructor(...ranges) { this.ranges = ranges; }
    add(range) { if (!this.ranges.includes(range)) this.ranges.push(range); return this; }
    delete(range) { const at = this.ranges.indexOf(range); if (at >= 0) this.ranges.splice(at, 1); return at >= 0; }
  };
  window.Range.prototype.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 10, right: 200, width: 190, height: 20 });
  window.Range.prototype.getClientRects = () => [window.Range.prototype.getBoundingClientRect()];
  window.chrome = {
    runtime: {
      id: 'narro',
      onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
      sendMessage: async (message) => { messages.push(message); return message.type === 'cached' ? { index: -1 } : { ok: true }; },
      connect: () => ({ onDisconnect: { addListener() {} } }),
    },
    storage: {
      local: { get: async () => ({ settings }), set: async () => {} },
      onChanged: { addListener: (listener) => changeListeners.add(listener) },
    },
  };
  window.eval(bundle);
  const event = (value) => { for (const listener of listeners) listener({ type: 'tts-event', ...value }, {}, () => {}); };
  const control = (action) => { for (const listener of listeners) listener({ type: 'control', action }, {}, () => {}); };
  const spoken = () => messages.filter((m) => m.type === 'speak');
  const shown = (name) => window.CSS.highlights.get(name)?.ranges[0]?.toString() ?? null;
  const css = () => [...window.document.querySelectorAll('style')].map((style) => style.textContent).join(' ');
  // Any message, as Chrome delivers it; resolves to the first answer (or undefined).
  const deliver = (message) => new Promise((resolve) => {
    for (const listener of listeners) listener(message, {}, resolve);
    setTimeout(resolve, 50);
  });
  // The settings changed on the settings page: stored, then announced, as Chrome does.
  const change = (next) => {
    const oldValue = settings;
    settings = next;
    for (const listener of changeListeners) listener({ settings: { oldValue, newValue: next } }, 'local');
  };
  return { dom, window, messages, event, control, spoken, shown, css, change, media, deliver };
}

// A clip's word timings as the offscreen document sends them: a word every `step` seconds.
function timingsFor(text, step = 0.5, source = 'estimate') {
  return { source, words: wordSpans(text, 'en').map((word, i) => ({ ...word, time: i * step, endTime: i * step + step * 0.8 })) };
}

const OPENAI = { engine: 'openai', openai: { model: 'gpt-4o-mini-tts' } };

test('with word highlighting on, the word being spoken is marked as the clip plays, and the sentence follows the words', async () => {
  const page = fixture({ ...OPENAI, highlightWords: true });
  try {
    await until(() => page.css().includes('::highlight(ai-reader-word)'), 'the word style');
    page.control('toggle');
    await until(() => page.spoken().length === 1, 'the first clip');
    let speak = page.spoken()[0];
    assert.equal(speak.text, 'One sentence here.');
    page.event({ event: 'started', seq: speak.seq });
    page.event({ event: 'words', seq: speak.seq, ...timingsFor(speak.text) });
    page.event({ event: 'progress', seq: speak.seq, time: 0.6, duration: 1.5 });
    assert.equal(page.shown('ai-reader-word'), 'sentence');
    page.event({ event: 'progress', seq: speak.seq, time: 1.1, duration: 1.5 });
    assert.equal(page.shown('ai-reader-word'), 'here');

    // On to a clip holding several sentences (after the two quick single-sentence starts).
    page.event({ event: 'ended', seq: speak.seq });
    await until(() => page.spoken().length === 2, 'the second clip');
    page.event({ event: 'ended', seq: page.spoken()[1].seq });
    await until(() => page.spoken().length === 3, 'the third clip');
    speak = page.spoken()[2];
    assert.equal(speak.text, 'A third follows. The fourth one.', 'a regular clip of two sentences');
    page.event({ event: 'started', seq: speak.seq });
    page.event({ event: 'words', seq: speak.seq, ...timingsFor(speak.text, 0.5, 'provider') });
    assert.equal(page.shown('ai-reader-word'), null, 'nothing until the clip reports where it is');
    page.event({ event: 'progress', seq: speak.seq, time: 0.6, duration: 3 });
    assert.equal(page.shown('ai-reader-word'), 'third');
    assert.equal(page.shown('ai-reader-sentence'), 'A third follows.');
    // "fourth" is the 5th word of the clip, in its second sentence; by the fraction of the clip
    // played (2.1 of 3 s) the sentence would have moved too, but it follows the word.
    page.event({ event: 'progress', seq: speak.seq, time: 2.1, duration: 3 });
    assert.equal(page.shown('ai-reader-word'), 'fourth');
    assert.equal(page.shown('ai-reader-sentence'), 'The fourth one.', 'the sentence highlight moved with the word');

    page.control('stop');
    assert.equal(page.shown('ai-reader-word'), null, 'stopping clears the word');
  } finally {
    page.dom.window.close();
  }
});

test("with word highlighting off, no word is marked and the sentence follows the clip's progress", async () => {
  const page = fixture(OPENAI);
  try {
    page.control('toggle');
    await until(() => page.spoken().length === 1, 'the first clip');
    const { seq, text } = page.spoken()[0];
    page.event({ event: 'started', seq });
    page.event({ event: 'words', seq, ...timingsFor(text) });
    page.event({ event: 'progress', seq, time: 0.6, duration: 1.5 });
    assert.equal(page.shown('ai-reader-word'), null);
    assert.ok(!page.css().includes('ai-reader-word'), 'no word style');

    // Turned on in settings while reading: from the next report on.
    page.change({ ...OPENAI, highlightWords: true });
    await until(() => page.css().includes('::highlight(ai-reader-word)'), 'the word style');
    page.event({ event: 'progress', seq, time: 1.1, duration: 1.5 });
    assert.equal(page.shown('ai-reader-word'), 'here');
    // And off again: the mark goes at once.
    page.change(OPENAI);
    await until(() => !page.css().includes('ai-reader-word'), 'the word style gone');
    assert.equal(page.shown('ai-reader-word'), null);
  } finally {
    page.dom.window.close();
  }
});

test('timings for an earlier clip, and malformed ones, are ignored', async () => {
  const page = fixture({ ...OPENAI, highlightWords: true });
  try {
    page.control('toggle');
    await until(() => page.spoken().length === 1, 'the first clip');
    const { seq, text } = page.spoken()[0];
    page.event({ event: 'started', seq });
    page.event({ event: 'words', seq: seq - 1, ...timingsFor(text) });
    page.event({ event: 'progress', seq, time: 0.6, duration: 1.5 });
    assert.equal(page.shown('ai-reader-word'), null);
    page.event({ event: 'words', seq, source: 'estimate', words: [[0, 3, 'x', 1], { start: 'a', end: 3, time: 0 }, { start: 4, end: 2, time: 0 }] });
    page.event({ event: 'progress', seq, time: 0.7, duration: 1.5 });
    assert.equal(page.shown('ai-reader-word'), null, 'malformed timings are dropped');
  } finally {
    page.dom.window.close();
  }
});

test("a system voice's word events move the word mark exactly", async () => {
  const page = fixture({ engine: 'system', highlightWords: true });
  try {
    page.control('toggle');
    await until(() => page.spoken().length === 1, 'the first sentence');
    const { seq } = page.spoken()[0];
    page.event({ event: 'started', seq });
    page.event({ event: 'words', seq, source: 'live', words: [] });
    page.event({ event: 'word', seq, start: 0, end: 3 });
    assert.equal(page.shown('ai-reader-word'), 'One');
    page.event({ event: 'word', seq, start: 4, end: 12 });
    assert.equal(page.shown('ai-reader-word'), 'sentence');
    page.event({ event: 'word', seq, start: 13, end: 17 });
    assert.equal(page.shown('ai-reader-word'), 'here');
    page.event({ event: 'word', seq, start: 'x', end: 2 });
    assert.equal(page.shown('ai-reader-word'), 'here', 'a malformed word changes nothing');
  } finally {
    page.dom.window.close();
  }
});

test('the colours chosen for the sentence, paragraph and word are what the page shows', async () => {
  const page = fixture({ engine: 'system', highlightWords: true, display: { sentence: 'blue', paragraph: 'none', word: 'pink' } });
  try {
    await until(() => page.css().includes('rgb(201, 226, 255)'), 'the blue sentence');
    assert.ok(page.css().includes('::highlight(ai-reader-word) { background-color: rgb(255, 140, 186); color: #111; }'));
    assert.ok(!page.css().includes('ai-reader-block'), 'no paragraph tint');
    page.control('toggle');
    await until(() => page.spoken().length === 1, 'the first sentence');
    page.event({ event: 'started', seq: page.spoken()[0].seq });
    assert.equal(page.shown('ai-reader-sentence'), 'One sentence here.');
    assert.equal(page.window.CSS.highlights.has('ai-reader-block'), false, "the paragraph isn't marked");
    page.change({ engine: 'system', display: { sentence: 'blue', paragraph: 'grey' } });
    await until(() => page.window.CSS.highlights.has('ai-reader-block'), 'the paragraph marked, while reading');
    assert.ok(page.css().includes('::highlight(ai-reader-block) { background-color: rgba(160, 160, 160, 0.22); }'));
  } finally {
    page.dom.window.close();
  }
});

test('the rest of the text is faded while a sentence is read, and the ruler follows the words', async () => {
  const page = fixture({ ...OPENAI, highlightWords: true, display: { dim: true, ruler: true } },
    { bodyStyle: 'color: rgb(34, 34, 34); background-color: rgb(250, 250, 245)' });
  const faded = () => page.window.CSS.highlights.get('ai-reader-dim-0')?.ranges.map(String) ?? [];
  try {
    await until(() => page.css().includes('::highlight(ai-reader-word)'), 'the settings read');
    page.control('toggle');
    await until(() => page.spoken().length === 1, 'the first clip');
    const speak = page.spoken()[0];
    page.event({ event: 'started', seq: speak.seq });
    assert.deepEqual(faded(), SENTENCES.slice(1), 'every other sentence faded');
    // Faded from the text's own colour towards the background behind it.
    assert.ok(page.css().includes('::highlight(ai-reader-dim-0) { color: color-mix(in srgb, rgb(34, 34, 34) 55%, rgb(250, 250, 245)); }'));
    const ruler = page.window.document.querySelector('[data-narro-ruler]');
    assert.ok(ruler, 'the ruler is on the page');
    assert.equal(ruler.getAttribute('aria-hidden'), 'true', 'and hidden from screen readers');

    page.event({ event: 'ended', seq: speak.seq });
    await until(() => page.spoken().length === 2, 'the second clip');
    page.event({ event: 'started', seq: page.spoken()[1].seq });
    assert.deepEqual(faded(), [SENTENCES[2], SENTENCES[3], SENTENCES[4], SENTENCES[0]], 'the first back among the faded, the second out');

    // The page turns dark with the system: the fading is mixed from its new colours.
    page.window.document.body.style.cssText = 'color: rgb(230, 230, 230); background-color: rgb(20, 20, 20)';
    page.media('(prefers-color-scheme: dark)', true);
    assert.ok(page.css().includes('::highlight(ai-reader-dim-0) { color: color-mix(in srgb, rgb(230, 230, 230) 55%, rgb(20, 20, 20)); }'), page.css());
    assert.deepEqual(faded(), [SENTENCES[0], SENTENCES[2], SENTENCES[3], SENTENCES[4]], 'the same sentences faded');

    // A contrast theme: no fading (it would look like the sentence's mark).
    page.media('(forced-colors: active)', true);
    assert.equal(page.window.CSS.highlights.has('ai-reader-dim-0'), false);
    assert.equal(page.window.CSS.highlights.has('ai-reader-block'), false);
    page.media('(forced-colors: active)', false);

    // Turned off in settings: no more fading, at once.
    page.change({ ...OPENAI, display: { dim: false, ruler: false } });
    await until(() => !page.window.CSS.highlights.has('ai-reader-dim-0'), 'the fading gone');
    assert.ok(!page.css().includes('ai-reader-dim'));
  } finally {
    page.dom.window.close();
  }
});

test("in Tellry's reader page, the player's events for the service worker aren't taken as this page's", async () => {
  // Tellry's own pages hear what the others send: the player's events go to the service worker
  // (target: 'background') for whichever tab is reading, which may number its clips the same.
  const page = fixture(OPENAI);
  try {
    page.control('toggle');
    await until(() => page.spoken().length === 1, 'the first clip');
    const { seq } = page.spoken()[0];
    page.event({ event: 'started', seq });
    await page.deliver({ target: 'background', type: 'tts-event', tabId: 99, seq, event: 'ended' });
    await page.deliver({ target: 'background', type: 'tts-event', tabId: 99, seq, event: 'progress', time: 9, duration: 9 });
    await wait(50);
    assert.equal(page.spoken().length, 1, 'no next clip asked for');
    assert.equal(page.shown('ai-reader-sentence'), 'One sentence here.');
    assert.equal(await page.deliver({ target: 'offscreen', type: 'ping' }), undefined, 'nor anything else sent elsewhere');
    // Sent to this tab by the service worker: this page's own.
    page.event({ event: 'ended', seq });
    await until(() => page.spoken().length === 2, 'the next clip');
  } finally {
    page.dom.window.close();
  }
});

test('the page hands its text to the reader view as plain blocks, and says whether text is selected', async () => {
  const page = fixture({ engine: 'openai' });
  // (Made in the page's own world: compared as plain values.)
  const plain = async (answer) => JSON.parse(JSON.stringify(await answer));
  try {
    assert.deepEqual(await plain(page.deliver({ type: 'reader-text' })), {
      url: 'https://example.com/article', title: '', lang: 'en', blocks: [{ kind: 'p', text: SENTENCES.join(' ') }], truncated: false,
    });
    assert.deepEqual(await plain(page.deliver({ type: 'ping' })), { pong: true, url: 'https://example.com/article', selection: false, words: 0, pdf: false });
    page.window.getSelection().selectAllChildren(page.window.document.querySelector('p'));
    const selected = await plain(page.deliver({ type: 'ping' }));
    assert.deepEqual([selected.selection, selected.words], [true, 16]);
  } finally {
    page.dom.window.close();
  }
});

test("a PDF in Chrome's viewer says so when its text is asked for, to show or to save as audio", async () => {
  const page = fixture({ engine: 'openai' }, { url: 'https://papers.example/report.pdf' });
  Object.defineProperty(page.window.document, 'contentType', { value: 'application/pdf' });
  const plain = async (answer) => JSON.parse(JSON.stringify(await answer));
  try {
    assert.deepEqual(await plain(page.deliver({ type: 'reader-text' })), { code: 'pdf', url: 'https://papers.example/report.pdf' });
    const sentences = await plain(page.deliver({ type: 'reading-sentences' }));
    assert.equal(sentences.code, 'pdf');
    assert.match(sentences.error, /reader view/);
    assert.equal((await plain(page.deliver({ type: 'ping' }))).pdf, true);
  } finally {
    page.dom.window.close();
  }
});

test("Tellry's own page still getting its text is read once the text is in; a site can't hold reading up the same way", async () => {
  // reader.html marks itself loading while its text comes; a queue's "start" can come before that.
  const own = fixture(OPENAI, { url: 'chrome-extension://narro/reader.html?doc=0123', loading: true });
  try {
    own.control('toggle');
    await wait(100);
    assert.equal(own.spoken().length, 0, 'nothing read while the text is still coming');
    own.window.document.body.innerHTML = '<p>The text arrived. It is read from here.</p>';
    own.window.document.documentElement.removeAttribute('data-narro-loading');
    await until(() => own.spoken().length === 1, 'the first clip');
    assert.equal(own.spoken()[0].text, 'The text arrived.');
  } finally {
    own.dom.window.close();
  }
  const site = fixture(OPENAI, { loading: true });
  try {
    site.control('toggle');
    await until(() => site.spoken().length === 1, "the site's first clip, straight away");
    assert.equal(site.spoken()[0].text, 'One sentence here.');
  } finally {
    site.dom.window.close();
  }
});

// --- The reading queue's part ------------------------------------------------------------------

test('Gmail switching threads before the last event stops playback and leaves both bookmarks alone', async (t) => {
  const url = 'https://mail.google.com/mail/u/0/#inbox/threadA';
  const next = url.replace('threadA', 'threadB');
  const page = fixture(OPENAI, { url, body: '<div class="a3s aiL"><p>Only in the first thread.</p></div>' });
  t.after(() => page.window.close());
  const { document, history, chrome } = page.window;
  const second = 'Resume the second thread here.';
  const saved = positionEntry([{ text: 'Opening.' }, { text: second }], 1);
  const send = chrome.runtime.sendMessage;
  chrome.runtime.sendMessage = async m => m.type === 'read-position' ? (m.key === next ? saved : null) : send(m);
  page.control('start');
  await until(() => page.spoken().length, 'first thread');
  const { seq } = page.spoken()[0];
  page.event({ event: 'started', seq });
  const before = page.messages.length;
  // No hashchange event yet, and the old thread is still in the DOM.
  history.pushState(null, '', next);
  page.event({ event: 'ended', seq });
  assert.ok(!page.messages.slice(before).some(m => ['reader-finished', 'write-position'].includes(m.type)));
  assert.equal(page.messages.filter(m => m.type === 'reader-state').at(-1).status, 'idle');
  assert.equal(page.shown('ai-reader-sentence'), null);
  document.querySelector('p').textContent = 'Opening. ' + second;
  page.control('start');
  await until(() => page.spoken().length === 2, 'second thread');
  assert.equal(page.spoken()[1].text, second);
  page.event({ event: 'ended', seq });
  assert.equal(page.shown('ai-reader-sentence'), second);
});

test('Gmail navigation cancels a pending clip before its cache lookup returns', async (t) => {
  const page = fixture(OPENAI, {
    url: 'https://mail.google.com/mail/u/0/#inbox/threadA', body: '<div class="a3s"><p>A private message.</p></div>',
  });
  t.after(() => page.window.close());
  const runtime = page.window.chrome.runtime;
  const send = runtime.sendMessage;
  const lookup = Promise.withResolvers();
  runtime.sendMessage = m => m.type === 'cached' ? lookup.promise : send(m);
  page.control('start');
  await until(() => page.shown('ai-reader-sentence'), 'pending clip');
  page.window.location.hash = '#inbox/threadB';
  await until(() => !page.shown('ai-reader-sentence'), 'thread invalidation');
  lookup.resolve({ index: -1 });
  await wait(0);
  assert.equal(page.spoken().length, 0);
  assert.ok(page.messages.some(m => m.type === 'stop'));
});

test('a playing article rebinds after a temporary redraw without waiting for a voice event', async t => {
  const page = fixture(OPENAI);
  t.after(() => page.window.close());
  page.control('start');
  await until(() => page.spoken().length, 'first clip');
  page.event({ event: 'started', seq: page.spoken()[0].seq });
  const doc = page.window.document;
  const paragraph = doc.querySelector('p');
  const copy = paragraph.cloneNode(true);
  paragraph.remove();
  await wait(175);
  doc.body.prepend(copy);
  await until(() => page.shown('ai-reader-sentence') === SENTENCES[0], 'rebound after redraw');
  assert.equal(page.spoken().length, 1);
  assert.ok(!page.messages.some(m => m.type === 'pause'));
  copy.textContent = 'Different content.';
  await until(() => page.messages.some(m => m.type === 'pause'), 'pause on changed text');
});

test('language changes stay local across two paragraphs with separate pronunciations', async t => {
  const page = fixture({ ...OPENAI, switchLanguages: true }, { body: '<p lang="fr">Bonjour API.</p><p lang="de">Hallo API.</p>' });
  t.after(() => page.window.close());
  const get = page.window.chrome.storage.local.get;
  page.window.chrome.storage.local.get = async key => Array.isArray(key)
    ? { 'languageReading:fr': { voice: 'louis', rules: [{ find: 'API', replace: 'interface' }] } } : get(key);
  page.control('start');
  await until(() => page.spoken().length === 1, 'French');
  const first = page.spoken()[0];
  assert.equal(first.localChat.voice, 'louis');
  assert.equal(first.text, 'Bonjour interface.');
  assert.equal(first.prefetch.length, 0);
  page.event({ event: 'ended', seq: first.seq });
  await until(() => page.spoken().length === 2, 'German');
  assert.equal(page.spoken()[1].lang, 'de');
  assert.equal(page.spoken()[1].localChat.voice, 'lena');
  assert.equal(page.spoken()[1].text, 'Hallo API.');
  assert.ok(!page.messages.some(msg => msg.type === 'cached' || msg.type === 'prefetch'));
});

test('rewind on resume applies to library progress without moving explicit bookmarks', async t => {
  const anchor = positionEntry(SENTENCES.map(text => ({ text })), 3);
  for (const [rewindOnResume, bookmark, first] of [[true, false, 0], [true, true, 3], [false, false, 3]]) {
    const page = fixture({ ...OPENAI, rewindOnResume });
    t.after(() => page.window.close());
    await page.deliver({ type: 'control', action: 'library', expectedUrl: page.window.location.href, anchor, bookmark });
    await until(() => page.spoken().length, 'library playback');
    assert.ok(page.spoken()[0].text.startsWith(SENTENCES[first]));
  }
});

test('queue pause while PDF text is loading cancels the pending start until Play', async (t) => {
  const page = fixture(OPENAI, { url: 'chrome-extension://narro/reader.html?pdf=book', loading: true });
  t.after(() => page.window.close());
  page.control('start');
  await until(() => page.messages.some(m => m.type === 'sleep-timer-status'), 'preparation');
  page.control('pause');
  const { document } = page.window;
  document.body.innerHTML = '<article><p>The text arrived.</p></article>';
  document.documentElement.removeAttribute('data-narro-loading');
  await wait(20);
  assert.ok(!page.messages.some(m => ['speak', 'cached', 'reader-transcript', 'write-position', 'reader-finished'].includes(m.type)));
  assert.equal(page.messages.filter(m => m.type === 'reader-state').at(-1).status, 'paused');
  page.control('start');
  await until(() => page.spoken().length === 1, 'explicit restart');
  assert.equal(page.spoken()[0].text, 'The text arrived.');
});

function mixedPdf(t, { local = false } = {}) {
  const page = fixture({ ...OPENAI, highlightWords: true }, {
    url: 'chrome-extension://narro/reader.html?' + (local ? 'pdf-file=book.pdf' : 'pdf=book'),
    body: '<article id="reader-article"></article>',
  });
  t.after(() => page.window.close());
  const { document } = page.window;
  const article = document.querySelector('article');
  const { dataset } = document.documentElement;
  if (local) dataset.narroDocKey = 'reader:native';
  const blocks = ['First native page.', 'New scanned page.', 'Last native page.'].map((text, i) => ({ kind: 'p', page: i + 1, text }));
  renderDoc({ blocks: [blocks[0], blocks[2]] }, article);
  const refresh = async () => {
    document.documentElement.setAttribute('data-narro-loading', '');
    renderDoc({ blocks }, article);
    if (local) delete dataset.narroDocKey;
    await wait(0); // show() also waits for storage after rendering the article
    if (local) dataset.narroDocKey = 'reader:merged';
    document.documentElement.removeAttribute('data-narro-loading');
    await wait(0);
  };
  return { page, blocks, refresh };
}

test('mixed PDF OCR refreshes the transcript and live marks, then reads the inserted page next', async (t) => {
  const { page, blocks, refresh } = mixedPdf(t);
  page.control('start');
  await until(() => page.spoken().length === 1, 'first native page');
  const { seq } = page.spoken()[0];
  page.event({ event: 'started', seq });
  page.event({ event: 'word', seq, start: 6, end: 12 });
  assert.equal(page.shown('ai-reader-word'), 'native');
  await refresh();
  const transcript = page.messages.filter(m => m.type === 'reader-transcript').at(-1);
  assert.deepEqual(Array.from(transcript.sentences, s => s.text), blocks.map(b => b.text));
  assert.equal(page.messages.filter(m => m.type === 'reader-state').at(-1).sentenceCount, 3);
  assert.equal(page.shown('ai-reader-sentence'), blocks[0].text);
  assert.equal(page.shown('ai-reader-word'), 'native');
  assert.equal(page.spoken().length, 1);
  page.event({ event: 'ended', seq });
  await until(() => page.spoken().length === 2, 'the inserted page');
  assert.equal(page.spoken()[1].text, blocks[1].text);
  assert.equal(page.shown('ai-reader-sentence'), blocks[1].text);
  page.event({ event: 'ended', seq: page.spoken()[1].seq });
  await until(() => page.spoken().length === 3, 'the final native page');
  assert.equal(page.spoken()[2].text, blocks[2].text);
});

test('mixed PDF OCR updates a paused local bookmark only after the new document key is ready', async (t) => {
  const { page, blocks, refresh } = mixedPdf(t, { local: true });
  page.control('start');
  await until(() => page.spoken().length === 1, 'native PDF');
  const { seq } = page.spoken()[0];
  page.event({ event: 'started', seq });
  page.control('pause');
  await refresh();
  assert.equal(page.messages.filter(m => m.type === 'reader-state').at(-1).status, 'paused');
  const writes = page.messages.filter(m => m.type === 'write-position');
  assert.deepEqual(writes.map(m => m.key), ['reader:native', 'reader:merged']);
  assert.equal(writes.at(-1).entry.sentenceCount, 3);
  assert.equal(page.shown('ai-reader-sentence'), blocks[0].text);
  assert.equal(page.spoken().length, 1);
  page.event({ event: 'ended', seq });
  page.control('start');
  await until(() => page.spoken().length === 2, 'resume at inserted page');
  assert.equal(page.spoken()[1].text, blocks[1].text);
});

test('mixed PDF OCR that changes an earlier page pauses for an explicit restart and ignores late events', async (t) => {
  const { page, blocks, refresh } = mixedPdf(t);
  page.control('start');
  await until(() => page.spoken().length === 1, 'first page');
  page.control('next');
  await until(() => page.spoken().length === 2, 'last native page');
  const { seq } = page.spoken()[1];
  page.event({ event: 'started', seq });
  await refresh();
  page.event({ event: 'ended', seq });
  assert.equal(page.messages.filter(m => m.type === 'reader-state').at(-1).status, 'paused');
  assert.equal(page.messages.some(m => m.type === 'reader-finished'), false);
  assert.equal(page.shown('ai-reader-sentence'), null);
  assert.equal(page.spoken().length, 2);
  page.control('start');
  await until(() => page.spoken().length === 3, 'explicit restart');
  const last = page.spoken().at(-1);
  assert.deepEqual([last.text, ...last.prefetch], blocks.map(b => b.text));
});

test('read to the end, the page tells the queue "finished" before it reports idle (which would pause the queue)', async () => {
  const page = fixture(OPENAI);
  try {
    page.control('start');
    for (let i = 0; i < 10 && !page.messages.some((m) => m.type === 'reader-finished'); i++) {
      await until(() => page.spoken().length > i, `clip ${i + 1}`);
      page.event({ event: 'ended', seq: page.spoken().at(-1).seq });
      await wait(5);
    }
    const order = page.messages.filter((m) => m.type === 'reader-finished' || (m.type === 'reader-state' && m.status === 'idle'));
    assert.deepEqual(order.map((m) => m.type), ['reader-finished', 'reader-state']);
    assert.deepEqual(structuredClone(order[0]), { type: 'reader-finished', outcome: 'finished', selection: false });
  } finally {
    page.dom.window.close();
  }
});

test('a page with nothing to read tells the queue so (and a selection with nothing in it does not)', async () => {
  const page = fixture(OPENAI);
  try {
    page.window.document.body.innerHTML = '<p>   </p>';
    page.control('start');
    await until(() => page.messages.some((m) => m.type === 'reader-finished'), 'the no-text report');
    assert.deepEqual(structuredClone(page.messages.find((m) => m.type === 'reader-finished')), { type: 'reader-finished', outcome: 'no-text' });
    const idle = page.messages.findIndex((m) => m.type === 'reader-state' && m.status === 'idle');
    assert.ok(idle < 0 || idle > page.messages.findIndex((m) => m.type === 'reader-finished'), 'never idle before it');
    page.messages.length = 0;
    page.control('selection');
    await wait(50);
    assert.equal(page.messages.some((m) => m.type === 'reader-finished'), false);
  } finally {
    page.dom.window.close();
  }
});

test("the queue's start is safe to repeat, and its pause never starts a page that isn't reading", async () => {
  const page = fixture(OPENAI);
  try {
    page.control('pause');
    await wait(50);
    assert.equal(page.spoken().length, 0, 'pause on a page not reading does nothing');
    page.control('start');
    await until(() => page.spoken().length === 1, 'the first clip');
    page.event({ event: 'started', seq: page.spoken()[0].seq });
    page.control('start');
    await wait(50);
    assert.equal(page.spoken().length, 1, 'asking again while it reads changes nothing');
    page.control('pause');
    await until(() => page.messages.some((m) => m.type === 'pause'), 'the pause');
    page.control('start');
    await until(() => page.messages.some((m) => m.type === 'resume'), 'start carries on where it paused');
    await wait(50);
  } finally {
    page.dom.window.close();
  }
});

test('media commands are idempotent and never start idle playback', async t => {
  const page = fixture(OPENAI);
  t.after(() => page.dom.window.close());
  page.control('media-play');
  assert.equal(page.spoken().length, 0);
  page.control('start');
  await until(() => page.spoken().length === 1, 'clip');
  page.event({ event: 'started', seq: page.spoken()[0].seq });
  page.control('pause');
  page.control('pause');
  await until(() => page.messages.some(m => m.type === 'pause'), 'pause');
  page.control('media-play');
  page.control('media-play');
  await until(() => page.messages.some(m => m.type === 'resume'), 'resume');
  assert.equal(page.messages.filter(m => m.type === 'resume').length, 1);
  assert.equal(page.messages.filter(m => m.type === 'pause').length, 1);
});

test('one paragraph can switch local voices without cloud prefetch', async t => {
  const page = fixture({ ...OPENAI, switchLanguages: true }, { body: '<p>Today is sunny. こんにちは。 Hello again.</p>' });
  t.after(() => page.dom.window.close());
  page.control('start');
  for (const [i, lang] of ['en', 'ja', 'en'].entries()) {
    await until(() => page.spoken().length === i + 1, lang);
    const clip = page.spoken()[i];
    assert.equal(clip.localChat.lang, lang);
    assert.equal(clip.prefetch.length, 0);
    page.event({ event: 'ended', seq: clip.seq });
  }
});

test('multilingual export keeps a sentence-level language inside a paragraph', async t => {
  const page = fixture({ ...OPENAI, switchLanguages: true }, { body: '<p>Hello. <span lang="fr">Bonjour.</span></p>' });
  t.after(() => page.window.close());
  const reply = await page.deliver({ type: 'reading-sentences', multilingual: true });
  assert.deepEqual(Array.from(reply.sentences, s => s.languageTag), ['', 'fr']);
});
