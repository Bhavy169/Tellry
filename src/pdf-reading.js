import { blocksFromLines, pdfSentences } from './pdf-text.js';
import { applySpeechRules } from './speech-rules.js';

export const PDF_DEFAULTS = { order: 'auto', margins: true, notes: false, references: false, citations: false };
export const PDF_ORIGINAL = { ...PDF_DEFAULTS, order: 'source', margins: false };

// Match a short line in the same margin on several pages. Normalise page
// counters only at the edges, so dates and chapter numbers inside titles stay distinct.
function marginKey({ text, y }, { y0, y1 }) {
  if (text.length > 120) return '';
  const pos = (y - y0) / (y1 - y0);
  const side = pos > 0.9 ? 'top' : pos < 0.09 ? 'bottom' : '';
  if (!side) return '';
  return side + text.toLowerCase().replace(/^\d+\s+|\s+\d+$/g, '').trim();
}

function recurring(layouts) {
  const counts = new Map();
  for (const { layout } of layouts) {
    const keys = new Set(layout.source.map(line => marginKey(line, layout)));
    for (const key of keys) if (key) counts.set(key, 1 + (counts.get(key) || 0));
  }
  return new Set([...counts].filter(([, n]) => n >= 3 && n >= layouts.length * 0.4).map(([key]) => key));
}

function footnotes(lines, layout) {
  const sizes = lines.map(line => line.height).sort((a, b) => a - b);
  const body = sizes[Math.floor(sizes.length / 2)];
  let note = false;
  return lines.filter(({ y, height, text }) => {
    if (height > body * 0.87 || y > layout.y0 + (layout.y1 - layout.y0) * 0.28) note = false;
    else if (/^(?:\d{1,3}[.)]?|[*†‡]|[¹²³⁴⁵⁶⁷⁸⁹])\s*\p{L}/u.test(text)) note = true;
    return !note;
  });
}

function sections(layout, order) {
  if (order === 'source') return [layout.source];
  if (order === 'columns' && layout.columns) return layout.columns;
  return layout.auto || [layout.source];
}

export function arrangePdf(layouts, choices = PDF_DEFAULTS) {
  const hidden = choices.margins ? recurring(layouts) : new Set();
  let bibliography = false;
  const emptyPageNumbers = [];
  const pages = layouts.map(({ page, label, layout }, index) => {
    if (!blocksFromLines(layout.source).length) emptyPageNumbers.push(page);
    const blocks = [];
    for (let lines of sections(layout, choices.order)) {
      const body = lines.filter(line => !hidden.has(marginKey(line, layout)));
      if (body.length) lines = body;
      if (choices.notes) lines = footnotes(lines, layout);
      if (choices.references) {
        lines = lines.filter(({ text }) => {
          if (/^(?:appendix|appendices|supplementary material)\b/i.test(text)) bibliography = false;
          if (index >= Math.floor(layouts.length / 2) && /^(?:references|bibliography|works cited)\s*:?\s*$/i.test(text)) bibliography = true;
          return !bibliography;
        });
      }
      for (const block of blocksFromLines(lines, { pageNumbers: !choices.margins })) {
        const text = choices.citations ? applySpeechRules(block, { skipCitations: true }) : block;
        if (text) blocks.push(text);
      }
    }
    return { page, label, blocks };
  });
  return { sentences: pdfSentences(pages), emptyPageNumbers };
}
