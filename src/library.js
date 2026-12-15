import { withLock } from './locks.js';
import { sealReading, openReading, isSealed, verifiedBatch, batchReader } from './reading-crypto.js';

// Saved explicitly, separate from automatic Recent positions. Never persist the
// transcript, file bytes or excerpts here. Optional Reader text lives in IndexedDB.
export const LIBRARY_KEY = 'listeningLibrary';
const PROGRESS_PREFIX = LIBRARY_KEY + ':';
const progressKey = id => PROGRESS_PREFIX + id;
const validId = id => typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);
export function progressId(key) {
  const id = key.startsWith(PROGRESS_PREFIX) && key.slice(PROGRESS_PREFIX.length);
  return validId(id) ? id : null;
}
export async function libraryId(key) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(data), n => n.toString(16).padStart(2, '0')).join('');
}

export function libraryLink(raw) {
  try {
    const url = new URL(raw);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 2048) return url.href;
  } catch { /* Reopen local files through Reader view. */ }
  return '';
}

// Metadata reads never migrate or request the Library lock. Offline copies and backup
// merges already hold it. Reject unreadable records before making any edits.
export async function libraryMetadata(storage) {
  return decodeMetadata((await storage.get(LIBRARY_KEY))[LIBRARY_KEY]);
}

async function decodeMetadata(stored) {
  if (stored === undefined) return [];
  let items;
  try {
    items = await openReading(LIBRARY_KEY, stored);
  } catch (error) {
    // Only a failed unlock of our own format can offer recovery. Keep the
    // exact record in memory so an old prompt cannot erase a replacement.
    if (isSealed(stored) && ['missing-key', 'decrypt-failed'].includes(error.code)) {
      error.unreadableLibrary = JSON.stringify(stored);
    }
    throw error;
  }
  const ids = new Set();
  if (!Array.isArray(items)) throw new Error('Cannot read the saved library.');
  for (const item of items) {
    if (!validId(item?.id) || ids.has(item.id) || !Array.isArray(item.marks) ||
        (!isSealed(stored) && typeof item.completed !== 'boolean')) throw new Error('Cannot read the saved library.');
    ids.add(item.id);
  }
  return items;
}

export function resetUnreadableLibrary(storage, snapshot, clearCopies) {
  return withLock(LIBRARY_KEY, async () => {
    try {
      await libraryMetadata(storage);
    } catch (error) {
      if (!snapshot || error.unreadableLibrary !== snapshot) throw error;
      const keys = storage.getKeys ? await storage.getKeys() : Object.keys(await storage.get());
      await clearCopies();
      await storage.remove([LIBRARY_KEY, ...keys.filter(progressId)]);
      return;
    }
    throw new Error('The library has changed. Check the saved items again.');
  });
}

// A complete record (legacy, new or imported) includes completed. Split it
// into metadata and a small independently authenticated position in one set.
// Existing split records pass through without touching their positions.
export async function writeLibrary(storage, items, removed) {
  const changes = {};
  const metadata = items.map(item => {
    if (!Object.hasOwn(item, 'completed')) return item;
    const { completed, anchor, progress, remaining, ...rest } = item;
    const key = progressKey(item.id);
    changes[key] = { completed, anchor, progress, remaining, updated: item.updated };
    return rest;
  });
  changes[LIBRARY_KEY] = metadata;
  // Even if interrupted before cleanup, no position survives removal.
  if (removed) changes[progressKey(removed)] = null;
  await storage.set(await verifiedBatch(changes));
  if (removed) await storage.remove(progressKey(removed));
}

export function migrateLibrary(storage) {
  return withLock(LIBRARY_KEY, async () => {
    const stored = (await storage.get(LIBRARY_KEY))[LIBRARY_KEY];
    if (stored === undefined || isSealed(stored)) return;
    await writeLibrary(storage, await decodeMetadata(stored));
  });
}

export async function openProgress(id, stored) {
  if (!isSealed(stored)) throw new Error('Cannot read saved progress.');
  return openReading(progressKey(id), stored);
}

