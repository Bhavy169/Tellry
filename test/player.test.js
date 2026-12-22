import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { createPlacementStore, siteKey } from '../src/player-placement.js';
import { accentCss } from '../src/accent-colours.js';

const bundle = (await build({ entryPoints: ['src/content.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116' })).outputFiles[0].text;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (const end = Date.now() + 5000; !check();) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await wait(10);
  }
}

const PAGE = `<h1>Harbour notes</h1>
  <p>Boats left early. Gulls stayed behind.</p>
  <p>Wind rose by noon.</p>
  <p>Rain came later. Nets were dried. Lamps were lit.</p>`;
const SENTENCES = ['Harbour notes', 'Boats left early.', 'Gulls stayed behind.', 'Wind rose by noon.', 'Rain came later.', 'Nets were dried.', 'Lamps were lit.'];
const PLAYER = { width: 600, height: 90 };

function fixture({ stored = {} } = {}) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${PAGE}</body></html>`, {
    url: 'https://news.example.com/2026/a-private-article?id=7', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const { window } = dom;
  const listeners = new Set();
  const storageListeners = new Set();
  const messages = [];
  const store = { settings: { engine: 'system' }, ...stored };
  window.structuredClone = structuredClone;
  window.CSS = { highlights: new Map() };
  window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
  window.Range.prototype.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 10, right: 200, width: 190, height: 20 });
  window.Range.prototype.getClientRects = () => [window.Range.prototype.getBoundingClientRect()];
  window.HTMLElement.prototype.scrollIntoView = () => {};
  // jsdom has no layout: the player is 600×90 wherever its style puts it, by default at the bottom centre.
  const box = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.id !== 'ai-reader-host') return box.call(this);
    const px = (value, fallback) => (value?.endsWith('px') ? parseFloat(value) : fallback);
    const left = px(this.style.left, (window.innerWidth - PLAYER.width) / 2);
    const top = px(this.style.top, window.innerHeight - 20 - PLAYER.height);
    return { left, top, width: PLAYER.width, height: PLAYER.height, right: left + PLAYER.width, bottom: top + PLAYER.height, x: left, y: top };
  };
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) { return attachShadow.call(this, { ...options, mode: 'open' }); };
  const local = {
    get: async (keys) => Object.fromEntries([].concat(keys).filter((key) => Object.hasOwn(store, key)).map((key) => [key, structuredClone(store[key])])),
    set: async (values) => Object.assign(store, structuredClone(values)),
    remove: async (key) => { delete store[key]; },
  };
  // The service worker's side of the player's position, for this page's site, as background.js does it.
  const placements = createPlacementStore(local);
  const site = siteKey(dom.window.location.href);
  window.chrome = {
    runtime: {
      id: 'narro',
      getManifest: () => ({ version: '1.5.0' }),
      onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === 'read-position') return (await local.get('positions')).positions?.[message.key] ?? null;
        if (message.type === 'player-placement') return placements.load(site);
        if (message.type === 'save-player-placement') return placements.save(site, message.placement).then(() => ({ ok: true }));
        return { ok: true };
      },
    },
    storage: { local, onChanged: { addListener: (listener) => storageListeners.add(listener) } },
  };
  // A page listener, like Kindle's, that acts on keys bubbling up to the document.
  const pageKeys = [];
  window.document.addEventListener('keydown', (e) => pageKeys.push(e.key));
  window.eval(bundle);
  const message = (value) => {
    let response;
    for (const listener of listeners) listener(value, {}, (r) => { response = r; });
    return response;
  };
  const root = () => window.document.getElementById('ai-reader-host').shadowRoot;
  const host = () => window.document.getElementById('ai-reader-host');
  const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, composed: true }));
  const key = (el, k, init = {}) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true, ...init }));
  const spoken = () => messages.filter((m) => m.type === 'speak').map((m) => m.text);
  const parts = () => [...root().querySelectorAll('.pseg')];
  const changeSettings = (patch) => {
    const oldValue = store.settings;
    store.settings = { ...oldValue, ...patch };
    for (const listener of storageListeners) listener({ settings: { oldValue, newValue: store.settings } }, 'local');
  };
  const request = value => new Promise(resolve => {
    for (const listener of listeners) listener(value, {}, resolve);
  });
  return { dom, window, messages, store, pageKeys, message, request, root, host, click, key, spoken, parts, changeSettings };
}

async function reading(context) {
  context.message({ type: 'control', action: 'toggle' });
  await wait(50);
  assert.equal(context.spoken().at(-1), SENTENCES[0]);
}

for (const action of ['stop', 'navigate', 'pagehide', 'replace', 'preempted']) {
  test(`a late position lookup cannot restart playback after ${action}`, async () => {
    const page = fixture();
    const { window, message, messages } = page;
    const local = window.chrome.storage.local;
    const get = local.get;
    let release;
    local.get = (key) => key === 'positions' ? new Promise(resolve => { release = resolve; }) : get(key);
    try {
      message({ type: 'control', action: 'toggle' });
      await until(() => release, 'position lookup');
      assert.equal(page.host(), null);
      assert.ok(!messages.some(m => m.type === 'reader-transcript'));
      if (action === 'navigate') window.history.pushState(null, '', '/different');
      else if (action === 'preempted') message({ type: 'tts-event', event: 'preempted' });
      else if (action === 'pagehide') window.dispatchEvent(new window.Event('pagehide'));
      else if (action === 'replace') {
        message({ type: 'control', action: 'from-selection' });
        await until(() => page.spoken().length, 'superseding Play');
      } else message({ type: 'control', action: 'stop' });
      const before = messages.length;
      release({ positions: { [window.location.href]: { index: 2 } } });
      await wait(20);
      assert.ok(!messages.slice(before).some(m => ['speak', 'reader-transcript', 'write-position'].includes(m.type) || m.status === 'loading'));
      assert.deepEqual(page.spoken(), action === 'replace' ? [SENTENCES[0]] : []);
      if (action !== 'replace') {
        assert.equal(page.host(), null);
        assert.equal(messages.filter(m => m.type === 'reader-state').at(-1).status, 'idle');
      }
    } finally {
      message({ type: 'control', action: 'stop' });
      window.close();
    }
  });
}

test('a complete incognito reading never loads, saves or clears the ordinary saved place', async () => {
  const page = fixture();
  const { window, message, messages, store } = page;
  const local = window.chrome.storage.local;
  const get = local.get;
  const reads = [];
  local.get = (key) => { reads.push(key); return get(key); };
  window.chrome.extension = { inIncognitoContext: true };
  const original = { [window.location.href]: { index: 1, time: 123 } };
  store.positions = structuredClone(original);
  try {
    message({ type: 'control', action: 'toggle' });
    for (const [index, text] of SENTENCES.entries()) {
      await until(() => page.spoken().length === index + 1, 'next private sentence');
      const clip = messages.filter(m => m.type === 'speak').at(-1);
      assert.equal(clip.text, text);
      message({ type: 'tts-event', event: 'started', seq: clip.seq });
      message({ type: 'tts-event', event: 'ended', seq: clip.seq });
    }
    await until(() => messages.some(m => m.type === 'reader-finished'), 'private reading finished');
    assert.ok(!reads.flat().includes('positions'));
    assert.ok(!messages.some(m => m.type === 'write-position' || m.type === 'reader-transcript'));
    assert.deepEqual(store.positions, original);
  } finally {
    message({ type: 'control', action: 'stop' });
    window.close();
  }
});

test('the position bar has a part per paragraph, one Tab stop, and the current one marked', async () => {
  const context = fixture();
  try {
    await reading(context);
    const parts = context.parts();
    assert.deepEqual(parts.map((p) => p.getAttribute('aria-label')), ['Paragraph 1 of 4', 'Paragraph 2 of 4', 'Paragraph 3 of 4', 'Paragraph 4 of 4']);
    assert.equal(context.root().querySelector('.pbar').getAttribute('role'), 'group');
    assert.deepEqual(parts.map((p) => p.tabIndex), [0, -1, -1, -1], 'one Tab stop');
    assert.equal(parts[0].getAttribute('aria-current'), 'true');
    assert.equal(context.root().querySelector('.pos').textContent, '1 / 7');
    assert.equal(context.root().querySelector('.pos-long').textContent, 'Sentence 1 of 7');
    assert.equal(context.root().querySelector('.para').textContent, '¶ 1 / 4');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('arrow keys move along the bar without reading; Enter jumps to the paragraph; the keys stay in the player', async () => {
  const context = fixture();
  try {
    await reading(context);
    const parts = context.parts();
    parts[0].focus();
    context.key(parts[0], 'ArrowRight');
    assert.equal(context.root().activeElement, parts[1]);
    context.key(parts[1], 'End');
    assert.equal(context.root().activeElement, parts[3]);
    context.key(parts[3], 'ArrowRight');
    assert.equal(context.root().activeElement, parts[3], 'no wrapping');
    context.key(parts[3], 'ArrowLeft');
    assert.deepEqual(parts.map((p) => p.tabIndex), [-1, -1, 0, -1], 'the Tab stop moves with the focus');
    assert.deepEqual(context.pageKeys, [], "the page's bubbling listener never saw the keys");
    assert.equal(context.spoken().length, 1, 'moving reads nothing');

    context.click(parts[2]); // Enter or Space on a button is a click
    await wait(30);
    assert.equal(context.spoken().at(-1), 'Wind rose by noon.');
    assert.equal(context.root().querySelector('.para').textContent, '¶ 3 / 4');
    assert.equal(parts[2].getAttribute('aria-current'), 'true');
    assert.equal(context.root().activeElement, parts[2], 'the focus stays on the bar');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('previous and next still step one sentence, and are off at the ends', async () => {
  const context = fixture();
  try {
    await reading(context);
    const root = context.root();
    assert.equal(root.querySelector('.prev').getAttribute('aria-disabled'), 'true', 'nothing before the first sentence');
    context.click(root.querySelector('.prev'));
    await wait(20);
    assert.equal(context.spoken().length, 1, 'a disabled button does nothing');
    context.click(root.querySelector('.next'));
    await wait(30);
    assert.equal(context.spoken().at(-1), 'Boats left early.', 'one sentence, not a paragraph');
    assert.equal(root.querySelector('.prev').getAttribute('aria-disabled'), null);

    context.click(context.parts()[3]);
    await wait(30);
    context.click(root.querySelector('.next'));
    await wait(30);
    context.click(root.querySelector('.next'));
    await wait(30);
    assert.equal(context.spoken().at(-1), 'Lamps were lit.');
    assert.equal(root.querySelector('.next').getAttribute('aria-disabled'), 'true', 'nothing after the last sentence');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('the popup can jump to a paragraph; anything out of range is refused', async () => {
  const context = fixture();
  try {
    await reading(context);
    assert.equal(context.message({ type: 'control', action: 'seek-paragraph', paragraphIndex: 3 }).ok, true);
    await wait(30);
    assert.equal(context.spoken().at(-1), 'Rain came later.');
    const reports = context.messages.filter((m) => m.type === 'reader-state');
    assert.deepEqual({ ...reports.at(-1) }, { type: 'reader-state', status: 'loading', sentenceIndex: 4, sentenceCount: 7, paragraphIndex: 3, paragraphCount: 4 });
    for (const bad of [4, -1, 1.5, '2', null, undefined]) {
      assert.ok(context.message({ type: 'control', action: 'seek-paragraph', paragraphIndex: bad }).error, String(bad));
    }
    assert.ok(context.message({ type: 'control', action: 'constructor' }).error, 'only known controls');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('minimise and show again move the focus between the two, and the ring plays and pauses', async () => {
  const context = fixture();
  try {
    await reading(context);
    const root = context.root();
    root.querySelector('.min').focus();
    context.click(root.querySelector('.min'));
    assert.equal(root.querySelector('.full').hidden, true);
    assert.equal(root.querySelector('.mini').hidden, false);
    assert.equal(root.activeElement, root.querySelector('.expand'));
    assert.match(root.querySelector('.ring').style.getPropertyValue('--p'), /%$/);

    context.click(root.querySelector('.ring'));
    await wait(20);
    assert.ok(context.messages.some((m) => m.type === 'pause' || m.type === 'stop' || m.type === 'cancel'), 'the ring is the play button');

    context.click(root.querySelector('.expand'));
    assert.equal(root.querySelector('.full').hidden, false);
    assert.equal(root.activeElement, root.querySelector('.min'));
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('the handle moves the player with the arrow keys, saves each move at once for this site only, and Home puts it back', async () => {
  const context = fixture({ stored: { playerPosition: { cx: 0.1, cy: 0.1 }, playerPlacements: { 'other.example.org': { cx: 0.9, cy: 0.9, at: 1 } } } });
  try {
    await reading(context);
    const root = context.root();
    const host = context.host();
    await wait(10);
    // The position saved before positions were per site still applies.
    const { width, height } = { width: context.window.innerWidth, height: context.window.innerHeight };
    const shared = `${Math.max(8, Math.round(0.1 * width - 300))}px`;
    assert.equal(host.style.left, shared);

    const grip = root.querySelector('.full .grip');
    assert.equal(grip.getAttribute('aria-label'), 'Move player');
    context.key(grip, 'ArrowDown', { shiftKey: true });
    context.key(grip, 'ArrowRight');
    assert.deepEqual(context.pageKeys, []);
    const top = Math.round(Math.max(8, 0.1 * height - 45)) + 80;
    assert.equal(host.style.top, `${top}px`);
    // Each move is sent as it's made, not after a pause, so a page reloaded straight away still has it.
    const sent = context.messages.filter((m) => m.type === 'save-player-placement');
    assert.equal(sent.length, 2);
    assert.equal(sent[1].placement.cy, Math.round(((top + 45) / height) * 10000) / 10000);
    assert.ok(!JSON.stringify(sent).includes('example'), 'the page sends no address; the service worker knows the sender');
    await wait(10);
    const saved = context.store.playerPlacements;
    assert.deepEqual(Object.keys(saved).sort(), ['news.example.com', 'other.example.org'], 'the host name, never the address');
    assert.ok(!JSON.stringify(saved).includes('private-article'));
    assert.equal(saved['news.example.com'].cy, sent[1].placement.cy);

    context.key(grip, 'Home');
    // Back where it was before this site had a place of its own.
    assert.equal(host.style.left, shared);
    await wait(10);
    assert.deepEqual(Object.keys(context.store.playerPlacements), ['other.example.org'], "only this site's place is forgotten");
    assert.equal(context.store.playerPlacements['other.example.org'].cx, 0.9);
    assert.equal(context.store.playerPosition.cx, 0.1, 'the shared position stays for the other sites');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('Home puts the player back at the bottom centre when there is no older shared position', async () => {
  const context = fixture({ stored: { playerPlacements: { 'news.example.com': { cx: 0.2, cy: 0.2, at: 1 } } } });
  try {
    await reading(context);
    await wait(10);
    const host = context.host();
    assert.notEqual(host.style.left, '50%');
    context.key(context.root().querySelector('.full .grip'), 'Home');
    assert.equal(host.style.left, '50%');
    assert.equal(host.style.bottom, '20px');
    await wait(10);
    assert.deepEqual(Object.keys(context.store.playerPlacements), []);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('pressing the handle opens Position: the arrow keys travel it, and Escape, Tab or a press elsewhere close it', async () => {
  const context = fixture({ stored: { playerPosition: { cx: 0.1, cy: 0.1 } } });
  try {
    await reading(context);
    await wait(10);
    const root = context.root();
    const host = context.host();
    const grip = root.querySelector('.full .grip');
    const menu = root.querySelector('.menu');
    const left = host.style.left;
    assert.equal(grip.getAttribute('aria-haspopup'), 'menu');
    assert.equal(grip.getAttribute('aria-expanded'), 'false');
    assert.match(root.querySelector('#grip-help').textContent, /Enter for Position/);
    assert.ok(menu.hidden);

    context.click(grip); // as Enter or Space on the handle do
    assert.ok(!menu.hidden);
    assert.equal(grip.getAttribute('aria-expanded'), 'true');
    assert.equal(menu.getAttribute('role'), 'menu');
    const items = [...menu.querySelectorAll('[role="menuitemradio"]')];
    assert.deepEqual(items.map((i) => i.textContent), ['Bottom centre', 'Bottom left', 'Bottom right', 'Top right', 'Top left']);
    // Where an earlier version left it is the user's own place: none of these is ticked or announced.
    assert.deepEqual(items.map((i) => i.getAttribute('aria-checked')), ['false', 'false', 'false', 'false', 'false']);
    assert.equal(menu.getAttribute('aria-label'), 'Position on this site, now where you moved it');
    const at = () => root.activeElement?.textContent;
    assert.equal(at(), 'Bottom centre');
    context.key(root.activeElement, 'ArrowDown');
    assert.equal(at(), 'Bottom left');
    context.key(root.activeElement, 'ArrowUp');
    context.key(root.activeElement, 'ArrowUp');
    assert.equal(at(), 'Top left', 'round from the first to the last');
    context.key(root.activeElement, 'Home');
    assert.equal(at(), 'Bottom centre');
    context.key(root.activeElement, 'End');
    assert.equal(at(), 'Top left');
    assert.deepEqual(context.pageKeys, [], "the menu's keys stay in the player");
    assert.equal(host.style.left, left, 'going through the menu moves nothing');
    context.key(root.activeElement, 'Escape');
    assert.ok(menu.hidden);
    assert.equal(root.activeElement, grip, 'Escape gives the focus back to the handle');
    assert.equal(grip.getAttribute('aria-expanded'), 'false');

    context.click(grip);
    context.key(root.activeElement, 'Tab');
    assert.ok(menu.hidden);
    assert.equal(root.activeElement, grip, 'Tab goes on from the handle');
    context.click(grip);
    context.click(grip);
    assert.ok(menu.hidden, 'the handle closes it again');
    context.click(grip);
    context.window.document.body.dispatchEvent(new context.window.Event('pointerdown', { bubbles: true }));
    assert.ok(menu.hidden, 'a press on the page closes it');
    assert.equal(context.messages.filter((m) => m.type === 'save-player-placement').length, 0, 'nothing chosen, nothing saved');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('Bottom centre chosen over an older shared position stays for this site; a move after is the own place again; Home goes back', async () => {
  const context = fixture({ stored: { playerPosition: { cx: 0.1, cy: 0.1 }, playerPlacements: { 'other.example.org': { cx: 0.9, cy: 0.9, at: 1 } } } });
  try {
    await reading(context);
    await wait(10);
    const root = context.root();
    const host = context.host();
    const grip = root.querySelector('.full .grip');
    const menu = root.querySelector('.menu');
    const item = (name) => menu.querySelector(`[data-preset="${name}"]`);
    assert.notEqual(host.style.left, '50%', 'the shared position applies');

    context.click(grip);
    context.click(item('bottom-center'));
    assert.equal(host.style.left, '50%');
    assert.equal(host.style.bottom, '20px');
    assert.ok(menu.hidden);
    assert.equal(root.activeElement, grip, 'the focus goes back to the handle');
    assert.equal(root.querySelector('.announce').textContent, 'Player moved to the bottom centre.');
    const sent = context.messages.filter((m) => m.type === 'save-player-placement').at(-1);
    assert.equal(sent.placement.preset, 'bottom-center');
    assert.ok(!JSON.stringify(sent).includes('example'), 'no address is sent');
    await wait(10);
    assert.equal(context.store.playerPlacements['news.example.com'].preset, 'bottom-center');
    assert.equal(context.store.playerPlacements['other.example.org'].cx, 0.9, "another site's place stays");
    assert.deepEqual(context.store.playerPosition, { cx: 0.1, cy: 0.1 }, 'so does the shared one');

    context.click(grip);
    assert.equal(item('bottom-center').getAttribute('aria-checked'), 'true');
    assert.equal(root.activeElement, item('bottom-center'), 'it opens on the chosen place');
    assert.equal(menu.getAttribute('aria-label'), 'Position on this site');
    context.click(item('top-right'));
    assert.equal(host.style.left, `${context.window.innerWidth - 600 - 20}px`);
    assert.equal(host.style.top, '20px');
    context.click(root.querySelector('.min'));
    assert.equal(host.style.top, '20px', 'minimised, in the same corner');
    context.click(root.querySelector('.expand'));
    Object.defineProperty(context.window, 'innerWidth', { value: 900, configurable: true });
    context.window.dispatchEvent(new context.window.Event('resize'));
    assert.equal(host.style.left, `${900 - 600 - 20}px`, 'kept against the right edge in a narrower window');

    // An arrow key from there makes it the user's own place, which no place in the menu claims.
    context.key(grip, 'ArrowLeft');
    await wait(10);
    assert.equal(context.store.playerPlacements['news.example.com'].preset, undefined);
    context.click(grip);
    assert.equal(menu.querySelectorAll('[aria-checked="true"]').length, 0);
    assert.equal(menu.getAttribute('aria-label'), 'Position on this site, now where you moved it');
    context.key(root.activeElement, 'Escape');

    context.key(grip, 'Home');
    assert.equal(host.style.left, `${Math.max(8, Math.round(0.1 * 900 - 300))}px`, 'Home: back to the shared position');
    await wait(10);
    assert.deepEqual(Object.keys(context.store.playerPlacements), ['other.example.org']);
    assert.deepEqual(context.store.playerPosition, { cx: 0.1, cy: 0.1 });
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a place chosen on an earlier visit is where the player opens, and the one ticked', async () => {
  const context = fixture({ stored: { playerPosition: { cx: 0.9, cy: 0.9 }, playerPlacements: { 'news.example.com': { cx: 0.3, cy: 0.07, preset: 'top-left', at: 1 } } } });
  try {
    await reading(context);
    await wait(10);
    const root = context.root();
    assert.equal(context.host().style.left, '20px');
    assert.equal(context.host().style.top, '20px');
    context.click(root.querySelector('.full .grip'));
    assert.equal(root.activeElement.dataset.preset, 'top-left');
    assert.equal(root.activeElement.getAttribute('aria-checked'), 'true');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a saved position is brought back inside a smaller window', async () => {
  const context = fixture({ stored: { playerPlacements: { 'news.example.com': { cx: 0.99, cy: 0.01, at: 1 } } } });
  try {
    await reading(context);
    await wait(10);
    const host = context.host();
    assert.equal(host.style.left, `${context.window.innerWidth - 600 - 8}px`);
    assert.equal(host.style.top, '8px');
    Object.defineProperty(context.window, 'innerWidth', { value: 700, configurable: true });
    context.window.dispatchEvent(new context.window.Event('resize'));
    assert.equal(host.style.left, `${700 - 600 - 8}px`);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('closing from inside the player gives the focus back to the page', async () => {
  const context = fixture();
  try {
    const button = context.window.document.createElement('button');
    context.window.document.body.append(button);
    button.focus();
    await reading(context);
    const close = context.root().querySelector('.close');
    close.focus();
    context.click(close);
    assert.equal(context.host(), null);
    assert.equal(context.window.document.activeElement, button);
  } finally {
    context.dom.window.close();
  }
});

test('the voice line is a button that asks for the voice picker, and only that', async () => {
  const context = fixture({ stored: { settings: { engine: 'kitten', kitten: { model: 'kitten-2-nano', language: 'en', weights: 'int8', voice: 'eleanor' } } } });
  try {
    await reading(context);
    const info = context.root().querySelector('.info');
    await wait(200); // the status fades back to the voice
    assert.equal(info.getAttribute('role'), 'button');
    assert.equal(info.tabIndex, 0);
    assert.equal(info.title, 'Change voice');
    assert.ok(info.classList.contains('voice'));
    assert.match(info.getAttribute('aria-label'), /Change voice$/);
    const before = context.messages.length;
    context.click(info);
    context.key(info, 'Enter');
    const asked = JSON.stringify(context.messages.slice(before));
    assert.equal(asked, JSON.stringify([{ type: 'open-voice-picker' }, { type: 'open-voice-picker' }]), 'the request carries nothing else');
    assert.deepEqual(context.pageKeys.filter((k) => k === 'Enter'), [], 'the key stays in the player');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('with a problem shown, the line opens its card instead', async () => {
  const context = fixture();
  try {
    await reading(context);
    context.message({ type: 'tts-event', event: 'error', seq: context.messages.filter((m) => m.type === 'speak').at(-1).seq, message: 'boom', code: 'network' });
    await wait(50);
    const info = context.root().querySelector('.info');
    assert.ok(info.classList.contains('problem'));
    assert.equal(info.classList.contains('voice'), false);
    assert.equal(info.hasAttribute('aria-label'), false);
    const card = context.root().querySelector('.card');
    const wasOpen = !card.hidden;
    const before = context.messages.length;
    context.click(info);
    assert.equal(card.hidden, wasOpen, 'the line opens or closes the card');
    assert.equal(context.messages.slice(before).some((m) => m.type === 'open-voice-picker'), false);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

const heart = { engine: 'kokoro', kokoro: { voice: 'af_heart' } };
const bella = { engine: 'kokoro', options: { voice: 'af_bella', device: 'auto' } };
const clips = (page) => page.messages.filter(m => m.type === 'speak');

test('shortcut, queue and context menu readings wait for a fresh system backup decision', async () => {
  const page = fixture({ stored: { settings: { ...heart, fallbackPrefs: { askPaid: false, notify: false } } } });
  const scopes = new Set();
  try {
    for (const action of ['toggle', 'start', 'from-selection', 'selection']) {
      const selection = page.window.getSelection();
      selection.removeAllRanges();
      if (action.includes('selection')) {
        const range = page.window.document.createRange();
        range.selectNodeContents(page.window.document.querySelector('p'));
        selection.addRange(range);
      }
      const count = clips(page).length;
      page.message({ type: 'control', action });
      await until(() => clips(page).length > count, action);
      const { seq, fallbackScope } = clips(page).at(-1);
      assert.ok(fallbackScope && !scopes.has(fallbackScope));
      scopes.add(fallbackScope);
      page.message({ type: 'tts-event', event: 'fallback-ask', seq, ask: action, tier: 'free',
        from: 'Kokoro', to: 'System voice', receiver: 'the default system speech service', reason: 'unavailable' });
      assert.match(page.root().querySelector('.card-body').textContent, /message or document text.*default system speech service/);
      page.message({ type: 'control', action: 'toggle' });
      await wait(10);
      assert.equal(clips(page).length, count + 1, 'Play cannot accept a pending question');
      page.click(page.root().querySelector('[data-action="fallback-skip"]'));
      const answer = page.messages.findLast(msg => msg.type === 'fallback-decision');
      assert.deepEqual([answer.ask, answer.choice, answer.fallbackScope], [action, 'skip', fallbackScope]);
      page.message({ type: 'control', action: 'stop' });
    }
  } finally {
    page.window.close();
  }
});

for (const goBack of ['paragraph', 'page']) {
  test(`an approved paid backup receives only the text before the next ${goBack}`, async () => {
    const backup = { voice: { engine: 'elevenlabs', options: { voiceId: 'fixture' } }, to: 'ElevenLabs', from: 'Kokoro', reason: 'network' };
    const settings = { ...heart, fallbacks: [backup.voice], fallbackPrefs: { goBack, askPaid: true } };
    const page = fixture({ stored: { settings } });
    const paragraphs = Array.from({ length: 4 }, (_, i) => `Paragraph ${i + 1} `.padEnd(124, 'a') + '.');
    page.window.document.body.innerHTML = paragraphs.map(text => `<p>${text}</p>`).join('');
    const received = [];
    let active = false;
    const send = page.window.chrome.runtime.sendMessage;
    page.window.chrome.runtime.sendMessage = async (m) => {
      const answer = await send(m);
      if (m.type === 'fallback-decision') {
        active = m.choice === 'use' && m.ask === 'quote';
        return { ...backup, event: 'fallback', seq: clips(page)[0].seq };
      }
      if (m.type === 'speak') {
        if (m.main) active = false;
        if (active) received.push(m.text, ...m.prefetch);
        return { ...answer, backup: active ? backup : null };
      }
      return answer;
    };
    try {
      page.message({ type: 'control', action: 'toggle' });
      await until(() => clips(page).length, 'main voice');
      page.message({ type: 'tts-event', event: 'fallback-ask', seq: clips(page)[0].seq, ask: 'quote', tier: 'paid', ...backup });
      assert.deepEqual(received, []);
      page.click(page.root().querySelector('[data-action="fallback-use"]'));
      await until(() => clips(page).length === 2, 'backup retry');
      assert.deepEqual(received, goBack === 'paragraph' ? paragraphs.slice(0, 1) : paragraphs);
      page.message({ type: 'tts-event', event: 'ended', seq: clips(page)[1].seq });
      await until(() => clips(page).length === 3, 'second paragraph');
      assert.equal(clips(page)[2].text, paragraphs[1]);
      assert.equal(clips(page)[2].main, goBack === 'paragraph');
      if (goBack === 'paragraph') assert.deepEqual(received, [paragraphs[0]]);
    } finally {
      page.message({ type: 'control', action: 'stop' });
      page.window.close();
    }
  });
}

for (const when of ['before failure', 'during backup cache lookup', 'while approving']) {
  test(`Pause ${when} keeps the backup pending until Play`, async () => {
    const page = fixture({ stored: { settings: heart } });
    try {
      await reading(page);
      const seq = clips(page)[0].seq;
      const fallback = { type: 'tts-event', event: 'fallback', seq, voice: bella, from: 'Heart', to: 'Bella', reason: 'network' };
      const send = page.window.chrome.runtime.sendMessage;
      let release;
      page.window.chrome.runtime.sendMessage = async (m) => {
        const answer = await send(m);
        if (m.type === 'fallback-decision') return new Promise(resolve => { release = () => resolve(fallback); });
        if (m.type === 'cached' && when === 'during backup cache lookup' && !release) {
          return new Promise(resolve => { release = () => resolve({ index: -1 }); });
        }
        return m.type === 'speak' ? { ...answer, backup: fallback } : answer;
      };
      if (when === 'before failure') page.message({ type: 'control', action: 'pause' });
      if (when === 'while approving') {
        page.message({ ...fallback, event: 'fallback-ask', ask: 'confirm', tier: 'paid', to: 'Paid voice' });
        page.click(page.root().querySelector('[data-action="fallback-use"]'));
      } else page.message(fallback);
      if (when !== 'before failure') {
        await until(() => release, 'pending backup request');
        page.message({ type: 'control', action: 'pause' });
        release();
      }
      await wait(20);
      assert.deepEqual(page.spoken(), [SENTENCES[0]]);
      assert.equal(page.messages.filter(m => m.type === 'reader-state').at(-1).status, 'paused');
      page.message({ type: 'control', action: 'toggle' });
      await until(() => clips(page).length === 2, 'backup after Play');
      assert.deepEqual(page.spoken(), [SENTENCES[0], SENTENCES[0]]);
      assert.ok(!page.messages.some(m => m.type === 'resume'));
      assert.notEqual(clips(page)[1].seq, seq);
    } finally {
      page.message({ type: 'control', action: 'stop' });
      page.window.close();
    }
  });
}

for (const [change, patch, reuse] of [
  ['voice', { kokoro: { voice: 'af_bella' } }, false],
  ['synthesis device', { kokoro: { voice: 'af_heart', device: 'wasm' } }, false],
  ['site voice', { siteOverrides: [{ host: 'news.example.com', voice: bella }] }, false],
  ['engine', { engine: 'system' }, false],
  ['pronunciation', { speechRules: { replacements: [{ find: 'Gulls', replace: 'Birds' }] } }, false],
  ['display and playback rate', { highlightWords: false, rate: 1.3 }, true],
  ['unchanged settings', {}, true],
]) {
  test(`Play after changing ${change} while paused ${reuse ? 'reuses audio' : 'regenerates from the current sentence'}`, async () => {
    const page = fixture({ stored: { settings: heart } });
    const send = page.window.chrome.runtime.sendMessage;
    page.window.chrome.runtime.sendMessage = async (m) => {
      const answer = await send(m);
      return m.type === 'resume' ? { resumed: true } : answer;
    };
    try {
      await reading(page);
      page.message({ type: 'control', action: 'seek-sentence', sentenceIndex: 2 });
      await until(() => clips(page).length === 2, 'current sentence');
      const { seq } = clips(page)[1];
      page.message({ type: 'tts-event', event: 'started', seq });
      page.message({ type: 'control', action: 'pause' });
      page.changeSettings(patch);
      await wait(20);
      assert.equal(clips(page).length, 2, 'changing settings did not start speech');
      page.message({ type: 'control', action: 'toggle' });
      const resumes = () => page.messages.filter(m => m.type === 'resume');
      await until(() => resumes().length || clips(page).length === 3, 'response to Play');
      if (reuse) {
        assert.equal(resumes()[0].seq, seq);
        assert.equal(clips(page).length, 2);
      } else {
        assert.equal(resumes().length, 0);
        assert.notEqual(clips(page)[2].seq, seq);
        assert.equal(clips(page)[2].text, change === 'pronunciation' ? 'Birds stayed behind.' : SENTENCES[2]);
      }
    } finally {
      page.message({ type: 'control', action: 'stop' });
      page.window.close();
    }
  });
}

// The service worker's side once a backup reads (background.js backupShown): each 'speak' reply names it.
function backupAnswers(context, backup) {
  const send = context.window.chrome.runtime.sendMessage;
  context.window.chrome.runtime.sendMessage = async (message) => {
    const answer = await send(message);
    return message.type === 'speak' ? { ...answer, backup } : answer;
  };
}

test('a backup reading with its notice turned off: the voice line names the backup, and the main voice stays the one saved', async () => {
  const main = { engine: 'openai', openai: { model: 'gpt-realtime-2.1-mini', voice: 'marin' }, fallbackPrefs: { goBack: 'page', notify: false, askPaid: true } };
  const context = fixture({ stored: { settings: main } });
  try {
    await reading(context);
    const info = context.root().querySelector('.info');
    await wait(200);
    assert.equal(info.querySelector('.text').textContent, 'OpenAI · marin');
    const seq = context.messages.filter((m) => m.type === 'speak').at(-1).seq;
    // The main voice failed; a free backup reads on (background.js), and the reader asked not to be told.
    const backup = { voice: { engine: 'kokoro', options: { voice: 'af_sky', device: 'auto' } }, from: 'OpenAI', to: 'Kokoro', main: 'OpenAI', reason: 'credit', notice: 'Using backup: Kokoro (OpenAI is out of credit)' };
    backupAnswers(context, { ...backup, sticky: false });
    context.message({ type: 'tts-event', event: 'fallback', seq, ...backup });
    await wait(50);
    context.message({ type: 'tts-event', event: 'started', seq: context.messages.filter((m) => m.type === 'speak').at(-1).seq });
    await wait(200);
    assert.equal(info.querySelector('.text').textContent, 'Kokoro · Sky', 'the voice reading now, not the main voice');
    assert.equal(info.getAttribute('aria-label'), 'Kokoro · Sky. Change voice', 'its accessible name too');
    assert.equal(context.root().querySelector('.card').hidden, true, 'no notice: as the reader chose');
    assert.deepEqual(context.store.settings, main, 'the main voice stays saved for the next reading');
    const before = context.messages.length;
    context.click(info);
    assert.deepEqual(JSON.parse(JSON.stringify(context.messages.slice(before))), [{ type: 'open-voice-picker' }], 'choosing a voice still starts from the main voice (the settings page opens it)');
    // Stopped: the next reading starts with the main voice, and the line says so.
    context.message({ type: 'control', action: 'stop' });
    await wait(200);
    assert.equal(info.querySelector('.text').textContent, 'OpenAI · marin');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a backup reading with its notice on still shows the notice, then the line says a backup reads', async () => {
  const main = { engine: 'openai', openai: { model: 'gpt-realtime-2.1-mini', voice: 'marin' } };
  const context = fixture({ stored: { settings: main } });
  try {
    await reading(context);
    const seq = context.messages.filter((m) => m.type === 'speak').at(-1).seq;
    const backup = { voice: { engine: 'kokoro', options: { voice: 'af_sky' } }, from: 'OpenAI', to: 'Kokoro', main: 'OpenAI', reason: 'credit', notice: 'Using backup: Kokoro (OpenAI is out of credit)' };
    backupAnswers(context, { ...backup, sticky: false });
    context.message({ type: 'tts-event', event: 'fallback', seq, ...backup });
    await wait(50);
    context.message({ type: 'tts-event', event: 'started', seq: context.messages.filter((m) => m.type === 'speak').at(-1).seq });
    await wait(200);
    // The note says so first; once put away, the line carries it on while the backup reads.
    const card = context.root().querySelector('.card');
    assert.equal(card.hidden, false, 'the notice shows: as the reader chose');
    assert.equal(context.root().querySelector('.info .text').textContent, 'OpenAI is out of credit, so Tellry switched to Kokoro');
    context.click(card.querySelector('button[data-action="ok"]'));
    await wait(200);
    assert.equal(context.root().querySelector('.info .text').textContent, 'Using backup: Kokoro (OpenAI is out of credit)');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('a backup on another saved server: the voice line names its voice, never the server in use', async () => {
  const { readingVoice, voiceLabel } = await import('../src/player.js');
  const settings = {
    engine: 'localServer',
    localServer: { baseUrl: 'http://desk.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
    localServerProfiles: [
      { id: 'desk', name: 'Desk', baseUrl: 'http://desk.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
      { id: 'studio', name: 'Studio', baseUrl: 'http://studio.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_sky' },
    ],
    activeLocalProfile: 'desk',
  };
  assert.equal(voiceLabel(readingVoice({ settings })), 'Local server · af_heart');
  assert.equal(voiceLabel({ engine: 'phonon', phonon: { voice: 'CF0NgaMwHMMrHZn0' } }), 'Phonon · Reuben', 'its name, not its file');
  const backup = { engine: 'localServer', options: { model: 'kokoro', voice: 'af_sky' } };
  assert.equal(voiceLabel(readingVoice({ settings, fallback: backup })), 'Local server · af_sky');
  assert.equal(settings.localServer.voice, 'af_heart', 'the saved settings are left as they are');
});

test('at the limit, a main voice that is a server not marked free: the card says how to mark it free', async () => {
  const main = {
    engine: 'localServer',
    localServer: { baseUrl: 'http://desk.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
    localServerProfiles: [{ id: 'desk', name: 'Desk', baseUrl: 'http://desk.test:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' }],
    activeLocalProfile: 'desk',
  };
  const context = fixture({ stored: { settings: main } });
  try {
    await reading(context);
    const seq = context.messages.filter((m) => m.type === 'speak').at(-1).seq;
    const backup = { voice: { engine: 'kokoro', options: { voice: 'af_sky' } }, from: 'Desk', to: 'Kokoro', main: 'Desk', reason: 'budget', notice: "Using backup: Kokoro (this month's spending limit is reached)" };
    backupAnswers(context, { ...backup, sticky: false });
    context.message({ type: 'tts-event', event: 'fallback', seq, ...backup });
    await wait(200);
    const card = context.root().querySelector('.card');
    assert.equal(card.hidden, false);
    assert.match(card.textContent, /Tellry can't tell what it costs, so the limit holds it back like a paid voice\. If it runs free, mark it Free under Voices in Settings\./);
    const before = context.messages.length;
    context.click(card.querySelector('button[data-action="settings"]'));
    assert.deepEqual(JSON.parse(JSON.stringify(context.messages.slice(before))), [{ type: 'open-options' }], 'the settings page, where its Cost is');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test("the player takes Tellry's theme colour inside its own shadow tree; green leaves the player as it is", async () => {
  const green = fixture();
  const coloured = fixture({ stored: { settings: { engine: 'system', display: { accent: 'purple' } } } });
  try {
    await reading(green); // the player joins the page when reading starts
    await reading(coloured);
    assert.equal(green.root().querySelectorAll('style').length, 1, "green: only the player's own style");
    const styles = [...coloured.root().querySelectorAll('style')];
    assert.equal(styles.length, 2);
    assert.equal(styles[1].textContent, accentCss('purple', 'player'));
    assert.equal(styles[1].previousElementSibling, styles[0], "after the player's own rules, so it wins");
    // Nothing of it reaches the page itself: no style in the page's own document sets Tellry's colour.
    assert.ok(![...coloured.window.document.querySelectorAll('style')].some((style) => style.textContent.includes('--green')));
  } finally {
    for (const context of [green, coloured]) {
      context.message({ type: 'control', action: 'stop' });
      context.dom.window.close();
    }
  }
});

test('an aside ending in a filtered fragment stays silent in reading and export', async (t) => {
  const context = fixture({ stored: { settings: { engine: 'kokoro', speechRules: { skipParentheses: true } } } });
  t.after(() => context.dom.window.close());
  context.window.document.body.innerHTML = '<p>Start here. (First aside. Second aside)</p>';
  context.message({ type: 'control', action: 'start' });
  await until(() => context.spoken().length, 'reading');
  const first = context.messages.find(m => m.type === 'speak');
  assert.equal(first.text, 'Start here.');
  assert.deepEqual([...first.prefetch], []);
  const response = await context.request({ type: 'reading-sentences' });
  assert.equal(response.sentences.at(-1).trailingClosures, 1);
  assert.equal(response.sentences.at(-1).text, '(First aside.');
  context.message({ type: 'tts-event', seq: first.seq, event: 'ended' });
  await until(() => context.messages.some(m => m.type === 'reader-finished'), 'end of reading');
  assert.deepEqual(context.spoken(), ['Start here.']);
});

test('comments are left out of reading and export, unless one file is asked to have them or one is selected', async (t) => {
  const context = fixture({ stored: { settings: { engine: 'kokoro', skipComments: true } } });
  t.after(() => context.dom.window.close());
  const { document } = context.window;
  document.body.innerHTML = `<main><h1>Loops</h1>${'<p>A loop repeats its steps until there is nothing left to do.</p>'.repeat(6)}
    <div id="comments" class="comments-area"><div class="comment-body"><p id="reply">Why does mine never stop?</p></div></div></main>`;
  const read = async (extra) => {
    const reply = await context.request({ type: 'reading-sentences', ...extra });
    return { has: reply.sentences.some((s) => s.text === 'Why does mine never stop?'), count: reply.sentences.length, comments: reply.comments && { ...reply.comments } };
  };
  const skipped = { characters: 25, skipped: true };
  assert.deepEqual(await read(), { has: false, count: 7, comments: skipped });
  assert.deepEqual(await read({ skipComments: false }), { has: true, count: 8, comments: { ...skipped, skipped: false } });
  // Only a yes or a no is a choice. The one above was for that file alone.
  assert.deepEqual(await read({ skipComments: 'no' }), { has: false, count: 7, comments: skipped });
  context.message({ type: 'control', action: 'start' });
  await until(() => context.spoken().length, 'reading');
  assert.equal(context.spoken()[0], 'Loops');
  assert.deepEqual(await read({ skipComments: false }), { has: true, count: 8, comments: { ...skipped, skipped: false } }, 'also while the page is being read');
  context.message({ type: 'control', action: 'stop' });
  const selected = document.createRange();
  selected.selectNodeContents(document.querySelector('#reply'));
  context.window.getSelection().removeAllRanges();
  context.window.getSelection().addRange(selected);
  const before = context.spoken().length;
  context.message({ type: 'control', action: 'selection' });
  await until(() => context.spoken().length > before, 'the selection');
  assert.equal(context.spoken().at(-1), 'Why does mine never stop?');
  // "Read from here" in a comment starts there, not at the top of the article without it.
  for (const [action, first] of [['from-selection', 'Why does mine never stop?'], ['toggle', 'Loops']]) {
    context.message({ type: 'control', action: 'stop' });
    if (action === 'toggle') context.window.getSelection().removeAllRanges();
    const spoken = context.spoken().length;
    context.message({ type: 'control', action });
    await until(() => context.spoken().length > spoken, action);
    assert.equal(context.spoken()[spoken], first);
    assert.equal(context.spoken().slice(spoken).includes('Why does mine never stop?'), action === 'from-selection');
  }
  context.message({ type: 'control', action: 'stop' });
});

test('speechRules transform TTS text without touching visible DOM and skip empty sentences cleanly', async () => {
  const context = fixture({
    stored: {
      settings: {
        engine: 'system',
        speechRules: {
          skipUrls: true,
          skipCitations: true,
          skipParentheses: false,
          replacements: [{ id: 'r1', find: 'Harbour', replace: 'Harbor', matchCase: true, wholeWord: true, enabled: true }],
        },
      },
    },
  });
  try {
    // Inject a sentence that becomes empty after skipCitations right after the heading.
    const p = context.window.document.createElement('p');
    p.textContent = '[1]';
    context.window.document.querySelector('h1').after(p);

    context.message({ type: 'control', action: 'toggle' });
    await wait(50);
    assert.equal(context.spoken().at(-1), 'Harbor notes', 'replacement applied to spoken text');
    assert.equal(context.window.document.querySelector('h1').textContent, 'Harbour notes', 'DOM text stays untouched');

    // Advancing past the first sentence skips "[1]" (empty after rules) straight to "Boats left early.".
    const seq = context.messages.filter((m) => m.type === 'speak').at(-1).seq;
    context.message({ type: 'tts-event', seq, event: 'ended' });
    await wait(300);
    assert.equal(context.spoken().at(-1), 'Boats left early.');
    assert.ok(context.spoken().every((t) => t.length > 0), 'never sends an empty TTS request');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('sleep timer: chapter menu item sends the mode and reflects the active timer', async () => {
  const context = fixture();
  try {
    await reading(context);
    const root = context.root();
    context.click(root.querySelector('.sleep'));
    const chapter = root.querySelector('#sleep-menu [data-sleep-mode="chapter"]');
    context.click(chapter);
    assert.ok(context.messages.some((m) => m.type === 'sleep-timer-set' && m.mode === 'chapter'));
    context.message({ type: 'sleep-timer-changed', timer: { mode: 'chapter' } });
    assert.equal(chapter.getAttribute('aria-checked'), 'true');
    assert.equal(root.querySelector('.sleep-pill').textContent, 'End chapter');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('sleep timer: end-of-paragraph pauses at block boundary and end-of-page stops without advancing queue', async () => {
  const context = fixture();
  try {
    await reading(context);
    const root = context.root();
    // Open sleep menu and choose End of paragraph.
    context.click(root.querySelector('.sleep'));
    assert.equal(root.querySelector('#sleep-menu').hidden, false);
    context.message({ type: 'sleep-timer-changed', timer: { mode: 'paragraph' } });
    assert.equal(root.querySelector('.sleep-pill').textContent, 'End ¶');

    // Finish paragraph 1 (sentence 0 = "Harbour notes"; sentence 1 starts a new block).
    const seq0 = context.messages.filter((m) => m.type === 'speak').at(-1).seq;
    context.message({ type: 'tts-event', seq: seq0, event: 'ended' });
    await wait(300);
    assert.equal(context.spoken().length, 1, 'paused cleanly before next paragraph');
    assert.ok(context.messages.some((m) => m.type === 'sleep-timer-clear'));

    // Jump to the last sentence, set End of page, and finish it: must NOT send reader-finished.
    context.message({ type: 'control', action: 'seek-paragraph', paragraphIndex: 3 });
    await wait(30);
    context.click(root.querySelector('.next'));
    await wait(30);
    context.click(root.querySelector('.next'));
    await wait(30);
    assert.equal(context.spoken().at(-1), 'Lamps were lit.');
    context.message({ type: 'sleep-timer-changed', timer: { mode: 'page' } });
    const seqLast = context.messages.filter((m) => m.type === 'speak').at(-1).seq;
    context.message({ type: 'tts-event', seq: seqLast, event: 'ended' });
    await wait(50);
    assert.equal(context.messages.filter((m) => m.type === 'reader-finished').length, 0, 'queue does not advance on end-of-page sleep timer');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

test('extra page shortcuts adjust speed, jump paragraphs, and toggle sleep timer menu', async () => {
  const context = fixture();
  try {
    await reading(context);
    const root = context.root();
    const pressShortcut = (code) => context.window.document.dispatchEvent(new context.window.KeyboardEvent('keydown', {
      code, altKey: true, shiftKey: true, bubbles: true, cancelable: true,
    }));

    pressShortcut('ArrowUp');
    assert.equal(root.querySelector('.rate').textContent, '1.1×');
    pressShortcut('ArrowDown');
    assert.equal(root.querySelector('.rate').textContent, '1.0×');

    pressShortcut('BracketRight');
    await wait(30);
    assert.equal(root.querySelector('.para').textContent, '¶ 2 / 4');
    pressShortcut('BracketLeft');
    await wait(30);
    assert.equal(root.querySelector('.para').textContent, '¶ 1 / 4');

    assert.equal(root.querySelector('#sleep-menu').hidden, true);
    pressShortcut('KeyT');
    assert.equal(root.querySelector('#sleep-menu').hidden, false);
    pressShortcut('KeyT');
    assert.equal(root.querySelector('#sleep-menu').hidden, true);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});
