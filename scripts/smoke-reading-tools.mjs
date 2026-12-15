// Isolated extension profile. No real speech, account, model download or document.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { CACHE_NAME } from '../src/model-integrity.js';
import { modelPacks } from '../src/model-downloads.js';
import { launchWithExtension, openSettings } from './smoke-kit.mjs';

const shots = process.argv[3];
if (shots) mkdirSync(shots, { recursive: true });
async function photo(page, name) {
  if (shots) await page.screenshot({ path: join(shots, name + '.png') });
}

const extension = await launchWithExtension(process.argv[2] || 'dist', { hosts: [] });
try {
  const { browser, id } = extension;
  const settings = await openSettings(browser, id, null, { query: '#reading' });
  const french = modelPacks().find(pack => pack.id.startsWith('piper:fr_'));
  // Only the file inventory is needed to choose a voice. Never play these stand-ins.
  const engine = await settings.evaluate(async (key, files) => {
    const cache = await caches.open(key);
    for (const file of files) await cache.put(file, new Response('fixture'));
    return (await chrome.storage.local.get('settings')).settings?.engine;
  }, CACHE_NAME, french.files);
  const reader = await browser.newPage();
  await reader.goto('chrome-extension://' + id + '/reader.html?open');
  const article = 'Les oiseaux qui vivent dans la forêt se réveillent chaque matin au lever du soleil. '
    + 'Lorsque les premiers rayons éclairent le ciel, leurs chants accompagnent les promeneurs sur le chemin de la rivière.';
  await reader.waitForSelector('#paste-text', { visible: true });
  await reader.type('#paste-text', article);
  await reader.click('#paste-open');
  await reader.waitForSelector('#reader-language', { visible: true });
  assert.equal(await reader.evaluate(() => document.documentElement.lang), 'fr');
  assert.equal(await reader.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.engine), engine);
  await photo(reader, 'reader');
  await reader.click('#reader-language button');
  await reader.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings?.engine === 'piper');
  assert.equal(await reader.evaluate(async () => (await chrome.storage.local.get('settings')).settings.piper.voice), french.id.split(':')[1]);
  console.log('French detected, downloaded voice offered and saved only on explicit selection.');
  await settings.bringToFront();
  await settings.setViewport({ width: 1180, height: 840 });
  await settings.select('#profile-list', 'preset-1');
  await settings.click('#profile-apply');
  await settings.waitForFunction(() => document.querySelector('#profile-status').textContent === 'Study applied.');
  const read = () => settings.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
  const study = await read();
  assert.equal(study.rate, 0.9);
  assert.equal(study.display.ruler, true);
  assert.equal(study.highlightWords, true);
  assert.equal(study.engine, 'piper');
  await settings.click('#reading-profiles summary');
  await settings.type('#profile-name', 'Evening study');
  await settings.click('#profile-save button');
  await settings.waitForFunction(() => document.querySelector('#profile-status').textContent.startsWith('Saved Evening'));
  await photo(settings, 'profiles');
  await settings.click('#profile-undo');
  await settings.waitForFunction(() => document.querySelector('#profile-status').textContent.includes('restored'));
  assert.equal((await read()).rate, 1);
  await settings.reload();
  await settings.waitForFunction(() => document.querySelector('#profile-list').options.length === 5);
  await settings.select('#profile-list', await settings.$eval('#profile-list', s => s.options[4].value));
  await settings.click('#profile-apply');
  await settings.waitForFunction(() => document.querySelector('#profile-status').textContent === 'Evening study applied.');
  assert.equal((await read()).rate, 0.9);
  console.log('Profile applied, saved locally, undone and restored after reload.');
  await settings.click('#tab-listening');
  await settings.waitForSelector('#section-listening-rule-find', { visible: true });
  await settings.type('#section-listening-rule-find', 'API');
  await settings.type('#section-listening-rule-replace', 'A P I');
  await settings.keyboard.press('Enter');
  await settings.waitForSelector('#section-listening .ls-list li');
  await settings.type('#section-listening-rule-search', 'A P I');
  await settings.evaluate(() => window.scrollTo(0, 0));
  await photo(settings, 'dictionary');
  assert.deepEqual(await settings.$$eval('#section-listening .ls-list input[type=text]', inputs => inputs.map(i => i.value)), ['API', 'A P I']);
  console.log('A pronunciation was added and found by its spoken text.');
} finally {
  await extension.close();
}
