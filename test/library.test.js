import test from 'node:test';
import assert from 'node:assert/strict';
import { checkedCopy } from '../src/library-copies.js';
import { editLibrary, libraryId, matchesLibrary, progressWriter, LIBRARY_KEY, libraryMetadata, resetUnreadableLibrary, libraryItems, migrateLibrary, progressId } from '../src/library.js';
import { makeLibraryBackup, parseLibraryBackup } from '../src/library-backup.js';
import { fakeArea } from './helpers/fake-storage.js';
import { isSealed, readingCipher } from '../src/reading-crypto.js';
import { memoryValue } from '../src/idb-kv.js';
import { withLock } from '../src/locks.js';

function fixture() {
  const storage = fakeArea();
  const get = storage.get;
  storage.reads = storage.metadataReads = 0;
  storage.get = keys => { storage.reads++; if (keys === LIBRARY_KEY) storage.metadataReads++; return get(keys); };
  const progress = progressWriter(storage, storage.onChanged);
  return { storage, progress, first: async () => (await libraryItems(storage))[0] };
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
  assert.equal((await first()).offline, undefined);
  await editLibrary(storage, id, 'keep', { write: async () => assert.equal((await libraryMetadata(storage))[0].offline, true) });
  await assert.rejects(editLibrary(storage, id, 'remove', { erase: fail }), /Storage full/);
  assert.equal((await first()).offline, true);
  await editLibrary(storage, id, 'discard', { erase: async key => assert.equal(key, id) });
  assert.equal((await first()).offline, undefined);
  assert.equal((await first()).marks[0].note, 'Gate');
  await editLibrary(storage, id, 'remove');
  assert.equal(await editLibrary(storage, id, 'keep', { write: fail }), false);
});

test('search combines collection, favourite and status filters with titles, bookmark names and notes', async () => {
  const { storage, first } = fixture();
  const id = await libraryId('reader:trip');
  await editLibrary(storage, id, 'bookmark', { title: 'Long walk', name: 'Village', note: 'Gate', index: 0, sentence: 'a1' });
  await editLibrary(storage, id, 'collection', { collection: '  Trips  ' });
  for (const q of ['WALK', 'village', ' Gate ', 'trips']) assert.equal(matchesLibrary((await first()), 'unfinished', 'Trips', q), true);
  assert.equal(matchesLibrary((await first()), 'completed', 'Trips', ''), false);
  assert.equal(matchesLibrary((await first()), 'saved', 'Home', ''), false);
  assert.equal(matchesLibrary((await first()), 'favourites', '', ''), false);
  await editLibrary(storage, id, 'favourite');
  assert.equal(matchesLibrary((await first()), 'favourites', 'Trips', ''), true);
  await editLibrary(storage, id, 'collection', { collection: '' });
  assert.equal((await first()).collection, undefined);
});

test('a long session does not reread metadata for unsaved pages or accumulate an entry per clip', async () => {
  const { storage, first, progress } = fixture();
  const key = 'reader:walk', id = await libraryId(key);
  const count = 2880;
  const entry = i => ({ index: i, sentence: i.toString(36), progress: i / count, remaining: (count - i) * 10 });
  for (let i = 0; i < count; i++) await progress(key, false, entry(i));
  assert.equal(storage.metadataReads, 1);
  assert.equal(storage.reads, count); // Only the small position key after the first lookup.
  assert.equal((await first()), undefined);
  await editLibrary(storage, id, 'save', { title: 'Walk' });
  for (let i = 0; i < count; i++) await progress(key, false, entry(i));
  assert.equal((await first()).anchor.index, count - 1);
  assert.equal((await first()).remaining, 10);
  assert.ok(JSON.stringify((await first())).length < 350);
  await progress(key, true);
  assert.equal((await first()).progress, 1);
  assert.equal((await first()).anchor, undefined);
  await progress(key, false, entry(0));
  assert.equal((await first()).completed, false);
  await editLibrary(storage, id, 'remove');
  const reads = storage.reads;
  await progress(key, false, entry(1));
  assert.equal(storage.reads, reads + 1); // Invalidate the ID index on metadata changes.
  assert.equal((await first()), undefined);
});

