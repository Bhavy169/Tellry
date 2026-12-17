// Windows only. Run on a desktop with Chrome for Testing. Select only the
// empty test folder, using UI Automation scoped to our disposable Chrome.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_FOR_TESTING, headless: false, pipe: true, enableExtensions: true,
  args: ['--force-renderer-accessibility', '--host-resolver-rules=MAP * ~NOTFOUND'],
});
const folder = mkdtempSync(join(process.cwd(), 'tellry-permission-'));
try {
  const id = await browser.installExtension(resolve(process.argv[2] || 'dist'));
  const page = await browser.newPage();
  await page.goto('chrome-extension://' + id + '/options.html#export');
  await page.bringToFront();
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.id = 'test-picker';
    button.textContent = 'Choose temporary folder';
    button.style.cssText = 'position:fixed;top:0;left:0;z-index:999999';
    document.body.append(button);
    button.onclick = async () => {
      window.testStarted = true;
      try {
        const handle = await showDirectoryPicker({ mode: 'readwrite' });
        if (handle.name !== window.testName) throw Error('Unexpected folder');
        const file = await handle.getFileHandle('test.txt', { create: true });
        const writer = await file.createWritable();
        await writer.write('Tellry verification');
        await writer.close();
        window.result = await handle.queryPermission({ mode: 'readwrite' });
      } catch (e) { window.result = e.name; }
    };
  });
  await page.evaluate(name => { window.testName = name; }, basename(folder));
  const click = () => page.click('#test-picker');
  const drive = async action => {
    const { stdout } = await promisify(execFile)('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-File', resolve('scripts/test-picker.ps1'), String(browser.process().pid), folder, action],
      { windowsHide: true, timeout: 25000 });
    console.log(stdout.trim());
  };
  for (const action of ['Cancel', 'Select']) {
    await page.evaluate(() => { delete window.result; });
    await Promise.all([click(), drive(action)]).catch(async e => {
      console.log('Test result:', e.stdout, await page.evaluate(() => [window.testStarted,window.result]));
      throw e;
    });
    await page.waitForFunction(() => window.result, { timeout: 8000 });
    assert.equal(await page.evaluate(() => window.result), action === 'Cancel' ? 'AbortError' : 'granted');
  }
  assert.equal(readFileSync(join(folder, 'test.txt'), 'utf8'), 'Tellry verification');
  console.log('PASS: Windows folder cancellation, read/write grant and write verification.');
} finally {
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
