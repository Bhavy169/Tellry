// Audiobooks in a browser that can't open a folder, as in Brave: once with no folder picker at all,
// once with a picker that refuses. The rest is real: private storage, encoders and file downloads.
//   node build.mjs && node scripts/smoke-book-download.mjs [dist]
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { copyExtension, launchWithExtension, openSettings, startServer, tabIdOf, until } from './smoke-kit.mjs';
import { startMockServer } from './mock-speech-server.mjs';
import { openZip } from '../src/zip-reader.js';

const extension = copyExtension(process.argv[2] || 'dist');
const userDataDir = mkdtempSync(join(tmpdir(), 'tellry-book-download-'));
const downloads = mkdtempSync(join(tmpdir(), 'tellry-book-files-'));
const lines = ['Première', 'A river runs through the forest.', 'Chapter two', 'The river reaches the sea.'];
const site = await startServer({ '/book': { body: '<meta charset="utf-8"><title>River walks</title><main>' +
  lines.map((line, i) => i % 2 ? '<p>' + line + '</p>' : '<h2>' + line + '</h2>').join('') + '</main>' } });
const voice = await startMockServer({ seconds: 1, delay: 400 });
const spoken = () => voice.requests.filter(req => req.input).map(req => req.input);
const errors = [];
let app, settings;
const click = async selector => {
  await settings.waitForSelector(selector, { visible: true });
  await settings.$eval(selector, el => el.scrollIntoView({ block: 'center' }));
  await settings.click(selector);
};
const text = selector => settings.$eval(selector, el => el.textContent);
const hidden = selector => settings.$eval(selector, el => !el.checkVisibility());
const startable = () => settings.waitForSelector('#export-start:enabled', { visible: true });
const ready = () => settings.$$eval('#book-files .export-file-name', items => items.map(item => item.textContent));
// What is left in Tellry's private storage: books, and clips kept to resume one.
const stored = () => settings.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const names = async folder => {
    const found = [];
    try { for await (const name of (await root.getDirectoryHandle(folder)).keys()) found.push(name); }
    catch (error) { if (error.name !== 'NotFoundError') throw error; }
    return found.length;
  };
  return { books: await names('tellry-books'), clips: await names('tellry-audiobook-v1') };
});
async function open(picker) {
  if (app) await app.close();
  app = await launchWithExtension(extension, { userDataDir, extension });
  const cdp = await app.browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  settings = await openSettings(app.browser, app.id, spoken().length ? undefined : {
    engine: 'localServer', localServer: { baseUrl: voice.url, model: 'kokoro', voice: 'af_heart' },
  }, { query: '#export' });
  settings.on('pageerror', error => errors.push(error.message));
  await settings.evaluateOnNewDocument(kind => {
    if (kind === 'missing') delete window.showDirectoryPicker;
    else window.showDirectoryPicker = async () => { throw new DOMException('Blocked', 'NotAllowedError'); };
  }, picker);
  await settings.setViewport({ width: 1160, height: 1360 });
  await settings.reload({ waitUntil: 'load' });
}
async function choose(format) {
  const source = await app.browser.newPage();
  await source.goto(site.origin + '/book');
  const id = await tabIdOf(settings, source.url());
  await settings.bringToFront();
  await settings.evaluate(tabId => chrome.storage.session.set({ exportRequest: { tabId, title: 'River walks' } }), id);
  await settings.waitForSelector('#export-start:not([hidden])', { visible: true });
  assert.doesNotMatch(await text('#export-facts'), /null/);
  await click(format);
  await settings.waitForSelector('#book-details', { visible: true });
}
async function agreeAndStart() {
  await startableAfterAgreement();
  await click('#export-start');
}
async function startableAfterAgreement() {
  await settings.waitForFunction(() => document.querySelector('#export-facts').textContent.includes('to download'));
  if (!await hidden('#export-agree-row')) await click('#export-agree');
  await startable();
}
async function finish() {
  await settings.waitForFunction(() => /^(Finished|Stopped)/.test(document.querySelector('#book-report').textContent) &&
    !document.querySelector('#export-notice-action').hidden, { timeout: 30000 });
  return text('#book-report');
}
async function save(name) {
  await click(`#book-files button[aria-label="Save audiobook: ${name}"]`);
  const path = join(downloads, name);
  await until(() => existsSync(path) && !existsSync(path + '.crdownload'), 'the download of ' + name);
  return readFileSync(path);
}
async function remove(name) {
  settings.once('dialog', dialog => dialog.accept());
  await click(`#book-files button[aria-label="Delete: ${name}"]`);
  await until(async () => !(await ready()).length, name + ' deleted');
  assert.equal((await stored()).books, 0);
}

