import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptLibrary, readLibraryFile, MAX_LIBRARY_FILE } from '../src/library-file.js';
import { makeLibraryBackup } from '../src/library-backup.js';

const password = 'Test backup 🔒 しおり';
const items = [{ title: 'Private title', id: 'a'.repeat(64), url: 'https://example.test/page?token=sensitive',
  favourite: true, completed: false, updated: 19, marks: [
    { id: crypto.randomUUID(), name: 'Mark', note: 'Note 📚', index: 2, sentence: 'abc' },
  ], offline: true, body: 'Document text', apiKey: 'sample-key' }];
test('password backup is randomized and restores only sanitized Library data', async () => {
  const json = await encryptLibrary(items, password);
  const second = await encryptLibrary(items, password);
  for (const field of ['iv','salt','ciphertext']) assert.notEqual(JSON.parse(json)[field], JSON.parse(second)[field]);
  assert.doesNotMatch(json, /Private title|example\.test|Note 📚|sample-key|Document text|Test backup/);
  const backup = readLibraryFile(json);
  await assert.rejects(backup.unlock('wrong'), /password/);
  const decoded = await backup.unlock(password);
  assert.deepEqual(decoded, readLibraryFile(makeLibraryBackup(items)).items);
  assert.equal(decoded[0].marks[0].note, 'Note 📚');
  assert.equal(decoded[0].url, '');
  assert.equal(decoded[0].offline, undefined);
  assert.equal(decoded[0].body, undefined);
  assert.equal(decoded[0].apiKey, undefined);
});
test('damage, oversized data, short passwords, wrong file types and unknown versions fail before restore', async () => {
  await assert.rejects(encryptLibrary(items, '            '), /12/);
  const f = JSON.parse(await encryptLibrary(items, password));
  const alter = fields => readLibraryFile(JSON.stringify({ ...f, ...fields }));
  assert.throws(() => alter({ version: 2 }), /version/);
  assert.throws(() => alter({ salt: '' }), /damaged/);
  assert.throws(() => alter({ iv: 'bad' }), /damaged/);
  assert.throws(() => readLibraryFile('x'.repeat(MAX_LIBRARY_FILE + 1)), /large/);
  assert.throws(() => readLibraryFile('{"format":"narro-keys"}'), /Unsupported/);
  const changed = (f.ciphertext.startsWith('A') ? 'B' : 'A') + f.ciphertext.slice(1);
  await assert.rejects(alter({ ciphertext: changed }).unlock(password), /damaged/);
});
