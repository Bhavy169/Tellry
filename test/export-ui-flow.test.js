// Save as audio end to end, with only Chrome and the audio faked: the settings page's tab
// (export-ui.js) and its client (export-client.js) talk, by the messages they send in Chrome, to the
// background's handler (export-flow.js), which hands accepted quotes to the offscreen document's
// runner (export-runner.js) and asks it for the rest of a file that stopped. The voice, the decoder,
// the MP3 encoder and the file are stand-ins; everything between them and the page is Tellry's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { setUpExport, EXPORT_REQUEST_KEY } from '../src/export-ui.js';
import { createMessageExportClient } from '../src/export-client.js';
import { createExportHandler } from '../src/export-flow.js';
import { createExportRunner } from '../src/export-runner.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { bookStore } from '../src/book-store.js';
import { bookCheckpoints } from '../src/book-checkpoints.js';
import { memoryValue } from '../src/idb-kv.js';
import { openZip } from '../src/zip-reader.js';
import { directory, fakeLocks } from './helpers/fake-directory.js';

const settle = async (rounds = 20) => { for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

// A page's sentences, one a block, so each is a clip of its own.
const PAGES = {
  1: ['The river bends twice.', 'The mill stands on the second bend.', 'Its wheel has not turned for years.', 'Children still throw sticks from the bridge.', 'The sticks reach the sea in a week.'],
  2: ['A long page is made slowly.', 'One clip at a time.', 'And another after it.'],
  3: ['A short page waits its turn.'],
  5: ['Arrival', 'The train pulled in.', 'Home', 'The journey ended.'],
  4: ['https://example.invalid/', 'API [1] works.', '[3]', 'API again.'],
};

function world({ removeFile = async () => {}, checkpoints } = {}) {
  const settings = { ...structuredClone(DEFAULT_SETTINGS), engine: 'kokoro' };
  // chrome.storage.session, shared by the background and the page, with its change events.
  const session = {};
  const sessionListeners = [];
  const changed = (changes) => { for (const fn of sessionListeners) fn(changes, 'session'); };
  const storage = {
    get: async (key) => (typeof key === 'string' ? { [key]: structuredClone(session[key]) } : structuredClone(session)),
    set: async (values) => {
      const changes = {};
      for (const [key, value] of Object.entries(values)) {
        changes[key] = { oldValue: session[key], newValue: structuredClone(value) };
        session[key] = structuredClone(value);
      }
      changed(changes);
    },
    remove: async (key) => {
      const oldValue = session[key];
      delete session[key];
      changed({ [key]: { oldValue, newValue: undefined } });
    },
  };

  // The voice: each text asked for once is recorded; `failing(text)` answers with an error, a
  // `gate` holds every clip until it opens, and `refusing(text)` names a code a clip is refused with
  // before the voice is asked.
  const voice = { asked: [], failing: () => false, gate: null, refusing: () => null };
  const urls = { made: [], revoked: [] };
  const pageListeners = [];
  const announce = (message) => { for (const fn of pageListeners) fn({ target: 'export', ...message }); };
  const runner = createExportRunner({
    checkpoints, folder: Promise.resolve({}),
    createSink: async (_folder, exportId) => {
      let bytes = 0;
      return {
        name: `${exportId}.mp3`,
        write: async (chunk) => { bytes += chunk.byteLength; },
        close: async () => ({ file: { size: bytes, exportId }, bytes, name: `${exportId}.mp3` }),
        discard: async () => {},
      };
    },
    removeFile,
    makeEncoder: () => ({ encode: async (samples) => new Uint8Array(Math.ceil(samples.length / 100)), flush: async () => new Uint8Array(10), dispose() {} }),
    decode: async () => new Float32Array(24000),
    getClip: async (_job, text) => {
      // Refused before the voice is asked, as offscreen.js's exportClip is when the service worker
      // won't authorise a clip (export-authority.js: the month's spending limit, for one).
      const refused = voice.refusing(text);
      if (refused) throw Object.assign(new Error('Export needs renewed authorisation.'), { code: refused });
      voice.asked.push(text);
      if (voice.gate) await voice.gate.promise;
      if (voice.failing(text)) throw Object.assign(new Error('The voice answered 500.'), { code: 'synthesis' });
      return { size: 1 };
    },
    announce,
    urls: { create: (file) => { const url = `blob:narro/${file.exportId}/${urls.made.length}`; urls.made.push(url); return url; }, revoke: (url) => urls.revoked.push(url) },
    sampleRate: 24000, setTimer: () => 0, clearTimer: () => {},
  });
  // offscreen.js's export messages.
  const offscreen = async (msg) => {
    switch (msg.cmd) {
      case 'export-start': return runner.start(msg);
      case 'export-cancel': runner.cancel(msg.exportId); return { cancelling: true };
      case 'export-status': return runner.status(msg.exportId);
      case 'export-remaining': return { remaining: runner.remaining(msg.exportId) };
      case 'export-release': return runner.release(msg.exportId);
    }
    return undefined;
  };
  let ids = 0;
  const handleExport = createExportHandler({
    checkpoints,
    getSettings: async () => structuredClone(settings), session: storage, priceTable: async () => ({}),
    sentencesFrom: async (msg) => PAGES[msg.tabId].map((text, blockIndex) => ({
      text, blockIndex, ...(msg.tabId === 5 && blockIndex % 2 === 0 && { chapterTitle: text }),
    })),
    toOffscreen: offscreen, newId: () => `export-${++ids}`,
  });
  // chrome.runtime as Tellry's pages see it: export-… messages go to the background, as background.js
  // routes them (a thrown error answers { error, code }).
  const sent = [];
  const runtime = {
    sendMessage: async (msg) => {
      sent.push(msg);
      return handleExport(msg).catch((e) => ({ error: e.message, code: e.code }));
    },
    onMessage: { addListener: (fn) => pageListeners.push(fn), removeListener: () => {} },
  };
  return { settings, session, storage, sessionListeners, voice, urls, runtime, sent, runner };
}

async function openTab(w, { beforeStart, store } = {}) {
  const html = readFileSync('src/options.html', 'utf8');
  const { window } = new JSDOM(html, { url: 'chrome-extension://narro/options.html#export', pretendToBeVisual: true });
  const downloads = [];
  window.HTMLAnchorElement.prototype.click = function click() { downloads.push([this.download, this.href]); };
  const section = window.document.querySelector('#section-export');
  section.hidden = false;
  const client = createMessageExportClient({ runtime: w.runtime, storage: { onChanged: { addListener: (fn) => w.sessionListeners.push(fn), removeListener() {} } } });
  const { requestQuote } = await setUpExport({
    section, client, storage: w.storage, onStorage: { addListener: (fn) => w.sessionListeners.push(fn) },
    tabs: { get: async () => ({ title: '' }) }, beforeStart, store,
    timers: { set: (fn, ms) => setTimeout(fn, ms).unref(), clear: clearTimeout },
  });
  const $ = (selector) => section.querySelector(selector);
  const rows = () => [...section.querySelectorAll('.export-file')].map((li) => ({
    name: li.querySelector('.export-file-name').textContent,
    part: li.querySelector('.export-part')?.textContent ?? null,
    status: li.querySelector('.export-file-status').textContent,
    buttons: [...li.querySelectorAll('button')].map((b) => b.textContent),
  }));
  const press = async (selector) => { $(selector).click(); await settle(); };
  const pressRow = async (index, label) => {
    const button = [...section.querySelectorAll('.export-file')[index].querySelectorAll('button')].find((b) => b.textContent === label);
    assert.ok(button, `${label} on row ${index}`);
    button.click();
    await settle();
  };
  const start = () => ($('#export-start').hidden ? null : `${$('#export-start').textContent}${$('#export-start').disabled ? ' (disabled)' : ''}`);
  return { window, $, rows, press, pressRow, start, downloads, requestQuote };
}

test('audiobook shows remaining estimates and requires separate duplicate-charge consent after a fresh folder review', async () => {
  const w = world({ checkpoints: {
    inspect: async (key, total) => ({ key, total, saved: 1, bytes: 96000, ms: 500, pending: 'uncertain-id' }),
  } });
  w.settings.engine = 'openrouter';
  const tab = await openTab(w);
  tab.window.showDirectoryPicker = async () => ({
    name: 'Books', getFileHandle: async () => { throw new DOMException('Missing', 'NotFoundError'); },
  });
  await tab.requestQuote({ tabId: 2, batch: true });
  await tab.press('#book-folder');
  const facts = tab.$('#export-facts').textContent;
  assert.match(facts, /2 clips remaining.*1 clip reusable/);
  assert.match(facts, /based on saved clips/);
  assert.match(facts, /temporary space/);
  assert.match(facts, /Cost leftUnknown/);
  assert.match(tab.$('#book-retry-text').textContent, /chapter 1, clip 2/);
  await tab.press('#export-agree');
  assert.equal(tab.start(), 'Make audiobook (disabled)');
  await tab.press('#book-retry');
  assert.equal(tab.start(), 'Make audiobook');
  await tab.press('#book-folder');
  assert.equal(tab.$('#book-retry').checked, false);
  assert.equal(tab.$('#export-agree').checked, false);
  assert.equal(tab.start(), 'Make audiobook (disabled)');
  assert.equal(w.sent.some(msg => msg.type === 'export-start'), false);
});

test('low quota blocks a paid book, rechecking resets consent and a stale estimate cannot unlock it', async () => {
  const w = world({ checkpoints: {
    inspect: async (key, total) => ({ key, total, saved: 0, bytes: 0, ms: 0, pending: 'retry' }),
  } });
  w.settings.engine = 'openrouter';
  const tab = await openTab(w);
  let estimate = async () => ({ quota: 15000, usage: 14999 });
  tab.window.navigator.storage = { estimate: () => estimate() };
  tab.window.showDirectoryPicker = async () => ({
    name: 'Books', getFileHandle: async () => { throw new DOMException('Missing', 'NotFoundError'); },
  });
  await tab.requestQuote({ tabId: 2, batch: true });
  await tab.press('#book-folder');
  assert.match(tab.$('#export-notice-text').textContent, /temporary space/);
  assert.equal(tab.$('#export-agree').disabled, true);
  assert.equal(tab.$('#book-retry').disabled, true);
  assert.equal(tab.start(), 'Make audiobook (disabled)');

  let finish;
  estimate = () => new Promise(resolve => { finish = resolve; });
  await tab.press('#export-notice-action');
  assert.equal(tab.start(), 'Make audiobook (disabled)');
  const full = async () => ({ quota: 10, usage: 20 });
  const plenty = async () => ({ quota: 1000000000, usage: 0 });
  estimate = full;
  await tab.press('#book-folder');
  finish(await plenty());
  await settle();
  assert.equal(tab.$('#export-notice-action').textContent, 'Check space again');
  assert.equal(tab.$('#export-agree').disabled, true);

  estimate = plenty;
  await tab.press('#export-notice-action');
  assert.equal(tab.$('#export-notice').hidden, true);
  await tab.press('#book-retry');
  await tab.press('#export-agree');
  assert.equal(tab.start(), 'Make audiobook');
  estimate = full;
  await tab.press('#export-start');
  assert.equal(tab.start(), 'Make audiobook (disabled)');
  assert.equal(tab.$('#book-retry').checked, false);
  assert.equal(tab.$('#export-agree').checked, false);
  assert.equal(w.sent.some(msg => ['export-start', 'export-dismiss'].includes(msg.type)), false);
  assert.deepEqual(w.voice.asked, []);

  for (const missing of [async () => ({}), async () => ({ usage: -1, quota: 0 }), async () => { throw Error('unavailable'); }]) {
    estimate = missing;
    await tab.press('#book-folder');
    assert.match(tab.$('#export-facts').textContent, /Free space unknown/);
    assert.equal(tab.$('#export-notice').hidden, true);
    assert.equal(tab.start(), 'Make audiobook (disabled)');
  }

  // Brave's fixed figure must not refuse a long book.
  estimate = full;
  tab.window.navigator.brave = {};
  await tab.press('#book-folder');
  assert.match(tab.$('#export-facts').textContent, /Free space unknown/);
  await tab.press('#book-retry');
  await tab.press('#export-agree');
  assert.equal(tab.start(), 'Make audiobook');
});

// A profile's private storage, and the temporary MP3s the page fetches while it builds a book.
function bookProfile(t) {
  const root = directory(), locks = fakeLocks();
  const storage = { getDirectory: async () => root };
  const w = world({ checkpoints: bookCheckpoints({ storage, locks, device: memoryValue() }) });
  t.mock.method(globalThis, 'fetch', async url => {
    return new Response(new Uint8Array(w.runner.status(String(url).split('/')[1]).bytes));
  });
  return { w, store: () => bookStore({ storage, locks }) };
}
const finishedBook = tab => new Promise((resolve, reject) => {
  let tries = 500;
  const check = () => {
    const text = tab.$('#book-report').textContent;
    if (/^(Finished|Stopped)/.test(text)) resolve(text);
    else if (--tries) setTimeout(check, 10);
    else reject(new Error('The audiobook did not finish: ' + text));
  };
  check();
});
const ready = tab => [...tab.$('#book-files').children].map(li => li.querySelector('.export-file-name').textContent);

test('without a folder picker an audiobook becomes one ZIP, kept after a reload until it is deleted', async (t) => {
  const { w, store } = bookProfile(t);
  const tab = await openTab(w, { store: store() });
  await tab.requestQuote({ tabId: 5, title: 'Rivers' });
  assert.deepEqual([...tab.$('#export-facts').childNodes].map(row => row.firstChild?.textContent), ['Voice', 'Length', 'Text', 'Cost']);
  await tab.press('#book-batch');
  assert.deepEqual(['#book-folder', '#book-folder-note', '#book-download-note'].map(id => tab.$(id).hidden), [true, true, false]);
  assert.match(tab.$('#export-facts').textContent, /2 chapters.*to download.*browser storage/);
  assert.doesNotMatch(tab.$('#export-facts').textContent, /folder/);
  assert.equal(tab.start(), 'Make audiobook');
  tab.$('#export-start').click();
  assert.match(await finishedBook(tab), /^Finished\. Rivers\.zip is ready with 2 chapters\. Press Save audiobook/);
  await settle();
  assert.deepEqual(w.voice.asked, PAGES[5]);
  assert.deepEqual(ready(tab), ['Rivers.zip']);
  assert.deepEqual(tab.downloads, [], 'nothing is saved until the person asks');

  const again = await openTab(w, { store: store() });
  assert.deepEqual(ready(again), ['Rivers.zip']);
  assert.equal(again.$('#export-none').hidden, true);
  const made = [];
  again.window.URL.createObjectURL = file => { made.push(file); return 'blob:book'; };
  again.window.URL.revokeObjectURL = url => made.push(url);
  await again.pressRow(0, 'Save audiobook');
  await again.pressRow(0, 'Save audiobook');
  assert.deepEqual(again.downloads, [['Rivers.zip', 'blob:book'], ['Rivers.zip', 'blob:book']]);
  const archive = await openZip(new Uint8Array(await made[0].arrayBuffer()));
  for (const name of ['01 - Arrival.mp3', '02 - Home.mp3']) assert.ok((await archive.readBytes(name)).length);

  let answer = false;
  again.window.confirm = () => answer;
  await again.pressRow(0, 'Delete');
  assert.deepEqual(ready(again), ['Rivers.zip']);
  answer = true;
  await again.pressRow(0, 'Delete');
  assert.deepEqual(ready(again), []);
  assert.equal(made.at(-1), 'blob:book');
  assert.deepEqual(await store().list(), []);
  assert.equal(again.$('#export-none').hidden, false);
});

test('a picker that refuses to open offers one file, cancelling it changes nothing, and a folder still wins', async (t) => {
  const { w, store } = bookProfile(t);
  const tab = await openTab(w, { store: store() });
  let picker = async () => { throw new DOMException('Cancelled', 'AbortError'); };
  tab.window.showDirectoryPicker = () => picker();
  await tab.requestQuote({ tabId: 5, batch: true });
  await tab.press('#book-folder');
  assert.equal(tab.start(), 'Make audiobook (disabled)');
  assert.equal(tab.$('#book-download-note').hidden, true);

  picker = async () => { throw new DOMException('Blocked', 'NotAllowedError'); };
  await tab.press('#book-folder');
  assert.equal(tab.start(), 'Make audiobook');
  assert.equal(tab.$('#book-download-note').hidden, false);
  assert.equal(tab.$('#book-folder').hidden, false, 'it can still be tried again');
  assert.match(tab.$('#book-report').textContent, /could not open a folder.*one file/);

  const chosen = directory();
  chosen.name = 'Books';
  picker = async () => chosen;
  await tab.press('#book-folder');
  assert.equal(tab.$('#book-folder').textContent, 'Folder · Books');
  assert.equal(tab.$('#book-download-note').hidden, true);
  picker = async () => { throw new DOMException('Blocked', 'NotAllowedError'); };
  await tab.press('#book-folder');
  assert.match(tab.$('#book-report').textContent, /keep using Books/);
  tab.$('#export-start').click();
  assert.match(await finishedBook(tab), /^Finished\. Saved 2 chapters and skipped 0 already in the folder/);
  assert.deepEqual([...chosen.items.keys()], ['01 - Arrival.mp3', '02 - Home.mp3']);
  assert.deepEqual(await store().list(), []);
});

test('cancelling a book made without a folder leaves nothing behind and asks for no more speech', async (t) => {
  const { w, store } = bookProfile(t);
  const tab = await openTab(w, { store: store() });
  await tab.requestQuote({ tabId: 5, batch: true });
  w.voice.gate = Promise.withResolvers();
  await tab.press('#export-start');
  await tab.press('#export-cancel-start');
  w.voice.gate.resolve();
  assert.match(await finishedBook(tab), /^Stopped\. The audiobook was cancelled\./);
  await settle();
  assert.deepEqual(w.voice.asked, PAGES[5].slice(0, 1));
  assert.deepEqual(ready(tab), []);
  assert.deepEqual(await store().list(), []);
});

test('Cancel during permission prevents dispatch in either reply order, even with a replacement quote', async () => {
  for (const permissionFirst of [true, false]) {
    const w = world();
    const permission = Promise.withResolvers();
    const next = Promise.withResolvers();
    const tab = await openTab(w, { beforeStart: () => permission.promise });
    await tab.requestQuote({ tabId: 2, title: 'First' });
    const send = w.runtime.sendMessage;
    w.runtime.sendMessage = async (msg) => {
      if (msg.type === 'export-quote') await next.promise;
      return send(msg);
    };
    tab.$('#export-start').click();
    tab.$('#export-cancel-start').click();
    const asking = tab.requestQuote({ tabId: 3, title: 'Second' });
    if (permissionFirst) {
      permission.resolve(true);
      await settle(2);
    }
    next.resolve();
    await asking;
    permission.resolve(true);
    await settle(2);
    assert.deepEqual(w.voice.asked, []);
    assert.deepEqual(w.sent.filter((m) => m.type === 'export-start'), []);
    assert.equal(tab.start(), 'Make the MP3');
    await tab.press('#export-start');
    assert.deepEqual(w.voice.asked, PAGES[3]);
  }
});

test('Start checks cancellation and quote replacement again after recording the id, and requires a successful write', async () => {
  for (const action of ['cancel', 'replace', 'fail']) {
    const w = world();
    const tab = await openTab(w);
    await tab.requestQuote({ tabId: 2, title: 'First' });
    const write = w.storage.set;
    const entered = Promise.withResolvers();
    const resume = Promise.withResolvers();
    w.storage.set = async (values) => {
      if (values.exportFiles?.length) {
        entered.resolve();
        await resume.promise;
        if (action === 'fail') throw new Error('Session storage full');
      }
      await write(values);
    };
    tab.$('#export-start').click();
    await entered.promise;
    if (action === 'cancel') tab.$('#export-cancel-start').click();
    if (action === 'replace') await tab.requestQuote({ tabId: 3, title: 'Second' });
    resume.resolve();
    await settle(2);
    assert.deepEqual(w.voice.asked, []);
    assert.deepEqual(w.sent.filter((msg) => msg.type === 'export-start'), []);
    assert.deepEqual(w.session.exportFiles ?? [], []);
    if (action === 'replace') assert.equal(tab.$('#export-name').textContent, 'Second');
    if (action === 'fail') assert.equal(tab.start(), 'Make the MP3');
  }
});

test('a lost Start reply recovers one finished file by id, even after reopening without progress events', async () => {
  const w = world();
  const send = w.runtime.sendMessage;
  w.runtime.onMessage.addListener = () => {};
  let recorded;
  w.runtime.sendMessage = async (msg) => {
    if (msg.type !== 'export-start') return send(msg);
    recorded = w.session.exportFiles?.[0]?.id;
    await send(msg);
    await w.runner.running?.done;
    throw new Error('Reply lost after accepting Start');
  };
  const tab = await openTab(w);
  await tab.requestQuote({ tabId: 2, title: 'Recovered' });
  await tab.press('#export-start');
  assert.equal(recorded, 'export-1', 'the page can close as soon as the message leaves');
  assert.ok(w.sent.some((msg) => msg.type === 'export-status' && msg.exportId === recorded));
  assert.equal(tab.$('#export-quote').hidden, true);
  assert.deepEqual(tab.rows().map((row) => row.buttons), [['Save MP3', 'Delete']]);
  const reopened = await openTab(w);
  assert.deepEqual(reopened.rows(), tab.rows());
  await reopened.pressRow(0, 'Save MP3');
  assert.deepEqual(reopened.downloads, [['Recovered.mp3', w.urls.made[0]]]);
  assert.equal(w.sent.filter((msg) => msg.type === 'export-start').length, 1);
  assert.deepEqual(w.voice.asked, PAGES[2]);
});

test('a lost Start reply with no events can be checked after the job finishes in the same tab', async () => {
  const w = world();
  const send = w.runtime.sendMessage;
  w.runtime.onMessage.addListener = () => {};
  w.voice.gate = Promise.withResolvers();
  w.runtime.sendMessage = async (msg) => {
    const reply = await send(msg);
    return msg.type === 'export-start' ? undefined : reply;
  };
  const tab = await openTab(w);
  await tab.requestQuote({ tabId: 2, title: 'First' });
  await tab.press('#export-start');
  assert.deepEqual(tab.rows()[0].buttons, ['Cancel', 'Check status']);
  w.voice.gate.resolve();
  await w.runner.running.done;
  await tab.pressRow(0, 'Check status');
  assert.deepEqual(tab.rows()[0].buttons, ['Save MP3', 'Delete']);
  assert.deepEqual(w.voice.asked, PAGES[2]);
  assert.equal(w.sent.filter((msg) => msg.type === 'export-start').length, 1);
});

test('a missing Delete reply keeps the handle until deletion or absence is confirmed', async () => {
  const w = world();
  const tab = await openTab(w);
  await tab.requestQuote({ tabId: 2, title: 'First' });
  await tab.press('#export-start');
  const send = w.runtime.sendMessage;
  w.runtime.sendMessage = async msg => msg.type === 'export-release' ? undefined : send(msg);
  await tab.pressRow(0, 'Delete');
  assert.deepEqual(w.urls.revoked, []);
  assert.deepEqual(tab.rows()[0].buttons, ['Save MP3', 'Delete']);
  assert.equal(w.session.exportFiles.length, 1);
  // This time the delete arrives but its reply doesn't.
  w.runtime.sendMessage = async msg => {
    const answer = await send(msg);
    return msg.type === 'export-release' ? undefined : answer;
  };
  await tab.pressRow(0, 'Delete');
  assert.deepEqual(w.urls.revoked, w.urls.made);
  assert.deepEqual(tab.rows(), []);
});

test('after a lost reply, the completion event wins over a late running status', async () => {
  const w = world();
  const send = w.runtime.sendMessage;
  const gate = Promise.withResolvers();
  const checking = Promise.withResolvers();
  const resume = Promise.withResolvers();
  w.voice.gate = gate;
  w.runtime.sendMessage = async (msg) => {
    const reply = await send(msg);
    if (msg.type === 'export-start') return undefined;
    if (msg.type === 'export-status') {
      checking.resolve(reply);
      await resume.promise;
    }
    return reply;
  };
  const tab = await openTab(w);
  await tab.requestQuote({ tabId: 2, title: 'First' });
  tab.$('#export-start').click();
  assert.equal((await checking.promise).running, true);
  gate.resolve();
  await w.runner.running.done;
  resume.resolve();
  await settle(2);
  assert.deepEqual(tab.rows().map((row) => row.buttons), [['Save MP3', 'Delete']]);
  assert.equal(tab.$('#export-quote').hidden, true);
  assert.deepEqual(w.voice.asked, PAGES[2]);
});

test('if both replies are lost, checking status recovers the file without a second Start', async () => {
  const w = world();
  const send = w.runtime.sendMessage;
  w.runtime.onMessage.addListener = () => {};
  w.runtime.sendMessage = async (msg) => {
    const reply = await send(msg);
    if (msg.type === 'export-start' || msg.type === 'export-status') return undefined;
    return reply;
  };
  const tab = await openTab(w);
  await tab.requestQuote({ tabId: 2, title: 'First' });
  await tab.press('#export-start');
  assert.equal(tab.$('#export-quote').hidden, true);
  assert.deepEqual(tab.rows()[0].buttons, ['Check status']);
  w.runtime.sendMessage = send;
  await tab.pressRow(0, 'Check status');
  assert.deepEqual(tab.rows()[0].buttons, ['Save MP3', 'Delete']);
  assert.deepEqual(w.voice.asked, PAGES[2]);
  assert.equal(w.sent.filter((msg) => msg.type === 'export-start').length, 1);
});

test('skipped clips never reach synthesis and quoting the rest never transforms it a second time', async () => {
  const w = world();
  w.settings.speechRules = {
    skipUrls: true, skipCitations: true,
    replacements: [{ find: 'A P I', replace: 'twice' }, { find: 'API', replace: 'A P I' }],
  };
  const tab = await openTab(w);
  await tab.requestQuote({ tabId: 4, title: 'Rules' });
  assert.deepEqual(w.session.exportQuote.clips, [
    { text: 'A P I works.', newBlock: false }, { text: 'A P I again.', newBlock: true },
  ]);
  w.voice.failing = (text) => text === 'A P I again.';
  await tab.press('#export-start');
  assert.deepEqual(w.voice.asked, ['A P I works.', 'A P I again.']);
  await tab.pressRow(0, 'Quote the rest');
  assert.deepEqual(w.session.exportQuote.clips, [{ text: 'A P I again.', newBlock: false }]);
  w.voice.failing = () => false;
  await tab.press('#export-start');
  assert.deepEqual(w.voice.asked, ['A P I works.', 'A P I again.', 'A P I again.']);
});

test('chapter choice replaces the full quote and saves only the selected chapter under its name', async () => {
  const w = world();
  const tab = await openTab(w);
  await tab.requestQuote({ tabId: 5, title: 'Journey' });
  const original = w.session.exportQuote.id;
  const picker = tab.$('#export-chapter');
  assert.equal(picker.options.length, 3);
  picker.value = '2';
  picker.dispatchEvent(new tab.window.Event('change'));
  await settle();
  assert.notEqual(w.session.exportQuote.id, original);
  assert.deepEqual(w.voice.asked, []);
  assert.deepEqual(w.session.exportQuote.clips.map(c => c.text), PAGES[5].slice(2));
  await tab.press('#export-start');
  assert.deepEqual(w.voice.asked, PAGES[5].slice(2));
  assert.match(tab.rows()[0].name, /02 – Home – Journey/);
  tab.window.close();
});

test('a failed Delete offers another deletion without offering the revoked file or its discarded remainder', async () => {
  let locked = true;
  const w = world({ removeFile: async () => { if (locked) throw new Error('File in use'); } });
  w.voice.failing = (text) => text === PAGES[2][2];
  const tab = await openTab(w);
  await tab.requestQuote({ tabId: 2, title: 'First' });
  await tab.press('#export-start');
  await tab.pressRow(0, 'Delete');
  assert.deepEqual(w.urls.revoked, w.urls.made);
  assert.deepEqual(tab.rows()[0].buttons, ['Delete']);
  assert.match(tab.rows()[0].status, /couldn't be removed/);
  const reopened = await openTab(w);
  assert.deepEqual(reopened.rows()[0].buttons, ['Delete']);
  const send = w.runtime.sendMessage;
  w.runtime.sendMessage = async msg => {
    const reply = await send(msg);
    return msg.type === 'export-release' ? undefined : reply;
  };
  await reopened.pressRow(0, 'Delete');
  assert.deepEqual(reopened.rows()[0].buttons, ['Delete']);
  assert.match(reopened.rows()[0].status, /couldn't be removed/);
  w.runtime.sendMessage = send;
  locked = false;
  await tab.pressRow(0, 'Delete');
  assert.deepEqual(tab.rows(), []);
  assert.deepEqual(w.session.exportFiles, []);
});

test('a file that stops part way: the finished part saved, the rest quoted and made only when asked, both saved, the first still there after', async () => {
  const w = world();
  const tab = await openTab(w);
  // The popup's button hands over tab 1.
  await w.storage.set({ [EXPORT_REQUEST_KEY]: { tabId: 1, title: 'Rivers' } });
  await settle();
  assert.equal(tab.$('#export-name').textContent, 'Rivers');
  assert.equal(tab.start(), 'Make the MP3', 'a free voice: nothing to agree to');
  assert.deepEqual(w.voice.asked, [], 'a quote asks the voice for nothing');

  // Made, with the voice failing at clip 3.
  w.voice.failing = (text) => text === PAGES[1][2];
  await tab.press('#export-start');
  await settle();
  assert.deepEqual(w.voice.asked, PAGES[1].slice(0, 3), 'clip 3 asked for once, nothing after it');
  assert.deepEqual(tab.rows(), [{
    name: 'Rivers', part: null, status: 'Stopped: The voice answered 500. The first 2 of 5 parts are in the file.',
    buttons: ['Save the finished part', 'Quote the rest', 'Delete'],
  }]);
  await tab.pressRow(0, 'Save the finished part');
  const [first] = w.urls.made;
  assert.deepEqual(tab.downloads, [['Rivers (part 1).mp3', first]]);

  // The rest: quoted when asked, from what the backend kept, and made only on Make the MP3.
  w.voice.failing = () => false;
  await tab.pressRow(0, 'Quote the rest');
  assert.equal(tab.$('#export-name').textContent, 'Rivers: the rest (part 2)');
  assert.match(tab.$('#export-facts').textContent, /3 parts/);
  assert.deepEqual(w.sent.filter((m) => m.type === 'export-quote').at(-1), { type: 'export-quote', remainderOf: 'export-1' }, 'no text sent: the backend kept it');
  await settle(40);
  assert.equal(w.voice.asked.length, 3, 'quoting the rest made nothing');
  await tab.press('#export-start');
  await settle();
  assert.deepEqual(w.voice.asked.slice(3), PAGES[1].slice(2), 'the rest, from the clip that failed');
  assert.deepEqual(tab.rows().map((row) => [row.part, row.status.split(':')[0], row.buttons]), [
    ['Part 2', 'Ready', ['Save MP3', 'Delete']],
    ['Part 1', 'Stopped', ['Save the finished part', 'Quote the rest', 'Delete']],
  ]);
  await tab.pressRow(0, 'Save MP3');
  const second = w.urls.made[1];
  assert.deepEqual(tab.downloads.at(-1), ['Rivers (part 2).mp3', second]);
  // The first part is still there to save, its URL not revoked.
  await tab.pressRow(1, 'Save the finished part');
  assert.deepEqual(tab.downloads.at(-1), ['Rivers (part 1).mp3', first]);
  assert.deepEqual(w.urls.revoked, []);
  assert.equal(w.runner.status('export-1').partial.url, first);

  // Deleting a part releases its file; the other stays, still named as part 2.
  await tab.pressRow(1, 'Delete');
  assert.deepEqual(w.urls.revoked, [first]);
  assert.deepEqual(tab.rows().map((row) => [row.name, row.part, row.status.split(':')[0]]), [['Rivers', 'Part 2', 'Ready']]);
  await tab.pressRow(0, 'Save MP3');
  assert.deepEqual(tab.downloads.at(-1), ['Rivers (part 2).mp3', second]);
  assert.equal(w.runner.status('export-2').url, second);
});

test('while one file is being made, another Start is refused as busy and kept for Try again, with the same quote', async () => {
  const w = world();
  const tab = await openTab(w);
  let open;
  w.voice.gate = { promise: new Promise((resolve) => { open = resolve; }) };
  await w.storage.set({ [EXPORT_REQUEST_KEY]: { tabId: 2, title: 'Long' } });
  await settle();
  await tab.press('#export-start');
  assert.equal(tab.rows()[0].status, 'Making the file: 0 of 3 parts done.');

  await w.storage.set({ [EXPORT_REQUEST_KEY]: { tabId: 3, title: 'Short' } });
  await settle();
  const quoteId = w.session.exportQuote.id;
  await tab.press('#export-start');
  assert.match(tab.$('#export-notice-text').textContent, /^Another file is still being made\. Press Try again once it has finished\./);
  assert.equal(tab.start(), 'Try again');
  assert.equal(w.session.exportQuote.id, quoteId, 'the same quote is kept');
  assert.equal(w.sent.filter((m) => m.type === 'export-start').length, 2);

  open();
  await settle();
  assert.equal(tab.rows()[0].status.split(':')[0], 'Ready');
  await settle(40);
  assert.equal(w.sent.filter((m) => m.type === 'export-start').length, 2, 'nothing started by itself');
  await tab.press('#export-start');
  await settle();
  assert.deepEqual(w.sent.filter((m) => m.type === 'export-start').map((m) => m.quoteId), ['export-1', quoteId, quoteId]);
  assert.deepEqual(tab.rows().map((row) => [row.name, row.status.split(':')[0]]), [['Short', 'Ready'], ['Long', 'Ready']]);
});

test("a clip refused at the month's spending limit stops the file there, saying so, with the finished part kept", async () => {
  const w = world();
  const tab = await openTab(w);
  await w.storage.set({ [EXPORT_REQUEST_KEY]: { tabId: 1, title: 'Rivers' } });
  await settle();
  w.voice.refusing = (text) => (text === PAGES[1][3] ? 'budget-reached' : null);
  await tab.press('#export-start');
  await settle();
  assert.deepEqual(w.voice.asked, PAGES[1].slice(0, 3), 'nothing asked of the voice once refused');
  assert.deepEqual(tab.rows(), [{
    name: 'Rivers', part: null,
    status: "Stopped: this month's spending limit is reached, so nothing more was sent to the paid voice. The first 3 of 5 parts are in the file.",
    buttons: ['Save the finished part', 'Quote the rest', 'Delete'],
  }]);
});

test('a damaged chapter has a confirmed, targeted deletion without clearing other books', async () => {
  let damaged = true;
  const w = world({ checkpoints: {
    inspect: async (key, total) => {
      if (damaged) throw Object.assign(new Error('Damaged'), { code: 'checkpoint-invalid' });
      return { key, total, saved: 0, pending: null, bytes: 0, ms: 0 };
    },
    removeChapter: async progress => { assert.ok(progress.damaged); damaged = false; },
  } });
  const tab = await openTab(w);
  await tab.requestQuote({ tabId: 2, batch: true });
  assert.match(tab.$('#book-report').textContent, /damaged/);
  tab.window.confirm = () => false;
  await tab.press('#book-chapters-list button');
  assert.ok(damaged);
  tab.window.confirm = () => true;
  await tab.press('#book-chapters-list button');
  assert.equal(damaged, false);
  assert.equal(tab.$('#book-chapters-clear').hidden, true);
});
