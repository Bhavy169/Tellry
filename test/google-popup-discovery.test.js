import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, wait, until } from './page-fixture.js';
import { CLOUD_CACHE } from '../src/google-catalog.js';
const settings = { engine: 'googlecloud', googlecloud: { voice: 'en-US-Chirp3-HD-Kore', model: 'chirp3-hd' } };
const newName = 'en-US-Chirp3-HD-Example';
const list = {
  voices: [settings.googlecloud.voice, newName].map((name) => ({
    name,
    languageCodes: ['en-US'],
    ssmlGender: 'FEMALE',
  })),
};
const data = () => Response.json(list);
const row = (page) =>
  page.$$('#voice-dialog .vp-list input[type=radio]').find((r) => JSON.parse(r.value).options.voice === newName);
test('Google Cloud popup defers network access until the chooser opens, then persists a new speaker and reuses the result', async () => {
  const profile = await browserProfile({ settings, keys: { googlecloud: 'synthetic' } });
  let calls = 0;
  const fetch = async (url, init) => {
    assert.equal(url, 'https://texttospeech.googleapis.com/v1/voices');
    assert.equal(init.headers['X-Goog-Api-Key'], 'synthetic');
    calls++;
    return data();
  };
  const page = await openPage('popup.html', { profile, fetch });
  await wait(200);
  assert.equal(calls, 0);
  page.$('#voice').click();
  await until(() => row(page), 'fetched speaker');
  row(page).click();
  await until(() => profile.local.data.get('settings').googlecloud.voice === newName);
  page.$('#voice-dialog .dialog-done').click();
  const next = await openPage('popup.html', { profile, fetch });
  await wait(100);
  next.$('#voice').click();
  await until(() => row(next)?.checked);
  assert.equal(calls, 1);
  assert.equal(next.$('#voice-name').textContent, 'Example');
});
test('Google Cloud popup closes during refresh without replacing stored data', async () => {
  const profile = await browserProfile({ settings, keys: { googlecloud: 'synthetic' } });
  let release, signal;
  const page = await openPage('popup.html', {
    profile,
    fetch: async (url, init) => {
      signal = init.signal;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  page.$('#voice').click();
  await until(() => !!release);
  page.$('#voice-dialog .dialog-done').click();
  await until(() => signal.aborted);
  release(data());
  await wait(150);
  assert.equal(profile.local.data.has(CLOUD_CACHE), false);
});
test('Google Cloud popup with another engine does not read the Google cache or contact Cloud TTS', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro' }, keys: { googlecloud: 'synthetic' } });
  const get = profile.local.get.bind(profile.local);
  let reads = 0;
  profile.local.get = async (k) => {
    if (k === CLOUD_CACHE) reads++;
    return get(k);
  };
  const page = await openPage('popup.html', { profile });
  page.$('#voice').click();
  await wait(260);
  assert.equal(reads, 0);
  assert.ok(!page.record.fetched.some((x) => x.startsWith('https://texttospeech.googleapis.com/')));
});