try {
  // Closing Chrome part way loses the unfinished file but not the clips already made.
  await open('missing');
  console.log(app.version);
  assert.equal(await settings.evaluate(() => typeof window.showDirectoryPicker), 'undefined');
  await choose('#book-batch');
  assert.deepEqual([await hidden('#book-folder'), await hidden('#book-folder-note'), await hidden('#book-download-note')], [true, true, false]);
  for (const width of [390, 1160]) {
    await settings.setViewport({ width, height: 1360 });
    assert.ok(await settings.$eval('#export-quote', el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth + 1), width + ' px wide');
    if (process.env.TELLRY_BOOK_SHOTS) await (await settings.$('#export-quote')).screenshot({ path: join(process.env.TELLRY_BOOK_SHOTS, `book-download-${width}.png`) });
  }
  await agreeAndStart();
  await until(() => spoken().length === 3, 'the second chapter to start');
  await open('missing');
  await until(async () => (await stored()).books === 0, 'the abandoned file to be cleared');
  assert.deepEqual(await ready(), []);
  const before = spoken().length;
  await choose('#book-batch');
  assert.match(await text('#export-facts'), /[1-3] clips? remaining.*[1-3] clips? reusable/);
  if (!await hidden('#book-retry-row')) await click('#book-retry');
  await agreeAndStart();
  assert.match(await finish(), /^Finished\. River walks\.zip is ready with 2 chapters\. Press Save audiobook/);
  assert.ok(spoken().length - before <= 2, 'the first chapter was not requested again');
  assert.deepEqual(await stored(), { books: 1, clips: 0 });
  console.log('PASS: no picker. An interrupted book resumed from its saved clips and became one ZIP.');

  // Only the finished book is left, so only the background's own check can schedule its deletion.
  const CLEANUP = 'tellry-audiobook-cleanup';
  await settings.evaluate(name => chrome.alarms.clear(name), CLEANUP);
  await open('missing');
  await settings.waitForSelector('#book-files .export-file', { visible: true });
  assert.deepEqual(await ready(), ['River walks.zip']);
  const cleanup = await until(() => settings.evaluate(name => chrome.alarms.get(name), CLEANUP), 'the clean-up to be scheduled');
  const days = (cleanup.scheduledTime - Date.now()) / 86400_000;
  assert.ok(days > 6.9 && days <= 7, 'deleted after seven days: ' + days);
  if (process.env.TELLRY_BOOK_SHOTS) await (await settings.$('#section-export')).screenshot({ path: join(process.env.TELLRY_BOOK_SHOTS, 'book-ready.png') });
  const zip = await save('River walks.zip');
  const archive = await openZip(zip);
  let at = 0;
  for (const name of ['01 - Première.mp3', '02 - Chapter two.mp3']) {
    const chapter = Buffer.from(await archive.readBytes(name));
    assert.equal(chapter.toString('latin1', 0, 3), 'ID3');
    assert.ok(chapter.length > 5000 && chapter.includes('River walks'));
    assert.equal(zip.readUInt32LE(at + 14), crc32(chapter));
    at += 30 + zip.readUInt16LE(at + 26) + chapter.length;
    const seconds = await settings.evaluate(async b64 => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      return (await new OfflineAudioContext(1, 1, 24000).decodeAudioData(bytes.buffer)).duration;
    }, chapter.toString('base64'));
    assert.ok(seconds > 2 && seconds < 4, name + ' decodes: ' + seconds);
  }
  if (process.env.TELLRY_BOOK_SAMPLE) (await import('node:fs')).writeFileSync(process.env.TELLRY_BOOK_SAMPLE, zip);
  await remove('River walks.zip');
  console.log('PASS: the ZIP survived a restart, downloaded with both chapters intact, and was deleted.');

  await open('refused');
  await choose('#book-m4b');
  await settings.waitForFunction(() => document.querySelector('#book-codec').textContent);
  assert.ok(await settings.$eval('#export-start', el => el.disabled), 'a folder is still expected at first');
  await click('#book-folder');
  await settings.waitForSelector('#book-download-note', { visible: true });
  await agreeAndStart();
  assert.match(await finish(), /^Finished\. River walks\.m4b is ready with 2 chapters\./);
  const m4b = await save('River walks.m4b');
  assert.equal(m4b.toString('latin1', 4, 12), 'ftypM4B ');
  for (const marker of ['moov', 'chpl', 'Première', 'Chapter two']) assert.ok(m4b.includes(marker), marker);
  await remove('River walks.m4b');
  assert.deepEqual(await stored(), { books: 0, clips: 0 });
  assert.deepEqual(errors, []);
  console.log('PASS: a picker that refuses. The M4B was made and downloaded instead.', await text('#book-codec'));
} finally {
  await app?.close();
  await site.close();
  await voice.close();
  for (const dir of [extension, userDataDir, downloads]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
