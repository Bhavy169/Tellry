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
const launch = () => launchWithExtension(extension, { extension, userDataDir, allowInstall: true });
const server = await startServer({ '/private-check': { body: '<title>PrivateCanary</title><main>' +
  '<p>This synthetic document stays inside the test browser.</p>'.repeat(35) + '</main>' } });
let run;
async function view(path) {
  const page = await run.browser.newPage();
  page.setDefaultTimeout(12000);
  await page.goto('chrome-extension://' + run.id + '/' + path);
  return page;
}

async function waitForReadingStartup(page) {
  // The version covers positions, Library metadata and copies. Queue recovery
  // starts separately under its own lock. Wait behind it without reading the
  // queue through the app, which would itself migrate a legacy record.
  await page.waitForFunction(async () => (await chrome.storage.local.get('readingDataVersion')).readingDataVersion === 1);
  await page.evaluate(() => navigator.locks.request('narro-reading-queue', { signal: AbortSignal.timeout(15000) }, () => {}));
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
  await waitForReadingStartup(setup); // finish the empty profile's upgrade before seeding legacy data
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
  let settings = await openSettings(run.browser, run.id, null, { query: '#reading' });
  await waitForReadingStartup(settings);
  const migrated = await inspect(settings, id);
  const { positions, listeningLibrary } = migrated.local;
  for (const [name, item] of Object.entries({ positions, listeningLibrary, copy: migrated.copy, queue: migrated.queue })) {
    assert.equal(item?.format, 'tellry-reading-v1', `Expected encrypted ${name} after restart`);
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
    const toggle = await manager.waitForSelector('pierce/#allow-incognito', { visible: true });
    await toggle.evaluate(el => (el.shadowRoot?.querySelector('cr-toggle') || el).click());
    await until(() => manager.$eval('pierce/#allow-incognito', el => el.checked || el.shadowRoot?.querySelector('cr-toggle')?.checked).catch(() => false), 'Incognito switch on');
    // Changing Incognito access reloads the extension and invalidates old pages.
    await run.close();
    run = await launch();
    settings = await openSettings(run.browser, run.id);
    assert.equal(await settings.evaluate(() => chrome.extension.isAllowedIncognitoAccess()), true);
    const address = server.origin + '/private-check';
    const win = await settings.evaluate(url => chrome.windows.create({ incognito: true, url }), address);
    const tabId = win.tabs[0].id;
    assert.equal(win.tabs[0].incognito, true);
    await until(() => settings.evaluate(async id => (await chrome.tabs.get(id)).status === 'complete', tabId), 'private page');
    assert.ok(tabId);
    const cdp = await run.browser.target().createCDPSession();
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    const targetId = targetInfos.find(info => info.url === address)?.targetId;
    assert.ok(targetId);
    await cdp.send('Extensions.triggerAction', { id: run.id, targetId });
    const target = await run.browser.waitForTarget(t => t.url().endsWith('/popup.html'), { timeout: 10000 });
    const popup = (await target.page()) ?? await target.asPage();
    await popup.waitForFunction(() => document.querySelector('#queue-count')?.textContent === 'Incognito', { timeout: 5000 });
    assert.equal(await popup.$eval('#queue-toggle', b => b.disabled), true);
    assert.doesNotMatch(await popup.content(), /QueueCanary/);
    for (const action of ['get', 'play', 'clear']) {
      const blocked = await popup.evaluate(action => chrome.runtime.sendMessage({ type: 'queue', action, which: 'all' }), action);
      assert.equal(blocked?.code, 'private-queue', action);
    }
    console.log('PASS: Incognito toolbar popup cannot see, play or clear the regular queue.');
    await settings.bringToFront();
    const send = m => settings.evaluate(m => chrome.runtime.sendMessage(m), { ...m, tabId });
    assert.equal((await send({type: 'queue', action: 'add'})).code, 'private-queue');
    assert.equal((await send({type: 'export-quote'})).code, 'private-export');
    await send({type: 'start-reading', mode: 'toggle'});
    await until(() => server.speech.length > 0, 'private playback');
    await settings.waitForFunction(async () => (await chrome.storage.session.get('readerState')).readerState?.title === 'Private page');
    const raw = await settings.evaluate(() => chrome.storage.session.get(null));
    assert.doesNotMatch(JSON.stringify(raw), /PrivateCanary|private-check/);
    await settings.evaluate(id => chrome.windows.remove(id), win.id);
    assert.equal((await inspect(settings, id)).local.positions, undefined);
    assert.doesNotMatch(JSON.stringify(await send({ type: 'queue', action: 'get' })), /PrivateCanary|private-check/);
    console.log('PASS: private window plays with a masked title. No saved history, queue addition or audio export.');
  }
  // Lose only this throwaway profile's reading key. Both resets should
  // require confirmation and neither may clear the other collection.
  await settings.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('narro-state');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete('reading-device-key-v1');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }));
  const recovery = await view('sidepanel.html');
  await recovery.click('#tab-recent');
  await recovery.select('#sp-shelf', 'saved');
  await recovery.waitForSelector('#sp-library-reset', { visible: true });
  recovery.once('dialog', d => d.dismiss());
  await recovery.click('#sp-library-reset');
  assert.deepEqual((await inspect(settings, id)).copy, migrated.copy);
  recovery.once('dialog', d => d.accept());
  await recovery.click('#sp-library-reset');
  await until(async () => !(await inspect(settings, id)).local.listeningLibrary, 'Library reset');
  const remaining = await inspect(settings, id);
  assert.equal(remaining.copy, undefined);
  assert.deepEqual(remaining.queue, migrated.queue);
  await recovery.click('#tab-queue');
  await recovery.waitForSelector('#queue-clear-all:enabled', { visible: true });
  recovery.once('dialog', d => d.accept());
  await recovery.click('#queue-clear-all');
  await until(async () => !(await inspect(settings, id)).queue, 'Queue reset');
  assert.equal((await inspect(settings, id)).local.settings.engine, 'localServer');
  console.log('PASS: a lost reading key offers separate confirmed resets and preserves settings.');
} finally {
  await run?.close();
  await server.close();
  for (const dir of [extension, userDataDir]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
