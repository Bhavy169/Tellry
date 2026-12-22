import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, wait, until } from './page-fixture.js';
import {
  CLOUD_CACHE,
  DAY,
  parseCloudList,
  installCloudList,
  cloudLanguages,
  cloudModels,
  cloudVoices,
  chooseCloud,
} from '../src/google-catalog.js';
import { synthesize } from '../src/engines.js';
import { voiceTarget, targetSettings } from '../src/voice-targets.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';

const endpoint = 'https://texttospeech.googleapis.com/v1/voices';
const voice = (name, lang = 'en-US') => ({
  name,
  languageCodes: [lang],
  ssmlGender: 'FEMALE',
  naturalSampleRateHertz: 24000,
});
const original = 'en-US-Chirp3-HD-Kore',
  extra = 'en-US-Chirp3-HD-Example',
  future = 'en-US-Future-HD-Z';
const catalog = {
  voices: [
    voice(original),
    voice(extra),
    voice(future),
    voice('hi-IN-Wavenet-A', 'hi-IN'),
    voice('es-419-Standard-A', 'es-419'),
  ],
};
const active = { engine: 'googlecloud', googlecloud: { voice: original, model: 'chirp3-hd' } };
const profileFor = (options = {}) =>
  browserProfile({ settings: active, keys: { googlecloud: 'synthetic-only' }, ...options });
const status = (p) => p.$('#gc-source').textContent;
const row = (p, id) =>
  p.$$('#voice-dialog .vp-list input[type=radio]').find((r) => JSON.parse(r.value).options.voice === id);
const cache = (p) => p.local.data.get(CLOUD_CACHE);

