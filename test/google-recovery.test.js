import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, wait, until } from './page-fixture.js';
import { CLOUD_CACHE } from '../src/google-catalog.js';
const settings = { engine: 'googlecloud', googlecloud: { voice: 'en-US-Chirp3-HD-Kore', model: 'chirp3-hd' } };
const key = 'synthetic-key';
const create = () => browserProfile({ settings, keys: { googlecloud: key } });
const list = { voices: [{ name: settings.googlecloud.voice, languageCodes: ['en-US'] }] };
test('Google Cloud: bad local entry, timeout, HTTP 429, invalid JSON and recovery without writing a setting', async () => {
  const profile = await create();
  await profile.local.set({ [CLOUD_CACHE]: { at: Date.now(), voices: [['bad', 'M']] } });
  let count = 0;
  const fetch = async (url, init) => {
    count++;
    if (count === 1)
      return new Promise((resolve, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error('expired'))),
      );
    if (count === 2) return Response.json({ error: { message: key } }, { status: 429 });
    if (count === 3) return new Response('{');
    return Response.json(list);
  };
  const page = await openPage('options.html', { profile, fetch });
  const summary = () => page.$('#gc-source').textContent;
  await until(() => summary().includes('timed out'), '12-second timeout', 17500);
  assert.equal(page.$('#gc-language').options.length, 61);
  assert.equal(page.$('#googlecloud-voices').options.length, 30);
  page.$('#gc-refresh').click();
  await until(() => summary().includes('429'));
  assert.ok(!summary().includes(key));
  page.$('#gc-refresh').click();
  await until(() => summary().includes('no usable'));
  page.$('#gc-refresh').click();
  await until(() => summary().startsWith('Saved list'));
  assert.equal(count, 4);
  assert.equal(page.$('#googlecloud-voices').options.length, 1);
  assert.equal((await page.stored()).googlecloud.voice, settings.googlecloud.voice);
});
test('Google Cloud: changing key during fetch discards a superseded response and never saves a key in the catalog', async () => {
  const profile = await create();
  let release, first;
  const headers = [];
  const page = await openPage('options.html', {
    profile,
    fetch: async (url, init) => {
      headers.push(init.headers['X-Goog-Api-Key']);
      if (headers.length === 1) {
        first = init.signal;
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      return Response.json(list);
    },
  });
  await until(() => !!release);
  page.input(page.$('#googlecloud-key'), 'synthetic-new');
  await until(() => first.aborted);
  await until(() => profile.local.data.has(CLOUD_CACHE));
  release(Response.json({ voices: [{ name: 'hi-IN-Standard-A', languageCodes: ['hi-IN'] }] }));
  await wait(200);
  assert.deepEqual(headers, [key, 'synthetic-new']);
  const cache = profile.local.data.get(CLOUD_CACHE);
  assert.equal(cache.voices[0][0], settings.googlecloud.voice);
  assert.ok(!JSON.stringify(cache).includes('synthetic'));
});
