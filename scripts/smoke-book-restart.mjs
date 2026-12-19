// Shut Chrome down with clip two in flight, then resume on the same disposable profile.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMockServer } from './mock-speech-server.mjs';
import { copyExtension, launchWithExtension, openSettings, until } from './smoke-kit.mjs';

const userDataDir = mkdtempSync(join(tmpdir(), 'tellry-restart-'));
const extension = copyExtension(process.argv[2] || 'dist');
const voice = await startMockServer({ delay: 1200 });
const spoken = () => voice.requests.filter(r => r.input).map(r => r.input);
const sentences = Array.from({ length: 5 }, (_, blockIndex) => ({ blockIndex, text: 'Paragraph number ' + blockIndex + ' is a complete sentence.' }));
let app, page;
async function open(settings) {
  app = await launchWithExtension(extension, { userDataDir, extension });
  page = await openSettings(app.browser, app.id, settings);
}
const send = message => page.evaluate(data => chrome.runtime.sendMessage(data), message);
const quote = () => send({ type: 'export-quote', track: true, sentences });
const start = (q, retry) => send({ type: 'export-start', quoteId: q.quote.id, retry });
try {
  await open({ engine: 'localServer', localServer: { baseUrl: voice.url, apiKey: '', model: 'kokoro', voice: 'af_heart' } });
  const first = await quote();
  assert.ok(first.identity?.progress?.total >= 3, JSON.stringify(first));
  assert.ok((await start(first)).started);
  await until(() => spoken().length === 2, 'second clip');
  await app.close();
  await open();
  const original = sentences.map(s => s.text).join('\n\n');
  const edited = await send({ type: 'export-quote', track: true, sentences,
    edits: [{ index: 0, title: 'Entire document', original, text: original + '\n\nA new ending.' }] });
  assert.ok(edited.identity.progress.related, 'editing a later paragraph keeps the interrupted request warning');
  assert.equal((await start(edited)).code, 'charge-uncertain');
  assert.equal(spoken().length, 2);
  const second = await quote();
  const { saved, total, pending } = second.identity.progress;
  assert.equal(saved, 1);
  assert.ok(pending);
  assert.equal((await start(second)).code, 'charge-uncertain');
  assert.equal(spoken().length, 2);
  assert.ok((await start(second, pending)).started);
  const exportId = second.quote.id;
  await until(async () => {
    const status = await send({ type: 'export-status', exportId });
    if (status.failed) throw Error(status.error);
    return status.done;
  }, 'finished chapter', { timeout: 30000 });
  assert.equal(spoken().length, total + 1);
  assert.equal(spoken().filter(text => text === spoken()[0]).length, 1);
  assert.equal(spoken()[1], spoken()[2]);
  assert.equal((await quote()).identity.progress.saved, total);
  await send({ type: 'export-book-clear' });
  assert.equal((await quote()).identity.progress.saved, 0);
  console.log('PASS: Chrome restart preserved clip one. Only the uncertain clip repeated, after confirmation. Clear removed progress.');
} finally {
  await app?.close();
  await voice.close();
  for (const dir of [extension, userDataDir]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
