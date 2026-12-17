import test from 'node:test';
import assert from 'node:assert/strict';
import { applySpeechRules } from '../src/speech-rules.js';
import { languageRules, languageChoice, languages, paragraphLanguage, languageReader } from '../src/language-reading.js';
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

test('languages change inside one paragraph, preserving saved voices on return', async () => {
  const read = await languageReader({ get: async () => ({ 'languageReading:ja': { voice: 'haruto' } }) });
  const sentences = ['Hello.', 'こんにちは。', '안녕하세요.', 'Hello again.'].map(text => ({ text, blockIndex: 0 }));
  const results = await Promise.all(sentences.map((_, i) => read(sentences, i, 'en')));
  assert.deepEqual(results.map(r => r.choice.voice), ['eleanor', 'haruto', 'seoyeon', 'eleanor']);
  assert.equal(results[0], results[3]);
  assert.equal(await read(sentences, 1, 'en'), results[1]);
});

test('sentence detection precedes paragraph context for untagged prose', async () => {
  const sentences = ['The first example is a sentence written in English.', 'Voici une phrase en français pour cet exemple.'].map(text => ({ text, blockIndex: 0 }));
  const api = { detectLanguage: async text => ({ isReliable: true, languages: [{ language: text.startsWith('Voici') ? 'fr' : 'en', percentage: 99 }] }) };
  assert.equal(await paragraphLanguage(sentences, 1, 'en', api), 'fr');
});

test('English expansions are optional, preserve invalid dates and honour a name dictionary', () => {
  const route = { rules: [{ find: 'Ng', replace: 'Ing' }], expand: true };
  const text = 'Dr. Ng read 1,200 PDF files on 2026-12-17. 2026-02-30.';
  assert.equal(applySpeechRules(text, languageRules(route, text)), 'Doctor Ing read 1200 P D F files on December 17, 2026. 2026-02-30.');
  assert.equal(applySpeechRules('PDF', languageRules({ rules: [] }, 'PDF')), 'PDF');
});

test('English expansions retain context even after earlier substitutions move their offsets', () => {
  const text = 'Open PDF or /PDF. Dr. Smith lives on Park Dr.';
  const route = { expand: true, rules: [{ find: 'Smith', replace: 'Smythe' }] };
  assert.equal(applySpeechRules(text, languageRules(route, text)), 'Open P D F or /PDF. Doctor Smythe lives on Park Dr.');
});
