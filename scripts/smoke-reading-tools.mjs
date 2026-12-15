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
} finally {
  await extension.close();
}
