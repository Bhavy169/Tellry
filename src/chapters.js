// Follow reading order, including selections and frames. Never scan the rest of the page.
import { listeningTimes } from './listening.js';

const MARKERS = 'h1,h2,h3,h4,h5,h6,[data-tellry-page],[data-tellry-chapter]';

function label(text) {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length <= 120 ? clean : clean.slice(0, 119).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…';
}

function positive(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

// Use the same text as playback. Reading the entire heading's textContent
// would put hidden answers and skipped controls back into filenames and tags.
function headingLabel(marker, sentences, index) {
  let text = '';
  for (let i = index; i < sentences.length && text.length <= 120; i++) {
    const sentence = sentences[i];
    const node = sentence.range?.startContainer ?? sentence.el;
    if (i !== index && (!node || !marker.contains?.(node))) break;
    const part = sentence.text ?? sentence.range?.toString();
    if (part) text += (text ? ' ' : '') + part;
  }
  return label(text);
}

/** Sorted chapter starts in the supplied full sentence array, or [] for unstructured text. */
export function chaptersOf(sentences) {
  const chapters = [];
  const headings = new Set();
  const pageStarts = new Set();
  let namedChapters = 0;
  let previous = null;
  let chapter = 0;
  let page = 0;
  let openingTitle = '';
  for (let index = 0; index < sentences.length; index++) {
    const sentence = sentences[index];
    const start = sentence?.range?.startContainer;
    const el = (start?.nodeType === 1 ? start : start?.parentElement) ?? sentence?.el;
    if (!el || el === previous) continue;
    previous = el;
    const marker = el.closest?.(MARKERS) ?? el;
    if (marker.dataset?.tellryTitle !== undefined) {
      if (!index) openingTitle = headingLabel(marker, sentences, index);
      continue;
    }
    const nextPage = positive(marker.dataset?.tellryPage);
    const nextChapter = positive(marker.dataset?.tellryChapter);
    let title = '';
    if (nextPage && nextPage !== page) title = `Page ${nextPage}`;
    else if (nextChapter && nextChapter !== chapter) title = `Chapter ${nextChapter}`;
    page = nextPage;
    chapter = nextChapter;
    if (/^h[1-6]$/i.test(marker.tagName) && !headings.has(marker)) {
      headings.add(marker);
      title = headingLabel(marker, sentences, index) || title;
    }
    // Prefer standalone chapter labels to page numbers in scanned books.
    // Never infer a heading from a sentence inside a paragraph.
    const line = sentence.text?.trim();
    const standalone = line && line.length <= 120 &&
      (index === 0 || sentence.blockIndex !== sentences[index - 1].blockIndex) &&
      /^(?:chapter|part|book|section)\s+(?:\d{1,4}|[ivxlcdm]{1,8}|one|two|three|four|five|six|seven|eight|nine|ten)(?:\.|\s*[:–—-]\s*[^.!?]+)?$/i.test(line) &&
      (index + 1 === sentences.length || sentence.blockIndex !== sentences[index + 1].blockIndex);
    if (standalone) title = label(line);
    if (!title) continue;
    if (nextPage && title === `Page ${nextPage}`) pageStarts.add(index);
    else namedChapters++;
    // Preserve actual indexes even when Reader prepends a spoken document title.
    if (!chapters.length && index > 0) chapters.push({ index: 0, title: openingTitle || 'Beginning' });
    chapters.push({ index, title });
  }
  if (namedChapters >= 2 && pageStarts.size) {
    return chapters.filter(item => item.index === 0 || !pageStarts.has(item.index));
  }
  // Split long unstructured readings only at paragraph breaks. Base boundaries
  // on 1x listening time so changing speed keeps navigation and exports aligned.
  if (sentences.length && chapters.length <= 1) {
    const times = listeningTimes(sentences);
    let start = 0;
    for (let i = 1; i < sentences.length && times.at(-1) - times[i] >= 120; i++) {
      if (times[i] - times[start] < 600 || sentences[i].blockIndex === sentences[i - 1].blockIndex) continue;
      if (!chapters.length) chapters.push({ index: 0, title: openingTitle || 'Part 1' });
      chapters.push({ index: i, title: 'Part ' + (chapters.length + 1) });
      start = i;
    }
  }
  return chapters;
}
