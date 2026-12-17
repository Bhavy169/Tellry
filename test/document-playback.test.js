import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeChrome } from './helpers/fake-chrome.js';
import { fakeIndexedDB } from './fake-chrome.js';

test('only a regular Reader top frame can override worker playback, cache and prefetch', async () => {
  const { chrome, location, senders, send, runtimeMessages } = fakeChrome();
  Object.assign(globalThis, { chrome, location, indexedDB: fakeIndexedDB() });
  const settings = { engine: 'kokoro', rate: 1 };
  await chrome.storage.local.set({ readingDataVersion: 1, settings });
  await import('../src/background.js');
  const reader = { ...senders.tab(7), url: chrome.runtime.getURL('reader.html?open') };
  const documentVoice = { voice: { engine: 'supertonic', options: { voice: 'F3', apiKey: 'never-store' } }, rate: 1.8 };
  let seq = 0;
  for (const [sender, allowed] of [[reader, true], [senders.tab(7), false], [{ ...reader, frameId: 1 }, false],
    [{ ...reader, tab: { id: 7, incognito: true } }, false]]) {
    for (const type of ['speak', 'cached', 'prefetch']) {
      runtimeMessages.length = 0;
      await send({ type, text: 'Test.', texts: ['Test.'], seq: ++seq, documentVoice }, sender);
      const speech = runtimeMessages.find(msg => msg.cmd === type)?.settings;
      assert.equal(speech?.engine, allowed ? 'supertonic' : 'kokoro', type);
      assert.equal(speech.rate, allowed ? 1.8 : 1);
      if (allowed) assert.equal(speech.supertonic.voice, 'F3');
      assert.doesNotMatch(JSON.stringify(speech), /never-store/);
    }
  }
  assert.deepEqual((await chrome.storage.local.get('settings')).settings, settings);
  const end = Date.now();
  const report = { type: 'listening-time', start: end - 1000, end, since: end - 2000 };
  await chrome.storage.local.set({ listeningSince: report.since });
  for (const sender of [senders.options, { ...reader, frameId: 1 }, { ...reader, tab: { id: 7, incognito: true } },
    { ...reader, id: 'another-extension' }]) {
    await send(report, sender);
  }
  assert.deepEqual(await chrome.storage.local.get('dailyListening'), {});
  await send(report, reader);
  const { dailyListening } = await chrome.storage.local.get('dailyListening');
  assert.equal(Object.values(dailyListening).reduce((a, b) => a + b), 1000);
});
