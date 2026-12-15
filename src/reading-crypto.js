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

function encode(data) {
  let raw = '';
  for (let i = 0; i < data.length; i += 16384) raw += String.fromCharCode(...data.subarray(i, i + 16384));
  return btoa(raw);
}
function decode(value) {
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
      if (!create) throw new Error('The reading data key is unavailable.');
      const generated = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      await store.set(generated);
      return generated;
    });
  }
  async function seal(purpose, value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(purpose) },
      await key(true), bytes(JSON.stringify(value)));
    return { format: VERSION, iv: encode(iv), ciphertext: encode(new Uint8Array(cipher)) };
  }
  async function open(purpose, stored) {
    if (!isSealed(stored)) {
      if (stored?.format || stored?.ciphertext || stored?.iv) throw new Error('Unreadable reading record.');
      return stored; // Existing, unencrypted record from 3.5 or earlier.
    }
    try {
      const plain = await subtle.decrypt({ name: 'AES-GCM', iv: decode(stored.iv), additionalData: context(purpose) },
        await key(false), decode(stored.ciphertext));
      return JSON.parse(new TextDecoder().decode(plain));
    } catch {
      throw new Error('Tellry could not unlock this reading record. Its stored copy has been left intact.');
    }
  }
  return { seal, open };
}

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
  return {
    async get() {
      const stored = await store.get();
      if (stored === undefined) return;
      const state = await openReading(purpose, stored);
      if (!isSealed(stored) && Array.isArray(state?.items)) await store.set(await verifiedReading(purpose, state));
      return state;
    },
    async set(state) {
      await store.set(await sealReading(purpose, state));
    },
  };
}
