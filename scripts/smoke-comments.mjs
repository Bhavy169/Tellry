// Skip comments in the packaged extension: the switch in Settings, the choice for one file in Save as
// audio, an audiobook made with comments put back in, and reading aloud. Loopback speech only.
//   node build.mjs && node scripts/smoke-comments.mjs [dist]
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { launchWithExtension, openSettings, startServer, tabIdOf, until, wait } from './smoke-kit.mjs';
import { startMockServer } from './mock-speech-server.mjs';

const REPLIES = ['Why does mine never stop?', 'Check the step value.', 'That fixed it, thank you.'];
const LESSON = ['A loop runs the same steps again and again until there is nothing left to do.',
  'Give it a list, and it takes the values one at a time, from the first to the last.',
  'Stop it early when you have found what you were looking for, or skip a single step and carry on with the next.'];
const site = await startServer({ '/lesson': { body: `<!doctype html><html lang="en"><title>Loops</title><main>
  <h1>Loops</h1><p>${LESSON[0]}</p><p>${LESSON[1]}</p><p>${LESSON[2]}</p><h2>Practice</h2><p>${LESSON[1]}</p><p>${LESSON[0]}</p>
  <div class="Page_commentsContainer__F7lCM" id="page-comments"><h2>Lesson Q&amp;A</h2><ul>${REPLIES.map((line) => `<li class="CommentList_item__x"><p id="reply">${line}</p></li>`).join('')}</ul></div>
  </main></html>` } });
