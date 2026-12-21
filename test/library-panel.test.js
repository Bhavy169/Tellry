import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { fakeArea } from './helpers/fake-storage.js';
import { editLibrary, libraryId, libraryProgress } from '../src/library.js';
import { listeningPanel } from '../src/listening-panel.js';

async function until(check) {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await wait(5);
  }
  assert.fail('Library did not refresh.');
}

test('progress touches only its row, keeps focus and details, and handles completed and unfinished filters', async t => {
  const local = fakeArea();
  const key = 'reader:test', id = await libraryId(key);
  await editLibrary(local, id, 'save', { title: 'Test', url: 'https://example.test/' });
  await editLibrary(local, await libraryId('reader:other'), 'save', { title: 'Other' });
  const dom = new JSDOM(readFileSync(new URL('../src/sidepanel.html', import.meta.url), 'utf8'));
  const { document, Option, MutationObserver } = dom.window;
  const chrome = { storage: { local, onChanged: local.onChanged }, runtime: { onMessage: { addListener() {} } } };
  for (const [key, value] of Object.entries({ document, Option, chrome })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  t.after(() => dom.window.close());
  const errors = [];
  const shelf = document.querySelector('#sp-shelf');
  shelf.value = 'saved';
  listeningPanel({ privateWindow: false, feedback: message => errors.push(message) });
  const row = () => document.querySelector('#sp-saved article[data-id="' + id + '"]');
  await until(row);
  const card = row(), details = card.querySelector('details');
  const other = document.querySelector('#sp-saved article:not([data-id="' + id + '"])');
  const mutations = [];
  const observer = new MutationObserver(records => mutations.push(...records));
  observer.observe(other, { subtree: true, childList: true, attributes: true, characterData: true });
  t.after(() => observer.disconnect());
  details.open = true;
  const toggle = details.querySelector('button');
  toggle.focus();
  let metadataReads = 0;
  const get = local.get;
  local.get = keys => {
    if (keys === 'listeningLibrary' || Array.isArray(keys)) metadataReads++;
    return get(keys);
  };
  await libraryProgress(local, key, false, { index: 2, sentence: 'ab', progress: 0.2, remaining: 25 });
  await until(() => card.querySelector('progress').value === 0.2);
  await libraryProgress(local, key, true);
  await until(() => toggle.textContent === 'Mark unfinished');
  assert.equal(card.querySelector('button.primary').textContent, 'Read again');
  assert.equal(row(), card);
  assert.equal(details.open, true);
  assert.equal(document.activeElement, toggle);
  assert.equal(mutations.length, 0);
  assert.equal(metadataReads, 0);
  shelf.value = 'unfinished';
  shelf.onchange();
  assert.equal(row(), null);
  await libraryProgress(local, key, false);
  await until(row);
  shelf.value = 'completed';
  shelf.onchange();
  assert.equal(row(), null);
  await libraryProgress(local, key, true);
  await until(row);
  assert.equal(document.querySelector('#sp-saved > p'), null);
  row().querySelector('details button').click();
  await until(() => !row());
  assert.match(document.querySelector('#sp-saved').textContent, /No matching/);
  assert.deepEqual(errors, []);
});
