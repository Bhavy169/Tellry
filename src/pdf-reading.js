import { blocksFromLines, pdfSentences, recurringMargins, withoutMargins } from './pdf-text.js';
import { applySpeechRules } from './speech-rules.js';

export const PDF_DEFAULTS = { order: 'auto', margins: true, notes: false, references: false, citations: false };
export const PDF_ORIGINAL = { ...PDF_DEFAULTS, order: 'source', margins: false };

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
  const hidden = choices.margins ? recurringMargins(layouts) : new Set();
  let bibliography = false;
  const emptyPageNumbers = [];
  const pages = layouts.map(({ page, label, layout }, index) => {
    if (!blocksFromLines(layout.source).length) emptyPageNumbers.push(page);
    const blocks = [];
    for (let lines of withoutMargins(sections(layout, choices.order), layout, hidden)) {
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
