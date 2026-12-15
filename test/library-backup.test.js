import test from 'node:test';
import assert from 'node:assert/strict';
import { LIBRARY_KEY, editLibrary, libraryItems } from '../src/library.js';
import { withLock } from '../src/locks.js';
import { makeLibraryBackup, parseLibraryBackup, restoreLibrary, MAX_BACKUP_BYTES } from '../src/library-backup.js';
import { fakeArea } from './helpers/fake-storage.js';
import { isSealed } from '../src/reading-crypto.js';

const mark = n => ({
  id: '00000000-0000-4000-8000-' + String(n).padStart(12, '0'),
  name: 'Start', note: 'A note\n📖', index: n, sentence: 'a01',
});
const item = n => ({
  id: n.toString(16).padStart(64, '0'), title: 'Book ' + n, url: '',
  favourite: false, completed: true, updated: n, marks: [],
});
const list = (length, create) => Array.from({ length }, (_, i) => create(i));
const envelope = JSON.parse(makeLibraryBackup([]));
const file = items => JSON.stringify({ ...envelope, items });

function fixture(items) {
  return fakeArea(items ? { [LIBRARY_KEY]: items } : {});
}

test('real saved bookmark, notes and optional metadata round trip', async () => {
  const storage = fixture();
  await editLibrary(storage, item(1).id, 'bookmark', {
    ...mark(0), title: 'Reading', url: 'https://example.org/page?q=1#section',
  });
  const items = await libraryItems(storage);
  Object.assign(items[0], {
    collection: '  Books  ', progress: 0.25, remaining: 0, anchor: { index: 0, sentence: 'abc' },
  });
  const parsed = parseLibraryBackup(makeLibraryBackup(items));
  assert.deepEqual(parsed, [{ ...items[0], collection: 'Books' }]);
  const target = fixture();
  assert.equal(await restoreLibrary(target, parsed), 1);
  assert.deepEqual(await libraryItems(target), parsed);
  assert.ok(Object.values(await target.get()).every(isSealed));
  assert.equal(await restoreLibrary(target, parsed), 0);
  assert.equal(target.writes(), 1);
});

test('only whitelisted fields survive export, parsing and direct restore', async () => {
  const extra = JSON.parse('{"__proto__":{"polluted":true},"text":"private","file":true,"retained":true,"apiKey":"private","constructor":"private"}');
  const anchor = { index: 1, sentence: 'abcd' };
  const clean = { ...item(1), title: '</script><script>alert(1)</script>', anchor, marks: [mark(1)] };
  const dirty = { ...clean, ...extra, anchor: { ...anchor, ...extra }, marks: [{ ...mark(1), ...extra }] };
  const text = makeLibraryBackup([dirty]);
  assert.doesNotMatch(text, /private|polluted|<script|retained|"file"/);
  assert.deepEqual(parseLibraryBackup(text), [clean]);
  assert.deepEqual(parseLibraryBackup(file([dirty])), [clean]);
  const storage = fixture([]);
  await restoreLibrary(storage, [dirty]);
  assert.deepEqual(await libraryItems(storage), [clean]);
  assert.equal({}.polluted, undefined);
});

test('strict file format and UTF-8 byte limits', async () => {
  assert.equal(MAX_BACKUP_BYTES, 2 ** 21);
  for (const value of [null, {}, '{', 'null', '[]', '{}', file(null),
    JSON.stringify({ ...envelope, version: '1' }), JSON.stringify({ ...envelope, format: 'other' })]) {
    assert.throws(() => parseLibraryBackup(value), /backup|library/i);
  }
  const exact = file([]).padEnd(MAX_BACKUP_BYTES);
  assert.deepEqual(parseLibraryBackup(exact), []);
  assert.throws(() => parseLibraryBackup(exact + ' '), /2 MiB/);
  const multi = file([{ ...item(1), ignored: '界'.repeat(700000) }]);
  assert.ok(multi.length < MAX_BACKUP_BYTES);
  assert.throws(() => parseLibraryBackup(multi), /2 MiB/);
  const huge = [{ ...item(1), marks: list(500, i => ({ ...mark(i), note: '\u0001'.repeat(1000) })) }];
  assert.throws(() => makeLibraryBackup(huge), /2 MiB/);
  const expanded = [{ ...item(1), marks: list(500, i => ({ ...mark(i), note: '<'.repeat(1000) })) }];
  assert.ok(file(expanded).length < MAX_BACKUP_BYTES);
  assert.throws(() => parseLibraryBackup(file(expanded)), /2 MiB/);
  const storage = fixture([]);
  await assert.rejects(restoreLibrary(storage, expanded), /2 MiB/);
  assert.equal(storage.writes(), 0);
});

