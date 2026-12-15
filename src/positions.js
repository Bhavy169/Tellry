// Remembers where reading stopped on each page, so pressing Play there again resumes from it.
// Only a short fingerprint of the sentence is stored unless optional metadata (for Continue
// Listening in the side panel) is passed explicitly.

import { pageIdentity } from './page-identity.js';
import { openReading, sealReading, isSealed, verifiedReading } from './reading-crypto.js';
import { withLock } from './locks.js';

export const POSITIONS_KEY = 'positions';
const STORAGE_KEY = POSITIONS_KEY;
export const HISTORY_KEY = 'rememberReading';
const LOCK = 'tellry-positions';
const MAX_PAGES = 200;
const MAX_TITLE_CHARS = 200;
const MAX_URL_CHARS = 2048;

const defaultStorage = () => globalThis.chrome?.storage?.local ?? null;
const isStorage = (value) => !!value && typeof value === 'object' && typeof value.get === 'function';
const safeHttpUrl = (value) => {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().slice(0, MAX_URL_CHARS);
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
};

/** The page a position belongs to, or the book on Kindle. */
export function pageKey(location, kindleBook) {
  return kindleBook ? `kindle:${kindleBook}` : pageIdentity(location);
}

/** Short, stable fingerprint of a sentence that ignores case, spacing and punctuation. */
export function fingerprint(text) {
  const normalized = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  // cyrb53: a small, fast 53-bit string hash.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/**
 * Index of the saved sentence in `sentences`, or -1. Matches the fingerprint, preferring the
 * occurrence nearest the saved index; with `allowIndex`, falls back to the saved index itself.
 */
export function findPosition(sentences, saved, { allowIndex = false } = {}) {
  if (!saved) return -1;
  let best = -1;
  sentences.forEach((sentence, index) => {
    if (fingerprint(sentence.text) !== saved.sentence) return;
    if (best < 0 || Math.abs(index - saved.index) < Math.abs(best - saved.index)) best = index;
  });
  if (best >= 0) return best;
  return allowIndex && saved.index < sentences.length ? saved.index : -1;
}

// Keep the page's exact identity for matching, without saving signed links or
// credentials as reopenable URLs. Distinct queries and Gmail routes stay distinct.
function sensitive(address) {
  if (typeof address !== 'string' || !/^https?:\/\//i.test(address)) return false;
  try {
    const u = new URL(address);
    return !!(u.username || u.password || /(?:^|[?&#;])(?:[a-z0-9_.-]*?(?:token|signature|secret|credential|password|auth|api[_-]?key)|sig|code|key|resourcekey|session(?:id)?|jwt|x-amz-[^=]+)=/i.test(
      '?' + [...u.searchParams.keys()].map(key => key + '=').join('&') + u.hash));
  } catch { return true; }
}

async function positionId(key) {
  if (!sensitive(key)) return key;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return 'private:' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
function cleanEntry(entry) {
  const { url, ...rest } = entry;
  return url && !sensitive(url) ? { ...rest, url } : rest;
}

async function legacyEntries(stored) {
  const result = Object.create(null);
  for (const [key, entry] of Object.entries(stored || {})) {
    if (entry && typeof entry === 'object') result[await positionId(key)] = cleanEntry(entry);
  }
  return result;
}

async function readAll(storage, snapshot) {
  const stored = (snapshot ?? await storage.get(STORAGE_KEY))[STORAGE_KEY];
  if (!stored) return Object.create(null);
  if (!isSealed(stored)) return legacyEntries(await openReading(STORAGE_KEY, stored));
  return Object.assign(Object.create(null), await openReading(STORAGE_KEY, stored));
}

export function migratePositions(storage) {
  return withLock(LOCK, async () => {
    const raw = (await storage.get(STORAGE_KEY))[STORAGE_KEY];
    if (!raw || isSealed(raw)) return;
    const entries = await legacyEntries(await openReading(STORAGE_KEY, raw));
    await storage.set({ [STORAGE_KEY]: await verifiedReading(STORAGE_KEY, entries) });
  });
}

export async function loadPosition(storage, key, automatic = false) {
  // An upgrade can still resume existing positions until the user opts out.
  if (automatic && (await storage.get(HISTORY_KEY))[HISTORY_KEY] === false) return null;
  return (await readAll(storage))[await positionId(key)] || null;
}

const pendingPositions = new WeakMap();
export function historyChoice(storage, enabled) {
  pendingPositions.delete(storage);
  return withLock(LOCK, () => storage.set({ [HISTORY_KEY]: !!enabled }));
}

export function clearHistory(storage) {
  pendingPositions.delete(storage);
  return withLock(LOCK, () => storage.remove(STORAGE_KEY));
}

/**
 * Saves where reading stopped on `key`. When optional `meta` is supplied, also records
 * `{ title, url, sentenceIndex, sentenceCount, updatedAt }` for Continue Listening (never storing
 * page body text on disk).
 */
export function positionEntry(sentences, index, meta = null) {
  const now = Date.now();
  const entry = { sentence: fingerprint(sentences[index].text), index, time: now };
  if (meta && typeof meta === 'object') {
    const updatedAt = Number.isFinite(meta.updatedAt) && meta.updatedAt >= 0 ? meta.updatedAt : now;
    entry.time = updatedAt;
    entry.updatedAt = updatedAt;
    entry.sentenceIndex = Number.isInteger(meta.sentenceIndex) && meta.sentenceIndex >= 0 ? meta.sentenceIndex : index;
    const count = Number.isInteger(meta.sentenceCount) && meta.sentenceCount > 0
      ? meta.sentenceCount
      : (Array.isArray(sentences) && sentences.length > 0 ? sentences.length : null);
    if (count !== null) entry.sentenceCount = count;
    const title = typeof meta.title === 'string' ? meta.title.trim().slice(0, MAX_TITLE_CHARS) : '';
    if (title) entry.title = title;
    const url = safeHttpUrl(meta.url);
    if (url) entry.url = url;
  }
  return entry;
}

// Different web origins cannot share a Web Lock. Content scripts send just the
// fingerprint and metadata to the worker. It and the side panel share this lock.
export function writePosition(storage, key, entry, automatic = false) {
  const previous = pendingPositions.get(storage);
  const mergeable = automatic && entry !== null;
  if (mergeable && previous?.key === key) {
    previous.entry = entry;
    return previous.write;
  }
  const batch = { key, entry };
  if (mergeable) pendingPositions.set(storage, batch);
  else pendingPositions.delete(storage);
  batch.write = withLock(LOCK, async () => {
    await Promise.resolve();
    if (pendingPositions.get(storage) === batch) pendingPositions.delete(storage);
    entry = batch.entry;
    if (automatic && entry !== null && (await storage.get(HISTORY_KEY))[HISTORY_KEY] !== true) return false;
    key = await positionId(key);
    const snapshot = await storage.get(STORAGE_KEY);
    const all = await readAll(storage, snapshot);
    if (entry === null) {
      if (!Object.hasOwn(all, key)) return false;
      delete all[key];
    } else {
      all[key] = cleanEntry(entry);
      const keys = Object.keys(all).sort((a, b) => (all[b]?.updatedAt ?? all[b]?.time ?? 0) - (all[a]?.updatedAt ?? all[a]?.time ?? 0));
      for (const old of keys.slice(MAX_PAGES)) delete all[old];
    }
    const seal = snapshot[STORAGE_KEY] && !isSealed(snapshot[STORAGE_KEY]) ? verifiedReading : sealReading;
    await storage.set({ [STORAGE_KEY]: await seal(STORAGE_KEY, all) });
    return true;
  });
  return batch.write;
}

export function savePosition(storage, key, sentences, index, meta = null) {
  return writePosition(storage, key, positionEntry(sentences, index, meta));
}

export function clearPosition(storage, key) {
  return writePosition(storage, key, null);
}

/**
 * Lists recent saved positions, newest first (at most `limit`, default 12).
 * Accepts `listRecentPositions(limit)` (using chrome.storage.local) or `listRecentPositions(storage, limit)`.
 */
export async function listRecentPositions(storageOrLimit = 12, maybeLimit = 12) {
  const hasStorage = isStorage(storageOrLimit);
  const storage = hasStorage ? storageOrLimit : defaultStorage();
  const rawLimit = hasStorage ? maybeLimit : storageOrLimit;
  const limit = rawLimit === undefined ? 12 : Math.max(0, Math.floor(Number(rawLimit) || 0));
  if (!storage || limit === 0) return [];
  const all = await readAll(storage);
  const items = [];
  for (const [key, entry] of Object.entries(all)) {
    if (!entry || typeof entry !== 'object') continue;
    const sentenceIndex = Number.isInteger(entry.sentenceIndex) && entry.sentenceIndex >= 0
      ? entry.sentenceIndex
      : (Number.isInteger(entry.index) && entry.index >= 0 ? entry.index : -1);
    if (sentenceIndex < 0) continue;
    const sentenceCount = Number.isInteger(entry.sentenceCount) && entry.sentenceCount > 0 ? entry.sentenceCount : null;
    const updatedAt = Number.isFinite(entry.updatedAt) ? entry.updatedAt : (Number.isFinite(entry.time) ? entry.time : 0);
    const url = safeHttpUrl(entry.url) || safeHttpUrl(key);
    const title = typeof entry.title === 'string' ? entry.title.trim() : '';
    const progress = sentenceCount
      ? Math.min(100, Math.max(0, Math.round(((Math.min(sentenceIndex, sentenceCount - 1) + 1) / sentenceCount) * 100)))
      : null;
    items.push({ key, title, url, sentenceIndex, sentenceCount, updatedAt, time: updatedAt, progress });
  }
  items.sort((a, b) => b.updatedAt - a.updatedAt);
  return items.slice(0, limit);
}

/**
 * Removes a saved reading position by `key`. Returns whether an entry was removed.
 * Accepts `removePosition(key)` (using chrome.storage.local) or `removePosition(storage, key)`.
 */
export async function removePosition(storageOrKey, maybeKey) {
  const hasStorage = isStorage(storageOrKey);
  const storage = hasStorage ? storageOrKey : defaultStorage();
  const key = hasStorage ? maybeKey : storageOrKey;
  if (!storage || typeof key !== 'string' || !key) return false;
  return clearPosition(storage, key);
}
