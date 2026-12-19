// Save an offline copy and interrupt a real numbered export. Both releases
// can reuse finished chapter files. Only 4.6+ can also reuse individual clips.
import assert from 'node:assert/strict';
import { tabIdOf, until } from './smoke-kit.mjs';

const lines = ['Chapter one', 'A river runs through the forest.', 'Chapter two',
  'Two friends cross the bridge.', 'They stop beside the lake.'];
export const book = { body: '<title>River walks</title><main>' + lines.map(p => '<p>' + p + '</p>').join('') + '</main>' };
export const interruptedClip = lines[3];
const offline = 'This passage is available without the original document.';

export async function keepDocument(run) {
  const reader = await run.browser.newPage();
  await reader.goto('chrome-extension://' + run.id + '/reader.html?open');
  await reader.waitForSelector('#paste-open', { visible: true });
  await reader.evaluate(text => {
    document.querySelector('#paste-text').value = text;
    document.querySelector('#reader-paste').requestSubmit();
  }, offline);
  await reader.waitForSelector('#reader-keep', { visible: true });
  reader.once('dialog', dialog => dialog.accept());
  await reader.click('#reader-keep');
  await reader.waitForFunction(() => document.querySelector('#reader-keep').textContent === 'Kept offline');
  await reader.close();
}

export async function reopenDocument(run, spoken) {
  const panel = await run.browser.newPage();
  await panel.goto('chrome-extension://' + run.id + '/sidepanel.html');
  assert.equal(await panel.evaluate(async () => (await chrome.storage.local.get('listeningLibrary')).listeningLibrary?.format),
    'tellry-reading-v1', 'Library remains encrypted');
  await panel.click('#tab-recent');
  await panel.select('#sp-shelf', 'saved');
  await panel.waitForSelector('#sp-saved button.primary', { visible: true });
  assert.equal(await panel.$$eval('#sp-saved article', items => items.length), 1);
  const start = spoken().length;
  await panel.click('#sp-saved button.primary');
  await until(() => spoken().length > start, 'offline Library playback');
  assert.equal(spoken()[start], offline);
  console.log('PASS: reopened the saved Library item and read its offline text');
}

// Use the same session handoff as the popup. Substitute only the native picker.
// The files live in the disposable profile, outside the extension directory.
async function chooseFolder(settings, url) {
  const source = await settings.browser().newPage();
  await source.goto(url);
  const id = await tabIdOf(settings, url);
  await settings.bringToFront();
  await settings.evaluate(async tabId => {
    window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Books', { create: true });
    document.querySelector('#tab-export').click();
    await chrome.storage.session.set({ exportRequest: { tabId, title: 'River walks' } });
  }, id);
  await settings.waitForSelector('#book-batch:enabled', { visible: true });
  await settings.click('#book-batch');
  await settings.waitForSelector('#book-folder:enabled', { visible: true });
  await settings.waitForFunction(() => document.querySelector('#export-wait').hidden);
  await settings.click('#book-folder');
  await settings.waitForFunction(() => document.querySelector('#book-folder').textContent.includes('Books') &&
    !document.querySelector('#export-agree-row').hidden);
  await settings.click('#export-agree');
}

async function chapter(settings, name) {
  return settings.evaluate(async fileName => {
    const folder = await window.showDirectoryPicker();
    const file = await (await folder.getFileHandle(fileName)).getFile();
    if (file.size < 1000 || await file.slice(0, 3).text() !== 'ID3') throw Error('Incomplete chapter ' + fileName);
    return { modified: file.lastModified, digest: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()))) };
  }, name);
}

export async function interruptBook(settings, url, spoken) {
  await chooseFolder(settings, url);
  const start = spoken().length;
  await settings.waitForSelector('#export-start:enabled');
  await settings.click('#export-start');
  await until(() => spoken().includes(interruptedClip), 'second clip of chapter two', { timeout: 30000 });
  assert.deepEqual(spoken().slice(start), lines.slice(0, 4));
  return chapter(settings, '01 - Chapter one.mp3');
}

export async function finishBook(settings, url, spoken, first, checkpoints) {
  const start = spoken().length;
  await chooseFolder(settings, url);
  const facts = await settings.$eval('#export-facts', el => el.textContent);
  assert.match(facts, /1 chapter in folder/);
  if (checkpoints) {
    assert.match(facts, /1 clip reusable/);
    assert.match(await settings.$eval('#book-retry-text', el => el.textContent), /chapter 2, clip 2/);
    assert.ok(await settings.$eval('#export-start', el => el.disabled), 'must confirm potential repeat charge');
    await settings.click('#book-retry');
  } else {
    assert.match(facts, /0 clips reusable/);
    assert.ok(await settings.$eval('#book-retry-row', el => el.hidden));
  }
  assert.equal(spoken().length, start, 'reviewing progress must not request speech');
  await settings.waitForSelector('#export-start:enabled');
  await settings.click('#export-start');
  await settings.waitForFunction(() => /^(Finished|Stopped)/.test(document.querySelector('#book-report').textContent), { timeout: 30000 });
  assert.match(await settings.$eval('#book-report', el => el.textContent), /Saved 1 chapter and skipped 1/);
  assert.deepEqual(spoken().slice(start), lines.slice(checkpoints ? 3 : 2));
  assert.deepEqual(await chapter(settings, '01 - Chapter one.mp3'), first, 'completed file unchanged');
  await chapter(settings, '02 - Chapter two.mp3');
  console.log('PASS: first chapter unchanged, second completed', checkpoints ? 'after reusing a clip and confirming the retry' : 'from its beginning');
}
