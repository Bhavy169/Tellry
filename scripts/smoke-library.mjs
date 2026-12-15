// Real profile restart, synthetic local text and loopback speech only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { libraryId } from '../src/library.js';
import { fingerprint } from '../src/positions.js';
import { launchWithExtension, openSettings, startServer, until } from './smoke-kit.mjs';
import { libraryExtension, savedItems } from './smoke-library-data.mjs';

const extension = libraryExtension(process.argv[2] || 'dist');
const userDataDir = mkdtempSync(join(tmpdir(), 'tl-library-'));
const article = { body: '<main><p>The next mile follows a riverbank.</p><p>A new bridge crosses the river.</p></main>' };
const server = await startServer({ '/walk': article });
const errors = [];
const stress = process.argv.includes('--stress');
let run, panel;
const shot = async (p, name) => {
  if (process.env.TELLRY_SHOTS) {
    await new Promise(resolve => setTimeout(resolve, 300));
    await p.screenshot({ path: join(process.env.TELLRY_SHOTS, name + '.png') });
  }
};
async function page(path) {
  const p = await run.browser.newPage();
  p.setDefaultTimeout(stress ? 60000 : 20000);
  p.on('pageerror', error => errors.push(error.message));
  await p.goto('chrome-extension://' + run.id + '/' + path);
  return p;
}
async function library() {
  const p = await page('sidepanel.html');
  await p.setViewport({ width: 340, height: 760 });
  await p.waitForSelector('#tab-recent');
  await p.click('#tab-recent');
  await p.select('#sp-shelf', 'saved');
  await p.waitForSelector('#sp-saved article', { visible: true });
  return p;
}
const items = () => savedItems(panel);
const stored = (p = panel) => p.evaluate(async () => new Promise((resolve, reject) => {
  const request = indexedDB.open('tellry-reader');
  request.onerror = () => reject(request.error);
  request.onsuccess = () => {
    const db = request.result;
    const count = db.transaction('copies').objectStore('copies').count();
    count.onsuccess = () => { db.close(); resolve(count.result); };
  };
}));
try {
  run = await launchWithExtension(extension, { extension, userDataDir });
  await openSettings(run.browser, run.id, { engine: 'localServer',
    localServer: { baseUrl: server.origin + '/v1', model: 'kokoro', voice: 'af_heart' } });
  const book = await page('reader.html?open');
  await book.waitForSelector('#paste-open', { visible: true });
  const lines = Array.from({ length: stress ? 10000 : 75 }, (_, i) => 'Passage ' + (i+1) + ' describes a bend in the river.');
  await book.evaluate(lines => {
    document.querySelector('#paste-text').value = ['# Walking routes', ...lines].join('\n\n');
    document.querySelector('#paste-format').value = 'markdown';
    document.querySelector('#reader-paste').requestSubmit();
  }, lines);
  await book.waitForSelector('#reader-keep', { visible: true });
  book.once('dialog', d => d.dismiss());
  await book.click('#reader-keep');
  assert.equal(await book.evaluate(async () => (await chrome.storage.local.get('listeningLibrary')).listeningLibrary), undefined);
  // Startup migration may have created an empty copies store.
  if (await book.evaluate(async () => (await indexedDB.databases()).some(db => db.name === 'tellry-reader')))
    assert.equal(await stored(book), 0);
  book.once('dialog', d => d.accept());
  await book.click('#reader-keep');
  await book.waitForFunction(() => document.querySelector('#reader-status').textContent.includes('Saved on this device'));
  await book.waitForFunction(() => document.querySelector('#reader-keep').textContent === 'Kept offline');
  await shot(book, 'stored-reader');
  panel = await library();
  assert.equal(await stored(), 1);
  assert.ok(!JSON.stringify(await items()).includes('bend in the river'));
  await panel.click('#sp-saved .sp-tools button:last-child');
  await panel.type('#sp-organize input', 'Trips');
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(() => document.querySelector('#sp-collection').options.length === 2);
  await panel.select('#sp-collection', 'Trips');
  await panel.type('#sp-library-search', 'missing');
  await panel.waitForFunction(() => !document.querySelector('#sp-saved article'));
  await panel.focus('#sp-library-search');
  await panel.keyboard.down('Control');
  await panel.keyboard.press('a');
  await panel.keyboard.up('Control');
  await panel.keyboard.press('Backspace');
  assert.equal(await panel.$eval('#sp-library-search', e => e.value), '');
  await panel.waitForSelector('#sp-saved article');
  console.log('PASS: collection and search');
  await book.bringToFront();
  await book.click('#reader-read');
  await panel.bringToFront();
  await panel.waitForSelector('#sp-status-pill[data-status="playing"]');
  await panel.click('#tab-transcript');
  await panel.waitForSelector('#sp-find', { visible: true });
  // Optional accelerated long-book test. Seek far enough to replace the whole
  // transcript window, check retained heap after warm-up, then test recovery.
  if (stress) {
    const sessions = await Promise.all([book, panel].map(p => p.createCDPSession()));
    const usage = async () => Promise.all(sessions.map(async session => {
      await session.send('HeapProfiler.collectGarbage');
      return (await session.send('Runtime.getHeapUsage')).usedSize;
    }));
    let baseline;
    for (let i = 1; i <= 60; i++) {
      const index = i === 60 ? 5 : 100 + i * 619 % 9500;
      const reply = await panel.evaluate(async index => {
        const { readerTranscript: t } = await chrome.storage.session.get('readerTranscript');
        return chrome.tabs.sendMessage(t.tabId, { type: 'listening', action: 'jump', readingId: t.readingId, index }, { frameId: 0 });
      }, index);
      assert.ok(reply?.ok, 'Seek ' + i + ' to ' + index + ': ' + reply?.error);
      await panel.waitForFunction(index => document.querySelector('#sp-status-pill').dataset.status === 'playing' &&
        Number(document.querySelector('.sp-sentence.is-active')?.dataset.sentence) === index, {}, index);
      await until(async () => (await items())[0]?.anchor?.index === index, 'persisted seek');
      if (i === 10) baseline = await usage();
      if (i % 10 === 0) console.log('Verified seeks:', i);
    }
    const growth = (await usage()).map((bytes, i) => bytes - baseline[i]);
    console.log('Retained JS heap change in bytes (Reader, panel)', growth);
    assert.ok(growth.every(bytes => bytes < 16 * 1024 * 1024));
  }
  await panel.click('#sp-find');
  await panel.type('#sp-search input', 'Passage 51 describes');
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('#sp-matches .sp-result');
  await panel.click('#sp-matches .sp-result');
  await panel.waitForFunction(() => document.querySelector('.sp-sentence.is-active')?.textContent.includes('Passage 51'));
  await panel.waitForSelector('#sp-status-pill[data-status="playing"]');
  await panel.click('#sp-toggle');
  await panel.waitForSelector('#sp-status-pill[data-status="paused"]');
  // Playback can advance between selecting the result and pressing Pause.
  // Verify the sentence actually paused on, independently of the saved record.
  const paused = await panel.$eval('.sp-sentence.is-active', el => ({
    index: Number(el.dataset.sentence), text: el.textContent.trim(),
  }));
  assert.ok(paused.index >= 51);
  assert.equal(paused.text, lines[paused.index - 1]);
  await until(async () => (await items())[0].anchor?.index === paused.index, 'saved progress');
  console.log('PASS: saved progress before restart');
  await run.close();
  run = await launchWithExtension(extension, { extension, userDataDir });
  panel = await library();
  const [saved] = await items();
  assert.equal(saved.collection, 'Trips');
  assert.ok(saved.remaining > 0);
  await panel.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await shot(panel, 'saved-library');
  await panel.setViewport({ width: 320, height: 720 });
  await panel.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await shot(panel, 'saved-dark');
  assert.ok(await panel.evaluate(() => document.body.scrollWidth <= innerWidth));
  server.speech.length = 0;
  await panel.click('#sp-saved button.primary');
  await until(() => server.speech.length, 'speech after browser restart', { timeout: stress ? 60000 : 15000 });
  assert.ok(server.speech[0].startsWith(paused.text), 'resume must start with the paused sentence');
  console.log('PASS: resumed the paused sentence after restart');
  await panel.bringToFront();
  await panel.waitForSelector('#sp-stop', { visible: true });
  await panel.click('#sp-stop');
  await panel.click('#tab-recent');
  await panel.select('#sp-shelf', 'saved');
  console.log('PASS: declined copy, consent, collections, search and direct resume after Chrome restart');
  const cdp = await panel.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: userDataDir });
  const backup = join(userDataDir, 'tellry-library.json');
  let warning;
  panel.on('dialog', d => { warning = d.message(); return d.accept(); });
  await panel.click('#sp-library-export');
  const encrypted = join(userDataDir, 'tellry-library-encrypted.json');
  const pass = 'synthetic library example';
  await panel.waitForSelector('#sp-backup[open]');
  assert.equal(await panel.evaluate(() => document.activeElement.id), 'sp-password');
  await panel.keyboard.press('Escape');
  await panel.waitForSelector('#sp-backup:not([open])');
  assert.equal(await panel.evaluate(() => document.activeElement.id), 'sp-library-export');
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('#sp-backup[open]');
  await panel.setViewport({ width: 300, height: 480 });
  for (const scheme of ['light', 'dark']) {
    await panel.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    assert.equal(await panel.$eval('#sp-backup', box => box.scrollWidth <= box.clientWidth), true);
    if (process.env.TELLRY_TEST_SHOTS) await panel.screenshot({ path: join(process.env.TELLRY_TEST_SHOTS, scheme + '.png') });
  }
  await panel.type('#sp-password', pass);
  await panel.type('#sp-repeat', pass);
  await panel.keyboard.press('Enter');
  await until(() => existsSync(encrypted), 'protected library download');
  assert.doesNotMatch(readFileSync(encrypted, 'utf8'), /Trips|Walking routes|synthetic library example/);
  await panel.waitForFunction(() => !document.querySelector('#sp-password').value);
  await panel.click('#sp-library-export');
  await panel.click('#sp-protect');
  await panel.click('#sp-backup-submit');
  await until(() => existsSync(backup), 'library download');
  await panel.setViewport({ width: 520, height: 850 });
  assert.match(warning, /plain[- ]text|unencrypted/i);
  const text = readFileSync(backup, 'utf8');
  assert.equal(JSON.parse(text).items[0].collection, 'Trips');
  assert.doesNotMatch(text, /bend in the river|"offline"/);
  await panel.click('#sp-saved summary');
  await panel.click('#sp-saved details button:last-child');
  await panel.waitForFunction(() => !document.querySelector('#sp-saved article'));
  assert.equal(await stored(), 0);
  assert.deepEqual(await items(), []);
  await (await panel.$('#sp-library-file')).uploadFile(encrypted);
  await panel.waitForSelector('#sp-backup[open]');
  await panel.type('#sp-password', 'wrong password');
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('#sp-backup-error:not(:empty)');
  assert.deepEqual(await items(), []);
  await panel.keyboard.type(pass);
  await panel.keyboard.press('Enter');
  await panel.waitForSelector('#sp-saved article');
  assert.equal((await items())[0].collection, 'Trips');
  await panel.click('#sp-saved summary');
  await panel.click('#sp-saved details button:last-child');
  await panel.waitForFunction(() => !document.querySelector('#sp-saved article'));
  console.log('PASS: protected download, narrow panel, keyboard, wrong-password retry and restore');
  await (await panel.$('#sp-library-file')).uploadFile(backup);
  await panel.waitForSelector('#sp-saved article');
  assert.equal((await items())[0].offline, undefined);
  assert.equal(await stored(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS: metadata backup, permanent copy removal and restore without text');
  // A 3.4 item has no anchor of its own. Resume via the older Recent position.
  const url = server.origin + '/walk';
  const item = { id: await libraryId(url), title: 'Weekend walks', url, marks: [],
    favourite: false, completed: false, updated: Date.now() };
  const anchor = { index: 1, sentence: fingerprint('A new bridge crosses the river.') };
  // Simulate an upgrade with both pre-anchor and anchored records. Restart
  // the actual worker and check migration before attempting playback.
  const anchored = { ...JSON.parse(text).items[0], updated: item.updated - 1 };
  await panel.evaluate(async (item, anchor, anchored) => {
    await chrome.storage.local.remove(['readingDataVersion', 'listeningLibrary:' + anchored.id]);
    await chrome.storage.local.set({ listeningLibrary: [item, anchored], positions: { [item.url]: anchor } });
  }, item, anchor, anchored);
  await run.close();
  run = await launchWithExtension(extension, { extension, userDataDir });
  panel = await library();
  await panel.waitForFunction(async () => (await chrome.storage.local.get('readingDataVersion')).readingDataVersion === 1);
  assert.deepEqual(await items(), [item, anchored]);
  console.log('PASS: startup encrypted legacy 3.4 and 3.5 items without losing progress');
  const resume = '#sp-saved button.primary';
  await panel.waitForSelector('#sp-saved article[data-id="' + item.id + '"] button.primary');
  server.speech.length = 0;
  await panel.click(resume);
  await until(() => server.speech.length, 'legacy resume');
  assert.match(server.speech[0], /^A new bridge/);
  await panel.bringToFront();
  await panel.waitForSelector('#sp-stop', { visible: true });
  await panel.click('#sp-stop');
  await panel.waitForSelector('#sp-status-pill[data-status="idle"]');
  await panel.click('#tab-recent');
  await panel.select('#sp-shelf', 'saved');
  article.body = '<main><p>A different article has replaced the previous text.</p></main>';
  server.speech.length = 0;
  await panel.click(resume);
  await until(() => panel.$eval('#sp-feedback', el => el.textContent.includes('saved place')), 'changed page refusal');
  assert.equal(server.speech.length, 0);
  assert.deepEqual(errors, []);
  console.log('PASS: 3.4 web item resumed from Recent, changed passage refused before speech');
} catch (error) {
  console.error(error.message, errors);
  if (panel && !panel.isClosed()) console.error(await panel.evaluate(() => document.body.innerText.slice(0, 520)).catch(() => ''));
  throw error;
} finally {
  try { await run?.close(); } finally {
    await server.close();
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3 });
    rmSync(extension, { recursive: true, force: true });
  }
}