const voice = await startMockServer({ seconds: 1 });
const spoken = () => voice.requests.filter((req) => req.input).map((req) => req.input).join('\n');
const errors = [];
const shots = process.env.TELLRY_COMMENT_SHOTS;
let app;
try {
  app = await launchWithExtension(process.argv[2] || 'dist');
  // Settings saved before the switch existed don't mention it.
  const settings = await openSettings(app.browser, app.id, {
    engine: 'localServer', localServer: { baseUrl: voice.url, model: 'kokoro', voice: 'af_heart' },
  }, { query: '#export' });
  settings.on('pageerror', (error) => errors.push(error.message));
  await settings.setViewport({ width: 1160, height: 1360 });
  const saved = () => settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings.skipComments);
  await settings.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    delete settings.skipComments;
    await chrome.storage.local.set({ settings });
  });
  const click = async (selector) => {
    await settings.waitForSelector(selector, { visible: true });
    await settings.$eval(selector, (el) => el.scrollIntoView({ block: 'center' }));
    await settings.click(selector);
  };
  const shoot = async (name, selector) => {
    if (!shots) return;
    for (const scheme of ['light', 'dark']) {
      await settings.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
      await (await settings.$(selector)).screenshot({ path: join(shots, `${name}-${scheme}.png`) });
    }
    await settings.emulateMediaFeatures([]);
  };
  const page = await app.browser.newPage();
  await page.goto(site.origin + '/lesson');
  const tabId = await tabIdOf(settings, page.url());
  const quoted = (checked) => settings.waitForFunction((want) => {
    const box = document.querySelector('#export-comments');
    return box.checkVisibility() && !box.disabled && box.checked === want && !document.querySelector('#export-start').hidden;
  }, { timeout: 15000 }, checked);
  const request = async () => {
    await settings.bringToFront();
    await settings.evaluate((tabId) => chrome.storage.session.set({ exportRequest: { tabId, title: 'Loops' } }), tabId);
  };
  const preview = async () => {
    await click('#export-edit');
    const text = await settings.evaluate(() => {
      const pick = document.querySelector('#edit-chapter');
      return [...pick.options].map((option) => {
        pick.value = option.value;
        pick.dispatchEvent(new Event('change', { bubbles: true }));
        return document.querySelector('#edit-text').value;
      }).join('\n');
    });
    await click('#edit-cancel');
    return text;
  };
  const note = () => settings.$eval('#export-comments-note', (el) => el.textContent);

  await request();
  await quoted(true);
  assert.match(await note(), /^This page has about \d+ characters of comments\. They won’t be in the file\.$/);
  await shoot('export-skipped', '#export-quote');
  const without = await preview();
  for (const line of LESSON) assert.ok(without.includes(line), line);
  assert.doesNotMatch(without, /Lesson Q&A|Why does mine/);

  await click('#export-comments');
  await quoted(false);
  assert.match(await note(), /^The file includes about \d+ characters of comments\.$/);
  assert.equal(await settings.evaluate(() => document.activeElement.id), 'export-comments');
  await shoot('export-included', '#export-quote');
  const whole = await preview();
  for (const line of [...LESSON, 'Lesson Q&A', ...REPLIES]) assert.ok(whole.includes(line), line);
  assert.equal(await saved(), undefined, 'the choice for one file leaves the setting alone');
  for (const width of [390, 1160]) {
    await settings.setViewport({ width, height: 1360 });
    assert.ok(await settings.$eval('#export-quote', (el) => el.scrollWidth <= el.clientWidth), width + ' px wide');
    if (width === 390) await shoot('export-narrow', '#export-quote');
  }
  console.log('PASS: Save as audio says comments are left out, and puts them back for one file.');

  // Every chapter of a book is read from the page again: with the same choice, or it stops.
  await settings.evaluate(() => { delete window.showDirectoryPicker; window.showDirectoryPicker = async () => { throw new DOMException('Blocked', 'NotAllowedError'); }; });
  await click('#book-batch');
  await settings.waitForSelector('#book-details', { visible: true });
  assert.equal(await settings.$eval('#export-comments', (el) => el.checked), false);
  await click('#book-folder');
  await settings.waitForSelector('#book-download-note', { visible: true });
  await settings.waitForFunction(() => document.querySelector('#export-facts').textContent.includes('to download'));
  if (await settings.$eval('#export-agree-row', (el) => el.checkVisibility())) await click('#export-agree');
  await settings.waitForSelector('#export-start:enabled', { visible: true });
  await click('#export-start');
  await settings.waitForFunction(() => /^(Finished|Stopped)/.test(document.querySelector('#book-report').textContent), { timeout: 30000 });
  assert.match(await settings.$eval('#book-report', (el) => el.textContent), /^Finished\. Loops\.zip is ready with 3 chapters\./);
  for (const line of REPLIES) assert.ok(spoken().includes(line), line);
  console.log('PASS: an audiobook with comments put back in was finished.');

  // Reading aloud follows the setting, which starts on.
  const read = async (action, last) => {
    voice.requests.length = 0;
    const tell = (action) => settings.evaluate((id, action) => chrome.tabs.sendMessage(id, { type: 'control', action }), tabId, action);
    await page.bringToFront();
    await tell(action);
    await until(() => spoken().includes(last), 'the last line: ' + last);
    await wait(1500); // anything after it would be asked for by now
    const heard = spoken();
    await tell('stop');
    return heard;
  };
  // (Finished clips are kept, so each reading needs a line the voice hasn't said yet.)
  const rewrite = (selector, line) => page.$eval(selector, (el, line) => { el.textContent = line; }, line);
  await rewrite('h2 ~ p:last-of-type', 'The practice ends here.');
  await rewrite('#reply', 'Does mine stop now?');
  await rewrite('li:last-child p', 'Yes, it does.');
  const article = await read('start', 'The practice ends here.');
  assert.doesNotMatch(article, /Does mine|Yes, it does/);
  await page.evaluate(() => getSelection().selectAllChildren(document.querySelector('#reply')));
  const onwards = await read('from-selection', 'Yes, it does.');
  assert.match(onwards, /Does mine stop now\?/);
  assert.doesNotMatch(onwards, /Practice|The practice ends/);
  await page.evaluate(() => getSelection().removeAllRanges());
  console.log('PASS: reading aloud skips comments, and starts in them when asked to read from there.');

  await settings.bringToFront();
  await settings.evaluate(() => { location.hash = '#reading'; });
  await settings.waitForSelector('[data-key="skipComments"]', { visible: true });
  assert.equal(await settings.$eval('[data-key="skipComments"]', (el) => el.checked), true, 'on until turned off');
  await settings.$eval('[data-key="skipComments"]', (el) => el.scrollIntoView({ block: 'center' }));
  if (shots) for (const scheme of ['light', 'dark']) {
    await settings.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await settings.screenshot({ path: join(shots, `settings-${scheme}.png`) });
  }
  await settings.emulateMediaFeatures([]);
  await click('[data-key="skipComments"]');
  await until(async () => await saved() === false, 'the setting to be saved');
  await settings.evaluate(() => { location.hash = '#export'; });
  await request();
  await quoted(false);
  await click('#export-comments');
  await quoted(true);
  assert.doesNotMatch(await preview(), /Does mine/);
  assert.equal(await saved(), false);
  await rewrite('li:last-child p', 'Every comment is read now.');
  await read('start', 'Every comment is read now.');
  assert.deepEqual(errors, []);
  console.log('PASS: turned off in Settings, comments are read, and can still be left out of one file.');
} finally {
  await app?.close();
  await site.close();
  await voice.close();
}
