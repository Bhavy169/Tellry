import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, wait, until } from './page-fixture.js';
import { failureReason, planFallback } from '../src/fallback.js';
import { synthesize } from '../src/engines.js';
import { catalogFor } from '../src/voice-catalog.js';
import { cloudLanguages, cloudLocale, cloudModels, cloudVoices, chooseCloud } from '../src/google-catalog.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
test('Google Cloud settings UI: choose and persist separate provider, scoped permission, secret isolation, reload, optional backup, denied access', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro' }, granted: [], grant: true });
  const page = await openPage('options.html', { profile });
  const card = page.$('#engine-cards [data-engine=googlecloud]');
  assert.match(card.textContent, /Google Cloud TTS/);
  assert.ok(page.$('#engine-cards [data-engine=gemini]'));
  assert.ok(page.$('#engine-cards [data-engine=localServer]'));
  card.click();
  const saved = () => profile.local.data.get('settings');
  await until(() => saved()?.engine === 'googlecloud');
  assert.deepEqual(profile.access.requests.flat(), ['https://texttospeech.googleapis.com/*']);
  await until(() => page.$('#googlecloud-key').closest('.engine').classList.contains('active'));
  page.input(page.$('#googlecloud-key'), 'fake-tts');
  await wait(550);
  assert.ok(!page.$('#gc-enable'));
  assert.equal(page.$('#gc-language').options.length, 61);
  assert.equal(saved().fallbacks.length, 0);
  page.$('#gc-backup').click();
  await until(() => saved()?.fallbacks.length === 1);
  assert.equal(JSON.stringify(saved()).includes('fake-tts'), false);
  assert.equal(saved().fallbacks.length, 1);
  assert.equal(saved().fallbacks[0].engine, 'kokoro');
  assert.equal(saved().fallbacks[0].options.voice, 'af_heart');
  const reopened = await openPage('options.html', { profile });
  await until(() => reopened.$('#googlecloud-key').value === 'fake-tts');
  assert.equal(reopened.$('#engine-cards [data-engine=googlecloud]').getAttribute('aria-checked'), 'true');
  assert.equal(reopened.$('#googlecloud-voices').options.length, 30);
  const denied = await browserProfile({ settings: { engine: 'kokoro' }, granted: [], grant: false });
  const d = await openPage('options.html', { profile: denied });
  d.$('#engine-cards [data-engine=googlecloud]').click();
  await wait(500);
  assert.equal(denied.local.data.get('settings').engine, 'kokoro');
});
test('native synthesis and fallback, all bundled voices, missing key, OAuth, expiry and HTTP errors', async () => {
  let t = null,
    calls = 0,
    status = 200;
  const key = 'fake-test';
  globalThis.chrome = { storage: { session: { get: async () => ({ googleCloudOAuth: t }) } } };
  const s = {
    ...structuredClone(DEFAULT_SETTINGS),
    engine: 'googlecloud',
    googlecloud: { ...DEFAULT_SETTINGS.googlecloud, apiKey: key },
    fallbacks: [{ engine: 'kokoro', options: { voice: 'af_heart', device: 'auto' } }],
  };
  assert.equal(catalogFor(s, { engines: ['googlecloud'] }).length, 30);
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(url, 'https://texttospeech.googleapis.com/v1/text:synthesize');
    assert.equal(init.redirect, 'error');
    const data = JSON.parse(init.body);
    assert.equal(data.voice.name, s.googlecloud.voice);
    assert.equal(data.audioConfig.audioEncoding, 'MP3');
    assert.equal(data.voice.languageCode, cloudLocale(s.googlecloud));
    if (t?.token) {
      assert.equal(init.headers.Authorization, 'Bearer temporary');
      assert.equal(init.headers['X-Goog-User-Project'], 'test-project');
      assert.ok(!init.headers['X-Goog-Api-Key']);
    } else assert.equal(init.headers['X-Goog-Api-Key'], key);
    return status === 200
      ? Response.json({ audioContent: 'SUQzAAAA' })
      : Response.json({ error: { message: 'rejected' } }, { status });
  };
  const speak = () => synthesize(s, 'sample');
  s.googlecloud.apiKey = '';
  await assert.rejects(speak(), /API key/);
  s.googlecloud.apiKey = key;
  t = { token: 'expired', until: Date.now() - 1000 };
  await assert.rejects(speak(), /Renew OAuth/);
  t = null;
  await assert.rejects(synthesize(s, 'अ'.repeat(1667)), /5000/);
  assert.equal(calls, 0);
  const names = new Set();
  for (const { value: locale } of cloudLanguages()) {
    for (const model of cloudModels(locale)) {
      chooseCloud(s.googlecloud, locale, model);
      for (const { value } of cloudVoices(s.googlecloud)) {
        names.add(value);
        s.googlecloud.voice = value;
        assert.equal((await speak()).type, 'audio/mpeg');
      }
    }
  }
  assert.equal(names.size, 2000);
  assert.equal(calls, 2000);
  t = { token: 'temporary', project: 'test-project', until: Date.now() + 50000 };
  assert.equal((await speak()).type, 'audio/mpeg');
  for (status of [400, 401, 403, 429, 500]) {
    const err = await speak().catch((e) => e);
    assert.equal(err.status, status);
    const reason = failureReason(err, { engine: s.engine });
    const plan = await planFallback({
      tabId: 1,
      readerTab: 1,
      event: { seq: 1, reason },
      speaking: { tabId: 1, seq: 1 },
      settings: s,
      canUse: async () => ({ ok: true }),
    });
    assert.equal(plan.state.target.engine, 'kokoro');
    assert.equal(plan.state.target.options.voice, 'af_heart');
  }
  assert.equal(calls, 2006);
});

