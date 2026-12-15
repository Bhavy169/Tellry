// Only Reader, the panel and the upgrade migration use this extension database.
import { sealReading, openReading, isSealed, verifiedReading } from './reading-crypto.js';
import { localDocId, readerDocOf } from './reader-doc.js';
import { LIBRARY_KEY, libraryId, libraryMetadata, editLibrary } from './library.js';
import { withLock } from './locks.js';

const STORE = 'copies';
async function access(mode, run) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('tellry-reader', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onblocked = () => {
      request.onsuccess = () => request.result.close();
      reject(new Error('Close other Tellry windows and try opening the offline library again.'));
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      tx.onabort = () => reject(tx.error || new Error('The offline library is unavailable.'));
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
    });
  } finally { db.close(); }
}

export const clearCopies = () => access('readwrite', store => store.clear());
export const eraseCopy = id => access('readwrite', store => store.delete(id));

export async function checkedCopy(value, expected) {
  const doc = readerDocOf(value?.doc);
  if (!doc || value.doc.url !== '' || value.doc.blocks.length !== doc.blocks.length) return null;
  const id = await libraryId('reader:' + await localDocId(doc));
  if (expected && id !== expected) return null;
  return { id, doc, heading: value.heading === true };
}

export async function keepCopy(storage, doc, heading) {
  if (chrome.extension.inIncognitoContext) throw new Error('Offline copies are unavailable in Incognito.');
  const copy = await checkedCopy({ doc, heading });
  if (!copy) throw new Error('Open a local document to save it.');
  const { id } = copy;
  // Add the metadata before writing text. A closed tab or a full disk can
  // leave a metadata-only item, never a hidden copy without a Library entry.
  await editLibrary(storage, id, 'save', { title: copy.doc.title });
  const saved = await editLibrary(storage, id, 'keep', {
    write: async () => {
      const sealed = await sealReading('copy:' + id, copy);
      await access('readwrite', store => store.put(sealed, id));
    },
  });
  if (!saved) throw new Error('The library item was removed.');
  return id;
}

// Hold the same lock as removal so migration cannot resurrect a deleted copy.
async function readAndMigrate(id, migrating = false) {
  const stored = await access('readonly', store => store.get(id));
  if (stored === undefined || (migrating && isSealed(stored))) return null;
  const copy = await openReading('copy:' + id, stored);
  if (!isSealed(stored)) {
    if (!await checkedCopy(copy, id)) throw new Error('Unable to verify this offline copy.');
    const sealed = await verifiedReading('copy:' + id, copy);
    await access('readwrite', store => store.put(sealed, id));
  }
  return copy;
}

export async function migrateCopies() {
  const ids = await access('readonly', store => store.getAllKeys());
  let failure;
  for (const id of ids) {
    try { await withLock(LIBRARY_KEY, () => readAndMigrate(id, true)); }
    catch (error) { failure ??= error; }
  }
  if (failure) throw failure;
}

export async function loadCopy(storage, id) {
  if (chrome.extension.inIncognitoContext || !/^[a-f0-9]{64}$/.test(id)) return null;
  const copy = await withLock(LIBRARY_KEY, async () => {
    if (!(await libraryMetadata(storage)).some(item => item.id === id && item.offline)) return null;
    return readAndMigrate(id);
  });
  return checkedCopy(copy, id);
}
