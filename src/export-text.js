import { splitSentences } from './text.js';
import { MAX_EXPORT_CHARS } from './export-quote.js';

// Keep chapter identities in source coordinates. After an edit, a following
// chapter may start at a different sentence in the working copy.
export function exportText(original, chapters, edits = []) {
  const sections = chapters.length > 1 ? chapters : [{ index: 0, title: 'Entire document' }];
  const preview = [], sentences = [], offsets = new Map();
  const pending = new Map(edits.map(edit => [edit.index, edit]));
  let length = 0;
  for (const [i, { index, title }] of sections.entries()) {
    offsets.set(index, sentences.length);
    const part = original.slice(index, sections[i + 1]?.index);
    // Include the spoken row/column label in editable table cells. Retain
    // sentence-level language hints on paragraphs that did not change.
    const blocks = [];
    for (const s of part) {
      if (!blocks.length || blocks.at(-1).index !== s.blockIndex) blocks.push({ index: s.blockIndex, items: [] });
      blocks.at(-1).items.push(s);
    }
    const lines = blocks.map(block => block.items.map(s => {
      const label = s.speechLabel ? s.speechLabel.slice(0, 182) + ': ' : '';
      return (label + (s.text || '')).replace(/\s+/g, ' ').trim();
    }).join(' '));
    const text = lines.join('\n\n');
    preview.push({ index, title, text });
    const edit = pending.get(index);
    if (!edit) {
      for (const s of part) sentences.push(s);
      continue;
    }
    if (edit.original !== text || edit.title !== title) break;
    pending.delete(index);
    if (!edit.text.trim() || (length += edit.text.length) > MAX_EXPORT_CHARS) {
      throw new Error('Each edited chapter needs text. Keep edits under two million characters.');
    }
    const unchanged = new Map();
    for (let n = lines.length - 1; n >= 0; n--) {
      if (!unchanged.has(lines[n])) unchanged.set(lines[n], []);
      unchanged.get(lines[n]).push(n);
    }
    // Negative block numbers keep new paragraphs separate from source blocks.
    for (const line of edit.text.split(/\r?\n/)) {
      const paragraph = line.trim();
      if (!paragraph) continue;
      const originalBlock = unchanged.get(paragraph)?.pop();
      if (originalBlock != null) {
        for (const sentence of blocks[originalBlock].items) sentences.push(sentence);
        continue;
      }
      const blockIndex = -1 - sentences.length;
      const pageLang = part[0]?.pageLang;
      for (const { start, end } of splitSentences(paragraph, pageLang)) {
        const value = paragraph.slice(start, end).trim();
        if (value) sentences.push({ text: value, blockIndex, pageLang });
      }
    }
  }
  if (pending.size) throw new Error('The source changed. Reset the edits and review the page again.');
  return { sentences, preview, offsets };
}
