// A synthetic book in Reader view. Only the local speech fixture is reachable.
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { launchWithExtension, openSettings, startServer, until } from './smoke-kit.mjs';
import { libraryExtension, savedItems } from './smoke-library-data.mjs';

const server = await startServer();
const extension = libraryExtension(process.argv[2] || 'dist');
let instance, panel;
const errors = [];
try {
  instance = await launchWithExtension(extension, { extension });
  const { browser, id } = instance;
  const root = 'chrome-extension://' + id + '/';
  await openSettings(browser, id, { engine: 'localServer',
    localServer: { baseUrl: server.origin + '/v1', model: 'kokoro', voice: 'af_heart' } });
  const book = await browser.newPage();
  book.on('pageerror', e => errors.push(e.message));
  await book.goto(root + 'reader.html?open');
  await book.waitForSelector('#paste-open', { visible: true });
  await book.evaluate(() => {
    const lines = Array.from({ length: 2300 }, (_, i) => 'Passage ' + (i+1) + ' follows the winding river through the valley to the distant sea.');
    document.querySelector('#paste-text').value = ['# River journeys', ...lines,
      'The secret waterfall lies beneath the bridge.', '# The coastline', 'The journey ends at the shore.'].join('\n\n');
    document.querySelector('#paste-format').value = 'markdown';
    document.querySelector('#reader-paste').requestSubmit();
  });
  await book.waitForFunction(() => !document.querySelector('#reader-read').disabled);
  await book.click('#reader-read');
  panel = await browser.newPage();
  panel.on('pageerror', e => errors.push(e.message));
  panel.setDefaultTimeout(12000);
  await panel.setViewport({ width: 340, height: 750 });
  await panel.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await panel.goto(root + 'sidepanel.html');
  const shown = selector => panel.waitForSelector(selector, { visible: true });
  const shot = async name => {
    if (process.env.TELLRY_SHOTS) await panel.screenshot({ path: join(process.env.TELLRY_SHOTS, name + '.png') });
  };
  const data = () => savedItems(panel);
  await shown('#sp-bookmark');
  await shown('#sp-timing');
  await panel.waitForFunction(() => document.querySelector('#sp-status-pill').dataset.status === 'playing');
  await panel.click('#sp-toggle');
  await panel.waitForFunction(() => document.querySelector('#sp-status-pill').dataset.status === 'paused');
  await shot('panel');
  await panel.click('#sp-find');
  await panel.type('#sp-search input', 'secret waterfall');
  await panel.keyboard.press('Enter');
  await shown('.sp-result');
  await shot('find');
  await panel.click('.sp-result');
  await panel.waitForFunction(() => document.querySelector('.sp-sentence.is-active')?.textContent.includes('secret waterfall'));
  const transcript = await panel.evaluate(async () => (await chrome.storage.session.get('readerTranscript')).readerTranscript);
  assert.ok(transcript.startIndex > 2000 && transcript.totalSentences > 2300);
  assert.ok(Buffer.byteLength(JSON.stringify(transcript)) <= 250 * 1024);
  console.log('PASS: bounded transcript and search beyond sentence 2,000');
  await panel.waitForFunction(() => document.querySelector('#sp-status-pill').dataset.status === 'playing');
  await panel.click('#sp-toggle');
  await panel.waitForFunction(() => document.querySelector('#sp-status-pill').dataset.status === 'paused');
  await panel.click('#sp-bookmark');
  await panel.type('#sp-mark-form input', 'Waterfall');
  await panel.type('#sp-mark-form textarea', 'Check this walk in spring.');
  await shot('mark');
  await panel.click('#sp-mark-form .primary');
  await panel.waitForFunction(() => document.querySelector('#sp-save').disabled);
  const [saved] = await data();
  assert.equal(saved.marks[0].name, 'Waterfall');
  assert.equal(saved.marks[0].note, 'Check this walk in spring.');
  assert.equal(saved.url, '');
  assert.ok(!JSON.stringify(saved).includes('secret waterfall'));
  await panel.select('#sp-interval', '30');
  await panel.click('#sp-rewind');
  await panel.waitForFunction(i => Number(document.querySelector('.sp-sentence.is-active')?.dataset.sentence) < i, {}, saved.marks[0].index);
  await panel.waitForFunction(() => document.querySelector('#sp-times').textContent.includes('left in chapter'));
  await panel.click('#sp-chapters');
  await shown('#sp-matches .sp-result');
  assert.ok(await panel.evaluate(() => document.querySelector('#sp-matches').textContent.includes('The coastline')));
  await panel.click('#sp-matches .sp-result');
  await panel.waitForFunction(() => document.querySelector('.sp-sentence.is-active')?.dataset.sentence === '0');
  await panel.reload();
  await shown('#sp-bookmark');
  await panel.click('#tab-recent');
  await panel.select('#sp-shelf', 'saved');
  await shown('#sp-saved .sp-mark');
  await panel.click('#sp-saved button[aria-pressed="false"]');
  await panel.select('#sp-shelf', 'favourites');
  await shown('#sp-saved .sp-mark');
  await panel.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await panel.setViewport({ width: 320, height: 710 });
  await shot('library');
  assert.ok(await panel.evaluate(() => document.body.scrollWidth <= innerWidth));
  const timer = await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'sleep-timer-set', mode: 'chapter' }));
  assert.equal(timer.timer?.mode, 'chapter');
  await panel.click('.sp-mark .sp-result');
  await panel.waitForFunction(() => document.querySelector('.sp-sentence.is-active')?.textContent.includes('secret waterfall'));
  await panel.waitForFunction(() => document.querySelector('#sp-status-pill').dataset.status === 'paused');
  assert.ok(await panel.evaluate(() => document.querySelector('.sp-sentence.is-active').textContent.includes('waterfall')));
  console.log('PASS: chapter navigation, rewind, saved note, favourite, reload and chapter timer');
  await panel.click('#sp-toggle');
  await until(async () => (await data())[0]?.completed, 'saved completion', { timeout: 20000 });
  assert.deepEqual((await data())[0].marks, saved.marks);
  assert.deepEqual(errors, []);
  console.log('PASS: library survives completion with the bookmark intact');
} catch (e) {
  if (panel) console.error(await panel.evaluate(() => document.body.innerText.slice(0, 450)).catch(() => ''), errors);
  throw e;
} finally {
  try { await instance?.close(); } finally {
    await server.close();
    rmSync(extension, { recursive: true, force: true });
  }
}
