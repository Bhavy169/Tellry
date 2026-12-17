// Reads the text of a PDF with PDF.js, packaged with Tellry (dist/pdf/): no page is drawn, no font
// is loaded into the page and no script in the PDF runs. Built as its own module and loaded only
// when a PDF is read (see offscreen.js).
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/build/pdf.mjs';
import { blocksFromLines, pageBlocks, pageSections, pdfLayout, parsePageRange, pdfSentences, recurringMargins, withoutMargins } from './pdf-text.js';
import { serverTransport } from './server-transport.js';

export const MAX_PDF_BYTES = 100 * 1024 * 1024;

const pdfError = (code, message) => Object.assign(new Error(message), { code });

/**
 * Where PDF.js finds its worker and data, inside the extension. `base` is the folder they were
 * copied to (chrome.runtime.getURL('pdf/')). Without it (Node, in the tests) PDF.js finds its own.
 */
export function configurePdf(base) {
  if (!base) return {};
  GlobalWorkerOptions.workerSrc = `${base}pdf.worker.mjs`;
  return { cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/` };
}

/**
 * The text of a PDF (`data`: its bytes) as a reading list.
 * `pages`: a range such as "2-5" (parsePageRange), by page place or, with by: 'label', page label.
 * skipRepeatedHeaders omits recurring top and bottom lines in plain extraction. Reader layouts
 * retain originals for the reversible margins control.
 * Resolves { numPages, labels, pages: [{ page, label, blocks }], sentences: [{ text, blockIndex, page }],
 * emptyPageNumbers, emptyPages, mostlyImages }. Empty pages may be scans or genuinely blank.
 * Fails with an error whose `code` is 'password' (the PDF needs one), 'invalid' (not a readable
 * PDF), 'range' (no such pages), 'no-text' (the pages are images, such as a scan, with no text to
 * read), 'too-large' or 'cancelled'.
 */
export async function extractPdfText(data, {
  pages: range = '', by = 'index', lang = 'en', signal, base, readerLayout = false, skipRepeatedHeaders = false,
} = {}) {
  if (signal?.aborted) throw pdfError('cancelled', 'Reading the PDF was cancelled.');
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.byteLength > MAX_PDF_BYTES) throw pdfError('too-large', `The PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB.`);
  const task = getDocument({
    data: bytes,
    ...configurePdf(base),
    cMapPacked: true,
    isEvalSupported: false, // older PDF.js compiled fonts with eval; the extension's CSP forbids it anyway
    disableFontFace: true, // text only: no fonts are added to the document
    enableXfa: false,
    useWasm: false, // the wasm decoders are for images, which aren't read
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  const onAbort = () => task.destroy();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    let pdf;
    try {
      pdf = await task.promise;
    } catch (error) {
      if (signal?.aborted) throw pdfError('cancelled', 'Reading the PDF was cancelled.');
      if (error?.name === 'PasswordException') throw pdfError('password', 'This PDF is protected by a password.');
      throw pdfError('invalid', `This file couldn't be read as a PDF (${error?.message || 'unknown error'}).`);
    }
    const labels = await pdf.getPageLabels().catch(() => null);
    let wanted;
    try {
      wanted = parsePageRange(range, pdf.numPages, { labels, by });
    } catch (error) {
      throw pdfError('range', error.message);
    }
    const pages = [];
    const suppress = skipRepeatedHeaders === true && wanted.length >= 3;
    let layoutBytes = 0;
    for (const number of wanted) {
      if (signal?.aborted) throw pdfError('cancelled', 'Reading the PDF was cancelled.');
      const page = await pdf.getPage(number);
      const content = await page.getTextContent({ includeMarkedContent: false, disableNormalization: false });
      const label = labels?.[number - 1] ?? String(number);
      if (readerLayout) {
        const layout = pdfLayout(content.items, page.view);
        layoutBytes += new TextEncoder().encode(JSON.stringify(layout)).length;
        // Keep geometry well below Chrome's message limit. Fall back to plain
        // reading for exceptionally dense documents rather than losing them.
        if (layoutBytes > 24 * 1024 * 1024) {
          readerLayout = false;
          for (const p of pages) {
            const { y0, y1, auto, source } = p.layout;
            if (suppress) p.layout = { y0, y1, auto: auto || [source] };
            else {
              p.blocks = (auto || [source]).flatMap(lines => blocksFromLines(lines));
              delete p.layout;
            }
          }
        } else pages.push({ page: number, label, layout });
      }
      if (!readerLayout) {
        if (suppress) {
          const [, y0, , y1] = page.view;
          pages.push({ page: number, label, layout: { y0, y1, auto: pageSections(content.items) } });
        } else pages.push({ page: number, label, blocks: pageBlocks(content.items) });
      }
      page.cleanup();
    }
    if (readerLayout) return { numPages: pdf.numPages, layouts: pages };
    if (suppress) {
      const hidden = recurringMargins(pages);
      for (const p of pages) {
        const sections = withoutMargins(p.layout.auto, p.layout, hidden);
        p.blocks = sections.flatMap(lines => blocksFromLines(lines));
        delete p.layout;
      }
    }
    const sentences = pdfSentences(pages, { lang });
    if (!sentences.length) {
      throw pdfError('no-text', wanted.length === pdf.numPages
        ? 'This PDF has no text to read: its pages are probably scanned images.'
        : 'These pages have no text to read: they are probably scanned images.');
    }
    const emptyPageNumbers = pages.filter((p) => !p.blocks.length).map((p) => p.page);
    const emptyPages = emptyPageNumbers.length;
    const mostlyImages = pages.length >= 2 && emptyPages > pages.length / 2;
    return { numPages: pdf.numPages, labels, pages, sentences, emptyPageNumbers, emptyPages, mostlyImages };
  } catch (error) {
    if (signal?.aborted && error.code !== 'cancelled') throw pdfError('cancelled', 'Reading the PDF was cancelled.');
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await task.destroy().catch(() => {});
  }
}

