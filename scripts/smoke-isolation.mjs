// Checks in a real browser that the extension's pages are cross-origin isolated, which lets the
// downloaded voices use several CPU threads, and that isolation doesn't stop Tellry reading from
// servers that send no CORS or Cross-Origin-Resource-Policy headers, as many home servers don't.
// Synthetic text and loopback servers only.
//
//   CHROME_FOR_TESTING=<path to chrome> node scripts/smoke-isolation.mjs [dist]
import assert from 'node:assert/strict';
import http from 'node:http';
import { launchWithExtension, openSettings, speechLikeWav, until } from './smoke-kit.mjs';
import { makePdf } from '../test/pdf-fixture.js';

const wav = speechLikeWav();
const pdf = Buffer.from(makePdf([[[72, 700, 12, 'A plain server sent this synthetic PDF.']]]));
const spoken = [];
const server = http.createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (req.method === 'POST' && path === '/v1/audio/speech') {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      spoken.push(JSON.parse(body).input);
      res.writeHead(200, { 'content-type': 'audio/wav' }).end(wav);
    });
  } else if (path === '/plain.pdf') res.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf);
  else res.writeHead(404).end();
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;

let run;
try {
  run = await launchWithExtension(process.argv[2] || 'dist');
  const { browser, id } = run;
  const settings = await openSettings(browser, id, {
    engine: 'localServer', localServer: { baseUrl: `${origin}/v1`, model: 'kokoro', voice: 'af_heart' },
  });

  for (const name of ['options', 'popup', 'sidepanel', 'reader', 'welcome']) {
    const page = name === 'options' ? settings : await browser.newPage();
    if (page !== settings) await page.goto(`chrome-extension://${id}/${name}.html`);
    assert.equal(await page.evaluate(() => crossOriginIsolated), true, `${name}.html isn't isolated`);
    if (page !== settings) await page.close();
  }

  // Playback starts the offscreen page by itself, and that's where the voices run.
  const events = await settings.evaluate(async () => {
    const tabId = (await chrome.tabs.getCurrent()).id;
    return new Promise((resolve, reject) => {
      const seen = [];
      const timer = setTimeout(() => reject(new Error('Playback timed out: ' + seen.join(', '))), 15000);
      chrome.runtime.onMessage.addListener((message) => {
        if (message.type !== 'tts-event' || message.tabId !== tabId || message.seq !== 1) return;
        seen.push(message.event);
        if (message.event !== 'error' && message.event !== 'ended') return;
        clearTimeout(timer);
        if (message.event === 'error') reject(new Error(message.message));
        else resolve(seen);
      });
      chrome.runtime.sendMessage({ type: 'speak', seq: 1, text: 'A plain server spoke this.' })
        .then((reply) => { if (reply?.error) reject(new Error(reply.error)); }, reject);
    });
  });
  assert.ok(events.includes('started'));
  assert.deepEqual(spoken, ['A plain server spoke this.']);

  const target = await until(() => browser.targets().find((t) => t.url() === `chrome-extension://${id}/offscreen.html`), 'the audio page');
  const session = await target.createCDPSession();
  const { result } = await session.send('Runtime.evaluate', { expression: 'crossOriginIsolated' });
  await session.detach();
  assert.equal(result.value, true, "offscreen.html isn't isolated");

  // The voices' own worker has to inherit it, or ONNX Runtime falls back to one thread.
  const created = new Promise((done) => settings.once('workercreated', done));
  await settings.evaluate(() => { window.probe = new Worker(chrome.runtime.getURL('local-worker.js'), { type: 'module' }); });
  assert.equal(await (await created).evaluate(() => crossOriginIsolated && typeof SharedArrayBuffer === 'function'), true, "the voices' worker isn't isolated");
  await settings.evaluate(() => window.probe.terminate());
  console.log("PASS: Tellry's pages, its audio page and the voices' worker are cross-origin isolated");
  console.log('PASS: a speech server without CORS or resource policy headers played to the end');

  const read = await settings.evaluate((url) => chrome.runtime.sendMessage({ type: 'pdf-read', url, pages: '1', requestId: 'isolation' }), `${origin}/plain.pdf`);
  assert.ok(!read.error, read.error);
  assert.deepEqual(read.sentences.map((s) => s.text), ['A plain server sent this synthetic PDF.']);
  console.log('PASS: a PDF without CORS or resource policy headers was read');
} finally {
  try { await run?.close(); } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
}
