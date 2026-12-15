import { LIBRARY_KEY, libraryLink } from './library.js';
import { withLock } from './locks.js';

export const MAX_BACKUP_BYTES = 2 * 1024 * 1024;
const FORMAT = 'tellry-library';
const VERSION = 1;
const DOCUMENT_ID = /^[a-f0-9]{64}$/;
const BOOKMARK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function check(valid, message) {
  if (!valid) throw new Error(message);
}

function record(value) {
  check(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype,
    'Expected a library record.');
}

function boundedText(value, limit, field) {
  check(typeof value === 'string' && value.length <= limit && !value.includes('\0'),
    'Invalid ' + field + '. Use up to ' + limit + ' characters.');
  return value;
}

function unique(id, pattern, seen, field) {
  check(typeof id === 'string' && pattern.test(id), 'Invalid ' + field + ' ID.');
  check(!seen.has(id), 'Repeated ' + field + ' ID.');
  seen.add(id);
  return id;
}

function position(value) {
  record(value);
  const { index, sentence } = value;
  check(Number.isSafeInteger(index) && index >= 0 && typeof sentence === 'string' && /^[a-z0-9]{1,12}$/.test(sentence),
    'Invalid reading position.');
  return { index, sentence };
}

function bookmark(mark, ids) {
  const at = position(mark);
  const id = unique(mark.id, BOOKMARK_ID, ids, 'bookmark');
  const name = boundedText(mark.name, 80, 'bookmark name').trim();
  check(name, 'A bookmark needs a name.');
  return { id, name, note: boundedText(mark.note, 1000, 'bookmark note'), ...at };
}

function link(raw) {
  if (raw === '') return '';
  const error = 'Use an HTTP or HTTPS link without credentials, or leave the link empty.';
  // Reject ambiguous spellings before the URL parser repairs them.
  check(typeof raw === 'string' && raw.length <= 2048 && /^https?:\/\/[^/?#]/i.test(raw)
    && !/[\s\\\p{Cc}\p{Cf}]/u.test(raw) && !/^https?:\/\/[^/?#]*@/i.test(raw), error);
  const href = libraryLink(raw);
  check(href, error);
  const url = new URL(href);
  for (const params of [url.searchParams, new URLSearchParams(url.hash.slice(1).split('?').pop())]) {
    for (const key of params.keys()) {
      check(!/^(?:.*[-_])?(?:token|accessToken|refreshToken|idToken|apiKey|apiSecret|key|secret|password|passwd|auth|authorization|signature|sig)$/i.test(key), error);
    }
  }
  return href;
}

function limits(items, marks) {
  check(items <= 200 && marks <= 500, 'The library can hold up to 200 items and 500 bookmarks.');
}

// Always build fresh records, including nested positions. Never serialize a
// storage object directly, even when the backup was created on this device.
function sanitize(items) {
  check(Array.isArray(items), 'Expected a list of library items.');
  limits(items.length, 0);
  const documents = new Set();
  const bookmarks = new Set();
  return Array.from(items, item => {
    record(item);
    const id = unique(item.id, DOCUMENT_ID, documents, 'document');
    const title = boundedText(item.title, 200, 'title');
    check(title.trim(), 'A library item needs a title.');
    const { favourite, completed, updated } = item;
    check(typeof favourite === 'boolean' && typeof completed === 'boolean', 'Invalid library flags.');
    check(Number.isSafeInteger(updated) && updated >= 0 && updated <= 8.64e15, 'Invalid library date.');
    check(Array.isArray(item.marks), 'Expected a list of bookmarks.');
    limits(items.length, bookmarks.size + item.marks.length);
    const marks = Array.from(item.marks, mark => bookmark(mark, bookmarks)).sort((a, b) => a.index - b.index);
    const clean = { id, title, url: link(item.url), favourite, completed, updated, marks };
    if (Object.hasOwn(item, 'collection')) {
      clean.collection = boundedText(item.collection, 60, 'collection').trim();
    }
    if (Object.hasOwn(item, 'progress')) {
      const { progress } = item;
      check(Number.isFinite(progress) && progress >= 0 && progress <= 1, 'Invalid reading progress.');
      clean.progress = progress;
    }
    if (Object.hasOwn(item, 'remaining')) {
      const { remaining } = item;
      check(Number.isInteger(remaining) && remaining >= 0 && remaining <= 1e9, 'Invalid remaining time.');
      clean.remaining = remaining;
    }
    if (Object.hasOwn(item, 'anchor')) clean.anchor = position(item.anchor);
    return clean;
  });
}

function checkSize(text) {
  check(text.length <= MAX_BACKUP_BYTES && new TextEncoder().encode(text).length <= MAX_BACKUP_BYTES,
    'The library backup exceeds 2 MiB.');
}

// Check the canonical form as well as the original file. Normalizing URLs
// and escaping markup can increase the byte count.
function prepare(input) {
  const items = sanitize(input);
  const text = JSON.stringify({ format: FORMAT, version: VERSION, items }).replaceAll('<', '\\u003c');
  checkSize(text);
  return { items, text };
}

export function makeLibraryBackup(items) {
  // A single signed or private link must not prevent backing up other items.
  // Imports still check every supplied address before accepting any item.
  return prepare(items.map(item => {
    if (!item?.url) return item;
    try { link(item.url); return item; }
    catch { return { ...item, url: '' }; }
  })).text;
}

export function parseLibraryBackup(text) {
  check(typeof text === 'string', 'Expected a JSON library backup.');
  checkSize(text);
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error('The library backup is not valid JSON.'); }
  check(data?.format === FORMAT && data.version === VERSION, 'Unsupported Tellry library backup.');
  return prepare(data.items).items;
}

export function restoreLibrary(storage, items) {
  return withLock(LIBRARY_KEY, async () => {
    const incoming = prepare(items).items;
    // Read the unfiltered array so a malformed local record cannot silently
    // disappear during a merge. Keep local-only fields on existing records.
    const { [LIBRARY_KEY]: existing = [] } = await storage.get(LIBRARY_KEY);
    check(Array.isArray(existing), 'Cannot read the saved library.');
    limits(existing.length, 0);
    const ids = new Set();
    const marks = new Set();
    for (const item of existing) {
      check(Array.isArray(item?.marks), 'Cannot read saved bookmarks.');
      unique(item.id, DOCUMENT_ID, ids, 'document');
      limits(existing.length, marks.size + item.marks.length);
      for (const mark of item.marks) unique(mark?.id, BOOKMARK_ID, marks, 'bookmark');
    }
    const added = incoming.filter(item => !ids.has(item.id));
    if (!added.length) return 0;
    for (const item of added) {
      limits(existing.length + added.length, marks.size + item.marks.length);
      for (const mark of item.marks) unique(mark.id, BOOKMARK_ID, marks, 'bookmark');
    }
    await storage.set({ [LIBRARY_KEY]: existing.concat(added).sort((a, b) => b.updated - a.updated) });
    return added.length;
  });
}
