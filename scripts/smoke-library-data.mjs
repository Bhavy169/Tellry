import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { copyExtension } from './smoke-kit.mjs';

// The test profile owns the non-extractable key. Run the public read path
// there, without adding any test hooks to the packaged extension.
export function libraryExtension(dist) {
  const extension = copyExtension(dist);
  for (const name of ['library.js', 'locks.js', 'reading-crypto.js', 'idb-kv.js']) {
    cpSync(new URL('../src/' + name, import.meta.url), join(extension, 'test-library', name));
  }
  return extension;
}

export function savedItems(panel) {
  return panel.evaluate(async () => {
    const { libraryItems, LIBRARY_KEY, progressId } = await import(chrome.runtime.getURL('test-library/library.js'));
    const { isSealed } = await import(chrome.runtime.getURL('test-library/reading-crypto.js'));
    const raw = await chrome.storage.local.get(null);
    for (const [key, value] of Object.entries(raw)) {
      if ((key === LIBRARY_KEY || progressId(key)) && !isSealed(value)) throw new Error('Unencrypted library record.');
    }
    return libraryItems(chrome.storage.local);
  });
}
