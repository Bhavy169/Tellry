import test from 'node:test';
import assert from 'node:assert/strict';
import { readingLanguage, matchingPack } from '../src/reader-language.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { modelPacks } from '../src/model-downloads.js';

const blocks = [{ text: 'La langue de cette page est le français. '.repeat(300) }];
test('reader respects supplied tags and bounds the browser language sample', async () => {
  let size = 0;
  const api = { async detectLanguage(text) {
    size = text.length;
    return { isReliable: true, languages: [{ language: 'fr', percentage: 95 }] };
  } };
  assert.equal(await readingLanguage({ blocks, lang: 'es-MX' }, api), 'es-MX');
  assert.equal(size, 0);
  assert.equal(await readingLanguage({ blocks }, api), 'fr');
  assert.equal(size, 4096);
});
test('short, mixed or unreliable samples do not suggest a language', async () => {
  for (const [isReliable, percentage, language] of [[false, 100, 'de'], [true, 56, 'en'], [true, 100, 'und']]) {
    const api = { detectLanguage: () => ({ isReliable, languages: [{ language, percentage }] }) };
    assert.equal(await readingLanguage({ blocks }, api), '');
  }
  assert.equal(await readingLanguage({ blocks: [{ text: 'Hello' }] }, {}), '');
  assert.equal(await readingLanguage({ blocks }, { detectLanguage: () => Promise.reject() }), '');
});
test('only a downloaded, usable voice in the right language is offered', () => {
  const packs = modelPacks();
  const french = packs.find(p => p.id.startsWith('piper:fr_'));
  const gpu = packs.find(p => p.id.startsWith('kokoro:webgpu:'));
  const ready = new Set([gpu.id, french.id]);
  const s = { ...DEFAULT_SETTINGS, engine: 'system' };
  assert.equal(matchingPack(s, ready, false, 'fr'), french);
  assert.equal(matchingPack(s, ready, false, 'de'), null);
  assert.equal(matchingPack(s, ready, false, 'en'), null);
  assert.equal(matchingPack(s, ready, true, 'en'), gpu);
  const current = { ...s, engine: 'piper', piper: { voice: french.id.split(':')[1] } };
  assert.equal(matchingPack(current, ready, false, 'fr'), null);
});
test('Phonon is offered for English only, with or without a graphics card', () => {
  const s = { ...DEFAULT_SETTINGS, engine: 'system' };
  const ready = new Set(['phonon:' + s.phonon.voice]);
  for (const gpu of [false, true]) {
    assert.equal(matchingPack(s, ready, gpu, 'en').engine, 'phonon');
    assert.equal(matchingPack(s, ready, gpu, 'fr'), null);
    assert.equal(matchingPack({ ...s, engine: 'phonon' }, ready, gpu, 'en'), null, 'already chosen');
  }
});
test('a multilingual pack can be offered for a different supported language', () => {
  const s = { ...DEFAULT_SETTINGS, engine: 'supertonic' };
  const ready = new Set(['supertonic:' + s.supertonic.voice]);
  assert.equal(matchingPack(s, ready, false, 'fr').engine, 'supertonic');
  assert.equal(matchingPack(s, ready, false, 'en'), null);
  assert.equal(matchingPack(s, ready, false, 'ja'), null);
});
