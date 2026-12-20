import { MAX_EXPORT_CHARS } from './export-quote.js';

// All operations, including a whole-book replacement, undo in one step.
// Retain only changed spans. Never keep history outside this editor session.
function span(before, after, chapter) {
  let start = 0, end = 0;
  const length = Math.min(before.length, after.length);
  while (start < length && before[start] === after[start]) start++;
  while (end < length - start && before[before.length - end - 1] === after[after.length - end - 1]) end++;
  return { chapter, start, old: before.slice(start, before.length - end), next: after.slice(start, after.length - end) };
}

export function editSession(sections) {
  const texts = sections.map(s => s.edit ?? s.text);
  const history = [];
  let cursor = 0, retained = 0;

  function change(entries, typing = false) {
    const patches = [];
    let size = 0;
    for (const [chapter, text] of entries) {
      if (texts[chapter] === text) continue;
      const patch = span(texts[chapter], text, chapter);
      patches.push(patch);
      size += patch.old.length + patch.next.length;
    }
    if (!patches.length) return;
    for (const [chapter, text] of entries) texts[chapter] = text;
    for (const item of history.splice(cursor)) retained -= item.size;
    const last = history.at(-1);
    const a = last?.patches[0], b = patches[0];
    const now = Date.now();
    retained += size;
    if (typing && last?.typing && now - last.now < 800 && a.chapter === b.chapter &&
        !a.old && !b.old && a.start + a.next.length === b.start) {
      a.next += b.next;
      last.now = now;
      last.size += size;
    } else {
      history.push({ patches, size, typing, now });
    }
    while (history.length > 1 && (history.length > 100 || retained > MAX_EXPORT_CHARS * 2)) retained -= history.shift().size;
    cursor = history.length;
  }

  function move(redo) {
    if (redo ? cursor >= history.length : cursor === 0) return;
    const { patches } = history[redo ? cursor++ : --cursor];
    for (const { chapter, start, old, next } of patches) {
      const text = texts[chapter];
      texts[chapter] = text.slice(0, start) + (redo ? next : old) + text.slice(start + (redo ? old : next).length);
    }
    const first = patches[0];
    return { chapter: first.chapter, start: first.start, length: (redo ? first.next : first.old).length };
  }

  function edits() {
    const result = [];
    let length = 0;
    for (const [i, text] of texts.entries()) {
      const section = sections[i];
      if (section.text === text) continue;
      if (!text.trim()) throw Error('Each chapter needs text. Restore the original or enter some text.');
      if ((length += text.length) > MAX_EXPORT_CHARS) throw Error('Keep edited chapters under two million characters in total.');
      result.push({ index: section.index, title: section.title, original: section.text, text });
    }
    return result;
  }

  // Keep counts per chapter, not every match. After a single replacement
  // continue past the inserted text, even if it contains the search term.
  function search({ term, matchCase, only }, ordinal = 0, after) {
    if (!term) return { count: 0 };
    const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'gu' : 'giu');
    let count = 0, match, first, last;
    const hits = [];
    for (const [chapter, text] of texts.entries()) {
      if (only != null && only !== chapter) continue;
      let n = 0, found;
      while ((found = pattern.exec(text))) {
        const start = found.index;
        last = { chapter, start, length: found[0].length, ordinal: count };
        if (!count) first = last;
        if (after ? chapter > after.chapter || (chapter === after.chapter && start >= after.start + after.length)
          : count === ordinal) match ??= last;
        n++;
        count++;
      }
      if (n) hits.push({ chapter, n });
    }
    return { count, match: match ?? (ordinal < 0 ? last : first), pattern, hits };
  }

  function replace(options, ordinal, replacement, all) {
    const { count, match, pattern, hits } = search(options, ordinal);
    if (!count) return { replaced: 0 };
    const entries = [];
    let size = 0;
    const targets = new Set(all ? hits.map(hit => hit.chapter) : [match.chapter]);
    for (const [chapter, text] of texts.entries()) {
      if (!targets.has(chapter) && text !== sections[chapter].text) size += text.length;
    }
    for (const { chapter, n } of hits) {
      if (!all && chapter !== match.chapter) continue;
      const text = texts[chapter];
      // Check before allocating a potentially enormous repeated replacement.
      size += text.length + (all ? n : 1) * (replacement.length - match.length);
      if (size > MAX_EXPORT_CHARS) throw Error('Replacement too long. Try a shorter replacement or fewer chapters.');
      const result = all ? text.replace(pattern, () => replacement)
        : text.slice(0, match.start) + replacement + text.slice(match.start + match.length);
      if (!result.trim()) throw Error('That would leave a chapter empty. No text was changed.');
      entries.push([chapter, result]);
    }
    change(entries);
    return { replaced: all ? count : 1, inserted: { chapter: match.chapter, start: match.start, length: replacement.length } };
  }

  return {
    texts, edits, search, replace, change, move,
    get canUndo() { return cursor > 0; },
    get canRedo() { return cursor < history.length; },
  };
}
