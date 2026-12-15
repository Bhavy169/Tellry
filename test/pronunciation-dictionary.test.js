import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountListening } from '../src/listening-section.js';
import { previewDictionary, exportDictionary, MAX_DICTIONARY_BYTES } from '../src/pronunciation-dictionary.js';
import { normalizeReplacements, applySpeechRulesToChunkMapped, locateInSpokenChunk, applySpeechRulesMapped } from '../src/speech-rules.js';

const base = normalizeReplacements([{ id: 'a', find: 'API', replace: 'interface' },
  { id: 'b', find: 'interface', replace: 'spoken words' }]);

test('local dictionary round trips literal terms, skips, switches and order', () => {
  const rules = normalizeReplacements([
    { find: '[.*]', replace: '$1: "text"', matchCase: true, wholeWord: false },
    { find: '日本語', replace: '', enabled: false },
  ]);
  const replacements = previewDictionary(exportDictionary(rules), []);
  assert.deepEqual(replacements, rules);
  assert.equal(applySpeechRulesMapped('[.*] 日本語', { replacements }).text, '$1: "text" 日本語');
});

test('invalid, duplicate and over-capacity imports fail as a whole', () => {
  for (const patch of [{ find: '' }, { replace: undefined }, { replace: 'x'.repeat(201) },
    { id: 'a' }, { id: 'x'.repeat(65) }, { enabled: 1 }, { wholeWord: null },
    { matchCase: 'false' }, { regex: true }, { find: 'a\tb' }, { replace: null }]) {
    assert.throws(() => previewDictionary(exportDictionary([base[0], { ...base[1], ...patch }]), []));
  }
  assert.throws(() => previewDictionary(exportDictionary(base), base), /ID/);
  assert.throws(() => previewDictionary(exportDictionary(base), Array(199).fill(base[0])), /slots/);
  const duplicate = exportDictionary(base).replace('"find":', '"find": "lost", "find":');
  assert.throws(() => previewDictionary(duplicate, []), /duplicate fields/);
  assert.throws(() => previewDictionary('[]', []), /Tellry/);
  assert.throws(() => previewDictionary('{', []), /JSON/);
  assert.throws(() => previewDictionary(exportDictionary([]), []), /empty/);
  assert.throws(() => previewDictionary(exportDictionary(base).replace('"version": 1', '"version": 2'), []));
  assert.throws(() => previewDictionary('€'.repeat(MAX_DICTIONARY_BYTES / 2), []), /MiB/);
});

test('ambiguous stored IDs normalize once and expanding passes preserve complete source spans', () => {
  const ids = ['a', 'a-3', 'a', 'x'.repeat(64), 'x'.repeat(64)];
  const rules = normalizeReplacements(ids.map(id => ({ id, find: 'a', replace: 'a'.repeat(100), wholeWord: false })));
  assert.equal(new Set(rules.map(rule => rule.id)).size, ids.length);
  assert.deepEqual(normalizeReplacements(rules), rules);
  const mapped = applySpeechRulesMapped('a', { replacements: rules });
  assert.equal(mapped.expansionLimited, true);
  assert.equal(mapped.text.length, 10000);
  assert.equal(mapped.startMap.at(-1), 0);
  assert.equal(mapped.endMap.at(-1), 1);
});

function editor(t) {
  const { window } = new JSDOM('<section id="listening"></section>');
  const doc = window.document;
  const settings = { engine: 'kokoro', speechRules: { skipUrls: true, replacements: structuredClone(base) } };
  const saves = [];
  const $ = selector => doc.querySelector(selector);
  const button = name => [...doc.querySelectorAll('button')].find(b => b.textContent === name);
  const view = mountListening($('section'), {
    settings: () => settings, sources: () => ({}), save: () => saves.push(structuredClone(settings)),
  });
  t.after(() => { view.destroy(); window.close(); });
  function change(input, value, type = 'change') {
    input.value = value;
    input.dispatchEvent(new window.Event(type, { bubbles: true }));
  }
  async function select(file) {
    const input = $('#listening-rule-file');
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    change(input, '');
    await new Promise(resolve => setImmediate(resolve));
  }
  return { $, button, settings, saves, change, select, doc, window };
}

