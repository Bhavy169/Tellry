import { chunkLimits, readingClips } from './chunks.js';
import { applySpeechRulesToChunk } from './speech-rules.js';
import { languageReader } from './language-reading.js';
import { quoteTerms } from './export-quote.js';
import { speechFields } from './settings.js';

// Recalculate each requested track independently before starting it. Bind the
// approval to the spoken content, local language routes and exact pricing.
export async function trackIdentity(settings, clips, quote) {
  const input = JSON.stringify([settings.engine, speechFields(settings), quote.contentId, clips]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return { fingerprint: Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join(''), terms: quoteTerms(quote) };
}

export async function bookClips(sentences, chapters, settings, multilingual, storage, end = sentences.length) {
  const route = multilingual ? await languageReader(storage) : null;
  const limits = chunkLimits(settings);
  const tracks = [];
  for (let n = 0; n < chapters.length; n++) {
    const { index, title } = chapters[n];
    const stop = chapters[n + 1]?.index ?? end;
    const clips = [];
    let group = [], choice;
    function flush() {
      for (const { text, newBlock, start } of readingClips(group, limits)) {
        clips.push({ text, newBlock: newBlock || (start === 0 && clips.length > 0), ...(choice && { choice }) });
      }
      group = [];
    }
    for (let i = index; i < stop; i++) {
      const s = sentences[i];
      const lang = route && await route(sentences, i, s.pageLang);
      if (lang && choice !== lang.choice) {
        flush();
        choice = lang.choice;
      }
      const rules = settings.speechRules;
      const text = applySpeechRulesToChunk(sentences, i, i, lang?.rules.length
        ? { ...rules, replacements: [...lang.rules, ...(rules?.replacements ?? [])] } : rules);
      if (text.trim()) group.push({ text, blockIndex: s.blockIndex });
    }
    flush();
    if (clips.length) tracks.push({ index, title, clips });
  }
  return tracks;
}
