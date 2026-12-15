import { withLock } from './locks.js';

// Saved explicitly, separate from automatic Recent positions. Never persist the
// transcript, file bytes or even excerpts as default names for bookmarks.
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
      item = { id, title: String(data.title || 'Untitled').slice(0, 200), url: libraryLink(data.url),
        favourite: false, completed: false, marks: [] };
      items.push(item);
    }
    switch (action) {
      case 'save': break;
      case 'remove': items.splice(items.indexOf(item), 1); break;
      case 'favourite': item.favourite = !item.favourite; break;
      case 'completed':
        if (item.completed === !!data.value) return false;
        item.completed = !!data.value;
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
    item.updated = Date.now();
    await storage.set({ [LIBRARY_KEY]: items.sort((a, b) => b.updated - a.updated) });
    return true;
  });
}

// Only an explicitly saved item changes state on completion or a new reading.
export function libraryProgress(storage, key, completed) {
  return withLock('tellry-library-progress', async () => {
    const id = await libraryId(key);
    return editLibrary(storage, id, 'completed', { value: completed });
  });
}
