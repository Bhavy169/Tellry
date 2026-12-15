// Opt-in network test. Download Kitten Nano 0.8 through the actual settings
// page, restart Chrome in the same disposable profile and speak with DNS blocked.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { chromePath, openSettings } from './smoke-kit.mjs';

const profile = mkdtempSync(join(tmpdir(), 'tellry-restart-'));
let installedId;
try {
  for (const offline of [false, true]) {
    const browser = await puppeteer.launch({
      executablePath: chromePath(), userDataDir: profile, headless: true, pipe: true, enableExtensions: true,
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--no-proxy-server',
        ...(offline ? ['--host-resolver-rules=MAP * ~NOTFOUND'] : [])],
    });
    try {
      const id = await browser.installExtension(resolve(process.argv[2] || 'dist'));
      if (offline) assert.equal(id, installedId);
      installedId = id;
      const page = await openSettings(browser, id);
      page.on('requestfailed', (req) => console.error('Request failed', new URL(req.url()).hostname, req.failure()?.errorText));
      if (!offline) {
        await page.click('#on-device-only');
        await page.waitForSelector('.card[data-engine="system"]', { hidden: true });
        await page.click('.card[data-engine="kitten"]');
      }
      await page.waitForFunction(() => document.querySelector('#on-device-only').checked &&
        document.querySelector('.card[data-engine="kitten"]').getAttribute('aria-checked') === 'true');
      await page.click('#voice-downloads summary');
      await page.waitForFunction(() => document.querySelector('#download-state').textContent &&
        !document.querySelector('#download-check').disabled);
      assert.equal(await page.$eval('#download-pack', (e) => e.value), 'kitten:nano-0.8');
      if (!offline) {
        await page.click('#download-action');
        await page.waitForFunction(() => !document.querySelector('#download-check').disabled, { timeout: 180000 });
      }
      assert.equal(await page.$eval('#download-state', (e) => e.textContent), 'Ready offline',
        await page.$eval('#download-notice', (e) => e.textContent));
      if (!offline) {
        console.log('Verified real Kitten Nano files in Cache Storage');
        continue;
      }
      const reply = await page.evaluate(async () => chrome.runtime.sendMessage({
        type: 'preview', trigger: 'explicit', target: { engine: 'kitten', options: { model: 'nano-0.8', voice: 'Jasper' } },
      }));
      assert.equal(reply.ok, true, JSON.stringify(reply));
      console.log('PASS: restarted Chrome, verified the saved model and played a fresh preview with DNS blocked');
    } finally {
      await browser.close();
    }
  }
} finally {
  rmSync(profile, { recursive: true, force: true });
}
