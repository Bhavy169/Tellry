import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { fakeArea } from './helpers/fake-storage.js';
import { CONSENT, STATS, changeStats, recordListening, librarySummary } from '../src/daily-listening.js';
import { comparisonVoices, setupListeningTools } from '../src/listening-tools.js';
import { targetSettings } from '../src/voice-targets.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { previewText, PREVIEW_TEXT } from '../src/previews.js';
import { interruptionTarget } from '../src/listening.js';
import { playbackKeys, PAGE_SHORTCUTS } from '../src/shortcuts.js';

test('four simulated listening hours survive 480 heartbeats and a midnight rollover', async () => {
  const local = fakeArea();
  const since = new Date(2026, 10, 10, 22).getTime();
  await local.set({ [CONSENT]: since });
  for (let tick = 0; tick < 480; tick++) {
    const start = since + tick * 30000;
    await recordListening(local, { since, start, end: start + 30000 }, start + 30000);
  }
  assert.deepEqual((await local.get(STATS))[STATS], { '2026-11-10': 7200000, '2026-11-11': 7200000 });
});

test('local time requires consent, splits at midnight and serializes simultaneous reports', async () => {
  const local = fakeArea();
  const midnight = new Date(2026, 2, 30).getTime();
  const report = { since: midnight - 1000, start: midnight - 2000, end: midnight + 1000 };
  const record = values => recordListening(local, { ...report, ...values }, midnight + 2000);
  await record();
  assert.deepEqual(await local.get(null), {});
  await local.set({ [CONSENT]: report.since });
  await Promise.all([record(), record({ start: report.end, end: report.end + 500 })]);
  await record({ end: midnight + 3000 });
  await record({ start: midnight - 100000 });
  const totals = { '2026-03-29': 1000, '2026-03-30': 1500 };
  assert.deepEqual((await local.get(STATS))[STATS], totals);
  await changeStats(local, 'disable');
  await record();
  assert.deepEqual((await local.get(STATS))[STATS], totals);
  await changeStats(local, 'enable');
  const since = (await local.get(CONSENT))[CONSENT];
  await changeStats(local, 'clear');
  await recordListening(local, { since, start: since, end: since + 1000 }, since + 1000);
  assert.deepEqual((await local.get(STATS))[STATS], {});
});

test('retains only 30 most recent listening days and summarizes unfinished books separately', async () => {
  const local = fakeArea({ [CONSENT]: 1 });
  for (let day = 1; day <= 31; day++) {
    const end = new Date(2026, 0, day, 12).getTime();
    await recordListening(local, { since: 1, start: end - 1200, end }, end);
  }
  const totals = (await local.get(STATS))[STATS];
  assert.equal(Object.keys(totals).length, 30);
  assert.equal(totals['2026-01-01'], undefined);
  assert.equal(totals['2026-01-31'], 1200);
  assert.equal(librarySummary([{ completed: true, progress: 1 }, {}, { progress: .25 }, { progress: .75 }]),
    '1 of 4 Library items completed · 2 in progress (50% average)');
});

test('comparison always resolves to the same English passage even with a different saved language', async t => {
  const settings = { ...DEFAULT_SETTINGS, engine: 'openai', supertonic: { language: 'fr' } };
  for (const { target } of comparisonVoices()) {
    const resolved = targetSettings(settings, target);
    assert.ok(['kokoro', 'phonon', 'supertonic'].includes(resolved.engine));
    assert.equal(previewText(resolved), PREVIEW_TEXT);
  }
  const { window } = new JSDOM(readFileSync(new URL('../src/options.html', import.meta.url), 'utf8'));
  t.after(() => window.close());
  const requests = [];
  const local = fakeArea();
  setupListeningTools(window.document, { runtime: { sendMessage: async msg => {
    requests.push(msg);
    return { ok: true };
  } }, storage: { local, onChanged: { addListener() {} } } });
  const group = window.document.querySelector('#compare-voices');
  assert.equal(group.querySelector('blockquote').textContent, PREVIEW_TEXT);
  for (const button of group.querySelectorAll('button')) await button.onclick();
  assert.deepEqual(requests.map(m => m.type), ['preview', 'preview', 'preview-stop']);
  assert.notDeepEqual(requests[0].target, requests[1].target);
  assert.deepEqual(await local.get(null), {});
});

test('shortcut defaults, disable, collision and invalid key handling', () => {
  assert.deepEqual(playbackKeys(), PAGE_SHORTCUTS);
  assert.equal(playbackKeys({ toggle: 'KeyS' }), null);
  assert.equal(playbackKeys({ toggle: false }), null);
  assert.equal(playbackKeys({ toggle: 'Enter' }), null);
  const keys = playbackKeys({ toggle: 'KeyS', stop: '' });
  assert.equal(keys[0].keys, 'Alt+Shift+S');
  assert.equal(keys.find(k => k.action === 'stop').keys, '');
});

test('interruption thresholds keep short pauses and clamp the previous sentence', () => {
  assert.equal(interruptionTarget(3, 9999), null);
  assert.equal(interruptionTarget(3, 10000), 3);
  assert.equal(interruptionTarget(3, 59999), 3);
  assert.equal(interruptionTarget(3, 60000), 2);
  assert.equal(interruptionTarget(0, 90000), 0);
});
