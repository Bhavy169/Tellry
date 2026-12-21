// Finished audiobooks for browsers that can't give Tellry a folder. Each book is built in a private
// folder of its own and stays there until the person deletes it or it expires, because Chrome doesn't
// tell a page whether its download finished.
//
// A file made with createWritable() stays empty until it is closed, so a file with content is a
// finished book. Its page holds a lock while building. A folder with neither was abandoned.
import { BOOK_TTL } from './book-checkpoints.js';

export const BOOKS_DIR = 'tellry-books';
const FINISHED = /\.(m4b|zip)$/;
const lockName = id => 'tellry-book-' + id;

async function finished(folder) {
  for await (const [name, handle] of folder.entries()) {
    if (handle.kind !== 'file' || !FINISHED.test(name)) continue;
    const file = await handle.getFile();
    if (file.size) return { name, file, expires: file.lastModified + BOOK_TTL };
  }
  return null;
}

export function bookStore({ storage = globalThis.navigator?.storage, locks = globalThis.navigator?.locks,
  now = Date.now, newId = () => crypto.randomUUID() } = {}) {
  async function root(create) {
    try { return await (await storage.getDirectory()).getDirectoryHandle(BOOKS_DIR, { create }); }
    catch (error) { if (!create && error.name === 'NotFoundError') return null; throw error; }
  }
  // Each book that isn't being built. Shared, so two pages can look at once.
  async function idle(each) {
    const parent = await root(false);
    if (!parent) return;
    const folders = [];
    for await (const [id, folder] of parent.entries()) if (folder.kind === 'directory') folders.push([id, folder]);
    for (const [id, folder] of folders) {
      const found = await locks.request(lockName(id), { mode: 'shared', ifAvailable: true },
        async lock => ({ busy: !lock, book: lock && await finished(folder) }));
      await each(id, found);
    }
  }
  const remove = id => locks.request(lockName(id), { ifAvailable: true }, async lock => {
    if (!lock) throw new Error('This audiobook is in use in another Tellry tab.');
    try { await (await root(false))?.removeEntry(id, { recursive: true }); }
    catch (error) { if (error.name !== 'NotFoundError') throw error; }
  });
  return {
    remove,

    /** A private folder to build a book in. close(true) keeps the finished book, close(false) deletes it. */
    async create() {
      const id = newId();
      const { promise: held, resolve: release } = Promise.withResolvers();
      await new Promise((resolve, reject) => {
        locks.request(lockName(id), () => { resolve(); return held; }).catch(reject);
      });
      try {
        const parent = await root(true);
        const folder = await parent.getDirectoryHandle(id, { create: true });
        return {
          folder,
          async close(keep) {
            try { if (!keep) await parent.removeEntry(id, { recursive: true }); } finally { release(); }
          },
        };
      } catch (error) { release(); throw error; }
    },

    /** The finished books, newest first: { id, name, file, expires }. */
    async list() {
      const books = [];
      await idle((id, { book }) => { if (book && book.expires > now()) books.push({ id, ...book }); });
      return books.sort((a, b) => b.expires - a.expires);
    },

    /** Deletes expired and abandoned books. Resolves with the next expiry, if any. */
    async expire() {
      let next;
      await idle(async (id, { busy, book }) => {
        const expires = busy ? now() + BOOK_TTL : book?.expires ?? 0;
        if (expires > now()) next = Math.min(next ?? Infinity, expires);
        else await remove(id).catch(() => { next = Math.min(next ?? Infinity, now() + 3600_000); });
      });
      return next;
    },
  };
}
