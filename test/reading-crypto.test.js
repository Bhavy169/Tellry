import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryValue } from '../src/idb-kv.js';
import { fakeArea } from './helpers/fake-storage.js';
import { readingCipher, isSealed, protectedQueue, openReading } from '../src/reading-crypto.js';
import { historyChoice, migratePositions, writePosition, clearHistory, loadPosition, listRecentPositions } from '../src/positions.js';

const entry = { sentence: 'abc', index: 7, title: 'Personal reading', url: 'https://example.test/doc', time: 3 };

test('reading encryption survives new callers, binds a purpose and never exports a device key', async () => {
  const key = memoryValue();
  const cipher = readingCipher(key);
  const [a, b] = await Promise.all([cipher.seal('positions', entry), cipher.seal('positions', entry)]);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
  assert.doesNotMatch(JSON.stringify(a), /Personal|example/);
  await assert.rejects(crypto.subtle.exportKey('raw', await key.get()));
  assert.deepEqual(await readingCipher(key).open('positions', a), entry);
  await assert.rejects(cipher.open('library', a));
  await assert.rejects(cipher.open('positions', { ...a, ciphertext: b.ciphertext }));
  await assert.rejects(cipher.open('positions', { ...a, format: 'future' }));
  const empty = memoryValue();
  await assert.rejects(readingCipher(empty).open('positions', a));
  assert.equal(await empty.get(), undefined, 'no replacement key generated for an unreadable record');
});

test('large offline copy can include multilingual text and embedded line breaks', async () => {
  const doc = { text: 'Dvořák 読む 😀\n'.repeat(75000) };
  const cipher = readingCipher(memoryValue());
  const record = await cipher.seal('copy:1', doc);
  assert.deepEqual(await cipher.open('copy:1', record), doc);
  await assert.rejects(cipher.open('copy:2', record));
});

test('queue is migrated on first access and protected through edits and a new reader', async () => {
  const legacy = { version: 1, items: [entry], active: false };
  const storage = memoryValue(legacy);
  const queue = protectedQueue(storage);
  assert.deepEqual(await queue.get(), legacy);
  assert.ok(isSealed(await storage.get()));
  await queue.set({ ...legacy, active: true });
  assert.doesNotMatch(JSON.stringify(await storage.get()), /Personal|example/);
  assert.deepEqual(await protectedQueue(storage).get(), { ...legacy, active: true });
  const broken = { ...await storage.get(), iv: '' };
  await storage.set(broken);
  await assert.rejects(queue.get());
  assert.deepEqual(await storage.get(), broken);
});

test('positions are opt-in, encrypted, independently pausable and clearable', async () => {
  const storage = fakeArea({ listeningLibrary: ['keep'] });
  const write = () => writePosition(storage, entry.url, entry, true);
  assert.equal(await write(), false);
  assert.equal(storage.peek('positions'), undefined);
  await historyChoice(storage, true);
  await write();
  assert.ok(isSealed(storage.peek('positions')));
  assert.deepEqual(await loadPosition(storage, entry.url, true), entry);
  await historyChoice(storage, false);
  assert.equal(await write(), false);
  assert.equal(await loadPosition(storage, entry.url, true), null);
  assert.equal((await listRecentPositions(storage)).length, 1);
  await clearHistory(storage);
  assert.equal(storage.peek('positions'), undefined);
  assert.deepEqual(storage.peek('listeningLibrary'), ['keep']);
});

test('a failed migration leaves the legacy copy readable and retry keeps routes separate', async () => {
  const gmail = 'https://mail.google.com/mail/u/0/#inbox/';
  const signed = 'https://files.test/read?X-Amz-Signature=synthetic';
  const legacy = { [signed]: { ...entry, url: signed }, [gmail + 'A']: entry, [gmail + 'B']: { ...entry, index: 42 } };
  const storage = fakeArea({ positions: legacy });
  await assert.rejects(migratePositions({ ...storage, set: async () => { throw Error('interrupted'); } }));
  assert.deepEqual(storage.peek('positions'), legacy);
  await migratePositions(storage);
  const raw = storage.peek('positions');
  assert.ok(isSealed(raw));
  await migratePositions(storage);
  assert.deepEqual(storage.peek('positions'), raw);
  assert.doesNotMatch(JSON.stringify(await openReading('positions', raw)), /synthetic/);
  assert.equal((await loadPosition(storage, signed)).index, 7);
  assert.equal((await loadPosition(storage, gmail + 'B')).index, 42);
  assert.equal((await loadPosition(storage, gmail + 'A')).index, 7);
  const changed = { ...raw, iv: '' };
  await storage.set({ positions: changed });
  await assert.rejects(writePosition(storage, entry.url, entry));
  assert.deepEqual(storage.peek('positions'), changed);
});

test('a full batch verifies with one fresh key read and refuses a missing persisted key', async () => {
  const keys = memoryValue();
  let reads = 0;
  const cipher = readingCipher({ ...keys, get: () => { reads++; return keys.get(); } });
  const values = Object.fromEntries(Array.from({ length: 201 }, (_, i) => ['record-' + i, i]));
  const records = await cipher.verifiedBatch(values);
  assert.equal(reads, 2);
  const read = await cipher.batchReader();
  for (const [key, record] of Object.entries(records)) assert.equal(await read(key, record), values[key]);
  assert.equal(reads, 3);
  const lost = readingCipher({ get: async () => undefined, set: async () => {} });
  await assert.rejects(lost.verifiedBatch(values), { code: 'missing-key' });
});

test('rapid automatic seeks coalesce but cannot cross a clear or a history choice', async () => {
  const storage = fakeArea({ rememberReading: true });
  const save = index => writePosition(storage, entry.url, { ...entry, index }, true);
  await Promise.all([save(1), save(2), save(3)]);
  assert.equal(storage.writes(), 1);
  assert.equal((await loadPosition(storage, entry.url)).index, 3);
  await Promise.all([save(4), clearHistory(storage), save(5), historyChoice(storage, false), save(6)]);
  assert.equal((await loadPosition(storage, entry.url)).index, 5);
});
