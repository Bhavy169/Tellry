// A PDF in Tellry's reader page (reader.html?pdf): chosen with the file picker (or dropped on the
// page), or from a web address (?pdf=<address>, from Tellry's menus, or typed here). Its text is read
// by the offscreen document's PDF.js ('pdf-read', see pdf-extract.js) and shown as the reader
// view's text, page by page, to be read aloud like any page. A file chosen stays on this computer:
// the offscreen document reads it from a blob: address that only Tellry's pages can open.
//
// A web address is downloaded with Tellry's access to that site. Pressing Tellry's toolbar button on
// a PDF's tab gives that, until the tab moves on (Chrome doesn't count it as granted, so it's tried
// first); otherwise it's asked for, on a click, when the download fails without it.
//
// A file:// address opens the same way: pressing Tellry's button on the PDF's tab lets Tellry read it,
// when Chrome allows Tellry file URLs ("Allow access to file URLs" on its details page). Otherwise a
// PDF on this computer is chosen with the picker, which needs neither.
import { limitPdfBlocks, pdfBlocks } from './doc-formats.js';
import { arrangePdf, PDF_DEFAULTS, PDF_ORIGINAL } from './pdf-reading.js';
import { ocrLocale, readOcrLanguage } from './ocr-language.js';
import { serverTransport } from './server-transport.js';
import { formatProblem, isPdfFileHint, readLocalFile, readPastedText } from './reader-files.js';

export { pdfBlocks };

function missingText(pages, truncated, checked = false) {
  const limit = truncated ? 'Reader view shows only the first part of this PDF. ' : '';
  const where = pages.length === 1 ? `page ${pages[0]}` : `pages ${pages.join(', ')}`;
  const who = checked ? 'Offline OCR' : 'Tellry';
  const reason = pages.length === 1 ? 'It may be blank' : 'They may be blank';
  return `${limit}${who} found no text on ${where}. ${reason}` + (checked
    ? '.'
    : ' or scanned. Choose “Run offline OCR” to check for text on this computer.');
}

function insertOcr({ native, emptyPageNumbers }, ocr) {
  const wanted = new Set(emptyPageNumbers);
  const additions = ocr.blocks.filter((block) => wanted.has(block.page));
  // Stable sort keeps paragraphs in their original order within each page.
  const ordered = [...native.blocks, ...additions].sort((a, b) => a.page - b.page);
  return limitPdfBlocks(ordered, { truncated: native.truncated || ocr.truncated });
}

/** The name to show for a PDF at `url`: its file name, without .pdf. */
export function pdfName(url) {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    return name.replace(/\.pdf$/i, '') || new URL(url).host;
  } catch {
    return '';
  }
}

