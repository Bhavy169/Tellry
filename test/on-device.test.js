import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { synthesize } from '../src/engines.js';
import { forSpeech, IN_BROWSER_ENGINES, requireRemoteSpeech } from '../src/on-device.js';
import { resolveSettingsForHost, setSiteOverride } from '../src/site-prefs.js';
import { choosable, loadLists } from '../src/voice-picker-host.js';
import { loadLocalServerLists } from '../src/voice-lists.js';

function extension(t, api) {
  const { location, chrome } = globalThis;
  globalThis.location = new URL('chrome-extension://fake/options.html');
  globalThis.chrome = api;
  t.after(() => Object.assign(globalThis, { location, chrome }));
}

test('on-device mode keeps rates and local site voices without replacing saved preferences', () => {
  const target = (engine) => ({ engine, options: {} });
  const settings = {
    ...structuredClone(DEFAULT_SETTINGS), onDeviceOnly: true, engine: 'openai',
    fallbacks: ['localServer', 'system', 'elevenlabs', 'piper'].map(target),
    siteOverrides: setSiteOverride([], 'example.test', { voice: target('gemini'), rate: 1.5 }),
  };
  const saved = structuredClone(settings);
  const limited = resolveSettingsForHost(settings, 'example.test');
  assert.equal(limited.engine, 'kokoro');
  assert.equal(limited.rate, 1.5);
  assert.deepEqual(limited.fallbacks, [target('piper')]);
  assert.equal(resolveSettingsForHost(settings, '').engine, 'kokoro');
  assert.deepEqual(settings, saved);
  settings.onDeviceOnly = false;
  assert.equal(resolveSettingsForHost(settings, 'example.test').engine, 'gemini');
  assert.equal(forSpeech(settings), settings);
  settings.onDeviceOnly = true;
  settings.siteOverrides = setSiteOverride([], 'example.test', { voice: target('kitten') });
  assert.equal(resolveSettingsForHost(settings, 'example.test').engine, 'kitten');
});

test('on-device picker needs no keys, permissions or server lookups', async () => {
  const settings = { ...DEFAULT_SETTINGS, onDeviceOnly: true, engine: 'gemini' };
  const unexpected = () => assert.fail('unexpected external lookup');
  const result = await choosable(settings, { keyState: unexpected, access: unexpected });
  assert.deepEqual(new Set(result.engines), IN_BROWSER_ENGINES);
  assert.equal(result.servers.size, 0);
  assert.deepEqual(await loadLists(settings), { system: [], geminiLibrary: [] });
});

test('stale cloud and server requests cannot send text, even to a loopback server', async (t) => {
  extension(t, { storage: { local: { get: async () => ({ settings: { onDeviceOnly: true } }) } } });
  const requests = t.mock.method(globalThis, 'fetch', async () => new Response('unexpected'));
  const server = { baseUrl: 'http://127.0.0.1:8880/v1', voice: 'sample', model: 'tts' };
  const settings = { ...DEFAULT_SETTINGS, engine: 'openai', openai: { ...DEFAULT_SETTINGS.openai, apiKey: 'sample' } };
  const blocked = { code: 'on-device-only' };
  await assert.rejects(synthesize(settings, 'Private text'), blocked);
  await assert.rejects(synthesize({ ...settings, engine: 'localServer', localServer: server }, 'Private text'), blocked);
  await assert.rejects(loadLocalServerLists(server), blocked);
  assert.equal(requests.mock.callCount(), 0);
});

test('the offscreen transport requires a positive answer each time and fails closed on errors', async (t) => {
  const replies = [{ allowed: true }, { allowed: false }, undefined];
  extension(t, { runtime: { sendMessage: async (msg) => {
    assert.deepEqual(msg, { target: 'background', type: 'remote-speech-allowed' });
    if (!replies.length) throw new Error('worker unavailable');
    return replies.shift();
  } } });
  await requireRemoteSpeech();
  await assert.rejects(requireRemoteSpeech(), { code: 'on-device-only' });
  await assert.rejects(requireRemoteSpeech(), { code: 'on-device-only' });
  await assert.rejects(requireRemoteSpeech(), /Could not check/);
});
