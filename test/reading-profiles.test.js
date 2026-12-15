import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { presets, applyReadingProfile, savedProfiles, MAX_PROFILES, snapshot } from '../src/reading-profiles.js';

test('each preset resets the same set of switches without changing credentials, voice or dictionary', () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.engine = 'piper';
  settings.speechRules.replacements.push({ find: 'Dr', replace: 'Doctor' });
  settings.budget = { monthlyLimit: 3 };
  settings.display.reader.size = 180;
  const before = structuredClone(settings);
  for (const preset of presets) {
    applyReadingProfile(settings, preset.values);
    assert.deepEqual(snapshot(settings), preset.values);
  }
  applyReadingProfile(settings, snapshot(before));
  assert.deepEqual(settings, before);
});

test('custom profiles keep only bounded reading preferences', () => {
  const input = { ...DEFAULT_SETTINGS, engine: 'system', rate: 1.4, strictOffline: true,
    speechRules: { skipUrls: true, replacements: ['private'] }, display: { paragraph: 'invalid', dim: true } };
  const rows = Array.from({ length: 26 }, () => ({ id: crypto.randomUUID(), name: 'a'.repeat(60), values: input }));
  const result = savedProfiles([null, { name: 'bad', id: 'preset-1' }, ...rows]);
  assert.equal(result.length, MAX_PROFILES);
  assert.equal(result[0].name.length, 48);
  assert.equal(result[0].values.rate, 1.4);
  assert.equal(result[0].values.speechRules.skipUrls, true);
  assert.equal(result[0].values.display.paragraph, 'match');
  assert.equal(result[0].values.display.dim, true);
  assert.doesNotMatch(JSON.stringify(result), /private|engine|strictOffline|replacements/);
  assert.equal(snapshot({ rate: Infinity }).rate, 1);
});
