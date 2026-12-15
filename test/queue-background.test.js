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
    values,
    open() {
      const request = { result: db };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
}

const { chrome, location, send, senders, runtimeMessages } = fakeChrome();
const regularOptions = { ...senders.options, tab: { id: 1, incognito: false } };
const queue = (action, fields) => send({ type: 'queue', action, ...fields }, regularOptions);
const article = 'https://news.example/article';
const inbox = 'https://news.example/inbox';
const starts = [];
const controls = [];
let tab, pingUrl, documentUrl;

before(async () => {
  globalThis.chrome = chrome;
  globalThis.location = location;
  globalThis.indexedDB = queueDatabase();
  // This fixture implements the queue store only, not the Library upgrade.
  await chrome.storage.local.set({ readingDataVersion: 1 });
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

test('queue checks the sender and each resolved tab before inspecting or storing a page', async (t) => {
  const hidden = { id: 8, incognito: true, title: 'Private article', url: 'https://private.example.test/article' };
  const regular = { id: 9, incognito: false, title: 'Public article', url: article };
  t.mock.method(chrome.tabs, 'get', async (id) => id === regular.id ? regular : hidden);
  const probe = t.mock.method(chrome.scripting, 'executeScript', async () => [{ result: 'text/html' }]);
  const add = { type: 'queue', action: 'add', url: hidden.url, title: hidden.title };
  const privateSender = { ...senders.options, tab: hidden };
  assert.equal((await send(add, privateSender)).code, 'private-queue');
  assert.equal((await send({ ...add, items: [add, { tabId: 9 }] }, privateSender)).code, 'private-queue');
  assert.equal((await queue('add', { tabId: 8, incognito: false })).code, 'private-queue');
  assert.equal(probe.mock.callCount(), 0);
  assert.deepEqual((await queue('get')).items, []);

  const { results } = await queue('add', { items: [{ tabId: 8 }, { tabId: 9 }] });
  assert.equal(results[0].code, 'private-queue');
  assert.equal(results[1].ok, true);
  assert.deepEqual(probe.mock.calls.map(({ arguments: [call] }) => call.target.tabId), [9]);
  assert.deepEqual((await queue('get')).items.map(({ title, url }) => [title, url]), [[regular.title, article]]);
});

test('all queue actions reject private or vanished documents and broadcasts carry no queue data', async (t) => {
  runtimeMessages.length = 0;
  const { id } = await queue('add', { url: article });
  await queue('play');
  const before = await queue('get');
  assert.equal(before.active, true);
  const changes = runtimeMessages.filter((message) => message.type === 'queue-changed');
  assert.ok(changes.length);
  for (const change of changes) assert.deepEqual(change, { type: 'queue-changed' });
  t.mock.method(chrome.runtime, 'getContexts', async ({ documentIds: [documentId] }) =>
    documentId === 'closed' ? [] : [{ documentId, incognito: true }]);
  for (const source of [
    { url: chrome.runtime.getURL('popup.html') },
    { ...senders.options, tab: { incognito: true } },
    { url: chrome.runtime.getURL('popup.html'), documentId: 'private' },
    { url: chrome.runtime.getURL('sidepanel.html'), documentId: 'closed' },
  ]) {
    for (const action of ['get', 'origins', 'check', 'add', 'remove', 'move', 'retry', 'clear', 'play', 'pause', 'stop', 'skip']) {
      const msg = { type: 'queue', action, id, url: inbox, which: 'all', to: 0, incognito: false };
      assert.deepEqual(await send(msg, source), { code: 'private-queue' }, action);
    }
  }
  assert.deepEqual(await queue('get'), before);
  assert.equal(starts.length, 1);
  assert.deepEqual(controls, []);
});

test('a replacement saved after the error survives confirmation of the old copy', async () => {
  const records = indexedDB.values;
  await queue('add', { url: article });
  const good = records.get('reading-queue');
  records.set('reading-queue', { ...good, iv: '' });
  const { recoveryId } = await queue('get');
  assert.ok(recoveryId);
  records.set('reading-queue', good);
  assert.equal((await queue('clear', { which: 'all', confirmed: true, recoveryId })).code, 'queue-changed');
  assert.equal((await queue('get')).items[0].url, article);
});

test('unreadable recovery requires a matching confirmed Clear all and never controls a player', async () => {
  const records = indexedDB.values;
  const key = 'reading-queue';
  for (const missing of [false, true]) {
    await queue('add', { url: article });
    if (missing) records.delete('reading-device-key-v1');
    else records.set(key, { ...records.get(key), ciphertext: 'broken' });
    const broken = records.get(key);
    const failure = await queue('get');
    assert.equal(failure.code, 'queue-unreadable');
    assert.ok(failure.recoveryId);
    const reset = { which: 'all', confirmed: true, recoveryId: failure.recoveryId };
    assert.equal((await queue('clear', { which: 'all' })).code, 'queue-unreadable');
    assert.equal((await queue('clear', { ...reset, confirmed: false })).code, 'confirmation-required');
    assert.equal((await queue('clear', { ...reset, which: 'finished' })).code, 'confirmation-required');
    assert.equal((await queue('clear', { ...reset, recoveryId: 'stale' })).code, 'queue-changed');
    assert.equal((await send({ type: 'queue', action: 'clear', ...reset },
      { ...senders.options, tab: { incognito: true } })).code, 'private-queue');
    assert.equal(records.get(key), broken);
    runtimeMessages.length = 0;
    assert.deepEqual(await queue('clear', reset), { ok: true });
    assert.equal(records.get(key), undefined);
    assert.equal(records.has('reading-device-key-v1'), !missing);
    assert.deepEqual(runtimeMessages, [{ type: 'queue-changed' }]);
    assert.deepEqual(await queue('get'), { active: false, current: null, items: [] });
    assert.equal((await queue('add', { url: inbox })).ok, true);
    assert.equal((await queue('clear', reset)).code, 'queue-changed');
    assert.equal((await queue('get')).items[0].url, inbox);
    await queue('clear', { which: 'all' });
  }
  assert.deepEqual(controls, []);
});

test('a pasted address belongs to the sending panel document even with another window open', async (t) => {
  const panel = { url: chrome.runtime.getURL('sidepanel.html') };
  const add = { type: 'queue', action: 'add', url: article };
  t.mock.method(chrome.runtime, 'getContexts', async ({ documentIds: [id] }) =>
    id === 'closed' ? [] : [{ documentId: id, incognito: id === 'private' }]);
  for (const documentId of ['private', 'closed']) {
    assert.equal((await send(add, { ...panel, documentId })).code, 'private-queue');
  }
  assert.deepEqual((await queue('get')).items, []);
  assert.equal((await send(add, { ...panel, documentId: 'regular' })).ok, true);
});

test('both queue context menus reject private clicks and still work in a regular window', async (t) => {
  const [click] = chrome.contextMenus.onClicked.listeners;
  const regular = { id: 9, url: article, incognito: false };
  const get = t.mock.method(chrome.tabs, 'get', async () => regular);
  const both = (source, linkUrl) => {
    click({ menuItemId: 'queue-page' }, source);
    click({ menuItemId: 'queue-link', linkUrl }, source);
  };
  both({ id: 8, incognito: true }, 'https://private.example.test/link');
  assert.equal(get.mock.callCount(), 0);
  assert.deepEqual((await queue('get')).items, []);
  both(regular, inbox);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual((await queue('get')).items.map((item) => item.url).sort(), [article, inbox]);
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
