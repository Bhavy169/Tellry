// Kokoro and Phonon on Auto, in real Chrome, when the graphics card is offered but won't start: each must
// be heard from the CPU, and Kokoro without downloading the graphics card's larger model. The card is a
// stand-in, so this runs on any computer. It downloads the voice's model (Kokoro's CPU one is 92 MB,
// Phonon's 65 MB) from Hugging Face into a temporary profile, so it isn't part of `npm run test:browser`.
// Usage: CHROME_FOR_TESTING=<binary> node scripts/smoke-graphics-fallback.mjs [dist] [kokoro|phonon]
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { sendAsWorker } from './smoke-browser.mjs';
import { chromePath, copyExtension } from './smoke-kit.mjs';

const [dist = 'dist', only] = process.argv.slice(2);
// `starts`: how often a voice tries the card (Settings tries it too, which isn't counted). Phonon's package goes to the CPU itself, in the same worker.
const EXPECTED = {
  kokoro: { workers: 3, starts: 2, models: ['model_quantized.onnx'], specs: /the CPU model \(Auto uses CPU on this computer\)/ },
  phonon: { workers: 1, starts: 1, models: ['model.q8.gguf'], specs: /the same model for WebGPU and the CPU \(Auto uses CPU on this computer\)/ },
};
if (only) assert.ok(only in EXPECTED, `Unknown engine: ${only}`);

// What Chrome answered on a computer whose graphics memory was full.
const NO_CARD = `Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({
  limits: {}, features: new Set(), info: {},
  requestDevice: async () => { if (!globalThis.document) new BroadcastChannel('card').postMessage('asked to start'); throw new DOMException('D3D12 create command queue failed with E_OUTOFMEMORY (0x8007000E)', 'OperationError'); },
}) } });\n`;

async function check(engine, extension) {
  const browser = await puppeteer.launch({
    executablePath: chromePath(), headless: true, pipe: true, enableExtensions: true, protocolTimeout: 260000,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  });
  try {
    const id = await browser.installExtension(extension);
    const player = await browser.newPage();
    let workers = 0;
    player.on('workercreated', (worker) => { if (worker.url().endsWith('/local-worker.js')) workers += 1; });
    await player.goto(`chrome-extension://${id}/offscreen.html`);
    const controller = await browser.newPage();
    await controller.goto(`chrome-extension://${id}/options.html`);

    const tabId = await controller.evaluate(async () => {
      const tabId = (await chrome.tabs.getCurrent()).id;
      window.starts = 0;
      window.card = new BroadcastChannel('card');
      window.card.onmessage = () => { window.starts += 1; };
      window.heard = new Promise((resolve) => {
        chrome.runtime.onMessage.addListener((event) => {
          if (event.type === 'tts-event' && event.tabId === tabId && ['error', 'started'].includes(event.event)) resolve({ event: event.event, message: event.message });
        });
      });
      return tabId;
    });
    await sendAsWorker(browser, { target: 'offscreen', cmd: 'speak', tabId, seq: 1, text: 'A short sample.', settings: {
      engine, [engine]: { ...DEFAULT_SETTINGS[engine], device: 'auto' }, rate: 1, modelIdleMinutes: 5,
    } }, { wake: controller });
    assert.deepEqual(await controller.evaluate(() => window.heard), { event: 'started' });
    const expected = EXPECTED[engine];
    assert.equal(workers, expected.workers, 'voice workers started');
    assert.equal(await controller.evaluate(() => window.starts), expected.starts, 'times the card was tried');

    const kept = await controller.evaluate(async () => (await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map(({ url }) => url)))).flat());
    const models = kept.filter((url) => /\.(?:onnx|gguf)/.test(url)).map((url) => url.split('/').at(-1));
    assert.deepEqual(models, expected.models, "only the CPU's model was downloaded");
    assert.match(await controller.$eval(`#${engine}-specs`, (list) => list.textContent), expected.specs, 'Settings says the same');
    console.log(`PASS ${await browser.version()}: a graphics card that won't start leaves ${engine} on the CPU.`);
  } finally {
    await browser.close();
  }
}

const extension = copyExtension(dist, []);
try {
  for (const file of ['local-worker.js', 'phonon/worker.js', 'options.js']) {
    writeFileSync(join(extension, file), NO_CARD + readFileSync(join(extension, file), 'utf8'));
  }
  for (const engine of only ? [only] : Object.keys(EXPECTED)) await check(engine, extension);
} finally {
  rmSync(extension, { recursive: true, force: true });
}