test('reject unsafe or ambiguous links without echoing secrets', () => {
  for (const url of [null, 0, [], 'javascript:alert(1)', 'data:text/html,x', 'file:///tmp', '//example.org',
    'http:example.org', 'https:///example.org', 'https://example.org\\@other.org', 'https://@example.org',
    'https://a:private@example.org/', 'https://a@example.org', 'https://exa\nmple.org',
    'https://example.org/?api%5Fkey=private', 'https://example.org/#access_token=private',
    'https://example.org/' + 'x'.repeat(2048)]) {
    assert.throws(() => parseLibraryBackup(file([{ ...item(1), url }])), error =>
      /link/.test(error.message) && !error.message.includes('private'));
  }
  assert.equal(parseLibraryBackup(file([{ ...item(1), url: 'HTTP://EXAMPLE.ORG' }]))[0].url, 'http://example.org/');
});

test('reject invalid fields, nested records and duplicate IDs before writing', async () => {
  const storage = fixture([]);
  const invalid = [
    [null], [item(1), item(1)], [{ ...item(1), marks: [mark(1), mark(1)] }],
    [1, 2].map(n => ({ ...item(n), marks: [mark(1)] })),
  ];
  for (const change of [
    { id: 'x' }, { id: [item(1).id] }, { favourite: 0 }, { completed: 'false' }, { updated: -1 },
    { title: 'x'.repeat(201) }, { title: {} }, { collection: null }, { collection: 'x'.repeat(61) },
    { progress: '1' }, { progress: -0.01 }, { progress: 1.1 }, { remaining: 1.5 }, { remaining: 1e9 + 1 },
    { anchor: null }, { anchor: { index: 0, sentence: 'BAD' } }, { marks: {} }, { marks: [null] },
  ]) invalid.push([{ ...item(1), ...change }]);
  for (const change of [{ id: 'bad' }, { name: ' ' }, { name: 'a'.repeat(81) }, { note: false },
    { note: 'x'.repeat(1001) }, { index: -1 }, { index: 2 ** 53 }, { sentence: ['abc'] }, { sentence: 'a'.repeat(13) }]) {
    invalid.push([{ ...item(1), marks: [{ ...mark(1), ...change }] }]);
  }
  for (const items of invalid) {
    assert.throws(() => parseLibraryBackup(file(items)));
    assert.throws(() => makeLibraryBackup(items));
    await assert.rejects(restoreLibrary(storage, items));
  }
  assert.throws(() => makeLibraryBackup([{ ...item(1), progress: NaN }]));
  assert.equal(storage.writes(), 0);
});

test('skip existing documents intact, reject cross-document bookmark collisions', async () => {
  const local = { ...item(1), retained: true, marks: [mark(1)] };
  const storage = fixture([local]);
  assert.equal(await restoreLibrary(storage, [{ ...item(1), title: 'Changed', marks: [mark(1)] }, item(2)]), 1);
  assert.deepEqual(await libraryItems(storage), [item(2), local]);
  await assert.rejects(restoreLibrary(storage, [item(3), { ...item(4), marks: [mark(1)] }]), /Repeated/);
  assert.equal(storage.writes(), 1);
  assert.deepEqual(await libraryItems(storage), [item(2), local]);
  const malformed = fixture([null]);
  await assert.rejects(restoreLibrary(malformed, [item(3)]));
  assert.equal(malformed.writes(), 0);
});

test('exact limits succeed and overflow is atomic even across batches', async () => {
  const full = list(200, item);
  full[0].marks = list(500, mark);
  assert.deepEqual(parseLibraryBackup(makeLibraryBackup(full)), full);
  assert.throws(() => parseLibraryBackup(file(list(201, item))), /200/);
  assert.throws(() => parseLibraryBackup(file([{ ...item(1), marks: list(501, mark) }])), /500/);
  const storage = fixture(full.slice(0, 199));
  await assert.rejects(restoreLibrary(storage, [item(199), item(200)]), /200/);
  await assert.rejects(restoreLibrary(storage, [{ ...item(199), marks: [mark(501)] }]), /500/);
  assert.equal(storage.writes(), 0);
  assert.equal(await restoreLibrary(storage, full), 1);
  assert.equal((await libraryItems(storage)).length, 200);
});

test('queued inputs are revalidated under the library lock and concurrent restores serialize', async () => {
  const storage = fixture([]);
  const input = [item(1)];
  let pending;
  await withLock(LIBRARY_KEY, () => {
    pending = restoreLibrary(storage, input);
    input[0].remaining = -1;
  });
  await assert.rejects(pending, /remaining/);
  assert.equal(storage.writes(), 0);
  assert.deepEqual(await Promise.all([restoreLibrary(storage, [item(1)]), restoreLibrary(storage, [item(1), item(2)])]), [1, 1]);
  assert.deepEqual(await libraryItems(storage), [item(2), item(1)]);
});
