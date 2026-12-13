// Exercise the queue's Chrome adapter through the worker's real message handler.
import { before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome } from './helpers/fake-chrome.js';

// The get/put transactions used by idbValue, local to this worker.
function queueDatabase() {
  const values = new Map();
  const db = {
    transaction() {
      const tx = {
        objectStore: () => ({
          get: (key) => ({ result: structuredClone(values.get(key)) }),
          put: (value, key) => values.set(key, structuredClone(value)),
        }),
      };
      queueMicrotask(() => tx.oncomplete());
      return tx;
    },
  };
  return {
    open() {
      const request = { result: db };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
}

const { chrome, location, send, senders } = fakeChrome();
const queue = (action, fields) => send({ type: 'queue', action, ...fields }, senders.options);
const article = 'https://news.example/article';
const inbox = 'https://news.example/inbox';
const starts = [];
const controls = [];
let tab, pingUrl, documentUrl;

before(async () => {
  globalThis.chrome = chrome;
  globalThis.location = location;
  globalThis.indexedDB = queueDatabase();
  globalThis.fetch = async () => { throw new Error('Unexpected fetch'); };
  chrome.tabs.create = async ({ url }) => {
    tab = { id: 17, status: 'complete', url };
    return { ...tab };
  };
  chrome.tabs.get = async () => ({ ...tab });
  chrome.tabs.sendMessage = async (tabId, msg, target) => {
    if (msg.type === 'ping') return { pong: true, url: pingUrl ?? tab.url };
    if (msg.action === 'start') starts.push({ tabId, target, expectedUrl: msg.expectedUrl });
    if (msg.action === 'stop' || msg.action === 'pause') controls.push({ tabId, action: msg.action, target });
    return { ok: true };
  };
  chrome.scripting.executeScript = async () => [{ documentId: 'top', result: documentUrl ?? tab.url }];
  await import('../src/background.js');
});

beforeEach(async () => {
  await queue('clear', { which: 'all' });
  starts.length = 0;
  controls.length = 0;
  pingUrl = documentUrl = null;
});

test('a replacement between tabs.get, the page ping and document targeting receives no Start', async () => {
  for (const step of ['ping', 'document']) {
    pingUrl = step === 'ping' ? inbox : article;
    documentUrl = step === 'document' ? inbox : article;
    await queue('clear', { which: 'all' });
    await queue('add', { url: article });
    assert.deepEqual(await queue('play'), { ok: true });
    assert.deepEqual(starts, []);
    const view = await queue('get');
    assert.equal(view.active, false);
    assert.equal(view.items[0].status, 'queued');
  }
});

test('Start and completion belong to the verified document even before its first status report', async () => {
  await queue('add', { url: article });
  pingUrl = article + '#here';
  documentUrl = article + '#there';
  await queue('play');
  assert.deepEqual(starts, [{ tabId: 17, target: { documentId: 'top' }, expectedUrl: pingUrl }]);
  const finish = (documentId) => send({ type: 'reader-finished' }, { ...senders.tab(17), documentId });
  await finish('replacement');
  await finish(undefined);
  assert.equal((await queue('get')).items[0].status, 'queued');
  await finish('top');
  assert.equal((await queue('get')).items[0].status, 'done');
});

test('Pause and Skip target only the document that received Start, before its first status report', async () => {
  await queue('add', { url: article });
  await queue('play');
  await queue('pause');
  await queue('skip');
  assert.deepEqual(controls, [
    { tabId: 17, action: 'pause', target: { documentId: 'top' } },
    { tabId: 17, action: 'stop', target: { documentId: 'top' } },
  ]);
});

test('Skip leaves a changed route alone even if the tab still reports the queued URL', async () => {
  await queue('add', { url: article });
  await queue('play');
  pingUrl = inbox;
  await queue('skip');
  assert.deepEqual(controls, []);
  assert.equal((await queue('get')).items[0].status, 'skipped');
});

test('Start expects the live Docs address when Docs adds its first tab after the ping', async () => {
  const url = 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit';
  await queue('add', { url });
  documentUrl = url + '?tab=t.0';
  await queue('play');
  assert.deepEqual(starts, [{ tabId: 17, target: { documentId: 'top' }, expectedUrl: documentUrl }]);
});

test('a late Docs URL change can retry Start only on the same document and Docs tab', async (t) => {
  const url = 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit';
  const sendMessage = chrome.tabs.sendMessage;
  let destination = url + '?tab=t.other';
  t.mock.method(chrome.tabs, 'sendMessage', async (id, msg, target) => {
    if (msg.action === 'start' && msg.expectedUrl === url) {
      pingUrl = destination;
      return { code: 'page-changed' };
    }
    if (pingUrl && msg.type === 'ping') assert.deepEqual(target, { documentId: 'top' });
    return sendMessage(id, msg, target);
  });
  await queue('add', { url });
  await queue('play');
  assert.deepEqual(starts, []);
  assert.equal((await queue('get')).active, false);
  pingUrl = null;
  destination = url + '?tab=t.0';
  await queue('play');
  assert.deepEqual(starts, [{ tabId: 17, target: { documentId: 'top' }, expectedUrl: destination }]);
});

test('a receiver reporting a route change leaves the item waiting for Play', async (t) => {
  const sendMessage = chrome.tabs.sendMessage;
  t.mock.method(chrome.tabs, 'sendMessage', async (id, msg, target) => {
    if (msg.action === 'start') return { code: 'page-changed' };
    return sendMessage(id, msg, target);
  });
  await queue('add', { url: article });
  await queue('play');
  const view = await queue('get');
  assert.equal(view.active, false);
  assert.equal(view.items[0].status, 'queued');
});

test('a queued PDF targets its own Reader document even when Chrome hides the tab address', async (t) => {
  const pdf = 'https://news.example/report.pdf?lang=en';
  const reader = chrome.runtime.getURL('reader.html?pdf=' + encodeURIComponent(pdf));
  t.mock.method(chrome.tabs, 'get', async () => ({ ...tab, url: undefined }));
  t.mock.method(chrome.runtime, 'getContexts', async () => [{ documentId: 'reader', documentUrl: reader }]);
  pingUrl = reader;
  await queue('add', { url: pdf });
  await queue('play');
  assert.equal(tab.url, reader);
  assert.deepEqual(starts, [{ tabId: 17, target: { documentId: 'reader' }, expectedUrl: reader }]);
  await queue('stop');
  assert.deepEqual(controls, [{ tabId: 17, action: 'stop', target: { documentId: 'reader' } }]);
  pingUrl = reader + '2';
  await queue('play');
  assert.equal(starts.length, 1, 'no Start for a different Reader document');
  assert.equal((await queue('get')).items[0].status, 'queued');
});