export function applyProgress(item, place) {
  delete item.anchor;
  delete item.progress;
  delete item.remaining;
  const updated = Math.max(item.updated, place.updated);
  Object.assign(item, place, { updated });
}

async function loadProgress(storage, items, tolerateDamage = false) {
  const split = items.filter(item => !Object.hasOwn(item, 'completed'));
  if (!split.length) return;
  const records = await storage.get(split.map(item => progressKey(item.id)));
  const read = await batchReader();
  await Promise.all(split.map(async item => {
    const key = progressKey(item.id);
    try {
      const place = isSealed(records[key]) && await read(key, records[key]);
      if (!place || typeof place.completed !== 'boolean') throw new Error('Cannot read saved progress.');
      applyProgress(item, place);
    } catch (error) {
      if (!tolerateDamage) throw error;
      // A display/backup view only. Never write this placeholder back.
      item.progressUnavailable = true;
      item.completed = false;
    }
  }));
}

export function libraryItems(storage, { id, tolerateDamage = false } = {}) {
  return withLock(LIBRARY_KEY, async () => {
    const metadata = await libraryMetadata(storage);
    const items = id === undefined ? metadata : metadata.filter(item => item.id === id);
    await loadProgress(storage, items, tolerateDamage);
    return items.sort((a, b) => b.updated - a.updated);
  });
}

export function editLibrary(storage, id, action, data = {}) {
  return withLock(LIBRARY_KEY, async () => {
    if (!validId(id)) throw new Error('Invalid document.');
    if (action === 'completed') return changeProgress(storage, id, !!data.value, data.entry);
    const items = await libraryMetadata(storage);
    let item = items.find(i => i.id === id);
    if (!item) {
      if (action !== 'save' && (action !== 'bookmark' || data.markId)) return false;
      if (items.length >= 200) throw new Error('The library is full. Remove a saved item to add another.');
      item = { id, title: String(data.title || '').trim().slice(0, 200) || 'Untitled', url: libraryLink(data.url),
        favourite: false, completed: false, marks: [] };
      items.push(item);
    }
    switch (action) {
      case 'save': break;
      case 'keep': {
        if (item.url) throw new Error('Only imported documents can be kept offline.');
        // Reserve a visible, removable slot before keeping any text. Even if
        // the tab closes mid-write the entry can still be removed or repaired.
        const kept = item.offline;
        item.offline = true;
        await writeLibrary(storage, items);
        try { await data.write(); }
        catch (error) {
          if (!kept) {
            delete item.offline;
            await writeLibrary(storage, items);
          }
          throw error;
        }
        return true;
      }
      case 'discard':
      case 'remove':
        if (item.offline) await data.erase(id);
        delete item.offline;
        if (action === 'remove') items.splice(items.indexOf(item), 1);
        break;
      case 'collection':
        item.collection = String(data.collection || '').trim().slice(0, 60);
        if (!item.collection) delete item.collection;
        break;
      case 'favourite': item.favourite = !item.favourite; break;
      case 'unmark':
        item.marks = item.marks.filter(mark => mark.id !== data.markId);
        break;
      case 'bookmark': {
        const name = String(data.name || '').trim().slice(0, 80);
        const note = String(data.note || '').trim().slice(0, 1000);
        if (!name) throw new Error('Give this bookmark a name.');
        if (data.markId) {
          const mark = item.marks.find(m => m.id === data.markId);
          if (!mark) throw new Error('That bookmark was removed.');
          Object.assign(mark, { name, note });
        } else {
          if (items.reduce((n, i) => n + i.marks.length, 0) >= 500) throw new Error('Remove an old bookmark to add another.');
          if (!Number.isInteger(data.index) || data.index < 0 || !/^[a-z0-9]{1,12}$/.test(data.sentence)) throw new Error('Invalid bookmark.');
          item.marks.push({ id: crypto.randomUUID(), name, note, index: data.index, sentence: data.sentence });
          item.marks.sort((a, b) => a.index - b.index);
        }
        break;
      }
      default: throw new Error('Unknown library change.');
    }
    if (data.entry && (action === 'save' || action === 'bookmark')) {
      await loadProgress(storage, [item]);
      if (!item.completed) updatePlace(item, false, data.entry);
    }
    item.updated = Date.now();
    await writeLibrary(storage, items, action === 'remove' && id);
    return true;
  });
}

