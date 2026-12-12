// The worker must check the terms the picker showed before asking even for a cached preview.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome } from './helpers/fake-chrome.js';
import { fakeIndexedDB } from './fake-chrome.js';
import { setServerCost } from '../src/local-profiles.js';

const { chrome, location, send, senders, runtimeMessages } = fakeChrome();
before(async () => {
  globalThis.chrome = chrome;
  globalThis.location = location;
  globalThis.indexedDB = fakeIndexedDB();
  globalThis.fetch = async () => { throw new Error('Unexpected fetch'); };
  const record = chrome.runtime.sendMessage;
  chrome.runtime.sendMessage = async (msg) => {
    const reply = await record(msg);
    return msg.cmd === 'preview' && msg.keptOnly ? { code: 'not-kept' } : reply;
  };
  await import('../src/background.js');
});

const endpoint = 'https://server.test/alpha/v1';
const target = { engine: 'localServer', profile: 'second', options: { model: 'voice-model', voice: 'sample' } };
const preview = (serverTerms, trigger = 'explicit') => send({ type: 'preview', target, trigger, serverTerms }, senders.options);
const played = () => runtimeMessages.filter((msg) => msg.cmd === 'preview');

async function save(baseUrl, cost) {
  const server = { id: target.profile, baseUrl };
  setServerCost(server, cost);
  await chrome.storage.local.set({ settings: {
    engine: 'kokoro', localServerProfiles: [server], previews: { autoFree: true, autoPaid: true, autoUnknown: true },
  } });
}

test('local previews reject missing, moved or repriced terms, including automatic previews with opt-in', async () => {
  const shown = { endpoint, tier: 'free' };
  for (const [address, tier] of [
    ['https://server.test/beta/v1', 'free'], // same origin and price, different path
    [endpoint, 'paid'], [endpoint, 'unknown'], ['https://paid.test/v1', 'paid'],
  ]) {
    await save(address, tier);
    for (const trigger of ['explicit', 'auto']) {
      assert.deepEqual(await preview(shown, trigger), { allowed: false, code: 'preview-changed', tier });
    }
  }
  await save(endpoint, 'free');
  for (const missing of [undefined, {}, { endpoint }, { tier: 'free' }]) {
    assert.equal((await preview(missing)).code, 'preview-changed');
  }
  assert.equal(played().length, 0);
});

test('a fresh preview uses the saved server and its current cost, with a normalised address', async () => {
  for (const tier of ['free', 'paid', 'unknown']) {
    await save(endpoint + '/', tier);
    const before = played().length;
    const result = await preview({ endpoint, tier });
    assert.equal(result.ok, true);
    assert.equal(result.tier, tier);
    const requests = played().slice(before);
    assert.deepEqual(requests.map((msg) => !!msg.keptOnly), [true, false], 'one cache lookup, then one synthesis request');
    assert.equal(requests[1].settings.activeLocalProfile, target.profile);
    assert.equal(requests[1].settings.localServer.baseUrl, endpoint + '/');
    assert.equal(requests[1].settings.localServer.voice, target.options.voice);
  }
});