test('private URL parameters are dropped without losing bookmarks or changing the saved link', async () => {
  const { storage, first } = fixture();
  const url = 'https://example.org/read?access_token=do-not-copy';
  await editLibrary(storage, await libraryId(url), 'bookmark', { url, name: 'Chapter', index: 0, sentence: 'b' });
  const text = makeLibraryBackup([(await first())]);
  assert.doesNotMatch(text, /do-not-copy/);
  const [item] = parseLibraryBackup(text);
  assert.equal(item.url, '');
  assert.equal(item.marks[0].name, 'Chapter');
  assert.equal((await first()).url, url);
});

const place = index => ({ index, sentence: 'anchor' + index, progress: index / 100, remaining: 100 - index });

test('migration is read-only until requested, retries after interruption, and preserves old and new anchors', async () => {
  const legacy = [1, 2].map(n => ({
    id: String(n).repeat(64), title: 'Private title ' + n, url: 'https://example.test/private',
    updated: 3 - n, completed: false, favourite: false, marks: [], collection: 'Routes',
  }));
  Object.assign(legacy[0], { anchor: { index: 2, sentence: 'anchor2' }, progress: 0.02, remaining: 98, offline: true });
  legacy[0].marks.push({ id: crypto.randomUUID(), name: 'Turn', note: 'Private note', index: 1, sentence: 'xyz' });
  const storage = fakeArea({ [LIBRARY_KEY]: legacy });
  assert.deepEqual(await withLock(LIBRARY_KEY, () => libraryMetadata(storage)), legacy);
  assert.equal(storage.writes(), 0);
  const interrupted = { ...storage, set: async () => { throw new Error('Interrupted'); } };
  await assert.rejects(migrateLibrary(interrupted), /Interrupted/);
  assert.deepEqual(await storage.get(), { [LIBRARY_KEY]: legacy });
  assert.equal(await migrateLibrary(storage), undefined);
  await migrateLibrary(storage);
  assert.equal(storage.writes(), 1);
  const raw = await storage.get();
  assert.equal(Object.keys(raw).length, 3);
  assert.ok(Object.values(raw).every(isSealed));
  assert.doesNotMatch(JSON.stringify(raw), /Private title|Private note|example\.test|Routes|anchor2/);
  assert.deepEqual(await libraryItems(fakeArea(raw)), legacy);
  assert.equal(parseLibraryBackup(makeLibraryBackup(await libraryItems(storage)))[0].anchor.index, 2);
  const bad = fakeArea({ [LIBRARY_KEY]: [legacy[0], null] });
  await assert.rejects(migrateLibrary(bad));
  assert.equal(bad.writes(), 0);
});

test('wrong keys, corrupted ciphertext and swapped progress fail without overwriting saved data', async () => {
  const { storage, progress } = fixture();
  const id = await libraryId('reader:one');
  await editLibrary(storage, id, 'save', { entry: place(1) });
  await editLibrary(storage, await libraryId('reader:two'), 'save', { entry: place(2) });
  const raw = await storage.get();
  const keys = Object.keys(raw).filter(progressId);
  const one = keys.find(key => progressId(key) === id);
  const two = keys.find(key => key !== one);
  await storage.set({ [one]: raw[two] });
  await assert.rejects(libraryItems(storage));
  await assert.rejects(progress('reader:one', false, place(3)));
  assert.deepEqual(storage.peek(one), raw[two]);
  const foreign = await readingCipher(memoryValue()).seal(LIBRARY_KEY, []);
  for (const unreadable of [foreign, { ...raw[LIBRARY_KEY], ciphertext: 'corrupted' }]) {
    await storage.set({ [LIBRARY_KEY]: unreadable });
    await assert.rejects(editLibrary(storage, id, 'favourite'));
    assert.deepEqual(storage.peek(LIBRARY_KEY), unreadable);
  }
});

test('queued seeks coalesce, duplicate positions skip writes and completion cannot overtake a final seek', async () => {
  const { storage, progress, first } = fixture();
  const key = 'reader:one', id = await libraryId(key);
  await editLibrary(storage, id, 'save', { entry: place(0) });
  const metadata = storage.peek(LIBRARY_KEY);
  await Promise.all([1, 2, 3].map(i => progress(key, false, place(i))));
  assert.equal((await first()).anchor.index, 3);
  assert.equal(await progress(key, false, place(3)), false);
  assert.equal(storage.writes(), 2);
  await progress(key, false, { ...place(3), progress: 0.05 });
  assert.equal((await first()).progress, 0.05);
  await Promise.all([progress(key, false, place(4)), progress(key, true)]);
  assert.equal((await first()).completed, true);
  assert.equal((await first()).anchor, undefined);
  assert.deepEqual(storage.peek(LIBRARY_KEY), metadata);
  await editLibrary(storage, id, 'completed', { value: false });
  assert.equal((await first()).progress, undefined);
});

