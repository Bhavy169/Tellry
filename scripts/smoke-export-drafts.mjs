// Real editor and encrypted IndexedDB, fresh Chrome profile, loopback speech only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyExtension, launchWithExtension, openSettings, startServer, tabIdOf, until } from './smoke-kit.mjs';

const extension = copyExtension(process.argv[2] || 'dist');
const userDataDir = mkdtempSync(join(tmpdir(), 'tellry-drafts-'));
const page = { body: '<title>A walk along the river</title><main><p>Chapter one</p><p>We followed the river along the old path.</p><p>Chapter two</p><p>The River reached a quiet harbour.</p></main>' };
const server = await startServer({ '/book': page });
let app, settings, source;
const errors = [];
const value = () => settings.$eval('#edit-text', field => field.value);
const guarded = () => settings.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));
const click = async selector => {
  await settings.waitForSelector(selector + ':enabled', { visible: true });
  await settings.$eval(selector, el => el.scrollIntoView({ block: 'center' }));
  await settings.click(selector);
};
async function open(initial) {
  app = await launchWithExtension(extension, { extension, userDataDir });
  settings = await openSettings(app.browser, app.id, initial && {
    engine: 'localServer', localServer: { baseUrl: server.origin + '/v1', voice: 'af_sky', model: 'kokoro' },
  }, { query: '#export' });
  settings.on('pageerror', e => errors.push(e.message));
  settings.setDefaultTimeout(12000);
  await settings.setViewport({ width: 1220, height: 1140 });
  source = await app.browser.newPage();
  await source.goto(server.origin + '/book');
  const id = await tabIdOf(settings, source.url());
  await settings.bringToFront();
  await settings.evaluate(tabId => chrome.storage.session.set({ exportRequest: { tabId, title: 'A walk along the river' } }), id);
  await click('#export-edit');
}
async function inspect() {
  return settings.evaluate(async () => {
    const storage = await Promise.all([chrome.storage.local.get(null), chrome.storage.sync.get(null)]);
    const drafts = await new Promise((resolve, reject) => {
      const open = indexedDB.open('narro-state');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const get = db.transaction('kv').objectStore('kv').get('export-drafts-v1');
        get.onerror = () => reject(get.error);
        get.onsuccess = () => { db.close(); resolve(get.result); };
      };
    });
    return { count: Object.keys(drafts ?? {}).length, sealed: Object.values(drafts ?? {}).every(d => d.sealed?.format === 'tellry-reading-v1'),
      plaintext: JSON.stringify([storage, drafts]).includes('waterway') };
  });
}

async function capture(name, width, scheme) {
  await settings.setViewport({ width, height: 1500 });
  await settings.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
  const card = await settings.$('#export-quote');
  await card.evaluate(el => { document.activeElement.blur(); el.scrollIntoView({ block: 'center' }); });
  await settings.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    await Promise.allSettled(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
  });
  assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth + 1), name);
  const out = process.env.TELLRY_DRAFT_SHOTS;
  if (out) {
    mkdirSync(out, { recursive: true });
    await card.screenshot({ path: join(out, name + '.png') });
  }
}