test('entire bundled catalog can round-trip through discovery with identical IDs, labels and synthesis requests', async () => {
  const voices = [],
    all = [];
  for (const l of cloudLanguages())
    for (const model of cloudModels(l.value)) {
      const g = {};
      chooseCloud(g, l.value, model);
      for (const v of cloudVoices(g)) {
        all.push([model, v]);
        voices.push({ ...voice(v.value, l.value), ssmlGender: v.detail.toUpperCase() });
      }
    }
  const record = parseCloudList({ voices });
  assert.equal(record.voices.length, 2000);
  assert.ok(installCloudList(record));
  assert.equal(cloudLanguages().length, 61);
  let calls = 0;
  globalThis.chrome = { storage: { session: { get: async () => ({}) } } };
  let expected;
  globalThis.fetch = async (url, opts) => {
    calls++;
    assert.equal(url, 'https://texttospeech.googleapis.com/v1/text:synthesize');
    assert.deepEqual(JSON.parse(opts.body), {
      input: { text: 'Test' },
      voice: { name: expected.value, languageCode: expected.locale },
      audioConfig: { audioEncoding: 'MP3' },
    });
    return Response.json({ audioContent: 'SUQzAAAA' });
  };
  for (const [model, v] of all) {
    expected = v;
    const g = { voice: v.value, model, apiKey: 'synthetic-only' };
    assert.deepEqual(
      cloudVoices(g).find((x) => x.value === v.value),
      v,
    );
    assert.equal((await synthesize({ engine: 'googlecloud', googlecloud: g }, 'Test')).type, 'audio/mpeg');
  }
  assert.equal(calls, 2000);
  assert.ok(Buffer.byteLength(JSON.stringify(record)) < 100000);
});
test('invalid, mismatched, duplicate and unqualified IDs cannot replace or poison the catalog', () => {
  for (const voices of [
    undefined,
    {},
    [],
    [null],
    [voice('Kore')],
    [voice('en-US-Constructor-X')],
    [voice('hi-IN-Standard-B')],
    [voice('en-US-X-<img>')],
    Array(15001).fill(voice(extra)),
  ]) {
    assert.equal(parseCloudList({ voices }), null);
  }
  const rec = parseCloudList({ voices: [voice(extra), voice(extra), { ...voice(future), private: 'ignore' }] });
  assert.deepEqual(rec.voices, [
    [extra, 'F'],
    [future, 'F'],
  ]);
  assert.equal(installCloudList({ at: Date.now(), voices: [[original, 'x']] }), false);
  assert.equal(cloudLanguages().length, 61);
});
test('Google Cloud: auto-lookup uses only GET and a restricted header, persists a new voice, supports popup and future models', async () => {
  const profile = await profileFor({ keys: {} });
  const calls = [];
  const fetch = async (url, init) => {
    calls.push([url, init]);
    return Response.json(catalog);
  };
  const page = await openPage('options.html', { profile, fetch });
  await wait(220);
  assert.equal(calls.length, 0);
  const key = page.$('#googlecloud-key');
  for (const k of ['s', 'sy', 'synthetic-only']) page.input(key, k);
  await until(() => cache(profile), 'auto lookup after key edit');
  assert.equal(calls.length, 1);
  const [url, opt] = calls[0];
  assert.equal(url, endpoint);
  assert.equal(opt.method, 'GET');
  assert.equal(opt.body, undefined);
  assert.equal(opt.headers['X-Goog-Api-Key'], 'synthetic-only');
  assert.equal(opt.redirect, 'error');
  assert.equal(opt.credentials, 'omit');
  assert.ok(!JSON.stringify(cache(profile)).includes('synthetic-only'));
  assert.equal(page.$('#googlecloud-voices').value, original);
  assert.equal(page.$('#gc-language').options.length, 3);
  page.input(page.$('#googlecloud-voices'), extra);
  await until(() => profile.local.data.get('settings').googlecloud.voice === extra);
  const reopened = await openPage('options.html', { profile, fetch });
  await wait(300);
  assert.equal(calls.length, 1);
  assert.equal(reopened.$('#googlecloud-voices').value, extra);
  const popup = await openPage('popup.html', { profile, fetch });
  popup.$('#voice').click();
  await until(() => row(popup, extra), 'new voice in popup');
  assert.ok(row(popup, extra).checked);
  reopened.input(reopened.$('#googlecloud-models'), 'future-hd');
  await until(() => profile.local.data.get('settings').googlecloud.voice === future, 'future model');
  assert.equal(reopened.$('#googlecloud-voices').value, future);
  await until(() => row(popup, future), 'popup follows new model');
  assert.equal(calls.length, 1);
});
test('Google Cloud: failed and empty refresh retain cached choices, missing speaker stays selected and manual recovery works', async () => {
  const profile = await profileFor();
  await profile.local.set({ [CLOUD_CACHE]: parseCloudList(catalog, Date.now() - 2 * DAY) });
  let result = () => Response.json({ error: { message: 'private' } }, { status: 403 });
  const page = await openPage('options.html', { profile, fetch: async () => result() });
  await until(() => status(page).includes('403'));
  assert.equal(page.$('#googlecloud-voices').options.length, 2);
  assert.ok(!status(page).includes('private'));
  result = () => Response.json({ voices: [] });
  page.$('#gc-refresh').click();
  await until(() => status(page).includes('no usable'));
  assert.equal(cache(profile).voices.length, 5);
  result = () => Response.json({ voices: [voice(extra)] });
  page.$('#gc-refresh').click();
  await until(() => cache(profile).voices.length === 1);
  assert.equal(page.$('#googlecloud-voices').value, original);
  assert.match(page.$('#gc-catalog').textContent, /missing/);
  assert.equal(profile.local.data.get('settings').googlecloud.voice, original);
});
test('Google Cloud: disabled permission, on-device only, other providers and expired credentials never send a request', async () => {
  for (const opts of [
    { granted: [] },
    { settings: { ...active, onDeviceOnly: true } },
    { settings: { engine: 'gemini' } },
    { settings: { engine: 'kokoro' } },
    { expired: true },
  ]) {
    const profile = await profileFor(opts);
    if (opts.expired)
      await profile.session.set({ googleCloudOAuth: { token: 'expired', project: 'sample-project', until: 1 } });
    const page = await openPage('options.html', { profile });
    await wait(230);
    assert.ok(!page.record.fetched.includes(endpoint));
  }
});
test('Google Cloud: pending lookup cancelled when switching provider, late response ignored', async () => {
  const profile = await profileFor();
  let release, signal;
  const page = await openPage('options.html', {
    profile,
    fetch: async (url, init) => {
      signal = init.signal;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  await until(() => !!release);
  page.$('#engine-cards [data-engine=kokoro]').click();
  await until(() => signal.aborted);
  release(Response.json(catalog));
  await wait(150);
  assert.ok(!cache(profile));
  assert.equal(profile.local.data.get('settings').engine, 'kokoro');
});
test('new family survives preview targets and real engine dispatch with mocked audio in an offscreen context', async () => {
  const s = {
    ...structuredClone(DEFAULT_SETTINGS),
    engine: 'googlecloud',
    googlecloud: { model: 'future-hd', voice: future, apiKey: 'fake' },
  };
  const target = voiceTarget(s);
  assert.equal(JSON.stringify(target).includes('fake'), false);
  assert.equal(targetSettings(s, target).googlecloud.voice, future);
  globalThis.location = { protocol: 'chrome-extension:' };
  globalThis.chrome = {
    runtime: {
      sendMessage: async (m) =>
        m.type === 'remote-speech-allowed' ? { allowed: true } : { checked: true, session: null },
    },
  };
  let count = 0;
  globalThis.fetch = async (url, opt) => {
    count++;
    assert.deepEqual(JSON.parse(opt.body).voice, { languageCode: 'en-US', name: future });
    return Response.json({ audioContent: 'SUQzAAAA' });
  };
  assert.equal((await synthesize(s, 'Test')).type, 'audio/mpeg');
  s.googlecloud.model = 'wavenet';
  await assert.rejects(synthesize(s, 'Test'), /Choose a voice/);
  assert.equal(count, 1);
  delete globalThis.location;
});
