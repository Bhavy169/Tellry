import { isReaderDocId } from './reader-doc.js';
import { verifiedReading, openReading, isSealed } from './reading-crypto.js';
import { documentChoices } from './document-speech.js';

export function documentPreferences(storage, doc, contentKey) {
  const id = doc.url ? doc.id : contentKey;
  if (!isReaderDocId(id)) throw new Error('Missing document identity.');
  const key = 'documentSpeech:' + (doc.url ? 'page:' : 'text:') + id;
  return {
    async load() {
      const stored = (await storage.get(key))[key];
      if (stored === undefined) return null;
      const choices = isSealed(stored) && documentChoices(await openReading(key, stored));
      if (!choices) throw new Error('Invalid document preferences.');
      return choices;
    },
    async save(raw) {
      const choices = documentChoices(raw);
      if (!choices) throw new Error('Invalid document preferences.');
      await storage.set({ [key]: await verifiedReading(key, choices) });
    },
    forget: () => storage.remove(key),
  };
}
