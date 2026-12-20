import test from 'node:test';
import assert from 'node:assert/strict';
import { editSession } from '../src/export-edits.js';
import { draftId, exportDrafts } from '../src/export-drafts.js';
import { memoryValue } from '../src/idb-kv.js';

const book = [
  { index: 0, title: 'Intro', text: 'One [a+b] and two [A+B].' },
  { index: 7, title: 'End', text: 'Three [a+b].' },
];
const edits = [{ index: 7, text: 'Only in this profile.' }];
const find = { term: '[a+b]' };

test('literal search, case and chapter filters, previous, single and bulk replacement', () => {
  const d = editSession(book);
  assert.equal(d.search(find).count, 3);
  assert.equal(d.search({ ...find, matchCase: true }).count, 2);
  assert.equal(d.search({ ...find, only: 1 }).count, 1);
  assert.equal(d.search({ term: 'three [a+b].' }, -1).match.chapter, 1);
  assert.equal(d.search({ term: '.Three' }).count, 0);
  assert.equal(d.search({ term: '' }).count, 0);
  assert.equal(d.replace(find, 1, '$&', false).replaced, 1);
  assert.equal(d.texts[0], 'One [a+b] and two $&.');
  assert.equal(d.replace(find, 0, '$1', true).replaced, 2);
  assert.deepEqual(d.texts, ['One $1 and two $&.', 'Three $1.']);
  assert.deepEqual(d.edits().map(e => e.index), [0, 7]);
  d.move(false);
  assert.equal(d.texts[1], book[1].text);
  assert.equal(d.texts[0], 'One [a+b] and two $&.');
  d.move(true);
  assert.equal(d.texts[1], 'Three $1.');
  d.move(false);
  d.change([[1, 'A different ending.']]);
  assert.equal(d.canRedo, false);
});

test('advance past the inserted text and wrap after the final chapter', () => {
  const d = editSession(book);
  const { inserted } = d.replace(find, 0, '[a+b] [a+b]', false);
  const next = d.search(find, 0, inserted).match;
  assert.equal(next.ordinal, 2);
  assert.equal(next.start, d.texts[0].indexOf('[A+B]'));
  const last = d.replace(find, 3, '[a+b] twice', false);
  assert.equal(d.search(find, 0, last.inserted).match.ordinal, 0);
});

test('typing undo works across chapters, reverts to applied text and leaves originals intact', () => {
  const d = editSession([{ ...book[0], edit: 'abc' }, book[1]]);
  d.change([[0, 'abcd']], true);
  d.change([[0, 'abcde']], true);
  d.change([[1, 'New ending.']]);
  assert.equal(d.move(false).chapter, 1);
  assert.equal(d.move(false).chapter, 0);
  assert.equal(d.texts[0], 'abc');
  assert.equal(d.canUndo, false);
  d.move(true);
  assert.equal(d.texts[0], 'abcde');
  d.change([[0, book[0].text]]);
  assert.deepEqual(d.edits(), []);
  d.move(false);
  assert.equal(d.edits()[0].original, book[0].text);
});

test('replace all is atomic if a chapter would become empty or exceed the export limit', () => {
  const d = editSession([{ text: 'Before ⚡' }, { text: '⚡' }]);
  assert.throws(() => d.replace({ term: '⚡' }, 0, '', true), /empty/);
  assert.deepEqual(d.texts, ['Before ⚡', '⚡']);
  assert.equal(d.canUndo, false);
  const large = editSession([{ text: 'x'.repeat(4000) }]);
  assert.throws(() => large.replace({ term: 'x' }, 0, 'y'.repeat(1000), true), /too long/);
  assert.equal(large.canUndo, false);
});

