// Kokoro on Auto, in real Chrome, when the graphics card is offered but won't start: it must be heard
// from the CPU, without downloading the graphics card's larger model. The card is a stand-in, so this
// runs on any computer. It downloads Kokoro's CPU model (92 MB) from Hugging Face into a temporary
// profile, so it isn't part of `npm run test:browser`.
// Usage: CHROME_FOR_TESTING=<binary> node scripts/smoke-graphics-fallback.mjs [dist]
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { sendAsWorker } from './smoke-browser.mjs';
import { chromePath, copyExtension } from './smoke-kit.mjs';

// What Chrome answered on a computer whose graphics memory was full.
const NO_CARD = `Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({
  limits: {}, features: new Set(), info: {},
  requestDevice: async () => { console.log('card asked to start'); throw new DOMException('D3D12 create command queue failed with E_OUTOFMEMORY (0x8007000E)', 'OperationError'); },
}) } });\n`;

const extension = copyExtension(process.argv[2] || 'dist', []);
for (const file of ['local-worker.js', 'options.js']) {
  writeFileSync(join(extension, file), NO_CARD + readFileSync(join(extension, file), 'utf8'));
}
const browser = await puppeteer.launch({
  executablePath: chromePath(), headless: true, pipe: true, enableExtensions: true, protocolTimeout: 260000,
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
try {
  const id = await browser.installExtension(extension);
  const player = await browser.newPage();
  let starts = 0;
  let workers = 0;
  player.on('workercreated', (worker) => {
    if (!worker.url().endsWith('/local-worker.js')) return;
    workers += 1;
    worker.on('console', (message) => { if (message.text() === 'card asked to start') starts += 1; });
  });
  await player.goto(`chrome-extension://${id}/offscreen.html`);
  const controller = await browser.newPage();
  await controller.goto(`chrome-extension://${id}/options.html`);

  const tabId = await controller.evaluate(async () => {
    const tabId = (await chrome.tabs.getCurrent()).id;
    window.heard = new Promise((resolve) => {
      chrome.runtime.onMessage.addListener((event) => {
        if (event.type === 'tts-event' && event.tabId === tabId && ['error', 'started'].includes(event.event)) resolve({ event: event.event, message: event.message });
      });
    });
    return tabId;
  });
  await sendAsWorker(browser, { target: 'offscreen', cmd: 'speak', tabId, seq: 1, text: 'A short sample.', settings: {
    engine: 'kokoro', kokoro: { voice: 'af_heart', device: 'auto' }, rate: 1, modelIdleMinutes: 5,
  } }, { wake: controller });
  assert.deepEqual(await controller.evaluate(() => window.heard), { event: 'started' });
  assert.equal(workers, 3, 'the card, a fresh start of it, then the CPU');
  assert.equal(starts, 2);

  const kept = await controller.evaluate(async () => (await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map(({ url }) => url)))).flat());
  const models = kept.filter((url) => url.includes('.onnx')).map((url) => url.split('/').at(-1));
  assert.deepEqual(models, ['model_quantized.onnx'], "only the CPU's model was downloaded");
  const specs = await controller.$eval('#kokoro-specs', (list) => list.textContent);
  assert.match(specs, /the CPU model \(Auto uses CPU on this computer\)/, 'Settings says the same');
  console.log(`PASS ${await browser.version()}: a graphics card that won't start leaves Kokoro on the CPU.`);
} finally {
  await browser.close();
  rmSync(extension, { recursive: true, force: true });
}