try {
  await open(true);
  assert.equal((await inspect()).count, 0);
  await click('#edit-find');
  await settings.type('#edit-query', 'river');
  await settings.type('#edit-replacement', 'waterway');
  assert.equal(await settings.$eval('#edit-count', el => el.textContent), '2 matches');
  await capture('matches', 1220, 'light');
  await click('#edit-case');
  assert.equal(await settings.$eval('#edit-count', el => el.textContent), '1 match');
  await click('#edit-case');
  await click('#edit-all');
  await click('#edit-replace-all');
  assert.match(await value(), /waterway/);
  assert.ok(await guarded(), 'protect unsaved replacements');
  await settings.select('#edit-chapter', '2');
  assert.match(await value(), /The River/);
  await settings.focus('#edit-text');
  await settings.keyboard.down('Control');
  await settings.keyboard.press('z');
  await settings.keyboard.up('Control');
  assert.match(await value(), /the river/);
  assert.equal(await guarded(), false, 'undo to the original removes the warning');
  await click('#edit-all');
  await click('#edit-next');
  await click('#edit-next');
  assert.equal(await settings.$eval('#edit-text', t => t.value.slice(t.selectionStart, t.selectionEnd)), 'River');
  await click('#edit-replace-all');
  assert.match(await value(), /waterway/);
  await click('#edit-undo');
  assert.match(await value(), /the river/);
  await settings.select('#edit-chapter', '2');
  assert.match(await value(), /The River/);
  await settings.focus('#edit-text');
  await settings.keyboard.down('Control');
  await settings.keyboard.press('y');
  await settings.keyboard.up('Control');
  assert.match(await value(), /the waterway/);
  assert.equal((await inspect()).count, 0);
  await settings.focus('#edit-text');
  await settings.keyboard.down('Control');
  await settings.keyboard.press('s');
  await settings.keyboard.up('Control');
  await settings.waitForSelector('#edit-load', { visible: true });
  assert.deepEqual(await inspect(), { count: 1, sealed: true, plaintext: false });
  assert.equal(await guarded(), false, 'a saved draft survives closing');
  await capture('editor-narrow', 390, 'dark');
  await capture('editor', 1220, 'light');
  await app.close();
  app = null;
  await open(false);
  assert.match(await value(), /the river/);
  await click('#edit-load');
  await settings.waitForFunction(() => document.querySelector('#edit-text').value.includes('waterway'));
  await click('#edit-undo');
  assert.match(await value(), /the river/);
  await click('#edit-redo');
  await settings.select('#edit-chapter', '2');
  assert.match(await value(), /The waterway/);
  await click('#edit-apply');
  await settings.waitForSelector('#export-agree', { visible: true });
  assert.equal(await guarded(), false, 're-quoting saved text does not create a warning');
  assert.ok(await settings.$eval('#export-start', button => button.disabled));
  assert.deepEqual(server.speech, []);
  assert.match(await source.$eval('main', el => el.textContent), /The River/);
  await click('#export-agree');
  await click('#export-start');
  await until(() => server.speech.some(input => input.includes('harbour')), 'approved speech from restored edits');
  assert.match(server.speech.join(' '), /waterway.*waterway/s);
  await settings.waitForSelector('#export-files .export-file');
  await app.close();
  app = null;
  page.body = page.body.replace('old path', 'new path');
  await open(false);
  await settings.type('#edit-text', 'Changed ');
  await settings.waitForSelector('#edit-save:enabled');
  assert.ok(await settings.$eval('#edit-load', el => el.hidden), 'never attach saved edits to changed text');
  const beforeCancel = await value();
  const leave = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Expected a Chrome leave-page prompt')), 8000);
    settings.once('dialog', async dialog => {
      clearTimeout(timer);
      await dialog.dismiss();
      resolve(dialog.type());
    });
  });
  await settings.close({ runBeforeUnload: true });
  assert.equal(await leave, 'beforeunload');
  assert.equal(await value(), beforeCancel, 'declining a real tab close keeps the draft');
  settings.once('dialog', d => d.dismiss());
  await click('#edit-cancel');
  assert.equal(await value(), beforeCancel, 'declining Cancel keeps the draft');
  settings.once('dialog', d => d.accept());
  await click('#edit-cancel');
  assert.equal(await guarded(), false);
  await settings.$eval('#saved-drafts', el => { el.open = true; });
  await click('#draft-list button');
  await settings.waitForSelector('.draft-copy');
  if (process.env.TELLRY_DRAFT_SHOTS) {
    await settings.$eval('#saved-drafts', el => { document.activeElement.blur(); el.scrollIntoView({ block: 'center' }); });
    await (await settings.$('#saved-drafts')).screenshot({ path: join(process.env.TELLRY_DRAFT_SHOTS, 'saved.png') });
  }
  assert.match(await settings.$eval('.draft-copy', field => field.value), /waterway.*waterway/s);
  settings.once('dialog', d => d.accept());
  await click('#draft-list button:nth-of-type(2)');
  await settings.waitForFunction(() => document.querySelector('#draft-status').textContent === 'No saved drafts.');
  assert.equal((await inspect()).count, 0);
  assert.deepEqual(errors, []);
  console.log('PASS: replace and undo across chapters, encrypted restart, fresh consent, changed-source recovery and deletion');
} finally {
  await app?.close();
  await server.close();
  for (const dir of [extension, userDataDir]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