test('separate writers, metadata edits, deletion with late events and re-saving do not resurrect old positions', async () => {
  const { storage, progress, first } = fixture();
  const key = 'reader:two', id = await libraryId(key);
  await editLibrary(storage, id, 'save', { title: 'Journey' });
  const other = progressWriter(storage, { addListener() {} }); // simulate delayed invalidation
  await Promise.all([progress(key, false, place(5)), editLibrary(storage, id, 'favourite'), other(key, false, place(7))]);
  assert.equal((await first()).anchor.index, 7);
  assert.equal((await first()).favourite, true);
  await Promise.all([editLibrary(storage, id, 'remove'), other(key, false, place(8))]);
  assert.deepEqual(Object.keys(await storage.get()), [LIBRARY_KEY]);
  assert.deepEqual(await libraryItems(storage), []);
  await editLibrary(storage, id, 'save');
  assert.equal((await first()).anchor, undefined);
});

test('a save can precede delivery of the metadata change to another writer', async () => {
  const { storage, first } = fixture();
  const delayed = progressWriter(storage, { addListener() {} });
  const key = 'reader:delayed';
  assert.equal(await delayed(key, false, place(2)), false);
  await editLibrary(storage, await libraryId(key), 'save');
  assert.equal(await delayed(key, false, place(3)), true);
  assert.equal((await first()).anchor.index, 3);
  assert.equal(await delayed(key, true), true);
});

test('unreadable progress stays isolated, can be backed up without a position and removed', async () => {
  const { storage } = fixture();
  const bad = await libraryId('reader:bad'), good = await libraryId('reader:good');
  for (const id of [bad, good]) await editLibrary(storage, id, 'save', { title: id, entry: place(4) });
  const key = LIBRARY_KEY + ':' + bad;
  await storage.set({ [key]: { ...storage.peek(key), iv: '' } });
  const damaged = storage.peek(key);
  await assert.rejects(libraryItems(storage));
  assert.equal((await libraryItems(storage, { id: good }))[0].anchor.index, 4);
  const view = await libraryItems(storage, { tolerateDamage: true });
  assert.equal(view.find(item => item.id === bad).progressUnavailable, true);
  const backup = parseLibraryBackup(makeLibraryBackup(view));
  assert.equal(backup.length, 2);
  assert.equal(backup.find(item => item.id === bad).anchor, undefined);
  assert.equal(backup.find(item => item.id === good).anchor.index, 4);
  await editLibrary(storage, good, 'favourite');
  assert.deepEqual(storage.peek(key), damaged);
  await storage.remove(key);
  assert.equal((await libraryItems(storage, { tolerateDamage: true })).length, 2);
  await editLibrary(storage, bad, 'remove');
  assert.equal((await libraryItems(storage))[0].id, good);
});

test('a library read and a simultaneous removal see coherent snapshots', async () => {
  const { storage } = fixture();
  const id = await libraryId('reader:race');
  await editLibrary(storage, id, 'save', { entry: place(1) });
  const [snapshot] = await Promise.all([libraryItems(storage), editLibrary(storage, id, 'remove')]);
  assert.equal(snapshot[0].anchor.index, 1);
  assert.deepEqual(await libraryItems(storage), []);
});

test('reset is limited to the confirmed unreadable library, including its progress and offline copies', async () => {
  const { storage } = fixture();
  const id = await libraryId('reader:lost');
  await editLibrary(storage, id, 'save', { entry: place(1) });
  const healthy = storage.peek(LIBRARY_KEY);
  const broken = { ...healthy, iv: '' };
  await storage.set({ [LIBRARY_KEY]: broken, positions: 'keep' });
  const failure = await libraryItems(storage).catch(e => e);
  let cleared = 0;
  const reset = () => resetUnreadableLibrary(storage, failure.unreadableLibrary, async () => cleared++);
  await storage.set({ [LIBRARY_KEY]: { ...broken, ciphertext: 'changed' } });
  await assert.rejects(reset());
  await storage.set({ [LIBRARY_KEY]: healthy });
  await assert.rejects(reset());
  assert.equal(cleared, 0);
  await storage.set({ [LIBRARY_KEY]: broken });
  await reset();
  assert.equal(cleared, 1);
  assert.deepEqual(await storage.get(), { positions: 'keep' });
});