test('Google Cloud popup changes locale, model and voice and starts a reading without selecting Kitten', async () => {
  const profile = await browserProfile({
    settings: { engine: 'googlecloud', googlecloud: { voice: 'en-IN-Chirp3-HD-Kore', model: 'chirp3-hd' } },
    keys: { googlecloud: 'fake-key' },
  });
  const page = await openPage('popup.html', { profile, tab: { id: 43, url: 'https://example.org/' } });
  await wait(100);
  page.$('#voice').click();
  await wait(150);
  const pick = async (name, value) => {
    const el = page.$('#voice-dialog .dialog-' + name + ' select');
    assert.ok(el && !el.parentElement.hidden);
    el.value = value;
    el.dispatchEvent(new page.window.Event('change', { bubbles: true }));
    await wait(160);
  };
  const saved = () => profile.local.data.get('settings');
  await pick('language', 'hi-IN');
  assert.equal(saved().googlecloud.voice, 'hi-IN-Chirp3-HD-Kore');
  await pick('model', 'wavenet');
  const choice = page
    .$$('#voice-dialog .vp-list input[type=radio]')
    .find((r) => JSON.parse(r.value).options.voice === 'hi-IN-Wavenet-B');
  assert.ok(choice);
  choice.click();
  await until(() => saved().googlecloud.voice === 'hi-IN-Wavenet-B');
  assert.equal(saved().googlecloud.model, 'wavenet');
  assert.equal(saved().engine, 'googlecloud');
  page.$('#voice-dialog .dialog-done').click();
  await wait(100);
  page.$('#read').click();
  await until(() => page.record.messages.some((m) => m.type === 'start-reading' && m.tabId === 43));
});

test('offscreen reading checks permission before transmission, rejects malformed audio and stops when cancelled', async () => {
  const previous = Object.fromEntries(['chrome', 'location', 'fetch'].map((k) => [k, globalThis[k]]));
  let allowed = false,
    calls = 0;
  try {
    globalThis.location = { protocol: 'chrome-extension:' };
    globalThis.chrome = {
      runtime: {
        sendMessage: async (msg) => {
          assert.equal(msg.target, 'background');
          if (msg.type === 'remote-speech-allowed') return { allowed };
          assert.equal(msg.type, 'google-cloud-session');
          return { checked: true, session: null };
        },
      },
    };
    globalThis.fetch = async () => {
      calls++;
      return Response.json({ audioContent: 'bm90LW1wMw==' });
    };
    const s = { engine: 'googlecloud', googlecloud: { ...DEFAULT_SETTINGS.googlecloud, apiKey: 'fake-key' } };
    await assert.rejects(synthesize(s, 'Blocked'), /On-device only/);
    assert.equal(calls, 0);
    allowed = true;
    await assert.rejects(synthesize(s, 'Bad audio'), /no valid MP3/);
    assert.equal(calls, 1);
    await assert.rejects(synthesize(s, 'Stopped', { signal: AbortSignal.abort() }), { cancelled: true });
    assert.equal(calls, 1);
  } finally {
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
  }
});