test('search covers both forms, edits retain latest values and switches, and hidden rules still run', t => {
  const { $, change, settings } = editor(t);
  const search = $('#listening-rule-search');
  const row = $('li.ls-item');
  change(search, 'SPOKEN', 'input');
  assert.equal(row.hidden, true);
  assert.match($('#listening-try-output').textContent, /spoken words/);
  change(search, 'api', 'input');
  assert.equal(row.hidden, false);
  assert.equal(row.querySelector('[data-move="down"]').disabled, true);
  change(search, '', 'input');
  const [find, speak] = row.querySelectorAll('input[type=text]');
  change(find, 'new');
  change(find, '');
  assert.equal(find.value, 'new');
  change(speak, '');
  change(speak, 'x'.repeat(201));
  assert.equal(speak.value, '');
  for (const box of row.querySelectorAll('input[type=checkbox]')) box.click();
  assert.deepEqual(settings.speechRules.replacements[0], {
    id: 'a', find: 'new', replace: '', enabled: false, wholeWord: false, matchCase: true,
  });
  assert.ok($('[aria-label="Delete rule for new"]'));
});

test('move buttons keep keyboard focus, change precedence and preserve word mapping', t => {
  const { $, doc, settings, saves } = editor(t);
  const chunk = () => applySpeechRulesToChunkMapped([{ text: 'An API here' }], 0, 0, settings.speechRules);
  assert.equal(chunk().text, 'An spoken words here');
  assert.deepEqual(locateInSpokenChunk(chunk(), 10, 15), { sentence: 0, start: 3, end: 6 });
  const down = $('[aria-label="Move entry 1 down"]');
  down.focus();
  down.click();
  assert.equal(doc.activeElement, $('[aria-label="Move entry 2 up"]'));
  assert.equal(chunk().text, 'An interface here');
  assert.deepEqual(locateInSpokenChunk(chunk(), 3, 12), { sentence: 0, start: 3, end: 6 });
  assert.deepEqual(saves[0].speechRules.replacements, [...base].reverse());
  doc.activeElement.click();
  assert.deepEqual(settings.speechRules.replacements, base);
});

const fileFor = entries => new Blob([exportDictionary(entries)]);
const incoming = normalizeReplacements([{ id: 'c', find: '<img>', replace: '', enabled: false },
  { id: 'd', find: 'API', replace: 'A P I' }]);

test('preview renders untrusted terms as text, cancel and stale confirmation never write', async t => {
  const { $, select, settings, button, saves } = editor(t);
  await select(fileFor(incoming));
  assert.equal($('.ls-preview').children.length, 2);
  assert.equal($('.ls-preview img'), null);
  assert.match($('.ls-preview').textContent, /"<img>" → \(skip\).*Disabled/);
  assert.match($('.ls-preview').parentElement.textContent, /Repeated/);
  button('Cancel').click();
  button('Confirm import').click();
  await select(fileFor(incoming));
  settings.speechRules.replacements[0].replace = 'new';
  button('Confirm import').click();
  assert.match($('.ds-status').textContent, /changed/);
  assert.equal(saves.length, 0);
});

test('latest file wins, oversized and invalid files clear previews, confirmation appends exactly once', async t => {
  const { $, select, settings, button, saves } = editor(t);
  const slow = Promise.withResolvers();
  await select({ size: 10, arrayBuffer: () => slow.promise });
  await select(fileFor(incoming));
  slow.resolve(await fileFor(base).arrayBuffer());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal($('.ls-preview').children.length, 2);
  await select({ size: MAX_DICTIONARY_BYTES + 1 });
  assert.match($('.ds-status').textContent, /MiB/);
  await select(new Blob([new Uint8Array([255])]));
  assert.match($('.ds-status').textContent, /UTF-8/);
  button('Confirm import').click();
  assert.equal(saves.length, 0);
  await select(fileFor(incoming));
  assert.equal(saves.length, 0);
  button('Confirm import').click();
  button('Confirm import').click();
  assert.equal(saves.length, 1);
  assert.deepEqual(settings.speechRules.replacements, [...base, ...incoming]);
  assert.equal(settings.speechRules.skipUrls, true);
});

test('export downloads the entire dictionary without other settings or search filters', async t => {
  const { window, button, $, change, saves } = editor(t);
  let download, blob;
  window.URL.createObjectURL = value => { blob = value; return 'blob:local'; };
  window.HTMLAnchorElement.prototype.click = function () { download = this.download; };
  change($('#listening-rule-search'), 'spoken', 'input');
  button('Export all').click();
  assert.equal(download, 'tellry-pronunciation.json');
  const reader = new window.FileReader();
  const text = await new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
  assert.equal(text, exportDictionary(base));
  assert.equal(saves.length, 0);
});
