import test from 'node:test';
import assert from 'node:assert/strict';
import { bookStore, BOOKS_DIR } from '../src/book-store.js';
import { BOOK_TTL } from '../src/book-checkpoints.js';
import { directory, fakeLocks } from './helpers/fake-directory.js';

// Two pages of one profile share the files and the locks.
function profile() {
  const root = directory(), locks = fakeLocks(), clock = { at: Date.now() };
  let ids = 0;
  const page = () => bookStore({ storage: { getDirectory: async () => root }, locks, now: () => clock.at, newId: () => 'book-' + ++ids });
  return { root, clock, page, kept: () => [...(root.items.get(BOOKS_DIR)?.items.keys() ?? [])] };
}
async function write(folder, name, text) {
  const writer = await (await folder.getFileHandle(name, { create: true })).createWritable();
  await writer.write(text);
  await writer.close();
}

test('a finished book survives a reload and is offered on every page until it is deleted', async () => {
  const p = profile();
  const book = await p.page().create();
  await write(book.folder, 'Rivers.zip', 'audio');
  assert.deepEqual(await p.page().list(), [], 'not offered while its page still holds it');
  await assert.rejects(p.page().remove('book-1'), /in use/);
  await book.close(true);

  const [first, second] = await Promise.all([p.page().list(), p.page().list()]);
  for (const books of [first, second]) {
    assert.deepEqual(books.map(({ id, name }) => [id, name]), [['book-1', 'Rivers.zip']]);
    assert.equal(await books[0].file.text(), 'audio');
  }
  await p.page().remove('book-1');
  await p.page().remove('book-1');
  assert.deepEqual(await p.page().list(), []);
  assert.deepEqual(p.kept(), []);
});

test('expiry deletes only abandoned builds and books past seven days, never one being made', async () => {
  const p = profile();
  const store = p.page();
  assert.equal(await store.expire(), undefined, 'nothing to do on a profile that never used it');

  const finished = await store.create();
  await write(finished.folder, 'Done.m4b', 'audio');
  await finished.close(true);
  const abandoned = await p.root.items.get(BOOKS_DIR).getDirectoryHandle('crashed', { create: true });
  await abandoned.getFileHandle('Half.zip', { create: true });
  const building = await store.create();
  await building.folder.getFileHandle('Now.zip', { create: true });

  const next = await p.page().expire();
  assert.deepEqual(p.kept(), ['book-1', 'book-2']);
  assert.ok(next > p.clock.at && next <= p.clock.at + BOOK_TTL);

  p.clock.at = next + 1;
  assert.deepEqual(await store.list(), [], 'an expired book is not offered while it waits for deletion');
  assert.equal(await store.expire(), p.clock.at + BOOK_TTL, 'the book being made is checked again later');
  assert.deepEqual(p.kept(), ['book-2']);
  await building.close(false);
  assert.deepEqual(p.kept(), []);
});

test('a folder that cannot be created frees its lock', async () => {
  const locks = fakeLocks();
  const full = bookStore({ storage: { getDirectory: async () => { throw new DOMException('Full', 'QuotaExceededError'); } }, locks, newId: () => 'same' });
  await assert.rejects(full.create(), { name: 'QuotaExceededError' });
  await assert.rejects(full.create(), { name: 'QuotaExceededError' });
});