test('draft identities include untouched chapters, scope and original text, independent of tab id', async () => {
  const id = await draftId(book);
  assert.equal(id, await draftId(structuredClone(book)));
  assert.notEqual(id, await draftId(book, book[0]));
  assert.notEqual(id, await draftId([book[0], { ...book[1], text: 'changed' }]));
  assert.notEqual(id, await draftId([{ ...book[0], title: 'Changed' }, book[1]]));
});

test('explicit draft save encrypts edits and title, excludes the original, and reloads through a new store', async () => {
  const disk = memoryValue(), id = await draftId(book);
  const rev = await exportDrafts(disk).save(id, null, 'Secret document', [{ ...edits[0], original: 'No copy', tabId: 7 }]);
  const raw = await disk.get();
  assert.doesNotMatch(JSON.stringify(raw), /Secret document|Only in this profile|No copy/);
  const next = exportDrafts(disk);
  const restored = await next.load(id, rev);
  assert.equal(restored.title, 'Secret document');
  assert.deepEqual(restored.edits, edits);
  assert.equal((await next.list())[0].edits, undefined);
  await next.remove(id, rev);
  assert.equal(await next.revision(id), null);
  assert.deepEqual(await next.list(), []);
});

test('two open editors cannot silently overwrite or delete a newer draft', async () => {
  const disk = memoryValue(), id = await draftId(book);
  const a = exportDrafts(disk), b = exportDrafts(disk);
  const first = await a.save(id, null, 'Book', edits);
  const results = await Promise.allSettled([a.save(id, first, 'Book', edits), b.save(id, first, 'Book', edits)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.code, 'draft-changed');
  await assert.rejects(b.remove(id, first), { code: 'draft-changed' });
  await assert.rejects(b.load(id, first), { code: 'draft-changed' });
  assert.deepEqual((await a.load(id, await a.revision(id))).edits, edits);
});

test('unreadable and plaintext draft records stay inaccessible and can be removed explicitly', async () => {
  const disk = memoryValue(), id = await draftId(book);
  const a = exportDrafts(disk);
  const rev = await a.save(id, null, 'Book', edits);
  const raw = await disk.get();
  raw[id].sealed.ciphertext = 'AAAA';
  await disk.set(raw);
  await assert.rejects(a.load(id, rev));
  assert.ok((await a.list())[0].unreadable);
  await assert.rejects(a.save(id, rev, 'Book', edits));
  assert.deepEqual(await disk.get(), raw);
  raw[id].sealed = { edits };
  await disk.set(raw);
  await assert.rejects(a.load(id, rev), { code: 'draft-unreadable' });
  await a.remove(id, rev);
  assert.deepEqual(await a.list(), []);
});

test('a failed update preserves the last save and the encrypted record cannot move to another source', async () => {
  const disk = memoryValue();
  const store = exportDrafts(disk);
  const a = await draftId(book), b = await draftId(book, book[1]);
  const [one, two] = await Promise.all([store.save(a, null, 'First', edits), store.save(b, null, 'Second', edits)]);
  const readonly = exportDrafts({ get: disk.get, set: async () => { throw new DOMException('Full', 'QuotaExceededError'); } });
  await assert.rejects(readonly.save(a, one, 'Changed', edits), { name: 'QuotaExceededError' });
  assert.equal((await store.load(a, one)).title, 'First');
  const records = await disk.get();
  records[b] = records[a];
  await disk.set(records);
  await assert.rejects(store.load(b, one), { code: 'decrypt-failed' });
  await assert.rejects(store.remove(b, two), { code: 'draft-changed' });
  assert.equal((await store.list()).length, 2);
});

test('bounded history discards the oldest changes without breaking redo', () => {
  const d = editSession(book);
  for (let i = 0; i <= 100; i++) d.change([[0, String(i)]]);
  for (let i = 0; i < 100; i++) d.move(false);
  assert.equal(d.canUndo, false);
  assert.equal(d.texts[0], '0');
  for (let i = 0; i < 100; i++) d.move(true);
  assert.equal(d.texts[0], '100');
  assert.equal(d.canRedo, false);
});
