import test from 'node:test';
import assert from 'node:assert/strict';
import { checkedCopy } from '../src/library-copies.js';
import { editLibrary, libraryId, matchesLibrary, progressWriter, LIBRARY_KEY } from '../src/library.js';
import { makeLibraryBackup, parseLibraryBackup } from '../src/library-backup.js';

function fixture() {
  let items = [], changed;
  const storage = {
    reads: 0,
    async get() { storage.reads++; return { [LIBRARY_KEY]: structuredClone(items) }; },
    async set(data) {
      items = structuredClone(data[LIBRARY_KEY]);
      changed?.({ [LIBRARY_KEY]: { newValue: items } }, 'local');
    },
  };
  const progress = progressWriter(storage, { addListener(listener) { changed = listener; } });
  return { storage, progress, first: () => items[0] };
}

test('offline copy only keeps checked text blocks and matches the document it was stored for', async () => {
  const doc = { id: 'a'.repeat(32), title: 'Walk', url: '', blocks: [
    { kind: 'p', text: 'Walk to the village.', page: 3, chapter: 2, other: 'discard' },
  ], raw: 'discard' };
  const copy = await checkedCopy({ doc, heading: false });
  assert.equal(copy.heading, false);
  assert.doesNotMatch(JSON.stringify(copy), /discard/);
  assert.equal(copy.doc.blocks[0].page, 3);
  assert.equal(copy.doc.blocks[0].chapter, 2);
  assert.deepEqual(await checkedCopy(copy, copy.id), copy);
  assert.equal(await checkedCopy({ doc: { ...doc, title: 'Wrong book' } }, copy.id), null);
  assert.equal(await checkedCopy({ doc: { ...doc, url: 'https://example.org/' } }), null);
  assert.equal(await checkedCopy({ doc: { ...doc, blocks: [...doc.blocks, {}] } }), null);
});

test('failed writes and erases leave a recoverable item, and removing only the copy preserves notes', async () => {
  const { storage, first } = fixture();
  const id = await libraryId('reader:walk');
  await editLibrary(storage, id, 'bookmark', { name: 'Village', note: 'Gate', index: 0, sentence: 'a1' });
  const fail = async () => { throw new Error('Storage full'); };
  await assert.rejects(editLibrary(storage, id, 'keep', { write: fail }), /Storage full/);
  assert.equal(first().offline, undefined);
  await editLibrary(storage, id, 'keep', { write: async () => assert.equal(first().offline, true) });
  await assert.rejects(editLibrary(storage, id, 'remove', { erase: fail }), /Storage full/);
  assert.equal(first().offline, true);
  await editLibrary(storage, id, 'discard', { erase: async key => assert.equal(key, id) });
  assert.equal(first().offline, undefined);
  assert.equal(first().marks[0].note, 'Gate');
  await editLibrary(storage, id, 'remove');
  assert.equal(await editLibrary(storage, id, 'keep', { write: fail }), false);
});

test('search combines collection, favourite and status filters with titles, bookmark names and notes', async () => {
  const { storage, first } = fixture();
  const id = await libraryId('reader:trip');
  await editLibrary(storage, id, 'bookmark', { title: 'Long walk', name: 'Village', note: 'Gate', index: 0, sentence: 'a1' });
  await editLibrary(storage, id, 'collection', { collection: '  Trips  ' });
  for (const q of ['WALK', 'village', ' Gate ', 'trips']) assert.equal(matchesLibrary(first(), 'unfinished', 'Trips', q), true);
  assert.equal(matchesLibrary(first(), 'completed', 'Trips', ''), false);
  assert.equal(matchesLibrary(first(), 'saved', 'Home', ''), false);
  assert.equal(matchesLibrary(first(), 'favourites', '', ''), false);
  await editLibrary(storage, id, 'favourite');
  assert.equal(matchesLibrary(first(), 'favourites', 'Trips', ''), true);
  await editLibrary(storage, id, 'collection', { collection: '' });
  assert.equal(first().collection, undefined);
});

test('a long session does not reread metadata for unsaved pages or accumulate an entry per clip', async () => {
  const { storage, first, progress } = fixture();
  const key = 'reader:walk', id = await libraryId(key);
  const count = 2880;
  const entry = i => ({ index: i, sentence: i.toString(36), progress: i / count, remaining: (count - i) * 10 });
  for (let i = 0; i < count; i++) await progress(key, false, entry(i));
  assert.equal(storage.reads, 1);
  assert.equal(first(), undefined);
  await editLibrary(storage, id, 'save', { title: 'Walk' });
  for (let i = 0; i < count; i++) await progress(key, false, entry(i));
  assert.equal(first().anchor.index, count - 1);
  assert.equal(first().remaining, 10);
  assert.ok(JSON.stringify(first()).length < 350);
  await progress(key, true);
  assert.equal(first().progress, 1);
  assert.equal(first().anchor, undefined);
  await progress(key, false, entry(0));
  assert.equal(first().completed, false);
  await editLibrary(storage, id, 'remove');
  const reads = storage.reads;
  await progress(key, false, entry(1));
  assert.equal(storage.reads, reads);
  assert.equal(first(), undefined);
});

test('private URL parameters are dropped without losing bookmarks or changing the saved link', async () => {
  const { storage, first } = fixture();
  const url = 'https://example.org/read?access_token=do-not-copy';
  await editLibrary(storage, await libraryId(url), 'bookmark', { url, name: 'Chapter', index: 0, sentence: 'b' });
  const text = makeLibraryBackup([first()]);
  assert.doesNotMatch(text, /do-not-copy/);
  const [item] = parseLibraryBackup(text);
  assert.equal(item.url, '');
  assert.equal(item.marks[0].name, 'Chapter');
  assert.equal(first().url, url);
});
