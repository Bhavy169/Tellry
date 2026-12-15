// node scripts/bench-library.mjs
// Serialized storage.set payloads, including keys and encryption overhead.
// Synthetic data only. No claims about physical disk traffic or Chrome latency.
import assert from 'node:assert/strict';
import { LIBRARY_KEY, libraryId, libraryItems, migrateLibrary, progressId, progressWriter } from '../src/library.js';
import { isSealed } from '../src/reading-crypto.js';
import { fakeArea } from '../test/helpers/fake-storage.js';

const keys = Array.from({ length: 200 }, (_, i) => 'reader:synthetic-' + i);
const items = await Promise.all(keys.map(async (key, i) => ({
  id: await libraryId(key), title: 'Synthetic document ' + i, url: '', favourite: false, completed: false,
  updated: Date.now(), marks: Array.from({ length: i < 100 ? 3 : 2 }, (_, index) => ({
    id: crypto.randomUUID(), name: 'Chapter ' + index, index, sentence: 'abc', note: 'n'.repeat(200),
  })),
})));
const storage = fakeArea({ [LIBRARY_KEY]: items });
await migrateLibrary(storage);
const write = progressWriter(storage, storage.onChanged);
const original = storage.peek(LIBRARY_KEY);
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const set = storage.set;
let writes = 0, payload = 0, baseline = 0;
storage.set = data => {
  const [key] = Object.keys(data);
  assert.equal(Object.keys(data).length, 1);
  assert.equal(progressId(key), items[0].id);
  assert.ok(isSealed(data[key]));
  writes++;
  payload += bytes(data);
  return set(data);
};
const entries = Array.from({ length: 100 }, (_, index) => ({
  index, sentence: index.toString(36), progress: index / 100, remaining: (100 - index) * 10,
}));
for (const entry of entries) {
  const { index, sentence, progress, remaining } = entry;
  Object.assign(items[0], { anchor: { index, sentence }, progress, remaining, updated: Date.now() });
  baseline += bytes({ [LIBRARY_KEY]: items });
  await write(keys[0], false, entry);
}
assert.equal(writes, entries.length);
assert.ok(payload < baseline / 100);
assert.deepEqual(storage.peek(LIBRARY_KEY), original);
assert.equal((await libraryItems(storage))[0].anchor.index, 99);
console.log('200 items, 500 notes of 200 characters, 100 sequential updates');
console.log({ wholeLibraryBytes: baseline, encryptedProgressBytes: payload, writes,
  reductionPercent: Number((100 * (1 - payload / baseline)).toFixed(2)) });
writes = payload = 0;
await Promise.all(entries.map(entry => write(keys[0], false, { ...entry, index: entry.index + 100 })));
assert.equal((await libraryItems(storage))[0].anchor.index, 199);
assert.equal(writes, 1);
console.log('100 queued seeks', { writes, encryptedProgressBytes: payload });
