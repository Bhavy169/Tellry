import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { initWelcome } from '../src/welcome.js';
import { fakeChrome as makeChrome } from './helpers/fake-chrome.js';
import { fakeIndexedDB } from './fake-chrome.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('only top-level Welcome can select an onboarding engine, preserving other settings', async t => {
  const fake = makeChrome();
  const { chrome, location, fetch, indexedDB } = globalThis;
  t.after(() => Object.assign(globalThis, { chrome, location, fetch, indexedDB }));
  globalThis.indexedDB = fakeIndexedDB();
  globalThis.chrome = fake.chrome;
  globalThis.location = fake.location;
  globalThis.fetch = async url => {
    assert.equal(url, fake.chrome.runtime.getURL('models.json'));
    return new Response(read('src/models.json'));
  };
  const local = fake.chrome.storage.local;
  await local.set({ readingDataVersion: 1, settings: { engine: 'system', rate: 1.6 } });
  await import('../src/background.js?welcome');
  const sender = { ...fake.senders.tab(), url: fake.chrome.runtime.getURL('welcome.html') };
  const msg = { target: 'background', type: 'welcome-engine', engine: 'kitten' };
  for (const denied of [fake.senders.tab(), { ...sender, frameId: 1 }, { ...sender, id: 'other' }]) {
    assert.ok(!(await fake.send(msg, denied))?.ok);
  }
  assert.ok(!(await fake.send({ ...msg, engine: 'openai' }, sender))?.ok);
  assert.equal((await local.get('settings')).settings.engine, 'system');
  for (const engine of ['kitten', 'kokoro', 'system']) {
    assert.deepEqual(await fake.send({ ...msg, engine, rate: 3 }, sender), { ok: true });
    const { settings } = await local.get('settings');
    assert.equal(settings.engine, engine);
    assert.equal(settings.rate, 1.6);
  }
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

test('Welcome onboarding: selects engine, saves setting, previews voice, and opens surfaces', async () => {
  const dom = new JSDOM(read('src/welcome.html'));
  const doc = dom.window.document;
  let stored = structuredClone(DEFAULT_SETTINGS);
  const createdTabs = [];
  const sent = [];
  let openedPanelWindow = null;
  const listeners = new Set();

  const fakeChrome = {
    runtime: {
      getManifest: () => ({ version: '2.2.0' }),
      getURL: (p) => `chrome-extension://test/${p}`,
      sendMessage: async (msg) => {
        if (msg.type === 'welcome-engine') {
          assert.deepEqual(msg, { target: 'background', type: 'welcome-engine', engine: 'kokoro' });
          stored.engine = msg.engine;
          return { ok: true };
        }
        sent.push(msg);
        return { ok: true };
      },
      onMessage: {
        addListener: (fn) => listeners.add(fn),
        removeListener: (fn) => listeners.delete(fn),
      },
    },
    tabs: {
      create: async (opts) => { createdTabs.push(opts); },
    },
    windows: {
      getCurrent: (cb) => cb({ id: 7 }),
    },
    sidePanel: {
      open: async ({ windowId }) => { openedPanelWindow = windowId; },
    },
  };

  const controller = initWelcome(doc, {
    chrome: fakeChrome,
    getSettings: async () => structuredClone(stored),
  });

  await settle();
  assert.equal(doc.querySelector('#welcome-version').textContent, 'Tellry 2.2.0');

  // Switch to Kokoro through the service worker.
  const kokoro = doc.querySelector('input[name="welcome-engine"][value="kokoro"]');
  kokoro.checked = true;
  kokoro.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle();
  assert.equal(stored.engine, 'kokoro');
  assert.match(doc.querySelector('#welcome-status').textContent, /Kokoro selected/);

  // Trigger voice preview and verify preview-ended resets the button.
  const previewBtn = doc.querySelector('#welcome-preview');
  previewBtn.click();
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'preview');
  assert.equal(sent[0].target.engine, 'kokoro');
  assert.equal(previewBtn.textContent, 'Stop preview');
  for (const fn of listeners) fn({ target: 'pages', type: 'preview-ended' });
  assert.equal(previewBtn.textContent, 'Hear a quick preview');

  // Selecting cloud disables direct preview without overwriting engine.
  const cloud = doc.querySelector('input[name="welcome-engine"][value="cloud"]');
  cloud.checked = true;
  cloud.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await settle();
  assert.equal(stored.engine, 'kokoro');
  assert.equal(previewBtn.disabled, true);

  // Action buttons open Settings, Reader, Shortcuts, and Side Panel (synchronously on click).
  let openCallsOnClick = 0;
  let getCurrentCallsOnClick = 0;
  fakeChrome.windows.getCurrent = () => { getCurrentCallsOnClick++; };
  fakeChrome.sidePanel.open = async ({ windowId }) => { openCallsOnClick++; openedPanelWindow = windowId; };
  doc.querySelector('#welcome-open-settings').click();
  doc.querySelector('#welcome-open-reader').click();
  doc.querySelector('#welcome-open-shortcuts').click();
  doc.querySelector('#welcome-open-sidepanel').click();
  assert.equal(openCallsOnClick, 1, 'sidePanel.open runs synchronously in click handler to preserve user gesture');
  assert.equal(getCurrentCallsOnClick, 0, 'uses cached windowId instead of async getCurrent callback');
  await settle();
  assert.deepEqual(createdTabs.map((t) => t.url), [
    'chrome-extension://test/options.html#voices',
    'chrome-extension://test/reader.html?open',
    'chrome-extension://test/options.html#shortcuts',
  ]);
  assert.equal(openedPanelWindow, 7);

  // Side panel failure surfaces visibly instead of failing silently.
  fakeChrome.sidePanel.open = async () => { throw new Error('User gesture required'); };
  doc.querySelector('#welcome-open-sidepanel').click();
  await settle();
  assert.match(doc.querySelector('#welcome-status').textContent, /User gesture required/);
  assert.equal(doc.querySelector('#welcome-status').classList.contains('error'), true);

  controller.destroy();
  assert.equal(listeners.size, 0);
});

test('Settings page exposes voice preview switches and quick-start guide link', () => {
  const html = read('src/options.html');
  assert.match(html, /id="voice-previews"/);
  assert.match(html, /data-key="previews\.autoFree"/);
  assert.match(html, /data-key="previews\.autoPaid"/);
  assert.match(html, /data-key="previews\.autoUnknown"/);
  assert.match(html, /href="welcome\.html"/);
});

test('Shared stylesheets provide WCAG focus contrast and forced-colors rules', () => {
  for (const file of ['src/ui.css', 'src/options.css', 'src/voice-picker.css', 'src/popup.css', 'src/reader.css', 'src/welcome.css']) {
    const css = read(file);
    assert.match(css, /@media \(forced-colors: active\)/, `${file} should include forced-colors rules`);
  }
  const ui = read('src/ui.css');
  assert.match(ui, /:focus-visible \{ outline: 2px solid var\(--green-text\);/);
  const player = read('src/player.js');
  const wrap = player.match(/@media \(max-width: (\d+)px\) \{\s*\.row \{ flex-wrap: wrap;/);
  assert.ok(Number(wrap?.[1]) >= 320, 'the player controls should wrap on 320px viewports');
  assert.match(player, /\.sleep\.active \{ border: 2px solid Highlight;/, 'sleep pill should have forced-colors styling');
});
