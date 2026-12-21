// Restart a real edited M4B twice, between chapters and during finalisation.
// Only the native picker, low space and the speech service are simulated.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyExtension, launchWithExtension, openSettings, startServer, tabIdOf } from './smoke-kit.mjs';
import { startMockServer } from './mock-speech-server.mjs';

const extension = copyExtension(process.argv[2] || 'dist');
const userDataDir = mkdtempSync(join(tmpdir(), 'tellry-draft-book-'));
const lines = ['Chapter one', 'A river runs through the forest.', 'Chapter two', 'The river reaches the sea.'];
const edited = lines.map(line => line.replace('river', 'stream'));
const site = await startServer({ '/book': { body: '<title>River walks</title><main>' +
  lines.map(line => '<p>' + line + '</p>').join('') + '</main>' } });
const voice = await startMockServer({ seconds: 1 });
const spoken = () => voice.requests.filter(req => req.input).map(req => req.input);
const errors = [];
let app, settings;
const click = async selector => {
  await settings.waitForSelector(selector + ':enabled', { visible: true });
  await settings.$eval(selector, el => el.scrollIntoView({ block: 'center' }));
  await settings.click(selector);
};
const disabled = () => settings.$eval('#export-start', el => el.disabled);
const facts = () => settings.$eval('#export-facts', el => el.textContent);
async function open(stopAt) {
  if (app) await app.close();
  app = await launchWithExtension(extension, { userDataDir, extension });
  const first = stopAt === 'mdat';
  settings = await openSettings(app.browser, app.id, first && {
    engine: 'localServer', localServer: { baseUrl: voice.url, model: 'kokoro', voice: 'af_heart' },
  }, { query: '#export' });
  settings.on('pageerror', error => errors.push(error.message));
  await settings.setViewport({ width: 1160, height: 1360 });
  const source = await app.browser.newPage();
  await source.goto(site.origin + '/book');
  const id = await tabIdOf(settings, source.url());
  await settings.bringToFront();
  await settings.evaluate(async (tabId, stop, fallback) => {
    if (fallback) window.AudioEncoder = undefined;
    const estimate = navigator.storage.estimate.bind(navigator.storage);
    navigator.storage.estimate = () => window.lowSpace ? Promise.resolve({ quota: 1024, usage: 1024 }) : estimate();
    window.showDirectoryPicker = async () => {
      const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('Books', { create: true });
      if (!stop) return folder;
      const get = folder.getFileHandle.bind(folder);
      folder.getFileHandle = async (name, options) => {
        const handle = await get(name, options);
        const create = handle.createWritable.bind(handle);
        handle.createWritable = async opts => {
          const writer = await create(opts);
          const write = writer.write.bind(writer);
          writer.write = async blob => {
            await write(blob);
            if (await blob.slice(4, 8).text() === stop) {
              window.pausedAt = stop;
              await new Promise(() => {}); // close Chrome before the next write
            }
          };
          return writer;
        };
        return handle;
      };
      return folder;
    };
    await chrome.storage.session.set({ exportRequest: { tabId, title: 'River walks' } });
  }, id, stopAt, !!process.env.TELLRY_NO_AAC);
  await click('#export-edit');
  if (first) {
    await click('#edit-find');
    await settings.type('#edit-query', 'river');
    await settings.type('#edit-replacement', 'stream');
    await click('#edit-replace-all');
    await click('#edit-save');
    await settings.waitForSelector('#edit-load', { visible: true });
  } else {
    await click('#edit-load');
    await settings.waitForFunction(() => document.querySelector('#edit-text').value.includes('stream'));
  }
  assert.match(await settings.$eval('#edit-text', el => el.value), /stream/);
  await settings.select('#edit-chapter', '2');
  assert.match(await settings.$eval('#edit-text', el => el.value), /stream/);
  await click('#edit-apply');
  await click('#book-m4b');
  await click('#book-folder');
  await settings.waitForFunction(() => document.querySelector('#book-folder').textContent.includes('Books') &&
    document.querySelector('#export-facts').textContent.includes('temporary space'));
  assert.ok(await settings.$eval('#book-retry-row', el => el.hidden), 'no request was in flight');
  assert.equal(await settings.$eval('#export-agree', el => el.checked), false);
}
async function interrupt(type) {
  await click('#export-start');
  await settings.waitForFunction(() => window.pausedAt || /^Stopped/.test(document.querySelector('#book-report').textContent));
  assert.equal(await settings.evaluate(() => window.pausedAt), type, await settings.$eval('#book-report', el => el.textContent));
}