function updatePlace(place, completed, entry) {
  if (completed) {
    if (place.completed) return false;
    delete place.anchor;
    place.progress = 1;
    place.remaining = 0;
  } else if (entry) {
    if (!Number.isSafeInteger(entry.index) || entry.index < 0 || typeof entry.sentence !== 'string' ||
        !/^[a-z0-9]{1,12}$/.test(entry.sentence) || !Number.isFinite(entry.progress) ||
        entry.progress < 0 || entry.progress >= 1 || !Number.isInteger(entry.remaining) || entry.remaining < 0) return false;
    const remaining = Math.min(entry.remaining, 1e9);
    if (!place.completed && place.anchor?.index === entry.index && place.anchor.sentence === entry.sentence &&
        place.remaining === remaining && place.progress === entry.progress) return false;
    place.anchor = { index: entry.index, sentence: entry.sentence };
    place.progress = entry.progress;
    place.remaining = remaining;
  } else {
    if (!place.completed) return false;
    delete place.remaining;
    delete place.progress;
  }
  place.completed = completed;
  place.updated = Date.now();
  return true;
}

// Only a saved item has a position. Recheck under the same lock as deletion,
// even when a worker hasn't received the storage change yet.
async function changeProgress(storage, id, completed, entry) {
  const key = progressKey(id);
  const stored = (await storage.get(key))[key];
  if (stored === undefined) {
    // A real edit can precede the startup migration of an older profile.
    const items = await libraryMetadata(storage);
    const item = items.find(i => i.id === id);
    if (!item) return false;
    if (!Object.hasOwn(item, 'completed')) throw new Error('Cannot read saved progress.');
    if (!updatePlace(item, completed, entry)) return false;
    await writeLibrary(storage, items);
  } else {
    const place = await openProgress(id, stored);
    if (!place || !updatePlace(place, completed, entry)) return false;
    await storage.set({ [key]: await sealReading(key, place) });
  }
  return true;
}

export function libraryProgress(storage, key, completed, entry) {
  return withLock(LIBRARY_KEY, async () => changeProgress(storage, await libraryId(key), completed, entry));
}

// In the service worker, avoid loading the whole library for every position
// update on an unsaved page. Never cache titles, addresses or notes here.
export function progressWriter(storage, changes) {
  let ids, pending;
  changes.addListener((delta, area) => {
    if (area === 'local' && delta[LIBRARY_KEY]) ids = undefined;
  });
  return (key, completed, entry) => {
    // Collapse queued seeks, never delay a lone update behind a timer. Pause,
    // stop and completion all wait for the actual storage write.
    if (!completed && entry && pending?.key === key) {
      pending.entry = entry;
      return pending.write;
    }
    const batch = { key, entry };
    pending = !completed && entry ? batch : null;
    batch.write = withLock(LIBRARY_KEY, async () => {
      // A lock can be granted synchronously. Include other seeks from the
      // same turn before taking the latest entry for this batch.
      await Promise.resolve();
      if (pending === batch) pending = null;
      const id = await libraryId(key);
      if (!ids) {
        ids = new Set((await libraryMetadata(storage)).map(item => item.id));
        if (!ids.has(id)) return false;
      } else if (!ids.has(id)) {
        // A save in another tab can precede its storage notification.
        const record = progressKey(id);
        if (!(await storage.get(record))[record]) return false;
        ids.add(id);
      }
      return changeProgress(storage, id, completed, batch.entry);
    });
    return batch.write;
  };
}

export function matchesLibrary(item, view, collection, query) {
  if (view === 'favourites' && !item.favourite || view === 'completed' && !item.completed ||
      view === 'unfinished' && item.completed || collection && item.collection !== collection) return false;
  const term = query.trim().toLowerCase();
  const matches = text => text?.toLowerCase().includes(term);
  return !term || matches(item.title) || matches(item.collection) || item.marks.some(m => matches(m.name) || matches(m.note));
}
