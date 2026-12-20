// Separate from the disposable MP3 directory. One atomic OPFS replacement per
// decoded clip, before encoding it. No source text, keys, URLs or folder handles.
// An interrupted paid request leaves its marker in place until explicitly retried.
import { EXPORT_SAMPLE_RATE } from './audio-export.js';
import { idbValue } from './idb-kv.js';
import { packClip, unpackClip } from './book-pcm.js';

export const BOOK_TTL = 7 * 86400_000;
const DIR = 'tellry-audiobook-v1';
const HEADER = 256;
const invalid = () => Object.assign(new Error('Audiobook progress is damaged. Check any charges before clearing it.'), { code: 'checkpoint-invalid' });
const changed = () => Object.assign(new Error('Saved audiobook progress changed. Review a new quote.'), { code: 'checkpoint-changed' });
const cipher = (key, index, iv, format) => ({
  name: 'AES-GCM', iv: Uint8Array.from(iv),
  additionalData: new TextEncoder().encode(JSON.stringify(format?.v === 2
    ? [DIR, key, index, 2, format.count, format.step, format.bytes] : [DIR, key, index])),
});

async function directory(parent, name, create = false) {
  try { return await parent.getDirectoryHandle(name, { create }); }
  catch (e) { if (!create && e.name === 'NotFoundError') return null; throw e; }
}

async function write(folder, index, fields, samples) {
  const header = JSON.stringify(fields);
  if (header.length > HEADER) throw invalid();
  const handle = await folder.getFileHandle(String(index), { create: true });
  const writer = await handle.createWritable();
  try {
    await writer.write(header.padEnd(HEADER));
    if (samples) await writer.write(samples);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => {});
    throw error;
  }
}

async function read(folder, index, key) {
  const file = await (await folder.getFileHandle(String(index))).getFile();
  // Interrupted creation of a marker precedes dispatch. Treat even this as uncertain.
  if (!file.size) return { pending: 'empty-' + file.lastModified };
  let header;
  try { header = JSON.parse(await file.slice(0, HEADER).text()); }
  catch { throw invalid(); }
  if (header?.key !== key || header.index !== index) throw invalid();
  if (typeof header.pending === 'string' && header.pending && file.size === HEADER) return header;
  const { iv, ms, bytes, v, count, step } = header;
  if (!Array.isArray(iv) || iv.length !== 12 || !Number.isFinite(ms) || ms < 0 ||
      !Number.isSafeInteger(bytes) || bytes <= 0 || file.size !== HEADER + bytes + 16) throw invalid();
  if (v === undefined && bytes % 4 === 0) return { file, iv, ms, bytes, count: bytes / 4 };
  if (v !== 2 || !Number.isSafeInteger(count) || count < 1 || bytes > count * 2 ||
      !Number.isFinite(step) || step <= 0) throw invalid();
  return { file, iv, ms, bytes, v, count, step };
}

async function scan(folder, key, total) {
  const state = { key, total, saved: 0, pending: null, bytes: 0, samples: 0, ms: 0 };
  if (!folder) return state;
  const names = new Set();
  for await (const name of folder.keys()) names.add(name);
  if (names.size > total) throw invalid();
  for (let i = 0; i < names.size; i++) {
    if (!names.has(String(i)) || state.pending) throw invalid();
    const record = await read(folder, i, key);
    if (record.pending) state.pending = record.pending;
    else {
      state.saved++;
      state.bytes += record.file.size;
      state.samples += record.count;
      state.ms += record.ms;
    }
  }
  return state;
}

// Editing a paragraph changes the whole chapter's audio key. Link pending
// markers by the unedited chapter's identity, never by title or source URL.
// Only the last clip can be pending. Ignore unrelated chapters and don't read PCM.
async function relatedWarnings(parent, state, sourceKey) {
  if (!sourceKey) return state;
  state.sourceKey = sourceKey;
  if (!parent || state.saved === state.total) return state;
  const suffix = sourceKey.slice(64);
  const warnings = [];
  for await (const [key, folder] of parent.entries()) {
    if (key === state.key || !key.endsWith(suffix) || folder.kind !== 'directory') continue;
    let last = -1;
    for await (const name of folder.keys()) if (/^\d+$/.test(name)) last = Math.max(last, Number(name));
    if (last < 0) continue;
    const file = await (await folder.getFileHandle(String(last))).getFile();
    if (file.size !== HEADER && file.size !== 0) continue;
    let marker;
    try { marker = await read(folder, last, key); }
    catch (error) {
      if (key !== sourceKey && error.code === 'checkpoint-invalid') continue;
      throw error;
    }
    if (marker.pending && (marker.sourceKey ?? key) === sourceKey) warnings.push(marker.pending);
  }
  if (warnings.length) state.related = JSON.stringify(warnings.sort());
  return state;
}

export function retryToken(progress) {
  return progress?.related ? JSON.stringify([progress.pending, progress.related]) : progress?.pending;
}

