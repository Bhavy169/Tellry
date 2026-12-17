import test from 'node:test';
import assert from 'node:assert/strict';
import { languageChoice, languages, paragraphLanguage, languageReader } from '../src/language-reading.js';
import { kitten2Voices } from '../src/kitten2.js';
import { chatSettings } from '../src/chat-prefs.js';

test('every language voice is a shipped Mini choice, with no provider, credentials or backup supplied by the page', () => {
  assert.equal(Object.keys(languages).length, 16);
  for (const [lang, [, ...voices]] of Object.entries(languages)) {
    const valid = kitten2Voices('kitten-2-mini', lang).map(v => v.key);
    for (const voice of voices) assert.ok(valid.includes(voice), voice);
  }
  const local = chatSettings({ engine: 'openai', fallbacks: [{ engine: 'openai' }] },
    { engine: 'openai', voice: 'invalid', lang: 'ja', apiKey: 'never' });
  assert.equal(local.engine, 'kitten');
  assert.equal(local.onDeviceOnly, true);
  assert.deepEqual(local.fallbacks, []);
  assert.equal(local.kitten.voice, 'yuki');
  assert.equal(local.kitten.apiKey, undefined);
  assert.equal(languageChoice('constructor').lang, 'en');
});

test('local detection has bounded input and requires a reliable dominant language', async () => {
  const list = [{ text: 'text '.repeat(1000), blockIndex: 0 }];
  for (const [isReliable, percentage, expected] of [[false, 95, 'it'], [true, 60, 'it'], [true, 95, 'fr']]) {
    const actual = await paragraphLanguage(list, 0, 'it-IT', { detectLanguage: async sample => {
      assert.equal(sample.length, 2048);
      return { isReliable, languages: [{ language: 'fr-CA', percentage }] };
    } });
    assert.equal(actual, expected);
  }
  const read = await languageReader({ get: async () => ({}) });
  assert.equal((await read([{ text: '庭は美しい。' }], 0, 'en')).choice.lang, 'ja');
  assert.equal((await read([{ text: '안녕하세요' }], 0, 'en')).choice.lang, 'ko');
});
