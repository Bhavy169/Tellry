// Only Reader and the side panel use this database. The extension worker and
// content scripts never need access to the stored text.
import { localDocId, readerDocOf } from './reader-doc.js';
import { LIBRARY_KEY, libraryId, libraryItems, editLibrary } from './library.js';
import { withLock } from './locks.js';

const STORE = 'copies';
async function access(mode, run) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('tellry-reader', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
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
    write: () => access('readwrite', store => store.put(copy, id)),
  });
  if (!saved) throw new Error('The library item was removed.');
  return id;
}

export async function loadCopy(storage, id) {
  if (chrome.extension.inIncognitoContext || !/^[a-f0-9]{64}$/.test(id)) return null;
  const copy = await withLock(LIBRARY_KEY, async () => {
    if (!(await libraryItems(storage)).some(item => item.id === id && item.offline)) return null;
    return access('readonly', store => store.get(id));
  });
  return checkedCopy(copy, id);
}
