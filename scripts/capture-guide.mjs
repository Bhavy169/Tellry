// Captures the pictures in the website's guide (site/guide/images) from the built extension, with
// made-up reading material in a temporary profile. Run it after a change to the screens they show:
//
//   npm run build
//   CHROME_FOR_TESTING=/path/to/chrome node scripts/capture-guide.mjs [output folder] [profile folder] [step…]
//
// Kokoro downloads its model (about 90 MB, from Hugging Face) on first use. Pass a profile folder to
// keep it between runs, and step names (such as player or export) to take only those pictures. The article is served from this computer. Audio is muted and nothing is recorded.
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchWithExtension, startServer, until, wait } from './smoke-kit.mjs';

const out = resolve(process.argv[2] || 'site/guide/images');
const userDataDir = process.argv[3] && resolve(process.argv[3]);
mkdirSync(out, { recursive: true });
const site = await startServer({ '/walks/the-mill': { body: readFileSync('store-assets/remotion/capture/article.html', 'utf8')
  .replace('<p>Inside, the air', '<h2>On the stone floor</h2><p>Inside, the air').replace('<p>On the way back', '<h2>The walk home</h2><p>On the way back') } });
const address = `http://riverside.example:${site.port}/walks/the-mill`;
const app = await launchWithExtension('dist', { hosts: ['http://riverside.example/*'], userDataDir,
  args: ['--host-resolver-rules=MAP riverside.example 127.0.0.1'] });
const root = `chrome-extension://${app.id}/`;
const only = process.argv.slice(4);
const failed = [];
const LIGHT = [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }];

async function open(path, width = 1120, height = 900, before) {
  const page = await app.browser.newPage();
  await page.setViewport({ width, height, deviceScaleFactor: 2 });
  await page.emulateMediaFeatures(LIGHT);
  if (before) await page.evaluateOnNewDocument(...before);
  await page.goto(path.includes('://') ? path : root + path);
  await page.evaluate(() => document.fonts.ready);
  await wait(900);
  return page;
}
// One picture: the whole view, or what's inside `area` (one selector, or two for from-the-first-to-the-second).
async function shoot(page, name, area, { pad = 14 } = {}) {
  let clip;
  if (area) {
    clip = await page.evaluate((selectors, pad) => {
      const boxes = [selectors].flat().map((s) => {
        const el = document.querySelector(s);
        if (!el) throw new Error('Nothing at ' + s);
        return el.getBoundingClientRect();
      });
      const left = Math.max(0, Math.min(...boxes.map((b) => b.left)) + scrollX - pad);
      const top = Math.max(0, Math.min(...boxes.map((b) => b.top)) + scrollY - pad);
      return { x: left, y: top, width: Math.max(...boxes.map((b) => b.right)) + scrollX + pad - left, height: Math.max(...boxes.map((b) => b.bottom)) + scrollY + pad - top };
    }, area, pad);
  }
  const path = join(out, name + '.webp');
  await page.screenshot({ path, type: 'webp', quality: 82, ...(clip && { clip, captureBeyondViewport: true }) });
  console.log(`${name}.webp  ${Math.round(statSync(path).size / 1024)} KB`);
}
async function step(name, run) {
  if (only.length && !only.includes(name)) return;
  try { await run(); } catch (error) { failed.push(name); console.error(`${name}: ${error.message.split('\n')[0]}`); }
}
const click = (page, selector) => page.$eval(selector, (el) => el.click());

