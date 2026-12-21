// A folder in Chrome's private file system: snapshots of files, and an atomic close.
export function directory() {
  const items = new Map();
  const missing = () => { throw new DOMException('Missing', 'NotFoundError'); };
  return {
    kind: 'directory', items,
    keys: () => items.keys(), entries: () => items.entries(), values: () => items.values(),
    async getDirectoryHandle(name, { create } = {}) {
      if (create && !items.has(name)) items.set(name, directory());
      return items.get(name) ?? missing();
    },
    async getFileHandle(name, { create } = {}) {
      if (create && !items.has(name)) {
        const handle = {
          kind: 'file', file: new File([], name),
          getFile: async () => handle.file,
          async createWritable() {
            const parts = [];
            return {
              async write(part) { parts.push(part); },
              async close() { handle.file = new File(parts, name); },
              async abort() {},
            };
          },
        };
        items.set(name, handle);
      }
      return items.get(name) ?? missing();
    },
    async removeEntry(name) { if (!items.delete(name)) missing(); },
  };
}

/** Web Locks for one origin: shared and exclusive, waiting or `ifAvailable`. */
export function fakeLocks() {
  const held = new Map(); // name -> { exclusive, count }
  return {
    async request(name, options, fn = options) {
      const { mode = 'exclusive', ifAvailable = false } = fn === options ? {} : options;
      const free = () => !held.has(name) || (mode === 'shared' && !held.get(name).exclusive);
      while (!free()) {
        if (ifAvailable) return fn(null);
        await new Promise(resolve => setTimeout(resolve));
      }
      const lock = held.get(name) ?? { exclusive: mode === 'exclusive', count: 0 };
      lock.count++;
      held.set(name, lock);
      try { return await fn({ name, mode }); } finally { if (!--lock.count) held.delete(name); }
    },
  };
}
