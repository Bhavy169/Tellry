// A draft is opt-in, tied to the exact original text and chapter boundaries.
// No URLs, tab ids, quotes, consent, audio or file handles. Only the document
// fingerprint and a random revision are needed before unlocking a record.
import { idbValue } from './idb-kv.js';
import { isSealed, openReading, verifiedReading } from './reading-crypto.js';
import { withLock } from './locks.js';
import { MAX_EXPORT_CHARS } from './export-quote.js';

const KEY = 'export-drafts-v1';
const stale = () => Object.assign(Error('The saved draft changed. Reopen the editor before trying again.'), { code: 'draft-changed' });
const invalid = () => Object.assign(Error('The saved draft could not be read.'), { code: 'draft-unreadable' });

export async function draftId(preview, chapter) {
  const data = JSON.stringify([chapter?.index ?? null, preview.map(({ index, title, text }) => [index, title, text])]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function validate(edits) {
  let length = 0;
  const seen = new Set();
  if (!Array.isArray(edits) || !edits.length) throw invalid();
  for (const { index, text } of edits) {
    if (!Number.isSafeInteger(index) || index < 0 || seen.has(index) || typeof text !== 'string' ||
        !text.trim() || (length += text.length) > MAX_EXPORT_CHARS) throw invalid();
    seen.add(index);
  }
}

export function exportDrafts(store = idbValue(KEY)) {
  const all = async () => {
    const saved = await store.get();
    if (saved === undefined) return {};
    if (!saved || typeof saved !== 'object' || Array.isArray(saved) ||
        Object.keys(saved).some(id => !/^[a-f0-9]{64}$/.test(id))) throw invalid();
    return saved;
  };
  const revision = record => record === undefined ? null : record?.revision || 'unreadable';
  const purpose = (id, rev) => KEY + ':' + id + ':' + rev;
  async function read(id, record) {
    if (!isSealed(record?.sealed)) throw invalid();
    const value = await openReading(purpose(id, record.revision), record.sealed);
    validate(value.edits);
    return { ...value, id, revision: record.revision };
  }
  // Serialize the final read/check/write across settings tabs. Never replace a
  // newer revision, including one saved while another tab was encrypting.
  function update(id, expected, next) {
    return withLock(KEY, async () => {
      const records = await all();
      if (revision(records[id]) !== expected) throw stale();
      if (next) {
        if (records[id] !== undefined) await read(id, records[id]);
        records[id] = next;
      } else delete records[id];
      await store.set(records);
    });
  }
  return {
    async revision(id) { return revision((await all())[id]); },
    async load(id, expected) {
      const record = (await all())[id];
      if (!record || revision(record) !== expected) throw stale();
      return read(id, record);
    },
    async save(id, expected, title, changes) {
      if (!/^[a-f0-9]{64}$/.test(id)) throw invalid();
      const edits = changes.map(({ index, text }) => ({ index, text }));
      validate(edits);
      const rev = crypto.randomUUID();
      const value = { title: title.slice(0, 200), savedAt: Date.now(), edits };
      const sealed = await verifiedReading(purpose(id, rev), value);
      await update(id, expected, { revision: rev, sealed });
      return rev;
    },
    async list() {
      const result = [];
      for (const [id, record] of Object.entries(await all())) {
        try {
          const { title, savedAt, revision } = await read(id, record);
          result.push({ id, revision, title, savedAt });
        } catch {
          result.push({ id, revision: revision(record), unreadable: true });
        }
      }
      return result.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    },
    remove: (id, expected) => update(id, expected, null),
  };
}
