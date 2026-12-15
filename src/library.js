import { withLock } from './locks.js';

// Saved explicitly, separate from automatic Recent positions. Never persist the
// transcript, file bytes or excerpts here. Optional Reader text lives in IndexedDB.
export const LIBRARY_KEY = 'listeningLibrary';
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

export async function libraryItems(storage) {
  const items = (await storage.get(LIBRARY_KEY))[LIBRARY_KEY];
  return Array.isArray(items) ? items.filter(item => item && Array.isArray(item.marks)) : [];
}

export function editLibrary(storage, id, action, data = {}) {
  return withLock(LIBRARY_KEY, async () => {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid document.');
    const items = await libraryItems(storage);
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
        await storage.set({ [LIBRARY_KEY]: items });
        try { await data.write(); }
        catch (error) {
          if (!kept) {
            delete item.offline;
            await storage.set({ [LIBRARY_KEY]: items });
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
      case 'completed':
        if (item.completed === !!data.value && !data.entry) return false;
        item.completed = !!data.value;
        if (item.completed) {
          item.progress = 1;
          item.remaining = 0;
          delete item.anchor;
        } else if (!data.entry && item.progress === 1) {
          delete item.remaining;
          delete item.progress;
        }
        break;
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
    const entry = data.entry;
    if (entry && !item.completed && Number.isInteger(entry.index) && entry.index >= 0 &&
        /^[a-z0-9]{1,12}$/.test(entry.sentence) && Number.isFinite(entry.progress) &&
        entry.progress >= 0 && entry.progress < 1 && Number.isInteger(entry.remaining) && entry.remaining >= 0) {
      if (action === 'completed' && item.anchor?.index === entry.index &&
          item.anchor.sentence === entry.sentence && item.remaining === entry.remaining) return false;
      item.anchor = { index: entry.index, sentence: entry.sentence };
      item.progress = entry.progress;
      item.remaining = Math.min(entry.remaining, 1e9);
    }
    item.updated = Date.now();
    await storage.set({ [LIBRARY_KEY]: items.sort((a, b) => b.updated - a.updated) });
    return true;
  });
}

// Only an explicitly saved item changes state on completion or a new reading.
export function libraryProgress(storage, key, completed, entry, isSaved = () => true) {
  return withLock('tellry-library-progress', async () => {
    const id = await libraryId(key);
    if (!await isSaved(id)) return false;
    return editLibrary(storage, id, 'completed', { value: completed, entry });
  });
}

// In the service worker, avoid loading the whole library for every position
// update on an unsaved page. Never cache titles, addresses or notes here.
export function progressWriter(storage, changes) {
  let ids;
  const index = items => new Set(Array.isArray(items) ? items.map(item => item?.id) : []);
  changes.addListener((delta, area) => {
    if (area === 'local' && delta[LIBRARY_KEY]) ids = index(delta[LIBRARY_KEY].newValue);
  });
  async function isSaved(id) {
    if (!ids) {
      const items = await libraryItems(storage);
      ids ??= index(items);
    }
    return ids.has(id);
  }
  return (key, completed, entry) => libraryProgress(storage, key, completed, entry, isSaved);
}

export function matchesLibrary(item, view, collection, query) {
  if (view === 'favourites' && !item.favourite || view === 'completed' && !item.completed ||
      view === 'unfinished' && item.completed || collection && item.collection !== collection) return false;
  const term = query.trim().toLowerCase();
  const matches = text => text?.toLowerCase().includes(term);
  return !term || matches(item.title) || matches(item.collection) || item.marks.some(m => matches(m.name) || matches(m.note));
}
