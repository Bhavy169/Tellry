// --audio downloads the pinned English Mini. --interrupt cancels and retries Nano. No provider or user text.
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_FOR_TESTING, headless: true, pipe: true, enableExtensions: true,
  args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
try {
  const id = await browser.installExtension(resolve(process.argv[2] || 'dist'));
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('chrome-extension://' + id + '/options.html#reading');
  await page.waitForSelector('#pause-other-audio', { visible: true });
  await page.click('#pause-other-audio');
  await page.waitForFunction(async () => (await chrome.storage.local.get('settings')).settings?.pauseForAudio);
  await page.click('#language-settings summary');
  await page.waitForSelector('#language-dictionary:enabled');
  await page.type('#language-dictionary', 'Ng = Ing');
  await page.click('#language-expand');
  await page.type('#language-sample', 'Dr. Ng read the PDF on 2026-12-17.');
  assert.equal(await page.$eval('#language-result', e => e.textContent), 'Doctor Ing read the P D F on December 17, 2026.');
  if (process.argv.includes('--audio')) {
    await page.click('#language-preview');
    await page.waitForFunction(() => document.querySelector('#language-status').textContent !== 'Preparing the local voice...', { timeout: 180000 });
    assert.equal(await page.$eval('#language-status', e => e.textContent), 'Playing locally.');
    assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('languageReading:en'))['languageReading:en']), undefined);
  }
  await page.click('#language-save');
  await page.waitForFunction(() => document.querySelector('#language-status').textContent.includes('saved'));
  async function check(selector, name) {
    for (const width of [1280, 390]) {
      await page.setViewport({ width, height: 950 });
      const element = await page.waitForSelector(selector, { visible: true });
      await element.evaluate(el => el.scrollIntoView({ block: 'center' }));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name);
      if (process.env.TELLRY_SHOTS) await element.screenshot({ path: join(process.env.TELLRY_SHOTS, name + width + '.png') });
    }
  }
  await check('#language-settings', 'language');
  await page.click('#tab-voices');
  await page.click('#voice-downloads > details > summary');
  await page.waitForSelector('#download-check:enabled');
  if (process.argv.includes('--interrupt')) {
    const id = 'kitten:kitten-2-nano:en:int4';
    await page.waitForFunction(id => [...document.querySelector('#download-pack:enabled')?.options || []].some(o => o.value === id), {}, id);
    await page.select('#download-pack', id);
    const session = await page.createCDPSession();
    await session.send('Network.enable');
    await session.send('Network.emulateNetworkConditions', {
      offline: false, latency: 15, downloadThroughput: 1000000, uploadThroughput: -1,
    });
    await page.click('#download-action');
    await page.waitForFunction(() => {
      const p = document.querySelector('#download-progress');
      return p.value > 0 && p.value < 1 && !p.hidden;
    }, { timeout: 60000 });
    await page.click('#download-cancel');
    await page.waitForFunction(() => document.querySelector('#download-notice').textContent.includes('Cancelled'));
    await session.detach();
    await page.click('#download-check');
    await page.waitForSelector('#download-check:enabled');
    assert.equal(await page.$eval('#download-action', e => e.textContent), 'Retry download');
    await page.click('#download-action');
    await page.waitForSelector('#download-check:enabled', { timeout: 150000 });
    assert.equal(await page.$eval('#download-state', e => e.textContent), 'Ready offline');
    await page.click('#saved-packs');
    assert.equal(await page.$eval('#download-pack', e => e.value), id);
    assert.match(await page.$eval('#voice-checks', e => e.textContent), /Selected voice files verified/);
    console.log('PASS: interrupted a throttled voice transfer, retried, verified and filtered saved packs.');
  }
  await page.click('#voice-health summary');
  await page.waitForFunction(() => document.querySelector('#voice-checks').textContent.includes('ready offline'));
  await check('#voice-downloads', 'health');
  assert.deepEqual(errors, []);
  console.log('PASS: audio setting, unsaved pronunciation sample, saving, offline checks and narrow layout.');
} finally { await browser.close(); }