/** The address to ask Chrome for access to, for a PDF at `url` (http or https), as a match pattern. */
export function siteOf(url) {
  const { protocol, hostname } = new URL(url);
  return `${protocol}//${hostname}/*`;
}
const hostOf = (site) => site.replace(/^[a-z]+:\/\//, '').replace(/\/\*$/, '');

/** What to say when a PDF didn't open: `result` is { code, error } from 'pdf-read', or one of this page's own codes. */
export function pdfProblem(result) {
  switch (result?.code) {
    case 'not-an-address': return "That isn't a PDF's address. Use a direct HTTPS link or choose a file on this computer.";
    case 'insecure': return 'Use a direct HTTPS link without a username or password. HTTP only works on this computer. You can also download the PDF and choose the file.';
    case 'redirect': return 'Tellry cannot follow PDF redirects. Use the final HTTPS link or download the PDF and choose the file.';
    case 'local-file': return "Tellry can open a PDF on this computer by its address only after you press Tellry's button on that PDF's own tab. Or choose it with Choose a PDF file: it stays on this computer.";
    case 'file-access': return "To open PDFs on this computer from their tab, Chrome needs to let Tellry: turn on “Allow access to file URLs” on Tellry's details page. Or choose the file with Choose a PDF file: it stays on this computer.";
    case 'denied': return `Tellry wasn't given access to ${hostOf(result.site)}, so it can't download the PDF. You can download it and choose the file instead.`;
    case 'fetch': return `${result.error || "The PDF couldn't be downloaded."} Check the address, or open the PDF in a tab first if the site needs you to sign in.`;
    case 'too-large': return `${result.error || 'The PDF is too large.'} Tellry can't open PDFs that large.`;
    case 'invalid': return "This file can't be opened as a PDF. It may be damaged, not finished downloading, or not a PDF.";
    case 'password': return "This PDF is locked with a password, and Tellry can't open locked PDFs yet.";
    case 'no-text': return "This PDF has no text Tellry can read: its pages are probably scanned pictures of text. You can run offline OCR to recognise it on this computer.";
    case 'ocr-no-text': return "Offline OCR couldn't find any readable text in this PDF.";
    case 'cancelled': return 'Stopped.';
    default: return `This PDF couldn't be opened${result?.error ? `: ${result.error}` : '.'}`;
  }
}

/**
 * Sets up the Reader view file/PDF/paste opener panel. `url`: ?pdf's value ('' for none).
 * `file`: ?pdf-file's (the name of a PDF chosen before reload). `openFile`: ?open-file's (the name
 * of another file chosen before reload). `read`: 'toggle' or 'pick' to start reading once the text
 * is in (asked for with Tellry's Read on a PDF's own tab).
 * `show(doc, { source, heading })` shows { title, lang, blocks, truncated, url }; `say(text)` shows
 * a message; `loading(on)` marks the page as still getting its text (see content.js);
 * `startReading(mode)` reads this page. Resolves once the first PDF given is shown ('shown') or has
 * failed (its problem's code, once said).
 */
export function setUpPdf(
  { url = '', file = '', openFile: rememberedFile = '', read = '' } = {},
  {
    show,
    say,
    loading,
    startReading,
    send = (msg) => chrome.runtime.sendMessage(msg),
    loadPdfOcr = () => import(chrome.runtime.getURL('pdf-ocr.js')),
  },
) {
  const $ = (selector) => document.querySelector(selector);
  const panel = $('#reader-pdf');
  const fileInput = $('#pdf-file');
  const urlForm = $('#pdf-address');
  const urlInput = $('#pdf-url');
  const pasteForm = $('#reader-paste');
  const pasteTitle = $('#paste-title');
  const pasteText = $('#paste-text');
  const pasteFormat = $('#paste-format');
  const access = $('#pdf-access');
  const allow = $('#pdf-allow');
  const ocrBox = $('#pdf-ocr');
  const runOcrButton = $('#pdf-run-ocr');
  const barOcrButton = $('#reader-ocr');
  const progress = $('#pdf-progress');
  const progressBar = progress?.querySelector('progress');
  const progressText = $('#pdf-progress-text');

  let requestId = '';
  let requestKind = ''; // 'pdf' | 'file'
  let activeAbort = null;
  let wanted = ''; // an address waiting for access to its site, or 'file-access' for Chrome's switch
  let readMode = ['toggle', 'pick'].includes(read) ? read : '';
  let ocrTarget = null; // For mixed PDFs also keep the native blocks and pages to recognise.
  let ocrController = null;
  let layoutDoc;
  const layoutButton = $('#pdf-settings');
  const dialog = $('#pdf-layout');
  const form = $('#pdf-layout-form');
  if (layoutButton) {
    const warning = form.querySelector('[role=alert]');
    layoutButton.onclick = () => {
      warning.hidden = true;
      for (const [key, value] of Object.entries(layoutDoc.choices)) {
        form.elements[key][key === 'order' ? 'value' : 'checked'] = value;
      }
      dialog.showModal();
    };
    $('#pdf-dismiss').onclick = () => dialog.close();
    $('#pdf-restore').onclick = () => applyLayout(PDF_ORIGINAL);
    form.onsubmit = event => {
      event.preventDefault();
      const values = new FormData(form);
      applyLayout({ order: values.get('order'), margins: values.has('margins'), notes: values.has('notes'),
        citations: values.has('citations'), references: values.has('references') });
    };
    async function applyLayout(choices) {
      if (requestId || ocrController || form.inert) return;
      form.inert = true;
      try {
        const { layouts, title, url, source, ocr } = layoutDoc;
        const result = arrangePdf(layouts, choices);
        const native = pdfBlocks(result);
        const updated = ocr ? insertOcr({ native, emptyPageNumbers: result.emptyPageNumbers }, ocr) : native;
        if (!updated.blocks.length) throw new Error('No text remains. Try skipping fewer items.');
        loading(true);
        document.dispatchEvent(new Event('tellry-replace-text'));
        await show({ title, url, ...updated }, { source });
        if (ocrTarget?.native) ocrTarget.native = native;
        layoutDoc.choices = choices;
        dialog.close();
        layoutButton.focus();
      } catch (error) {
        warning.textContent = error.message;
        warning.hidden = false;
      } finally {
        loading(false);
        form.inert = false;
      }
    }
  }

  panel.hidden = false;
  const idle = (message) => {
    requestId = '';
    requestKind = '';
    activeAbort = null;
    progress.hidden = true;
    loading(false);
    if (message !== undefined) say(message);
  };
  const problem = (result) => idle(pdfProblem(result));
  function busy(text, kind = 'pdf') {
    cancel();
    layoutDoc = null;
    if (layoutButton) layoutButton.hidden = true;
    requestId = crypto.randomUUID();
    requestKind = kind;
    activeAbort = new AbortController();
    access.hidden = true;
    if (ocrBox) ocrBox.hidden = true;
    if (barOcrButton) barOcrButton.hidden = true;
    progress.hidden = false;
    progressBar?.removeAttribute('value');
    progressBar?.removeAttribute('max');
    progressText.textContent = text;
    loading(true);
    say('');
    return requestId;
  }
  function cancel() {
    if (activeAbort) activeAbort.abort();
    if (requestId && requestKind === 'pdf') send({ type: 'pdf-cancel', requestId }).catch(() => {});
    requestId = '';
    requestKind = '';
    activeAbort = null;
    if (ocrController) {
      ocrController.abort();
      ocrController = null;
    }
  }

  // The offscreen document reads a PDF. Resolves 'shown', 'replaced' (cancelled, or another
  // request started since: its answer is dropped) or the problem's code, once it's said.
  async function readFrom(address, { title, url: shownUrl = '', source = '', file: chosenFile = null }) {
    const id = busy('Reading the PDF…', 'pdf');
    ocrTarget = chosenFile
      ? { kind: 'file', file: chosenFile, title, shownUrl, source }
      : { kind: 'url', url: address, title, shownUrl, source };
    const result = await send({ type: 'pdf-read', url: address, requestId: id, readerLayout: true, skipRepeatedHeaders: PDF_DEFAULTS.margins }).catch((error) => ({ error: error.message }));
    if (requestId !== id) return 'replaced';
    if (!result || result.error) {
      problem(result ?? {});
      if (result?.code === 'no-text' && ocrBox && ocrTarget) ocrBox.hidden = false;
      return result?.code ?? 'failed';
    }
    if (result.layouts) Object.assign(result, arrangePdf(result.layouts));
    const native = pdfBlocks(result);
    const { blocks, truncated } = native;
    if (!blocks.length) {
      problem({ code: 'no-text' });
      if (ocrBox && ocrTarget) ocrBox.hidden = false;
      return 'no-text';
    }
    // The text first, then done loading: reading waiting for it starts on the text.
    await show({ title, blocks, truncated, url: shownUrl }, { source });
    if (requestId !== id) return 'replaced';
    if (layoutButton && result.layouts) {
      layoutDoc = { title, url: shownUrl, source, layouts: result.layouts, choices: PDF_DEFAULTS };
      layoutButton.hidden = false;
    }
    panel.hidden = true;
    if (ocrBox) ocrBox.hidden = true;
    const emptyPageNumbers = result.emptyPageNumbers ?? result.pages?.filter((p) => !p.blocks.length).map((p) => p.page);
    if (emptyPageNumbers?.length) {
      ocrTarget = { ...ocrTarget, native, emptyPageNumbers };
      if (barOcrButton) barOcrButton.hidden = false;
      idle(missingText(emptyPageNumbers, truncated));
    } else {
      ocrTarget = null;
      if (barOcrButton) barOcrButton.hidden = true;
      idle();
    }
    if (readMode) startReading(readMode);
    readMode = '';
    return 'shown';
  }

  function offerOcrRetry() {
    if (ocrTarget?.native) {
      panel.hidden = true;
      if (barOcrButton) barOcrButton.hidden = false;
    } else if (ocrBox && ocrTarget) {
      ocrBox.hidden = false;
    }
  }

  async function runOcr() {
    const pdfLanguage = readOcrLanguage();
    const target = ocrTarget;
    if (!target) return '';
    cancel();
    const controller = new AbortController();
    ocrController = controller;
    panel.hidden = false;
    access.hidden = true;
    if (ocrBox) ocrBox.hidden = true;
    if (barOcrButton) barOcrButton.hidden = true;
    progress.hidden = false;
    progressBar?.removeAttribute('value');
    progressBar?.removeAttribute('max');
    progressText.textContent = 'Preparing offline OCR…';
    loading(true);
    say('');
    try {
      const { ocrPdfPages } = await loadPdfOcr();
      if (controller.signal.aborted || ocrController !== controller) return 'cancelled';
      const sourceData = target.kind === 'file' ? new Uint8Array(await target.file.arrayBuffer()) : target.url;
      const base = typeof chrome?.runtime?.getURL === 'function' ? chrome.runtime.getURL('pdf/') : undefined;
      const result = await ocrPdfPages(sourceData, {
        pdfLanguage,
        pages: target.emptyPageNumbers?.join(','),
        signal: controller.signal,
        base,
        send,
        onProgress: ({ page, total, text }) => {
          if (ocrController !== controller) return;
          if (progressBar) {
            progressBar.max = total;
            progressBar.value = page;
          }
          progressText.textContent = text;
        },
      });
      if (ocrController !== controller) return 'replaced';
      const { blocks, truncated } = target.native ? insertOcr(target, result) : result;
      if (target.native && layoutDoc) {
        layoutDoc.ocr = result;
        document.dispatchEvent(new Event('tellry-replace-text'));
      }
      const doc = { title: target.title, blocks, truncated, url: target.shownUrl };
      if (!target.native) doc.lang = ocrLocale(pdfLanguage);
      await show(doc, { source: target.source });
      if (ocrController !== controller) return 'replaced';
      panel.hidden = true;
      ocrController = null;
      ocrTarget = null;
      const found = new Set(result.blocks.map((block) => block.page));
      const empty = target.emptyPageNumbers?.filter((page) => !found.has(page));
      idle(empty?.length && !result.truncated ? missingText(empty, truncated, true) : undefined);
      if (readMode) startReading(readMode);
      readMode = '';
      return 'shown';
    } catch (error) {
      if (ocrController !== controller) return 'replaced';
      ocrController = null;
      if (target.native && error?.code === 'ocr-no-text') {
        // Genuinely blank pages are fine. Leave the native document in place.
        panel.hidden = true;
        ocrTarget = null;
        idle(missingText(target.emptyPageNumbers, target.native.truncated, true));
        return 'shown';
      }
      if (controller.signal.aborted || error?.code === 'cancelled') {
        idle(pdfProblem({ code: 'cancelled' }));
        offerOcrRetry();
        return 'cancelled';
      }
      problem(error?.code ? error : { error: error?.message });
      offerOcrRetry();
      return error?.code ?? 'failed';
    }
  }

  async function openPdfFile(chosen) {
    const name = chosen.name || 'PDF file';
    history.replaceState(null, '', `?pdf-file=${encodeURIComponent(name)}`);
    const address = URL.createObjectURL(chosen);
    try {
      return await readFrom(address, { title: name.replace(/\.pdf$/i, ''), source: name, file: chosen });
    } finally {
      URL.revokeObjectURL(address);
    }
  }

  async function openFile(chosen) {
    if (isPdfFileHint(chosen)) return openPdfFile(chosen);
    const id = busy('Reading the file…', 'file');
    const signal = activeAbort.signal;
    const Parser = document.defaultView?.DOMParser ?? globalThis.DOMParser;
    let result;
    try {
      result = await readLocalFile(chosen, { signal, DOMParser: Parser });
    } catch (error) {
      if (requestId !== id) return 'replaced';
      idle(formatProblem(error));
      return error?.code ?? 'failed';
    }
    if (requestId !== id) return 'replaced';
    if (result.isPdf) return openPdfFile(chosen);
    ocrTarget = null;
    if (ocrBox) ocrBox.hidden = true;
    if (barOcrButton) barOcrButton.hidden = true;
    history.replaceState(null, '', `?open-file=${encodeURIComponent(result.source)}`);
    await show(result.doc, { source: result.source, heading: true });
    panel.hidden = true;
    idle();
    if (readMode) startReading(readMode);
    readMode = '';
    return 'shown';
  }

  async function openPasted() {
    cancel();
    access.hidden = true;
    ocrTarget = null;
    if (ocrBox) ocrBox.hidden = true;
    if (barOcrButton) barOcrButton.hidden = true;
    let result;
    try {
      result = await readPastedText({
        text: pasteText?.value ?? '',
        title: pasteTitle?.value ?? '',
        format: pasteFormat?.value ?? 'auto',
      });
    } catch (error) {
      idle(formatProblem(error));
      return error?.code ?? 'failed';
    }
    history.replaceState(null, '', '?open');
    await show(result.doc, { source: result.source, heading: true });
    panel.hidden = true;
    idle();
    return 'shown';
  }

  async function openAddress(value) {
    cancel();
    wanted = '';
    access.hidden = true;
    ocrTarget = null;
    if (ocrBox) ocrBox.hidden = true;
    if (barOcrButton) barOcrButton.hidden = true;
    let address;
    try {
      address = new URL(String(value).trim());
    } catch {
      problem({ code: 'not-an-address' });
      return 'not-an-address';
    }
    if (!['http:', 'https:', 'file:'].includes(address.protocol)) {
      problem({ code: 'not-an-address' });
      return 'not-an-address';
    }
    const local = address.protocol === 'file:';
    if (local ? address.host : serverTransport(address.href).error) {
      problem({ code: 'insecure' });
      return 'insecure';
    }
    if (!local) urlInput.value = address.href;
    history.replaceState(null, '', `?pdf=${encodeURIComponent(address.href)}`);
    const outcome = await readFrom(address.href, { title: pdfName(address.href), url: address.href });
    if (outcome !== 'fetch') return outcome;
    // Not read from this computer: Chrome's switch, if it's off, or else the picker.
    if (local) {
      const allowed = await new Promise((resolve) => chrome.extension.isAllowedFileSchemeAccess(resolve)).catch(() => true);
      if (allowed) {
        problem({ code: 'local-file' });
        return 'local-file';
      }
      offer('file-access', pdfProblem({ code: 'file-access' }), "Open Tellry's details page");
      return 'file-access';
    }
    // Not downloaded, and Tellry hasn't been given the site: that's what to offer.
    const site = siteOf(address.href);
    if (await chrome.permissions.contains({ origins: [site] }).catch(() => true)) return outcome;
    offer(address.href, `Tellry needs your permission to download PDFs from ${hostOf(site)}.`, `Allow access to ${hostOf(site)}`);
    return 'needs-access';
  }

  function offer(what, text, button) {
    wanted = what;
    $('#pdf-access-text').textContent = text;
    allow.textContent = button;
    access.hidden = false;
    say('');
  }

  // Anything unexpected is said, and the page stops waiting for text.
  const attempt = (opening) => opening.catch((error) => {
    problem({ error: error?.message });
    return 'failed';
  });

  fileInput.addEventListener('change', () => {
    const [chosen] = fileInput.files;
    if (chosen) attempt(openFile(chosen));
    fileInput.value = ''; // the same file can be chosen again
  });
  // A file dropped anywhere on the page, while the panel is shown.
  document.addEventListener('dragover', (event) => {
    if (panel.hidden || ![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
    event.preventDefault();
    panel.classList.add('dropping');
  });
  document.addEventListener('dragleave', () => panel.classList.remove('dropping'));
  document.addEventListener('drop', (event) => {
    panel.classList.remove('dropping');
    if (panel.hidden || !event.dataTransfer?.files.length) return;
    event.preventDefault();
    attempt(openFile(event.dataTransfer.files[0]));
  });
  urlForm.addEventListener('submit', (event) => {
    event.preventDefault();
    attempt(openAddress(urlInput.value));
  });
  if (pasteForm) {
    pasteForm.addEventListener('submit', (event) => {
      event.preventDefault();
      attempt(openPasted());
    });
  }
  // Asked for on this click, before anything else: Chrome allows it only in answer to one.
  allow.addEventListener('click', () => {
    const address = wanted;
    if (!address) return;
    // Chrome's own page for Tellry, where file URLs are allowed (it reloads Tellry when changed).
    if (address === 'file-access') {
      chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }).catch((error) => problem({ error: error.message }));
      return;
    }
    const site = siteOf(address);
    chrome.permissions.request({ origins: [site] }).then((granted) => {
      if (!granted) return problem({ code: 'denied', site });
      access.hidden = true;
      return attempt(openAddress(address));
    }, (error) => problem({ error: error.message }));
  });
  runOcrButton?.addEventListener('click', () => {
    attempt(runOcr());
  });
  barOcrButton?.addEventListener('click', () => {
    attempt(runOcr());
  });
  $('#pdf-cancel').addEventListener('click', () => {
    const wasOcr = !!ocrController;
    cancel();
    idle(pdfProblem({ code: 'cancelled' }));
    if (wasOcr) offerOcrRetry();
  });
  addEventListener('pagehide', cancel);

  if (url) return attempt(openAddress(url));
  const remembered = file || rememberedFile;
  if (remembered) say(`Choose “${remembered}” again to read it: Tellry doesn't keep files.`);
  idle();
  return Promise.resolve('');
}
