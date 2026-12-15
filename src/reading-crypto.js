// Sensitive reading records are accessible only to extension pages and the worker.
// This protects a copy of local storage, not a compromised browser profile.
import { idbValue, memoryValue } from './idb-kv.js';
import { withLock } from './locks.js';

const KEY = 'reading-device-key-v1';
const VERSION = 'tellry-reading-v1';
const bytes = text => new TextEncoder().encode(text);
const context = purpose => bytes(VERSION + ':' + purpose);
const testStore = typeof process !== 'undefined' && process.versions?.node ? memoryValue() : null;

function keyStore() {
  if (testStore && !globalThis.indexedDB) return testStore;
  if (globalThis.location?.protocol !== 'chrome-extension:' || !globalThis.indexedDB) {
    throw new Error('Reading data is available only inside Tellry.');
  }
  return idbValue(KEY);
}

export function encode(data) {
  let raw = '';
  for (let i = 0; i < data.length; i += 16384) raw += String.fromCharCode(...data.subarray(i, i + 16384));
  return btoa(raw);
}
export function decode(value) {
  const raw = atob(value);
  const result = new Uint8Array(raw.length);
  for (let i = 0; i < result.length; i++) result[i] = raw.charCodeAt(i);
  return result;
}

export function isSealed(value) {
  return value?.format === VERSION;
}

export function readingCipher(store, subtle = crypto.subtle) {
  async function key(create) {
    return withLock(KEY, async () => {
      const existing = await store.get();
      if (existing) return existing;
      if (!create) throw Object.assign(new Error('The device key for this reading data is missing. Keep the original Chrome profile and any backups.'), { code: 'missing-key' });
      const generated = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await store.set(generated);
      return generated;
    });
  }
  async function seal(purpose, value, deviceKey) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(purpose) },
      deviceKey ?? await key(true), bytes(JSON.stringify(value)));
    return { format: VERSION, iv: encode(iv), ciphertext: encode(new Uint8Array(cipher)) };
  }
  async function open(purpose, stored, deviceKey) {
    if (!isSealed(stored)) {
      if (stored?.format || stored?.ciphertext || stored?.iv) throw new Error('Unreadable reading record.');
      return stored; // Existing, unencrypted record from 3.5 or earlier.
    }
    const decryptKey = deviceKey ?? await key(false);
    try {
      const plain = await subtle.decrypt({ name: 'AES-GCM', iv: decode(stored.iv), additionalData: context(purpose) },
        decryptKey, decode(stored.ciphertext));
      return JSON.parse(new TextDecoder().decode(plain));
    } catch {
      throw Object.assign(new Error('Tellry could not unlock this reading record. Its stored copy has been left intact.'), { code: 'decrypt-failed' });
    }
  }
  // A batch retains its key only for this operation. Verify every record
  // against a second, persisted key read before replacing legacy data.
  async function verifiedBatch(values) {
    const writing = await key(true);
    const entries = await Promise.all(Object.entries(values).map(async ([k, v]) => [k, await seal(k, v, writing)]));
    const persisted = await key(false);
    await Promise.all(entries.map(([k, v]) => open(k, v, persisted)));
    return Object.fromEntries(entries);
  }
  async function batchReader() {
    const reading = await key(false);
    return (purpose, record) => open(purpose, record, reading);
  }
  return { seal, open, verifiedBatch, batchReader };
}
export const verifiedBatch = values => readingCipher(keyStore()).verifiedBatch(values);
export const batchReader = () => readingCipher(keyStore()).batchReader();

export const sealReading = (purpose, value) => readingCipher(keyStore()).seal(purpose, value);
export const openReading = (purpose, stored) => readingCipher(isSealed(stored) ? keyStore() : null).open(purpose, stored);

// Verify against the persisted key before replacing the only copy. The caller
// holds its normal record lock across read, verification and atomic replacement.
export async function verifiedReading(purpose, value) {
  const sealed = await sealReading(purpose, value);
  await openReading(purpose, sealed);
  return sealed;
}

export function protectedQueue(store) {
  const purpose = 'reading-queue';
  // A confirmation applies only to the record that failed to open. Keep the
  // snapshot in this worker, never in a message or in persistent storage.
  let failure;
  return {
    async get() {
      const stored = await store.get();
      if (stored === undefined) {
        failure = undefined;
        return;
      }
      const unreadable = () => {
        const snapshot = JSON.stringify(stored);
        if (failure?.snapshot !== snapshot) failure = { snapshot, id: crypto.randomUUID() };
        throw Object.assign(new Error('Tellry could not read the saved queue. It has been left intact.'), {
          code: 'queue-unreadable', recoveryId: failure.id,
        });
      };
      let state;
      try {
        state = await openReading(purpose, stored);
      } catch (error) {
        // Storage and lock failures aren't evidence of an unreadable queue.
        if (isSealed(stored) && !['missing-key', 'decrypt-failed'].includes(error.code)) throw error;
        unreadable();
      }
      if (state?.version !== 1 || !Array.isArray(state.items)) unreadable();
      failure = undefined;
      if (!isSealed(stored)) await store.set(await verifiedReading(purpose, state));
      return state;
    },
    async set(state) {
      await store.set(await sealReading(purpose, state));
      failure = undefined;
    },
    async resetUnreadable(id) {
      if (!failure || id !== failure.id || JSON.stringify(await store.get()) !== failure.snapshot) return false;
      await store.set(undefined);
      failure = undefined;
      return true;
    },
  };
}
