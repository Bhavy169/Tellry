import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { hardwareAdvice, metered, mountDownloads } from '../src/downloads-ui.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { packForSettings } from '../src/model-downloads.js';

test('offline guidance accounts for memory, GPU and available network hints', () => {
  assert.match(hardwareAdvice(true, 4), /limited memory/);
  assert.match(hardwareAdvice(true, 8), /WebGPU/);
  assert.match(hardwareAdvice(false), /CPU/);
  assert.ok(metered({ saveData: true }) && metered({ type: 'cellular' }) && metered({ metered: true }));
  assert.equal(metered(undefined), false);
});

test('the downloads page offers a ready alternative, shows remaining bytes and selects only on click', async (t) => {
  const dom = new JSDOM(readFileSync(new URL('../src/options.html', import.meta.url), 'utf8'));
  const { document, navigator, Event } = dom.window;
  const old = globalThis.chrome;
  t.after(() => { globalThis.chrome = old; dom.window.close(); });
  globalThis.chrome = { storage: { local: { get: async () => ({}) }, onChanged: { addListener() {} } } };
  Object.defineProperty(navigator, 'storage', { value: { estimate: async () => ({ quota: 5000, usage: 2000 }) } });
  const settings = { ...structuredClone(DEFAULT_SETTINGS), onDeviceOnly: true };
  const main = packForSettings(settings);
  const other = packForSettings({ ...settings, engine: 'piper' });
  const chosen = [];
  const root = document.querySelector('#voice-downloads');
  const $ = (selector) => root.querySelector(selector);
  const manager = { inspect: async () => ({ bytes: other.bytes, packs: [
    { id: main.id, ready: false, missingBytes: 4000 },
    { id: other.id, ready: true, missingBytes: 0 },
  ] }) };
  mountDownloads(root, () => ({ settings, webGpu: false }), async (p) => { chosen.push(p.id); return true; }, manager);
  $('details').open = true;
  assert.equal($('#download-pack').options.length, 0);
  assert.doesNotThrow(() => $('#download-pack').onchange());
  await new Promise((resolve) => $('details').addEventListener('toggle', resolve, { once: true }));
  await new Promise((resolve) => dom.window.setTimeout(resolve, 0));
  assert.equal($('#offline-offer').hidden, false);
  assert.equal($('#download-use').hidden, true);
  assert.match($('#download-size').textContent, /4 KB to download/);
  assert.match($('#download-storage').textContent, /3 KB.*may not fit/);
  assert.deepEqual(chosen, []);
  assert.match($('#voice-checks').textContent, /1 voice pack ready/);
  $('#saved-packs').checked = true;
  $('#saved-packs').onchange();
  assert.deepEqual([...$('#download-pack').options].map(o => o.value), [other.id]);
  await $('#offline-offer button').onclick();
  $('#download-pack').value = other.id;
  $('#download-pack').dispatchEvent(new Event('change'));
  assert.equal($('#download-use').hidden, false);
  assert.equal($('#download-action').hidden, true);
  await $('#download-use').onclick();
  assert.deepEqual(chosen, [other.id, other.id]);
});
