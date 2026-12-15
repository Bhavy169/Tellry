// Start with synthetic 3.5 data in a disposable Chrome profile. No user profile,
// outside network or paid provider is used. Exercise upgrades and Incognito.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchWithExtension, openSettings, startServer, copyExtension, until } from './smoke-kit.mjs';
import { libraryId } from '../src/library.js';
import { localDocId } from '../src/reader-doc.js';

const extension = copyExtension(process.argv[2] || 'dist');
const userDataDir = mkdtempSync(join(tmpdir(), 'tl-privacy-'));
const launch = () => launchWithExtension(extension, { extension, userDataDir });
const server = await startServer({ '/private-check': { body: '<title>PrivateCanary</title><main>' +
  '<p>This synthetic document stays inside the test browser.</p>'.repeat(35) + '</main>' } });
let run;
async function view(path) {
  const page = await run.browser.newPage();
  page.setDefaultTimeout(12000);
  await page.goto('chrome-extension://' + run.id + '/' + path);
  return page;
}
async function inspect(page, id, seed) {
  return page.evaluate(async (id, seed) => {
    async function record(name, store, key, value) {
      return new Promise((resolve, reject) => {
        const open = indexedDB.open(name, 1);
        open.onupgradeneeded = () => open.result.createObjectStore(store);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction(store, value ? 'readwrite' : 'readonly');
          const s = tx.objectStore(store);
          const op = value ? s.put(value, key) : s.get(key);
          tx.oncomplete = () => { db.close(); resolve(op.result); };
          tx.onabort = () => reject(tx.error);
        };
      });
    }
    if (seed) {
      await chrome.storage.local.remove('readingDataVersion');
      await chrome.storage.local.set(seed.local);
    }
    const copy = await record('tellry-reader', 'copies', id, seed?.copy);
    const queue = await record('narro-state', 'kv', 'reading-queue', seed?.queue);
    const local = await chrome.storage.local.get(null);
    return { local, copy, queue };
  }, id, seed);
}

try {
  run = await launch();
  const setup = await openSettings(run.browser, run.id, { engine: 'localServer',
    localServer: { baseUrl: server.origin + '/v1', voice: 'af_heart', model: 'kokoro' } });
  const doc = { id: 'b'.repeat(32), title: 'SavedCanary', blocks: [{ kind: 'p', text: 'OfflineCanary in a sample file.' }], url: '' };
  const id = await libraryId('reader:' + await localDocId(doc));
  const url = server.origin + '/queued';
  await inspect(setup, id, {
    copy: { doc, id, heading: false },
    local: { positions: { [url]: { index: 1, title: 'RecentCanary', url, time: 10, sentence: 'ac' } },
      listeningLibrary: [{ id, marks: [], title: doc.title, completed: false, offline: true, updated: 1 }] },
    queue: { version: 1, active: false, items: [{ id: 'queued', title: 'QueueCanary', status: 'queued', url }] },
  });
  console.log('Synthetic legacy profile prepared');
  await run.close();
  run = await launch();
  const settings = await openSettings(run.browser, run.id, null, { query: '#reading' });
  await until(async () => (await inspect(settings, id)).local.readingDataVersion === 1, 'migration');
  const migrated = await inspect(settings, id);
  for (const item of [migrated.local.positions, migrated.local.listeningLibrary, migrated.copy, migrated.queue]) {
    assert.equal(item?.format, 'tellry-reading-v1');
  }
  assert.doesNotMatch(JSON.stringify(migrated), /Canary|\/queued/);
  console.log('Migration completed on restart');
  const reader = await view('reader.html?library=' + id);
  await reader.waitForFunction(() => document.querySelector('#reader-article')?.textContent.includes('OfflineCanary'));
  const panel = await view('sidepanel.html');
  await panel.click('#tab-recent');
  await panel.waitForFunction(() => document.querySelector('#sp-recent-list')?.textContent.includes('RecentCanary'));
  console.log('The saved copy and recent item opened');
  await settings.bringToFront();
  const queue = await settings.evaluate(() => chrome.runtime.sendMessage({ type: 'queue', action: 'get' }));
  assert.match(JSON.stringify(queue), /QueueCanary/);
  assert.equal(await settings.$eval('#remember-reading', s => s.checked), false);
  await settings.click('#remember-reading');
  await settings.waitForFunction(async () => (await chrome.storage.local.get('rememberReading')).rememberReading);
  settings.once('dialog', d => d.accept());
  await settings.click('#clear-history');
  await panel.bringToFront();
  await panel.waitForFunction(() => !document.querySelector('#sp-recent-list .sp-recent-item'));
  const cleared = await inspect(settings, id);
  assert.equal(cleared.local.positions, undefined);
  assert.deepEqual(cleared.local.listeningLibrary, migrated.local.listeningLibrary);
  assert.deepEqual(cleared.copy, migrated.copy);
  console.log('PASS: legacy queue, positions, library and offline copies encrypted and usable after upgrade. History control clears only positions.');

  if (process.argv.includes('--incognito')) {
    const manager = await run.browser.newPage();
    await manager.goto('chrome://extensions/?id=' + run.id);
    const toggle = await manager.waitForSelector('pierce/#allow-incognito');
    await toggle.click();
    await until(async () => settings.evaluate(() => chrome.extension.isAllowedIncognitoAccess()).catch(() => false), 'Incognito enabled');
    const context = await run.browser.createBrowserContext();
    const tab = await context.newPage();
    const address = server.origin + '/private-check';
    await tab.goto(address);
    const tabId = await settings.evaluate(async url => (await chrome.tabs.query({ url })).find(t => t.incognito)?.id, address);
    assert.ok(tabId);
    const send = m => settings.evaluate(m => chrome.runtime.sendMessage(m), { ...m, tabId });
    assert.equal((await send({type: 'queue', action: 'add'})).code, 'private-queue');
    assert.equal((await send({type: 'export-quote'})).code, 'private-export');
    await send({type: 'start-reading', mode: 'toggle'});
    await until(() => server.speech.length > 0, 'private playback');
    await settings.waitForFunction(async () => (await chrome.storage.session.get('readerState')).readerState?.title === 'Private page');
    const raw = await settings.evaluate(() => chrome.storage.session.get(null));
    assert.doesNotMatch(JSON.stringify(raw), /PrivateCanary|private-check/);
    await context.close();
    assert.equal((await inspect(settings, id)).local.positions, undefined);
    assert.doesNotMatch(JSON.stringify(await send({ type: 'queue', action: 'get' })), /PrivateCanary|private-check/);
    console.log('PASS: private window plays with a masked title. No saved history, queue addition or audio export.');
  }
} finally {
  await run?.close();
  await server.close();
  for (const dir of [extension, userDataDir]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