/**
 * Fetches a PDF's bytes: HTTPS or loopback HTTP, a local file:// address when Chrome allows
 * Tellry file access, or a blob: address made by one of Tellry's own pages (a file someone chose).
 * At most `maxBytes` are taken in: the body is read as it arrives and the download stopped as soon
 * as it passes that, whatever Content-Length said or whether it said anything (a compressed or
 * chunked answer has none, or one that counts the compressed bytes).
 */
export async function fetchPdf(url, { signal, maxBytes = MAX_PDF_BYTES } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw pdfError('invalid', 'That PDF address isn\'t valid.');
  }
  if (!['http:', 'https:', 'file:', 'blob:'].includes(parsed.protocol)) throw pdfError('invalid', 'PDFs can be read from web, file and blob addresses only.');
  const local = parsed.protocol === 'file:' || parsed.protocol === 'blob:';
  if (local ? parsed.host : serverTransport(parsed.href).error) {
    throw pdfError('insecure', 'Use a direct HTTPS link without a username or password, or download the PDF and choose the file.');
  }
  // Only HTTPS can use site cookies. Retry anonymously for public sites with wildcard CORS.
  // Manual mode stops before the next hop and lets us distinguish redirects from missing access.
  const modes = local ? ['same-origin'] : parsed.protocol === 'https:' ? ['include', 'omit'] : ['omit'];
  let response;
  for (const credentials of modes) {
    if (signal?.aborted) throw pdfError('cancelled', 'Reading the PDF was cancelled.');
    try {
      response = await fetch(parsed.href, { signal, credentials, redirect: 'manual' });
      break;
    } catch (error) {
      if (signal?.aborted) throw pdfError('cancelled', 'Reading the PDF was cancelled.');
      if (credentials !== 'include') throw pdfError('fetch', `The PDF couldn't be downloaded (${error.message}). Tellry may need access to its site.`);
    }
  }
  const tooLarge = () => pdfError('too-large', `The PDF is over ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  const stop = () => response.body?.cancel().catch(() => {});
  if (response.type === 'opaqueredirect' || [301, 302, 303, 307, 308].includes(response.status)) {
    stop();
    throw pdfError('redirect', 'Tellry cannot follow PDF redirects. Use the final HTTPS link or download the PDF and choose the file.');
  }
  if (!response.ok && parsed.protocol !== 'file:') {
    stop();
    throw pdfError('fetch', `The PDF couldn't be downloaded (${response.status}).`);
  }
  // A length over the limit is refused before anything is read. A smaller one decides nothing.
  if (Number(response.headers.get('content-length')) > maxBytes) {
    stop();
    throw tooLarge();
  }
  return readAtMost(response, maxBytes, signal, tooLarge);
}

// The body of `response`, read piece by piece and given up as soon as it passes `maxBytes`, so no
// more than that (and the piece that went over) is ever held.
async function readAtMost(response, maxBytes, signal, tooLarge) {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const pieces = [];
  let total = 0;
  for (;;) {
    let step;
    try {
      step = await reader.read();
    } catch (error) {
      if (signal?.aborted) throw pdfError('cancelled', 'Reading the PDF was cancelled.');
      throw pdfError('fetch', `The PDF download stopped part-way (${error.message}).`);
    }
    if (step.done) break;
    total += step.value.byteLength;
    if (total > maxBytes) {
      reader.cancel().catch(() => {});
      throw tooLarge();
    }
    pieces.push(step.value);
  }
  if (pieces.length === 1) return pieces[0];
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const piece of pieces) {
    bytes.set(piece, at);
    at += piece.byteLength;
  }
  return bytes;
}

/** Fetches and reads a PDF in one go; see fetchPdf and extractPdfText. */
export async function readPdf(url, options = {}) {
  return extractPdfText(await fetchPdf(url, options), options);
}
