// Follow reading order, including selections and frames. Never scan the rest of the page.
const MARKERS = 'h1,h2,h3,h4,h5,h6,[data-tellry-page],[data-tellry-chapter]';

function label(text) {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length <= 120 ? clean : clean.slice(0, 119).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…';
}

function positive(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/** Sorted chapter starts in the supplied full sentence array, or [] for unstructured text. */
export function chaptersOf(sentences) {
  const chapters = [];
  const headings = new Set();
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
      if (!index) openingTitle = label(marker.textContent);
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
      title = label(marker.textContent) || title || label(sentence.text);
    }
    if (!title) continue;
    // Preserve actual indexes even when Reader prepends a spoken document title.
    if (!chapters.length && index > 0) chapters.push({ index: 0, title: openingTitle || 'Beginning' });
    chapters.push({ index, title });
  }
  return chapters;
}
