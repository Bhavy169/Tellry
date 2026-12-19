import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { documentPreferences } from '../src/document-preferences.js';
import { isSealed, openReading } from '../src/reading-crypto.js';
import { currentChoices, documentVoice, resolveDocumentSpeech } from '../src/document-speech.js';
import { localDocId, readerDocId } from '../src/reader-doc.js';
import { applySpeechRules } from '../src/speech-rules.js';

function storage() {
  const data = {};
  return { data, get: async key => ({ [key]: data[key] }),
    set: async values => Object.assign(data, values), remove: async key => delete data[key] };
}
const source = { ...DEFAULT_SETTINGS, rate: 1.6, engine: 'openai',
  openai: { ...DEFAULT_SETTINGS.openai, apiKey: 'never-store' },
  speechRules: { replacements: [{ find: 'SQL', replace: 'sequel' }] } };

test('encrypted preferences bind to the document and omit credentials', async () => {
  const local = storage();
  const url = 'https://example.com/private';
  const doc = { url, id: await readerDocId(url) };
  const page = documentPreferences(local, doc);
  const choices = currentChoices(source);
  choices.voice.options.apiKey = 'never-store';
  await page.save(choices);
  // Random Base64 can contain short words like SQL. Check the entire storage
  // shape, then inspect the payload before load() can filter credentials.
  const key = 'documentSpeech:page:' + doc.id;
  assert.deepEqual(Object.keys(local.data), [key]);
  const record = local.data[key];
  assert.ok(isSealed(record));
  assert.deepEqual(Object.keys(record).sort(), ['ciphertext', 'format', 'iv']);
  assert.deepEqual(await openReading(key, record), currentChoices(source));
  const restored = await documentPreferences(local, { url, id: await readerDocId(url + '#part') }).load();
  assert.deepEqual(restored, currentChoices(source));
  assert.doesNotMatch(JSON.stringify(restored), /never-store/);
  const text = documentPreferences(local, {}, doc.id);
  assert.equal(await text.load(), null);
  await text.save(restored);
  const [a, b] = Object.keys(local.data);
  local.data[b] = local.data[a];
  await assert.rejects(text.load(), { code: 'decrypt-failed' });
  local.data[b] = restored;
  await assert.rejects(text.load());
  await page.forget();
  assert.equal(await page.load(), null);
});

test('playback keeps defaults intact and never restores another provider or server', () => {
  const choices = currentChoices(source);
  const base = { ...source, rate: 1, speechRules: {} };
  const played = resolveDocumentSpeech(base, choices);
  assert.equal(played.rate, 1.6);
  assert.equal(played.engine, 'openai');
  assert.equal(applySpeechRules('SQL', played.speechRules), 'sequel');
  assert.equal(base.rate, 1);
  assert.deepEqual(base.speechRules, {});
  assert.equal(documentVoice(choices).speechRules, undefined);
  assert.equal(resolveDocumentSpeech({ ...base, onDeviceOnly: true }, choices).engine, 'kokoro');
  assert.equal(resolveDocumentSpeech({ ...base, engine: 'gemini' }, choices).engine, 'kokoro');
  const server = { ...base, engine: 'localServer', localServerProfiles: [{ id: 'a' }, { id: 'b' }] };
  const saved = currentChoices(server);
  assert.equal(saved.voice.options.baseUrl, undefined);
  assert.equal(resolveDocumentSpeech({ ...server, activeLocalProfile: 'b' }, saved).engine, 'kokoro');
  assert.equal(documentVoice({ ...saved, rate: 4 }), null);
});

test('Reader controls apply temporarily, save, restore local text, forget and skip private tabs', async t => {
  const { window } = new JSDOM(readFileSync(new URL('../src/reader.html', import.meta.url), 'utf8'));
  const local = storage();
  for (const [key, value] of Object.entries({ document: window.document, Option: window.Option,
    CustomEvent: window.CustomEvent, chrome: { storage: { local } } })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => descriptor ? Object.defineProperty(globalThis, key, descriptor) : delete globalThis[key]);
  }
  t.after(() => window.close());
  const { showDocumentControls } = await import('../src/document-controls.js');
  const doc = { title: 'Local text', blocks: [{ text: 'SQL' }] };
  let scoped, restored;
  const style = { scope(enabled) { scoped = enabled; }, current: () => ({ size: 140, extra: 'ignored' }),
    restore(value) { restored = value; } };
  const open = async (incognito = false) => showDocumentControls(doc, await localDocId(doc), { incognito }, style);
  const get = id => document.querySelector('#document-' + id);
  let applied;
  document.addEventListener('tellry-document-speech', e => { applied = e.detail.choices; });
  await open();
  get('add').click();
  assert.equal(document.activeElement.name, 'find');
  document.activeElement.value = 'SQL';
  get('rules').querySelector('[name=replace]').value = 'sequel';
  get('rate').value = '1.7';
  get('voice').selectedIndex = 2;
  async function click(selector) {
    const applied = new Promise(resolve => document.addEventListener('tellry-document-speech', resolve, { once: true }));
    document.querySelector(selector).click();
    await applied;
  }
  await click('#document-speech [value=once]');
  assert.equal(applied.rate, 1.7);
  assert.equal(applied.voice.engine, 'piper');
  assert.deepEqual(local.data, {});
  get('display').click();
  assert.equal(scoped, true);
  await click('#document-speech [type=submit]');
  restored = null;
  await open();
  assert.equal(get('display').checked, true);
  assert.equal(restored.size, 140);
  assert.equal('extra' in restored, false);
  assert.equal('reader' in documentVoice(applied), false);
  assert.equal(applied.speechRules.replacements[0].replace, 'sequel');
  assert.equal(applied.rate, 1.7);
  await open(true);
  assert.equal(get('speech').hidden, true);
  await open();
  await click('#document-forget');
  assert.equal(restored, undefined);
  assert.equal(get('display').checked, false);
  assert.equal(applied, null);
  assert.deepEqual(local.data, {});
});