try {
  const settings = await open('options.html');
  await settings.evaluate(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...settings, engine: 'kokoro', kokoro: { ...settings?.kokoro, voice: 'af_heart', device: 'wasm' }, rememberReading: false } });
  });
  const article = await open(address, 1120, 700);
  const tabId = await settings.evaluate(async (url) => (await chrome.tabs.query({ url: 'http://riverside.example/*' })).find((t) => t.url === url).id, address);
  // The popup and the side panel look for the tab in front: here, that's the article's.
  const asPanel = [(tabId) => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = (info, ...rest) => (info?.active ? chrome.tabs.get(tabId).then((tab) => [tab]) : query(info, ...rest));
  }, tabId];
  const popup = async (name) => {
    const view = await open('popup.html', 360, 600, asPanel);
    await view.waitForFunction(() => document.querySelector('#rate-out').textContent && !document.querySelector('.popup').hasAttribute('aria-busy'));
    await view.setViewport({ width: 360, height: Math.min(640, await view.evaluate(() => Math.ceil(document.querySelector('.popup').getBoundingClientRect().height))), deviceScaleFactor: 2 });
    await wait(400);
    await shoot(view, name);
    if (await view.$eval('#history-choice', (el) => !el.hidden)) await click(view, '#history-decline');
    await wait(300);
    await view.close();
  };

  await step('popup', () => popup('popup'));
  await step('player', async () => {
    const state = () => settings.evaluate(async () => (await chrome.storage.session.get('readerState')).readerState);
    const control = (action) => settings.evaluate((id, action) => chrome.tabs.sendMessage(id, { type: 'control', action }), tabId, action);
    await settings.evaluate((id) => chrome.runtime.sendMessage({ type: 'export-quote', tabId: id }), tabId);
    await control('start');
    await article.bringToFront();
    await until(async () => { const s = await state(); return s?.status === 'playing' && s.sentenceIndex >= 3; }, 'the third sentence', { timeout: 150000 }).catch(async (error) => { throw new Error(`${error.message} (${JSON.stringify(await state())?.slice(0, 200)})`); });
    // A pause lets the voice get ahead, as it does over a longer page.
    await control('toggle');
    const panel = await open('sidepanel.html', 400, 720, asPanel);
    await panel.waitForFunction(() => { const [m, s] = document.querySelector('#sp-buffer').textContent.split(' ')[0].split(':').map(Number); return m * 60 + s > 40; }, { timeout: 90000 });
    await article.bringToFront();
    await control('toggle');
    await until(async () => (await state())?.status === 'playing', 'reading again');
    await wait(500);
    await shoot(article, 'player');
    await popup('popup-reading');
    await panel.bringToFront();
    await wait(1200);
    await shoot(panel, 'side-panel');
    await control('stop');
    await panel.close();
  });

  // The settings card, or the run of cards, under these headings.
  const cards = async (name, id, ...headings) => {
    await section(id);
    await settings.evaluate((id, headings) => {
      const all = [...document.querySelectorAll(`#section-${id} h3`)];
      headings.forEach((text, i) => {
        const heading = all.find((h) => h.textContent.trim() === text);
        if (!heading) throw new Error('No heading ' + text);
        document.querySelector(`[data-shot="${i}"]`)?.removeAttribute('data-shot');
        (heading.closest('.group, .card') || heading.parentElement).dataset.shot = i;
      });
    }, id, headings);
    await shoot(settings, name, headings.map((_, i) => `[data-shot="${i}"]`));
  };
  const section = async (id) => { await settings.bringToFront(); await settings.evaluate((id) => { location.hash = '#' + id; }, id); await settings.waitForSelector('#section-' + id, { visible: true }); await wait(700); };
  await step('engines', async () => { await section('voices'); await shoot(settings, 'voice-engines', ['#engine-heading', '#engine-cards']); });
  await step('offline', async () => {
    await settings.$eval('#voice-downloads details', (el) => { el.open = true; });
    await wait(1500);
    await shoot(settings, 'offline-voices', '#voice-downloads');
    await settings.$eval('#voice-downloads details', (el) => { el.open = false; });
  });
  await step('chooser', async () => {
    const view = await open('popup.html', 380, 640, asPanel);
    await click(view, '#voice');
    await wait(1500);
    await shoot(view, 'voice-chooser');
    await view.close();
  });
  await step('pace', async () => { await section('reading'); await shoot(settings, 'read-ahead', '#reading-pace'); });
  await step('article-content', () => cards('article-content', 'reading', 'Article content'));
  await step('highlight', () => cards('highlight', 'display', 'Highlight colours', 'Around the sentence'));
  await step('pronunciation', () => cards('pronunciation', 'listening', 'Pronunciation & skip rules'));
  await step('site-voices', () => cards('site-voices', 'listening', 'Per-site voice & speed overrides'));
  await step('fallbacks', async () => { await section('fallbacks'); await shoot(settings, 'backup-voices', '#section-fallbacks'); });
  await step('keys', async () => { await section('keys'); await shoot(settings, 'api-keys', '#section-keys'); });
  await step('usage', async () => {
    await section('usage');
    await settings.evaluate(() => { document.querySelector('#section-usage .group').dataset.shot = 'usage'; });
    await shoot(settings, 'usage', '[data-shot="usage"]');
    await cards('spending-limit', 'usage', 'Monthly spending limit');
  });
  await step('backups', async () => { await section('backups'); await shoot(settings, 'backups', '#section-backups'); });
  await step('shortcuts', async () => { await section('shortcuts'); await settings.evaluate(() => { document.querySelector('#section-shortcuts .group').dataset.shot = 'keys'; }); await shoot(settings, 'shortcuts', '[data-shot="keys"]'); });
  console.log('sections:', await settings.$$eval('#content .panel', (all) => all.map((el) => el.id).join(' ')));

  await step('export', async () => {
    await section('export');
    await settings.evaluate((tabId) => chrome.storage.session.set({ exportRequest: { tabId, title: 'The Mill on the River' } }), tabId);
    await settings.waitForSelector('#export-start:not([hidden])', { visible: true, timeout: 15000 });
    await settings.evaluate(() => document.activeElement?.blur());
    await wait(400);
    await shoot(settings, 'save-as-audio', '#export-quote');
    await click(settings, '#export-edit');
    await click(settings, '#edit-find');
    await settings.type('#edit-query', 'mill');
    await wait(500);
    await shoot(settings, 'edit-text', '#edit-panel');
    await click(settings, '#edit-cancel');
    await click(settings, '#book-m4b');
    await settings.waitForSelector('#book-details', { visible: true });
    await settings.$eval('#book-author', (el) => { el.value = 'The Riverside Review'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await wait(700);
    await settings.evaluate(() => document.activeElement?.blur());
    await shoot(settings, 'audiobook', '#export-quote');
  });

  await step('reader', async () => {
    const reader = await open('reader.html?open', 1120, 760);
    await reader.waitForSelector('#paste-open', { visible: true });
    await shoot(reader, 'open-document');
    await reader.evaluate(() => {
      document.querySelector('#paste-title').value = 'A walk along the coast';
      document.querySelector('#paste-text').value = ['At low tide, the sea uncovers a path of flat stones. From the headland it looks like a pencil line drawn across the bay.', '## The old crossing',
        'For generations, islanders carried letters, baskets of apples and fresh bread along this route. On still mornings, the first sound on the shore was the rattle of a cart.',
        'Halfway across, a red post marks the deepest channel. The sea returns here first, long before the water reaches the steps by the harbour.', '## Above the tide',
        'The high path follows the cliff through patches of wild thyme. Look back from the gate and the whole crossing comes into view.'].join('\n\n');
      document.querySelector('#paste-format').value = 'markdown';
      document.querySelector('#reader-paste').requestSubmit();
    });
    await reader.waitForSelector('#reader-article h2');
    await reader.evaluate(() => { [...document.querySelectorAll('nav details')].find((d) => d.querySelector('summary').textContent.trim() === 'Text').open = true; });
    await wait(500);
    await shoot(reader, 'reader-view');
    reader.on('dialog', (dialog) => dialog.accept());
    await click(reader, '#reader-keep');
    await reader.waitForFunction(() => document.querySelector('#reader-status').textContent.includes('Saved on this device'));
    const panel = await open('sidepanel.html', 400, 560);
    await click(panel, '#tab-recent');
    await panel.select('#sp-shelf', 'saved');
    await panel.waitForSelector('#sp-saved article', { visible: true });
    await wait(400);
    await shoot(panel, 'library');
  });
} finally {
  await app.close();
  await site.close();
}
if (failed.length) { console.error('Not captured: ' + failed.join(', ')); process.exitCode = 1; }
