// Real settings and Cache Storage, in a disposable profile. In a temporary copy
// only, pin two deterministic byte arrays instead of loading a model from the web.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyExtension, launchWithExtension, openSettings } from './smoke-kit.mjs';
import { modelPacks } from '../src/model-downloads.js';
import { CACHE_NAME, resolvePin } from '../src/model-integrity.js';
import { IN_BROWSER_ENGINES } from '../src/on-device.js';
import pins from '../src/model-pins.json' with { type: 'json' };

const extension = copyExtension(process.argv[2] || 'dist', []);
const userDataDir = mkdtempSync(join(tmpdir(), 'tl-pack-'));
const pack = modelPacks().find((p) => p.id === 'kitten:nano-0.8');
const models = new Map();
let run;
try {
  const file = join(extension, 'options.js');
  let bundle = readFileSync(file, 'utf8');
  for (const url of pack.files) {
    const { entry } = resolvePin(pins, url);
    const bytes = Buffer.alloc(entry.size, 19);
    models.set(url, bytes);
    assert.ok(bundle.includes(entry.sha256));
    bundle = bundle.replaceAll(entry.sha256, createHash('sha256').update(bytes).digest('hex'));
  }
  writeFileSync(file, bundle);
  run = await launchWithExtension(extension, { extension, userDataDir });
  let page = await openSettings(run.browser, run.id, { engine: 'openai' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const requests = [];
  let hold = true;
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (!req.url().startsWith('https:')) return req.continue();
    requests.push(req.url());
    if (!models.has(req.url())) return req.abort();
    if (!hold) return req.respond({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, body: models.get(req.url()) });
  });
  await page.click('#on-device-only');
  await page.waitForFunction((count) => document.querySelectorAll('.card[data-engine]:not([hidden])').length === count, {}, IN_BROWSER_ENGINES.size);
  const read = () => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
  assert.equal((await read()).engine, 'openai');
  assert.equal((await read()).onDeviceOnly, true);
  await page.click('#strict-offline');
  await page.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings.strictOffline);
  for (const engine of ['openai', 'system', 'elevenlabs']) {
    const reply = await page.evaluate((engine) => chrome.runtime.sendMessage({
      type: 'preview', trigger: 'explicit', target: { engine, options: {} },
    }), engine);
    assert.equal(reply.code, 'on-device-only');
  }
  assert.deepEqual(requests, []);
  const waitFor = (text) => page.waitForFunction((state) =>
    !document.querySelector('#download-check').disabled && document.querySelector('#download-state').textContent === state, {}, text);
  await page.evaluate(() => chrome.storage.local.set({ modelCacheWarning: true }));
  await page.waitForSelector('#cache-warning', { visible: true });
  await page.click('#cache-warning .dismiss');
  await page.waitForSelector('#cache-warning', { hidden: true });
  await page.click('#voice-downloads summary');
  await page.waitForFunction(() => document.querySelector('#download-state').textContent === 'Not downloaded');
  await page.select('#download-pack', pack.id);
  assert.ok(await page.$eval('#download-size', node => node.textContent.length > 0));
  assert.ok(await page.$eval('#download-recommendation', node => node.textContent.length > 0));
  await Promise.all([page.waitForRequest(pack.files[0]), page.click('#download-action')]);
  await page.click('#download-cancel');
  await waitFor('Not checked');
  hold = false;
  await page.click('#download-action');
  await waitFor('Ready offline');
  assert.deepEqual(requests, [pack.files[0], ...pack.files]);
  await page.setOfflineMode(true);
  await page.click('#download-check');
  await waitFor('Ready offline');
  await page.evaluate(async (cacheName, url) => (await caches.open(cacheName)).put(url, new Response('bad')), CACHE_NAME, pack.files[0]);
  await page.click('#download-check');
  await waitFor('Damaged files');
  assert.equal(requests.length, 3, 'offline inspection never fetches');
  await page.setOfflineMode(false);
  await page.click('#download-action');
  await waitFor('Ready offline');
  assert.deepEqual(requests.slice(3), [pack.files[0]]);
  await page.click('#download-use');
  await page.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings.engine === 'kitten');
  assert.equal((await read()).onDeviceOnly, true);
  const popup = await run.browser.newPage();
  try {
    await popup.setViewport({ width: 360, height: 580 });
    await popup.goto('chrome-extension://' + run.id + '/popup.html');
    await popup.waitForSelector('#voice', { visible: true });
    await popup.click('#voice');
    await popup.waitForSelector('#voice-dialog .vp-ready', { visible: true });
    if (process.env.TELLRY_SHOTS) await popup.screenshot({ path: join(process.env.TELLRY_SHOTS, 'tellry-offline-picker.png') });
  } finally {
    await popup.close();
  }
  if (process.env.TELLRY_SHOTS) {
    for (const [width, value] of [[1100, 'light'], [390, 'dark']]) {
      await page.setViewport({ width, height: 820 });
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value }]);
      await page.evaluate(() => scrollTo(0, 0));
      await new Promise((resolve) => setTimeout(resolve, 300)); // theme transitions
      await page.screenshot({ path: join(process.env.TELLRY_SHOTS, `tellry-offline-${value}.png`) });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
  }
  // Start a new browser process. Nothing in memory or in the old page's
  // request interceptor can make a lost pack appear ready after restart.
  await run.close();
  run = await launchWithExtension(extension, { extension, userDataDir });
  page = await openSettings(run.browser, run.id);
  page.on('pageerror', e => errors.push(e.message));
  await page.setOfflineMode(true);
  assert.equal((await read()).engine, 'kitten');
  assert.equal((await read()).strictOffline, true);
  assert.equal((await read()).onDeviceOnly, true);
  await page.click('#voice-downloads summary');
  // Opening the details schedules a toggle task which fills the select.
  // Wait for the saved selection itself, without artificially selecting it again.
  await waitFor('Ready offline');
  assert.equal(await page.$eval('#download-pack', el => el.value), pack.id);
  await page.click('#download-check');
  await waitFor('Ready offline');
  console.log('PASS: repaired pack still verifies offline after a full Chrome restart');
  await page.click('#download-remove');
  await waitFor('Not downloaded');
  assert.equal(await page.evaluate(async (name) => (await (await caches.open(name)).keys()).length, CACHE_NAME), 0);
  await page.click('#on-device-only');
  await page.waitForFunction(async () => !(await chrome.storage.local.get('settings')).settings.onDeviceOnly);
  assert.equal((await read()).engine, 'kitten');
  assert.equal((await read()).strictOffline, true);
  assert.equal((await read()).onDeviceOnly, false);
  assert.deepEqual(errors, []);
  console.log('PASS: privacy switch, saved choice, blocked previews, cancellation, offline verification, repair and removal');
} finally {
  await run?.close();
  rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3 });
  rmSync(extension, { recursive: true, force: true });
}
