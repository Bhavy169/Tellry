// One value kept in the extension's own IndexedDB. Unlike chrome.storage.local, which content
// scripts can read in every page Tellry runs in, the extension origin's IndexedDB is reachable only
// from Tellry's pages and service worker, and it survives restarts.

const DB = 'narro-state';
const STORE = 'kv';
const openDbs = new Map(); // idb -> Promise<IDBDatabase>

function open(idb) {
  if (!openDbs.has(idb)) {
    const opening = new Promise((resolve, reject) => {
      const request = idb.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => {
        const db = request.result;
        const evict = () => { if (openDbs.get(idb) === opening) openDbs.delete(idb); };
        db.onclose = evict;
        db.onversionchange = () => { db.close(); evict(); };
        if (openDbs.get(idb) !== opening) { db.close(); return; }
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('The extension storage is in use by an older version.'));
    });
    opening.catch(() => openDbs.delete(idb));
    openDbs.set(idb, opening);
  }
  return openDbs.get(idb);
}

/** { get(), set(value) } for the value under `key`. */
export function idbValue(key, { idb = globalThis.indexedDB } = {}) {
  const run = async (mode, operation) => {
    const opening = open(idb);
    const db = await opening;
    let tx;
    try {
      tx = db.transaction(STORE, mode);
    } catch (error) {
      // A closed connection can race with onclose. Retry only creation of
      // the transaction, never an operation that could already have run.
      if (error.name !== 'InvalidStateError') throw error;
      if (openDbs.get(idb) === opening) openDbs.delete(idb);
      tx = (await open(idb)).transaction(STORE, mode);
    }
    return new Promise((resolve, reject) => {
      const request = operation(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('The extension storage write was aborted.'));
    });
  };
  return {
    get: () => run('readonly', (store) => store.get(key)),
    set: (value) => run('readwrite', (store) => store.put(value, key)).then(() => {}),
  };
}

/** The same interface in memory, for tests. */
export function memoryValue(initial) {
  let value = initial === undefined ? undefined : structuredClone(initial);
  return {
    get: async () => (value === undefined ? undefined : structuredClone(value)),
    set: async (next) => { value = structuredClone(next); },
  };
}