export function sameProgress(a, b) {
  return a?.key === b?.key && a?.saved === b?.saved && a?.total === b?.total
    && a?.sourceKey === b?.sourceKey && retryToken(a) === retryToken(b);
}

export function bookCheckpoints({ storage = navigator.storage, locks = navigator.locks,
  device = idbValue('audiobook-key-v1'), now = Date.now } = {}) {
  const root = async create => directory(await storage.getDirectory(), DIR, create);
  const locked = fn => locks.request(DIR, { ifAvailable: true }, lock => {
    if (!lock) throw Object.assign(new Error('Audiobook storage is busy. Try again shortly.'), { code: 'busy' });
    return fn();
  });
  function validate(key, total) {
    if (typeof key !== 'string' || !/^[a-f0-9]{64}-\d+$/.test(key) || !Number.isSafeInteger(total) || total <= 0) throw invalid();
  }
  return {
    async inspect(key, total, sourceKey) {
      validate(key, total);
      if (sourceKey) validate(sourceKey, total);
      const parent = await root(false);
      const state = await scan(parent && await directory(parent, key), key, total);
      return relatedWarnings(parent, state, sourceKey);
    },

    // The lock spans replay, provider requests and writes. Recheck the quote's
    // snapshot here so deletion or another export can never enlarge a purchase.
    run(expected, task) {
      return locked(async () => {
        const { key, total } = expected;
        validate(key, total);
        const parent = await root(true);
        const folder = await directory(parent, key, true);
        const state = await relatedWarnings(parent, await scan(folder, key, total), expected.sourceKey);
        if (!sameProgress(state, expected)) throw changed();
        // The exclusive lock also serializes key creation across documents.
        // Check persistence before the first request. Never replace a missing
        // key to regenerate audio we cannot decrypt.
        let deviceKey = await device.get();
        if (!deviceKey && !state.saved) {
          await device.set(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
          deviceKey = await device.get();
        }
        if (!deviceKey) throw invalid();
        return task({
          async load(index) {
            if (index === state.saved) return null;
            if (index > state.saved) throw invalid();
            const record = await read(folder, index, key);
            const { file, iv } = record;
            if (!file) throw invalid();
            const bytes = await file.slice(HEADER).arrayBuffer();
            try {
              const data = await crypto.subtle.decrypt(cipher(key, index, iv, record), deviceKey, bytes);
              return record.v === 2 ? unpackClip(data, record) : new Float32Array(data);
            }
            catch { throw invalid(); }
          },
          async mark(index) {
            if (index !== state.saved) throw changed();
            await write(folder, index, { key, index, pending: crypto.randomUUID(),
              ...(state.sourceKey && state.sourceKey !== key && { sourceKey: state.sourceKey }) });
          },
          async save(index, samples, ms) {
            if (index !== state.saved || !(samples instanceof Float32Array) || !samples.length) throw invalid();
            const iv = Array.from(crypto.getRandomValues(new Uint8Array(12)));
            const { data, count, step } = packClip(samples);
            const record = { key, index, iv, bytes: data.byteLength, ms, v: 2, count, step };
            const encrypted = await crypto.subtle.encrypt(cipher(key, index, iv, record), deviceKey, data);
            await write(folder, index, record, encrypted);
            state.saved++;
          },
        });
      });
    },

    removeChapter(expected) {
      return locked(async () => {
        const { key, total } = expected;
        validate(key, total);
        const parent = await root(false);
        const folder = parent && await directory(parent, key);
        if (!folder) return;
        let current;
        try { current = await relatedWarnings(parent, await scan(folder, key, total), expected.sourceKey); }
        catch (error) {
          if (!expected.damaged || error.code !== 'checkpoint-invalid') throw error;
        }
        if (current && !sameProgress(current, expected)) throw changed();
        await parent.removeEntry(key, { recursive: true });
      });
    },

    // Called only after the final tagged chapter has been verified in the
    // chosen folder. Never delete another attempt's unfinished work.
    commit(key, total) {
      return locked(async () => {
        const state = await this.inspect(key, total);
        if (state.saved !== total) return;
        await (await root(false)).removeEntry(key, { recursive: true });
      });
    },
    // Return the next expiry so idle profiles need no periodic wake-ups.
    clear(all = false) {
      return locked(async () => {
        const parent = await root(false);
        if (!parent) return;
        const remove = [];
        let next;
        for await (const [name, folder] of parent.entries()) {
          let last = 0;
          if (!all && folder.kind === 'directory') {
            for await (const file of folder.values()) last = Math.max(last, (await file.getFile()).lastModified);
          }
          if (!last || last + BOOK_TTL <= now()) remove.push(name);
          else next = Math.min(next ?? Infinity, last + BOOK_TTL);
        }
        for (const name of remove) await parent.removeEntry(name, { recursive: true });
        return next;
      });
    },
  };
}

export const estimatedClipBytes = (seconds, clips) =>
  Math.ceil(seconds * EXPORT_SAMPLE_RATE) * Int16Array.BYTES_PER_ELEMENT + clips * (HEADER + 16);
