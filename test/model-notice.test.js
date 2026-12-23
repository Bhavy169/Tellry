import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { modelNotice } from '../src/model-notice.js';
import { bringUpToDate } from '../src/settings.js';

const models = JSON.parse(readFileSync(new URL('../src/models.json', import.meta.url), 'utf8'));
const before = new Date('2027-01-05T23:59:00');
const after = new Date('2027-01-06T00:00:00');
const note = (voice, today = before) => modelNotice(voice, { models, today });
const openai = (model, voice) => ({ engine: 'openai', openai: { model, voice } });

test('a voice whose model is being retired gets a note: the day, the new model, its price and its voice', () => {
  assert.deepEqual(note(openai('gpt-4o-mini-tts', 'nova')), {
    model: 'gpt-4o-mini-tts',
    title: 'OpenAI is retiring your voice model',
    body: 'gpt-4o-mini-tts stops working on 6 January 2027. Tellry will then use gpt-realtime-2.1-mini instead. '
      + 'The new model costs about $0.024 a minute, compared with about $0.0144 now. Your voice changes too, from Nova to Marin.',
    actions: [{ action: 'ok', label: 'OK' }, { action: 'voice-settings', label: 'Choose another voice' }],
  });
  assert.doesNotMatch(note(openai('gpt-4o-mini-tts', 'cedar')).body, /Your voice changes/, 'a voice both models have is kept');
});

test('from that day the note says what changed, for someone who had the old model', () => {
  const moved = bringUpToDate(openai('gpt-4o-mini-tts', 'nova'), after);
  const { model, title, body } = note(moved, after);
  assert.equal(model, 'gpt-4o-mini-tts', 'the same note as before the day: closed once, it stays closed');
  assert.equal(title, 'Your OpenAI voice model has changed');
  assert.equal(body, 'OpenAI retired gpt-4o-mini-tts on 6 January 2027, so Tellry now uses gpt-realtime-2.1-mini instead. '
    + 'The new model costs about $0.024 a minute, compared with about $0.0144 before.');
  // On another model since, chosen by the reader.
  assert.equal(note({ ...moved, openai: { model: 'gpt-realtime-2.1', voice: 'marin' } }, after), null);
  assert.equal(note({ ...moved, engine: 'kokoro' }, after), null, 'reading with another voice');
});

test('no other voice gets a note', () => {
  for (const voice of [null, undefined, {}, { engine: 'openai' }, openai('gpt-realtime-2.1-mini', 'marin'), openai('constructor', 'nova'),
    { engine: 'constructor', constructor: { model: 'name' } }, { engine: 'kokoro', kokoro: { voice: 'af_heart' }, openai: { model: 'gpt-4o-mini-tts' } },
    { engine: 'openrouter', openrouter: { model: 'gpt-4o-mini-tts' } }]) {
    for (const today of [before, after]) assert.equal(note(voice, today), null, JSON.stringify(voice));
  }
});

test('without a price for both models the note leaves price out', () => {
  assert.doesNotMatch(modelNotice(openai('gpt-4o-mini-tts', 'nova'), { models: {}, today: before }).body, /cost|\$/);
});