try {
  await open('mdat');
  assert.deepEqual(spoken(), []);
  await click('#export-agree');
  // Drop space between consent and Start. The check must precede any file or request.
  await settings.evaluate(() => { window.lowSpace = true; });
  await click('#export-start');
  await settings.waitForSelector('#export-notice-action', { visible: true });
  assert.match(await settings.$eval('#export-notice-text', el => el.textContent), /temporary space/);
  assert.ok(await disabled());
  assert.equal(await settings.evaluate(async () => (await (await window.showDirectoryPicker()).keys().next()).done), true);
  assert.deepEqual(spoken(), []);
  if (process.env.TELLRY_SPACE_SHOT) {
    await settings.setViewport({ width: 390, height: 1670 });
    const card = await settings.$('#export-quote');
    await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth + 1));
    await card.screenshot({ path: process.env.TELLRY_SPACE_SHOT });
  }
  await settings.evaluate(() => { window.lowSpace = false; });
  await click('#export-notice-action');
  await settings.waitForSelector('#export-agree:enabled', { visible: true });
  assert.ok(await disabled(), 'renew cost agreement after a space check');
  await click('#export-agree');
  await interrupt('mdat');
  assert.deepEqual(spoken(), edited.slice(0, 2));
  console.log('PASS: low space blocked speech and file creation. Interrupted after the edited first chapter.');

  await open('moov');
  assert.match(await facts(), /2 clips remaining.*2 clips reusable/);
  assert.ok(await disabled(), 'restarting requires new consent');
  assert.deepEqual(spoken(), edited.slice(0, 2));
  await click('#export-agree');
  await interrupt('moov');
  assert.deepEqual(spoken(), edited);
  console.log('PASS: reloaded the draft, reused chapter one and interrupted the final M4B write.');

  await open(null);
  assert.match(await facts(), /0 clips remaining.*4 clips reusable/);
  assert.ok(await settings.$eval('#export-agree-row', el => el.hidden));
  await click('#export-start');
  await settings.waitForFunction(() => /^(Finished|Stopped)/.test(document.querySelector('#book-report').textContent));
  assert.match(await settings.$eval('#book-report', el => el.textContent), /^Finished.*2 chapters/);
  assert.deepEqual(spoken(), edited, 'each edited clip was requested exactly once across three sessions');
  const result = await settings.evaluate(async () => {
    const file = await (await (await window.showDirectoryPicker()).getFileHandle('River walks.m4b')).getFile();
    const data = await file.arrayBuffer();
    const text = new TextDecoder().decode(data);
    const root = await navigator.storage.getDirectory();
    const clips = await root.getDirectoryHandle('tellry-audiobook-v1');
    const aac = document.querySelector('#book-codec').textContent.startsWith('AAC audio');
    return { markers: ['ftypM4B ', 'moov', 'chpl', 'Chapter one', 'Chapter two'].every(m => text.includes(m)),
      cleared: (await clips.keys().next()).done,
      duration: aac ? (await new OfflineAudioContext(1, 1, 48000).decodeAudioData(data)).duration : null };
  });
  assert.ok(result.markers && result.cleared);
  if (process.env.TELLRY_NO_AAC) assert.equal(result.duration, null);
  if (result.duration !== null) assert.ok(result.duration >= 4 && result.duration < 6);
  assert.deepEqual(errors, []);
  console.log('PASS: four saved clips, zero new requests, two chapter markers, final cleanup.', result);
} finally {
  await app?.close();
  await site.close();
  await voice.close();
  for (const dir of [extension, userDataDir]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
