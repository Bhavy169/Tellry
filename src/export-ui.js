// Saving a page as audio (MP3 or M4B): the popup's "Save as audio…" button, which opens the
// settings page's Save as audio tab for the page in the tab, and that tab: the quote (how long the
// file will be and what it costs), agreeing to pay it, then each file being made, saved or deleted.
// Nothing is made, or paid for, until the user starts the quote on screen, and nothing
// ever starts by itself: not after a price change, an expiry, locked keys or a busy refusal, and not
// the rest of a file that stopped part way. It talks to the backend only through export-client.js.
import { exportEditor } from './export-editor.js';
import { supportsBookAAC } from './book-aac.js';
import { makeBook, artwork, reviewBook } from './audiobook.js';
import { bookStore } from './book-store.js';
import { createMessageExportClient } from './export-client.js';
import { SERVER_GUIDANCE } from './server-transport.js';

/** Set by the popup's button: the tab to quote ({ tabId, title }), in chrome.storage.session. */
export const EXPORT_REQUEST_KEY = 'exportRequest';
const FILES_KEY = 'exportFiles'; // chrome.storage.session: the files made from Tellry's pages
const MAX_FILES = 8;

// The quote returns the original preview even when edited text is priced.
// Check the whole selected scope, including sections the user left untouched.
function samePreview(previous, current, chapter) {
  if (!current) return false;
  const scope = items => chapter ? items.filter(item => item.index === chapter.index) : items;
  const before = scope(previous), after = scope(current);
  return before.length > 0 && before.length === after.length && before.every((item, i) =>
    item.index === after[i].index && item.title === after[i].title && item.text === after[i].text);
}

const ENGINES = {
  openai: 'OpenAI', elevenlabs: 'ElevenLabs', openrouter: 'OpenRouter', localServer: 'Your server', gemini: 'Google Gemini',
  kokoro: 'Kokoro', phonon: 'Phonon', piper: 'Piper', supertonic: 'Supertonic', kitten: 'Kitten TTS', system: 'System voice',
};

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** An amount in dollars: '<$0.01' for a positive amount under a cent, which isn't nothing. */
export function money(usd) {
  if (usd > 0 && usd < 0.01) return '<$0.01';
  return dollars.format(usd);
}

// A rate, which can be a fraction of a cent: $0.015 a minute.
const rate = (usd) => `$${Number(usd.toPrecision(3))}`;

/**
 * What a quote's cost says: { amount, detail, agree }. `agree` is the sentence the person ticks to
 * agree to pay, or null for a free file.
 */
export function costWords(quote) {
  const { cost } = quote;
  if (cost.kind === 'free') return { amount: 'Free', detail: '', agree: null };
  if (cost.kind === 'unknown' || !cost.usd) {
    return {
      amount: 'Unknown', detail: "Tellry doesn't know what this voice charges, so it can't say what this file costs.",
      agree: "I understand this file may cost money, and that Tellry can't say how much.",
    };
  }
  const { low, likely, high } = cost.usd;
  if (cost.kind === 'exact') {
    const counted = quote.characters != null && cost.rate != null ? `${quote.characters.toLocaleString('en')} characters at ${rate(cost.rate)} per 1,000.` : '';
    const plan = quote.engine === 'elevenlabs' ? ' ElevenLabs may take it from your plan instead.' : '';
    return { amount: money(likely), detail: `${counted}${plan}`.trim(), agree: `I agree to pay ${money(likely)} for this file.` };
  }
  const spread = money(low) !== money(high);
  const at = cost.rate != null ? `${rate(cost.rate)} a minute` : null;
  const detail = spread
    ? `An estimate from the length: between ${money(low)} and ${money(high)}${at ? `, at ${at}` : ''}.`
    : `An estimate from the length${at ? `, at ${at}` : ''}.`;
  return {
    amount: `About ${money(likely)}`, detail,
    agree: spread ? `I agree to pay about ${money(likely)}, and up to ${money(high)}, for this file.` : `I agree to pay about ${money(likely)} for this file.`,
  };
}

const minutesWord = (m) => `${m} minute${m === 1 ? '' : 's'}`;
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
function spokenLength(minutes) {
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return minutesWord(Math.round(minutes));
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes - hours * 60);
  return `${hours} h${rest ? ` ${rest} min` : ''}`;
}

/** How long the file will be, from the quote's minutes: 'About 12 minutes (10 to 14)'. */
export function lengthWords(minutes) {
  if (!minutes || minutes.likely == null) return null;
  const said = spokenLength(minutes.likely);
  const low = Math.round(minutes.low ?? minutes.likely);
  const high = Math.round(minutes.high ?? minutes.likely);
  const ranged = minutes.likely >= 1 && minutes.likely < 60 && low !== high;
  return `${minutes.likely < 1 ? 'Under a minute' : `About ${said}`}${ranged ? ` (${low} to ${high})` : ''}`;
}

/** A file's length: '4 min 12 s'. */
export function duration(seconds) {
  const s = Math.max(0, Math.round(seconds || 0));
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min ${s % 60} s`;
}

/** A file's size: '26 KB', '11.2 MB'. */
export function size(bytes) {
  if (!bytes) return '0 KB';
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

// This is the extension's own quota. The destination folder can be on
// another device. An unavailable estimate must never be reported as zero.
async function availableSpace(win) {
  // Brave always reports a quota of 2 GB, whatever is free, and lets a page store more.
  if (win.navigator.brave) return null;
  try {
    const { quota, usage } = await win.navigator.storage.estimate();
    if (Number.isFinite(quota) && quota >= 0 && Number.isFinite(usage) && usage >= 0) {
      return Math.max(0, quota - usage);
    }
  } catch { /* Chrome may not provide an estimate. */ }
  return null;
}

// Why a quote can't be made into a file.
const PROBLEMS = {
  'no-text': "There's no text here to save.",
  'too-long': 'There is more text here than one file can take.',
  'system-voice': "System voices play through your computer's speech service, which gives Tellry no audio to save. Choose another voice to save audio.",
};
export const problemText = (quote) => PROBLEMS[quote.problem] ?? quote.problemText ?? "This can't be saved as audio.";

// Why a quote couldn't be made.
const QUOTE_FAILURES = {
  'private-export': 'Saving audio is unavailable in Incognito. You can still read this page aloud.',
  'needs-access': "Tellry can't read this page. Open Tellry's popup on the page and press Save as audio… again.",
  unreadable: "Tellry couldn't read this page's text. Reload the page, then press Save as audio… in Tellry's popup again.",
  'no-remainder': 'The unfinished part is no longer available: Tellry keeps it only as long as the file it belongs to.',
  pdf: "This is a PDF in Chrome's viewer, which doesn't give Tellry its text. Open it in reader view, then press Save as audio… in Tellry's popup there.",
};

/** Why a file stopped part way, in a sentence. */
export function stopWords(exported) {
  switch (exported.code) {
    case 'cancelled': return 'Cancelled.';
    case 'server-address': return SERVER_GUIDANCE;
    case 'keys-locked': return 'Stopped: your API keys locked while it was made.';
    case 'no-key': return "Stopped: the voice's API key was removed while it was made.";
    case 'key-changed': return 'Stopped: the API key changed while it was made, so nothing more was billed to another account.';
    case 'stale-quote': case 'voice-changed': return 'Stopped: the voice or server changed while it was made.';
    case 'quote-changed': return 'Stopped: the price changed while it was made, so nothing more was made at the new price.';
    case 'storage': case 'write': return "Stopped: the file couldn't be written.";
    case 'decode': case 'encode': return "Stopped: the speech couldn't be made into an MP3 file.";
    // Before each clip the month's spending limit is checked again (export-authority.js).
    case 'budget-reached': return "Stopped: this month's spending limit is reached, so nothing more was sent to the paid voice.";
    case 'budget-unavailable': return "Stopped: Tellry couldn't check this month's spending limit, so nothing was sent to the paid voice.";
  }
  return exported.message ? `Stopped: ${exported.message.trim().replace(/([^.!?])$/, '$1.')}` : 'Stopped: something went wrong.';
}

/** A page's title, without what Tellry's reader view adds to its tab's title. */
export const cleanTitle = (title) => String(title ?? '').replace(/^Tellry reader view$/, '').replace(/ · Tellry reader view$/, '').trim();

/** A file name for `title`: without characters file systems refuse, and never empty. */
export function fileName(title) {
  const name = String(title ?? '').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 120).trim();
  return `${name || 'Tellry audio'}.mp3`;
}

/** The file name to save as: the title's, with its part when the file came in parts. */
export function saveName(entry, exported) {
  const name = fileName(entry.title);
  const parted = (entry.part ?? 1) > 1 || exported?.file?.partial;
  return parted ? name.replace(/\.mp3$/, ` (part ${entry.part ?? 1}).mp3`) : name;
}

const timeOf = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
function dateOf(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * The popup's "Save as audio…" button, drawn disabled at its final size: enabled for a page Tellry
 * may read (`canSave`). A click hands the tab to the settings page's Save as audio tab, which quotes
 * it: Tellry's access to the tab, given by opening the popup on it, lasts until the tab moves on.
 */
export function setUpExportEntry(button, { tab, canSave, openSettings, session = chrome.storage.session }) {
  if (!button) return;
  button.disabled = !!tab?.incognito || !canSave || tab?.id == null;
  if (button.disabled) button.title = tab?.incognito ? QUOTE_FAILURES['private-export'] : "Chrome doesn't let extensions read this page.";
  button.addEventListener('click', async () => {
    if (button.disabled || tab?.incognito) return;
    button.disabled = true;
    await session.set({ [EXPORT_REQUEST_KEY]: { tabId: tab.id, title: cleanTitle(tab.title) } }).catch(() => {});
    openSettings('export');
  });
}

/**
 * The settings page's Save as audio tab (`section`). A tab handed over by the popup
 * (EXPORT_REQUEST_KEY) is quoted. `storage` is chrome.storage.session. `beforeStart()`, on the
 * Make the MP3 click: whatever the voice needs first (Chrome's permission for its server); false
 * stops the start. `unlockKeys()` takes the person to the unlock form, `openSpending()` to the
 * month's spending limit (Usage & spend). `store` keeps finished audiobooks where the browser has no
 * folder picker (book-store.js).
 */
export async function setUpExport({
  section, client = createMessageExportClient(), store = bookStore(), storage = chrome.storage.session, onStorage = chrome.storage.onChanged,
  tabs = chrome.tabs, now = () => Date.now(), timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) },
  beforeStart = async () => true, unlockKeys = null, openSpending = null,
  openReader = (tabId) => chrome.runtime.sendMessage({ type: 'open-reader', tabId }),
}) {
  const doc = section.ownerDocument;
  const $ = (selector) => section.querySelector(selector);
  const el = (tag, props = {}, ...children) => {
    const node = Object.assign(doc.createElement(tag), props);
    node.append(...children.filter((child) => child != null && child !== false));
    return node;
  };
  const scope = $('#export-scope');
  const picker = $('#export-chapter');
  let chapters = [];
  let comments = null; // the page's, when it has some: { characters, skipped }
  let folder, book, plan, review, metadata;
  let reviewing = 0;
  let books = []; // finished audiobooks waiting to be saved: [{ id, name, file, expires }]
  const bookUrls = new Map();
  // Brave has no folder picker unless it's turned on in its flags. Others can refuse to open it.
  let pickerFailed = false;
  const hasPicker = () => typeof doc.defaultView.showDirectoryPicker === 'function';
  const asDownload = () => !folder && (pickerFailed || !hasPicker());
  const report = text => {
    $('#book-report').textContent = text;
    $('#book-report').hidden = !text;
  };
  function resetBook() {
    folder = null;
    $('#book-folder').textContent = 'Choose folder…';
    $('#book-title').value = '';
    $('#book-author').value = $('#book-art').value = '';
    report('');
  }
  const heading = $('#export-title');
  const card = $('#export-quote');
  const list = $('#export-files');
  const bookList = $('#book-files');
  const live = $('#export-live');

  let source = null; // what the quote is for: { tabId, title } or { remainderOf, title, part }
  let preview = null;
  let quote = null;
  let phase = 'idle'; // 'quoting' | 'quoted' | 'starting'
  let failure = null; // why no quote could be made: { text, action?, retry? }
  let notice = null; // what the person needs to know about the quote: { text, action?, retry? }
  let dead = null; // why the quote on screen can't be started any more
  let agreed = false;
  let activeStart = null; // only the attempt attached to the quote on screen
  let expiry = null;
  let asked = 0; // the latest quote asked for; older answers are dropped
  let files = []; // [{ id, title, part, remainderOf, startedAt }], newest first
  const exports = new Map(); // id -> the export, as export-client.js gives it

  const editor = exportEditor($, edits => {
    const kept = source.chapter ? (source.edits || []).filter(e => e.index !== source.chapter.index) : [];
    report('');
    requestQuote({ ...source, edits: [...kept, ...edits] }).then(() => $('#export-name').focus());
  }, () => {
    agreed = $('#book-retry').checked = false;
    if (failure?.draftNotice) failure = null;
    renderQuote();
  });
  $('#edit-reset').addEventListener('click', () => {
    if (!editor.confirmDiscard()) return;
    report('');
    requestQuote({ ...source, edits: [] });
  });

  const say = (text) => {
    live.textContent = '';
    timers.set(() => { live.textContent = text; }, 50);
  };
  const nameOf = (entry) => entry.title || 'Untitled page';
  const quoteName = () => {
    const name = quote?.title || source?.title || 'This page';
    if (source?.chapter && chapters.length) {
      const number = chapters.findIndex(item => item.index === source.chapter.index) + 1;
      return String(number).padStart(2, '0') + ' – ' + source.chapter.title + ' – ' + name;
    }
    return source?.remainderOf ? `${name}: the rest (part ${source.part})` : name;
  };
  const estimate = () => review?.quote ?? quote;
  const shortOnSpace = () => review?.available != null && review.available < review.temporary;
  const free = () => estimate()?.cost.kind === 'free';
  const expired = () => quote?.expiresAt != null && now() >= quote.expiresAt;
  const canStart = () => !editor.open && phase === 'quoted' && quote?.supported && !dead && !expired() && (free() || agreed)
    && (!source.batch || ((folder || asDownload()) && review && !shortOnSpace() && (!review.uncertain.length || $('#book-retry').checked)));
  const requotable = () => !!source && (Number.isInteger(source.tabId) || typeof source.remainderOf === 'string');

  function clearQuote(next) {
    if (expiry) timers.clear(expiry);
    expiry = null;
    source = null;
    preview = null;
    editor.load(null, next);
    reviewing++;
    review = metadata = plan = null;
    $('#book-retry').checked = false;
    chapters = [];
    comments = null;
    picker.replaceChildren();
    quote = null;
    phase = 'idle';
    failure = null;
    notice = null;
    dead = null;
    agreed = false;
    activeStart = null;
  }
  const requoteAction = () => ({ label: 'Get a new quote', run: () => requestQuote({ ...source }) });

  // A quote is good until its expiresAt: after that, Make the MP3 goes and a new quote is offered.
  function watchExpiry() {
    if (expiry) timers.clear(expiry);
    expiry = null;
    if (quote?.expiresAt == null) return;
    const shown = quote;
    expiry = timers.set(() => {
      if (quote !== shown || activeStart?.dispatched || dead) return;
      activeStart = null;
      phase = 'quoted';
      dead = 'quote-expired';
      notice = { text: 'This quote has expired. Get a new one to see the price now.', action: requotable() ? requoteAction() : null };
      render();
      say('The quote has expired.');
    }, Math.max(0, quote.expiresAt - now()));
  }

  async function requestQuote(src) {
    if (book) return;
    const reviewed = src.tabId === source?.tabId && (editor.open || src.edits?.length) ? preview : null;
    clearQuote(reviewed ? src : undefined);
    // A pending handoff can outlive the popup. Don't display its saved title or
    // ask for text until Chrome confirms the source is still an ordinary tab.
    const fromTab = Number.isInteger(src.tabId);
    source = fromTab ? { tabId: src.tabId } : src;
    preview = reviewed;
    phase = 'quoting';
    render();
    const mine = ++asked;
    let title = '';
    if (fromTab) {
      const tab = await tabs.get(src.tabId).catch(() => null);
      if (mine !== asked || !source) return;
      if (!tab || tab.incognito) {
        phase = 'idle';
        failure = { text: tab ? QUOTE_FAILURES['private-export'] : QUOTE_FAILURES.unreadable };
        if (!tab && reviewed && src.edits?.length) {
          source = src;
          editor.load(reviewed, source);
          failure.text += ' Your edits are still available to copy here.';
        } else preview = null;
        render();
        say(failure.text);
        return;
      }
      title = cleanTitle(tab.title);
    }
    let reply = await client.quote(src, { preview: fromTab });
    if (mine !== asked || !source) {
      // Closed or replaced while it was worked out: the backend needn't keep it (it holds the text).
      if (reply.quote?.id) client.dismiss(reply.quote);
      return;
    }
    if (reply.quote && reviewed && !samePreview(reviewed, reply.preview, src.chapter)) {
      if (reply.quote.id) client.dismiss(reply.quote);
      reply = { code: 'source-changed', message: 'The page changed while you were editing. Copy your edits before reloading the page text.' };
    }
    if (reply.code !== 'private-export') source = { ...src, title: src.title || title };
    chapters = reply.chapters ?? [];
    comments = reply.comments ?? null;
    preview = reply.code === 'private-export' ? null : reply.preview ?? reviewed;
    editor.load(preview, source);
    plan = reply.plan;
    const chaptersList = $('#book-chapters-list');
    chaptersList.replaceChildren();
    for (const [i, { progress }] of (plan || []).entries()) {
      if (!progress?.damaged && !progress?.saved && !progress?.pending) continue;
      const button = el('button', { type: 'button', className: 'link-button',
        textContent: 'Delete chapter ' + (i + 1) + (progress.damaged ? ' (damaged)…' : '…') });
      button.addEventListener('click', () => clearProgress(progress, i + 1));
      chaptersList.append(button);
    }
    $('#book-chapters-clear').hidden = !chaptersList.childElementCount;
    if (src.batch && !$('#book-title').value) $('#book-title').value = source.title || 'Audiobook';
    picker.replaceChildren(el('option', { textContent: 'Entire document', value: '' }),
      ...chapters.map(({ title, index }, i) => el('option', { textContent: (i + 1) + '. ' + title, value: String(index) })));
    picker.value = src.chapter ? String(src.chapter.index) : '';
    if (reply.quote) {
      quote = { ...reply.quote, title: cleanTitle(reply.quote.title) };
      phase = 'quoted';
      watchExpiry();
      render();
      if (src.batch && quote.supported) return updateBookReview();
      if (!quote.supported) say(problemText(quote));
      else say(free() ? `${quoteName()}: free. Press Make the MP3 when you're ready.` : `${quoteName()}: ${costWords(quote).amount}. Agree to the cost, then press Make the MP3.`);
      return;
    }
    phase = 'idle';
    failure = {
      text: QUOTE_FAILURES[reply.code] ?? (['kindle', 'google-docs'].includes(reply.code) && reply.message ? reply.message : `Tellry couldn't work out the cost: ${reply.message || 'the export backend did not answer.'}`),
      retry: requotable() && !['private-export', 'pdf', 'no-remainder', 'kindle'].includes(reply.code),
    };
    if (reply.code === 'pdf' && Number.isInteger(src.tabId)) failure.action = { label: 'Open in reader view', run: () => openPdf(src.tabId) };
    render();
    say(failure.text);
  }

  // A PDF in Chrome's viewer: opened in reader view, beside it, to save from there.
  async function openPdf(tabId) {
    const opened = await Promise.resolve(openReader(tabId)).catch((error) => ({ error: error.message }));
    failure = opened?.ok
      ? { text: "The PDF is open in reader view, in the tab beside it. Press Save as audio… in Tellry's popup there." }
      : {
        text: `Tellry couldn't open the PDF in reader view${opened?.error ? `: ${opened.error}` : '. If its tab was closed, open the PDF again.'}`,
        action: { label: 'Open in reader view', run: () => openPdf(tabId) },
      };
    render();
    say(failure.text);
  }

  async function updateBookReview() {
    if (!source?.batch || !quote?.supported || phase !== 'quoted' || book || dead) return;
    const mine = ++reviewing;
    review = metadata = null;
    agreed = $('#book-retry').checked = false;
    report(folder || asDownload() ? 'Checking saved chapters…' : '');
    render();
    try {
      const details = { title: $('#book-title').value.trim() || 'Audiobook', author: $('#book-author').value.trim(),
        cover: await artwork($('#book-art').files[0]), m4b: !!source.m4b, aac: !!source.m4b && await supportsBookAAC(), download: asDownload() };
      if (mine !== reviewing) return;
      if (details.m4b) $('#book-codec').textContent = details.aac
        ? 'AAC audio · One file named after the book.' + (details.download ? '' : ' Choose a new title if the file already exists.')
        : 'AAC encoding is unavailable here. This M4B uses MP3 audio, which some players may not support.';
      const result = await reviewBook(plan, quote, folder, details);
      if (mine !== reviewing) return;
      result.available = result.temporary ? await availableSpace(doc.defaultView) : null;
      if (mine !== reviewing) return;
      metadata = details;
      review = result;
      report('');
      say(shortOnSpace() ? spaceWarning() : `Remaining generation cost for ${quoteName()} is ${costWords(result.quote).amount}.`);
    } catch (error) {
      if (mine !== reviewing) return;
      report(error.message || 'Could not check the audiobook folder.');
    }
    render();
  }

  function spaceWarning() {
    const advice = source.m4b && !metadata?.download ? 'Free space or try numbered MP3s.' : 'Free some space before starting.';
    return `Chrome needs about ${size(review.temporary)} of temporary space, but only ${size(review.available)} is available. ${advice} No speech was requested.`;
  }

  async function startBook() {
    if (!(folder || metadata?.download) || !plan?.length || book) return;
    const controller = new AbortController();
    book = controller;
    const accepted = quote;
    const retry = $('#book-retry').checked;
    const from = { ...source, hasChapters: chapters.length > 1 };
    const { download } = metadata;
    let blocked = false, held, done;
    phase = 'starting';
    activeStart = { dispatched: true };
    render();
    try {
      if (review.quote.clips && !from.multilingual && !(await beforeStart())) throw new Error('Allow access to this voice before starting.');
      // A long review or permission prompt may have made the estimate stale.
      // Recheck before consuming the quote, opening a file or asking for speech.
      if (review.temporary) review.available = await availableSpace(doc.defaultView);
      controller.signal.throwIfAborted();
      if (expired()) throw new Error('Get a fresh quote to start.');
      if (shortOnSpace()) {
        blocked = true;
        say(spaceWarning());
        return;
      }
      if (!(await client.dismiss(accepted)).ok) throw new Error('Check the quote and try again.');
      if (download) held = await store.create();
      done = await makeBook({ folder: held?.folder ?? folder, metadata, plan, source: from, client, signal: controller.signal, report, review, retry });
      report((download ? 'Finished. ' + done.name + ' is ready with ' + count(done.saved, 'chapter') + '. Press Save audiobook under Files to download it.'
        : done.name ? 'Finished. Saved ' + done.name + ' with ' + count(done.saved, 'chapter') + '.'
        : 'Finished. Saved ' + count(done.saved, 'chapter') + ' and skipped ' + done.skipped + ' already in the folder.') +
        (done.cleanupPending ? ' Some temporary audio could not be removed yet.' : ''));
    } catch (error) {
      report('Stopped. ' + (controller.signal.aborted ? (from.m4b ? 'The M4B was cancelled.' : download ? 'The audiobook was cancelled.' : 'Finished chapters are in your folder.') : error.message) +
        ' Review saved progress before resuming. An interrupted request may have been charged.');
    } finally {
      // An incomplete file that can't be deleted now is removed with the expired books.
      await held?.close(!!done).catch(() => {});
      if (done && download) await refreshBooks();
      book = activeStart = null;
      phase = 'quoted';
      agreed = false;
      $('#book-retry').checked = false;
      if (!blocked) {
        dead = 'finished';
        notice = { text: 'Review a new quote to make or resume an audiobook.', action: requoteAction() };
      }
      render();
    }
  }

  async function start() {
    if (!canStart()) return;
    if (source.batch) return startBook();
    const accepted = quote;
    const attempt = { cancelled: false, dispatched: false };
    activeStart = attempt;
    const current = () => activeStart === attempt && quote === accepted;
    const refuse = (reply) => {
      if (!current()) return;
      activeStart = null;
      phase = 'quoted';
      notice = explain(attempt.cancelled ? { code: 'cancelled' } : reply);
      render();
      say(notice?.text ?? 'Cancelled.');
    };
    const canDispatch = () => {
      if (!current() || attempt.cancelled) return false;
      if (!expired()) return true;
      refuse({ code: 'quote-expired' });
      return false;
    };
    phase = 'starting';
    notice = null;
    render();
    // Asked on the click itself: Chrome's permission prompt needs it.
    let ready;
    try { ready = source.multilingual || await beforeStart(); } catch { ready = false; }
    if (!canDispatch()) return;
    if (!ready) return refuse({ code: 'needs-access' });

    // The quote id is the job id. Persist it before sending Start so even a page that closes
    // during dispatch can find the result. Don't ask for status on our own storage notification.
    const entry = {
      id: accepted.id, title: source.chapter ? quoteName() : source.title || accepted.title || '', part: source.part ?? 1,
      remainderOf: source.remainderOf ?? null, startedAt: now(),
    };
    // A provisional entry mustn't evict a real file if this Start is refused.
    const displaced = files[MAX_FILES - 1];
    if (!exports.has(entry.id)) exports.set(entry.id, { state: 'checking' });
    try {
      await keepFile(entry);
    } catch {
      dropFile(entry.id, displaced);
      return refuse({ message: "Tellry couldn't remember this file. Try again." });
    }
    if (!canDispatch()) {
      await forgetFile(entry.id, displaced);
      renderFiles();
      return;
    }
    attempt.dispatched = true;
    const reply = await client.start(accepted);
    if (attempt.cancelled && (reply.ok || reply.code === 'failed')) client.cancel(entry.id);
    // A lost reply (or an already consumed quote) can still mean the runner accepted the job.
    // Prefer progress we already saw to a delayed or missing status response.
    if (reply.code === 'failed' || reply.code === 'no-quote') await refresh(entry);
    const state = exports.get(entry.id)?.state;
    if (!reply.ok && (!state || state === 'checking' || state === 'gone')) {
      await forgetFile(entry.id, displaced);
      renderFiles();
      refuse(reply);
      return;
    }
    if (reply.ok && state === 'checking') {
      exports.set(entry.id, { id: entry.id, state: 'running', completed: 0, total: accepted.clips ?? 0, seconds: 0 });
    }
    if (current()) showStarted(entry);
    else renderFiles();
  }

  function showStarted(entry) {
    clearQuote();
    render();
    say(`${nameOf(entry)}. ${fileStatus(exports.get(entry.id))}`);
    itemFor(entry.id)?.querySelector('button')?.focus();
  }

  // What a refused start means for the quote on screen. None of these starts anything again.
  function explain(reply) {
    const until = quote.expiresAt != null ? ` This quote is good until ${timeOf(quote.expiresAt)}.` : '';
    switch (reply.code) {
      case 'needs-access':
        return { text: "Tellry needs your permission to reach this voice's server or service. Press Make the MP3 to be asked again." };
      case 'price-changed':
        quote = { ...reply.quote, title: quote.title };
        agreed = false;
        dead = null;
        watchExpiry();
        return {
          text: quote.supported
            ? 'The price changed since your quote. Check the new one: nothing is made until you agree to it and press Make the MP3 again.'
            : 'The price changed since your quote, and this can no longer be saved as audio.',
        };
      case 'cancelled':
        if (editor.unsaved) {
          dead = 'cancelled';
          agreed = false;
          return { text: 'Cancelled. Your edits are still here.', action: requoteAction() };
        }
        clearQuote();
        return null;
      case 'busy':
        return { text: `Another file is still being made. Press Try again once it has finished.${until}`, retry: true };
      case 'keys-locked':
        return {
          text: `Your API keys are locked. Unlock them, then press Make the MP3 again.${until}`,
          action: unlockKeys ? { label: 'Unlock your keys', run: unlockKeys } : null,
        };
      case 'no-key':
        return { text: `This voice has no API key. Add it under API keys, then press Make the MP3 again.${until}` };
      case 'budget-reached':
        return {
          text: `This month's spending limit is reached, so nothing was sent to the paid voice. Raise the limit under Usage & spend, or wait for next month, then press Make the MP3 again.${until}`,
          action: openSpending ? { label: 'Open Usage & spend', run: openSpending } : null,
        };
      case 'budget-unavailable':
        return { text: `Tellry couldn't check this month's spending limit, so nothing was sent to the paid voice. Press Try again in a moment.${until}`, retry: true };
      case 'voice-changed':
        dead = reply.code;
        return { text: 'The voice changed after this quote, so it no longer applies.', action: requotable() ? requoteAction() : null };
      case 'quote-expired':
        dead = reply.code;
        return { text: 'This quote has expired. Get a new one to see the price now.', action: requotable() ? requoteAction() : null };
      case 'no-quote':
        dead = reply.code;
        return { text: 'This quote was replaced by a newer one, asked for in another Tellry tab, or it was already used.', action: requotable() ? requoteAction() : null };
    }
    return { text: `The file couldn't be started: ${reply.message || 'the export backend did not answer.'}` };
  }

  function cancelStart() {
    if (!activeStart || activeStart.cancelled) return;
    activeStart.cancelled = true;
    if (!activeStart.dispatched) {
      if (editor.unsaved) {
        activeStart = null;
        phase = 'quoted';
        agreed = false;
        render();
      } else dismiss();
      say('Cancelled.');
      return;
    }
    client.cancelStart(quote);
    render();
  }

  function dismiss() {
    if (quote?.id && !dead) client.dismiss(quote);
    asked++;
    clearQuote();
    render();
    heading.focus();
  }

  // --- The files ------------------------------------------------------------------------------------

  const itemFor = (id) => [...list.children].find((li) => li.dataset.id === id);

  async function keepFile(entry) {
    files = [entry, ...files.filter((file) => file.id !== entry.id)].slice(0, MAX_FILES);
    await storage.set({ [FILES_KEY]: files });
  }

  function dropFile(id, displaced) {
    files = files.filter((file) => file.id !== id);
    if (displaced && files.length < MAX_FILES && !files.some((file) => file.id === displaced.id)) files.push(displaced);
    exports.delete(id);
  }

  async function forgetFile(id, displaced) {
    dropFile(id, displaced);
    await storage.set({ [FILES_KEY]: files });
  }

  // Status replies and events race each other. Never move a finished file back to running or
  // replace evidence of a running job with an earlier count or a missing reply.
  function updateStatus(id, status) {
    const before = exports.get(id);
    if (before?.state === 'done' || before?.state === 'stopped') return;
    if (before?.state === 'running' && (!status?.state || status.state === 'gone'
      || (status.state === 'running' && status.completed < before.completed))) return;
    exports.set(id, status?.state ? status : { state: 'unconfirmed' });
  }

  async function refresh(entry, { manual = false } = {}) {
    const before = exports.get(entry.id);
    const status = await client.status(entry.id);
    if (!files.some((file) => file.id === entry.id)) return;
    if (manual && status.state === 'gone' && before === exports.get(entry.id) && before?.state === 'running') {
      exports.set(entry.id, status);
    } else updateStatus(entry.id, status);
  }

  function saveAs(name, url) {
    try {
      const link = el('a', { href: url(), download: name, hidden: true });
      doc.body.append(link);
      link.click();
      link.remove();
      say(`Saving ${name}.`);
    } catch (error) {
      say(`The file couldn't be saved: ${error?.message || error}`);
    }
  }

  const save = (entry, exported) => saveAs(saveName(entry, exported), () => client.fileUrl(exported));

  // Kept until it's deleted or expires: the page can't tell whether a download finished.
  function saveBook({ id, name, file }) {
    saveAs(name, () => {
      if (!bookUrls.has(id)) bookUrls.set(id, doc.defaultView.URL.createObjectURL(file));
      return bookUrls.get(id);
    });
  }

  async function removeBook({ id, name }) {
    if (!doc.defaultView.confirm(`Delete Tellry's copy of ${name}? Check that your download has finished first. Making it again may cost money.`)) return;
    try {
      await store.remove(id);
    } catch (error) {
      say(`The audiobook couldn't be deleted: ${error?.message || error}`);
      return;
    }
    if (bookUrls.has(id)) doc.defaultView.URL.revokeObjectURL(bookUrls.get(id));
    bookUrls.delete(id);
    await refreshBooks();
    renderFiles();
    say(`Deleted ${name}.`);
    heading.focus();
  }

  async function refreshBooks() {
    books = await store.list().catch(() => books);
  }

  function bookItem(entry) {
    const action = (label, className, run) => {
      const button = el('button', { type: 'button', className, textContent: label });
      button.setAttribute('aria-label', `${label}: ${entry.name}`);
      button.addEventListener('click', () => run(entry));
      return button;
    };
    const until = new Date(entry.expires).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
    return el('li', { className: 'export-file' },
      el('div', { className: 'export-file-text' },
        el('span', { className: 'export-file-name', dir: 'auto', textContent: entry.name }),
        el('span', { className: 'export-file-status', textContent: `Ready: ${size(entry.file.size)}. Tellry deletes its copy on ${until}.` })),
      el('div', { className: 'export-file-actions' },
        action('Save audiobook', 'primary', saveBook), action('Delete', 'secondary', removeBook)));
  }

  function renderBooks() {
    const shown = books.map(({ id }) => id).join();
    if (bookList.dataset.shown === shown) return; // keeps the focus on its buttons
    bookList.dataset.shown = shown;
    bookList.replaceChildren(...books.map(bookItem));
  }

  async function remove(entry, exported) {
    if (exported && exported.state !== 'gone') {
      const reply = await client.release(entry.id);
      if (reply.code) {
        if (reply.code === 'cleanup-pending') {
          // The URL and remainder are already gone. Only deletion can still be retried.
          exports.set(entry.id, { state: 'stopped', ...reply });
          renderFiles();
        }
        say(`The file couldn't be deleted: ${reply.message || reply.code}`);
        return;
      }
    }
    const items = [...list.children];
    const at = items.findIndex((li) => li.dataset.id === entry.id);
    await forgetFile(entry.id);
    render();
    say(`Deleted ${nameOf(entry)}.`);
    const next = list.children[Math.min(at, list.children.length - 1)];
    (next?.querySelector('button') ?? heading).focus();
  }

  function keepDraft() {
    if (!editor.open && !source?.edits?.length && !(phase === 'quoting' && preview)) return false;
    const text = 'Close the current draft before requesting another export. Your edits are still here.';
    if (!failure) {
      failure = { text, draftNotice: true };
      renderQuote();
    }
    say(text);
    return true;
  }

  function act(entry, action, button) {
    const exported = exports.get(entry.id);
    if (action === 'cancel') {
      button.disabled = true;
      client.cancel(entry.id);
    } else if (action === 'check') {
      button.disabled = true;
      refresh(entry, { manual: true }).then(renderFiles);
    } else if (action === 'save') save(entry, exported);
    else if (action === 'rest') {
      if (keepDraft()) return;
      requestQuote({ remainderOf: entry.id, title: entry.title, part: (entry.part ?? 1) + 1 });
      card.scrollIntoView?.({ block: 'nearest' });
      $('#export-name').focus();
    } else if (action === 'spending') openSpending?.();
    else if (action === 'delete') remove(entry, exported);
  }

  function fileStatus(exported) {
    switch (exported?.state) {
      case 'running':
        return exported.total ? `Making the file: ${exported.completed} of ${exported.total} parts done.` : 'Making the file…';
      case 'done':
        return `Ready: ${exported.seconds ? `${duration(exported.seconds)}, ` : ''}${size(exported.file?.bytes ?? exported.bytes)}.`;
      case 'stopped': {
        // Only what's in the file counts as saved.
        const kept = exported.file
          ? ` The first ${exported.file.clips} of ${exported.total} parts are in the file.`
          : exported.completed > 0 ? ' No file was kept.' : '';
        return `${stopWords(exported)}${kept}`;
      }
      case 'gone':
        return 'Tellry no longer has this file.';
      case 'unconfirmed':
        return "Tellry couldn't check whether the file was made. Check again before starting another export.";
    }
    return 'Checking…';
  }

  function fileItem(entry) {
    const exported = exports.get(entry.id);
    const name = nameOf(entry);
    const parted = (entry.part ?? 1) > 1 || files.some((file) => file.remainderOf === entry.id);
    const buttons = [];
    const add = (action, label, primary = false) => {
      const b = el('button', { type: 'button', className: primary ? 'primary' : 'secondary', textContent: label });
      b.dataset.action = action;
      b.setAttribute('aria-label', `${label}: ${name}${parted ? `, part ${entry.part ?? 1}` : ''}`);
      buttons.push(b);
    };
    const state = exported?.state ?? 'checking';
    if (state === 'running') add('cancel', 'Cancel');
    if (state === 'unconfirmed' || state === 'running') add('check', 'Check status');
    if (exported?.file) add('save', exported.file.partial ? 'Save the finished part' : 'Save MP3', true);
    if (state === 'stopped' && exported.remainder) add('rest', exported.file ? 'Quote the rest' : 'Quote it again');
    if (state === 'stopped' && exported.code === 'budget-reached' && openSpending) add('spending', 'Spending limit');
    if (state === 'done' || state === 'stopped') add('delete', 'Delete');
    if (state === 'gone') add('delete', 'Remove');
    const progress = state === 'running' && exported.total
      ? el('progress', { className: 'export-progress', max: exported.total, value: exported.completed })
      : null;
    progress?.setAttribute('aria-label', `Progress: ${name}`);
    return el('li', { className: 'export-file' },
      el('div', { className: 'export-file-text' },
        el('span', { className: 'export-file-name', dir: 'auto', textContent: name }),
        parted ? el('span', { className: 'export-part', textContent: `Part ${entry.part ?? 1}` }) : null,
        el('span', { className: 'export-file-status', textContent: fileStatus(exported) }),
        progress),
      el('div', { className: 'export-file-actions' }, ...buttons));
  }

  function renderFiles() {
    renderBooks();
    const focused = doc.activeElement?.closest?.('.export-file') && list.contains(doc.activeElement)
      ? { id: doc.activeElement.closest('.export-file').dataset.id, action: doc.activeElement.dataset.action } : null;
    list.replaceChildren(...files.map((entry) => {
      const li = fileItem(entry);
      li.dataset.id = entry.id;
      li.dataset.state = exports.get(entry.id)?.state ?? 'checking';
      return li;
    }));
    if (focused) {
      const item = itemFor(focused.id);
      (item?.querySelector(`button[data-action="${focused.action}"]`) ?? item?.querySelector('button'))?.focus();
    }
    const any = files.length > 0 || books.length > 0;
    $('#export-files-title').hidden = !any;
    $('#export-none').hidden = any || !!source;
  }

  // --- The quote ------------------------------------------------------------------------------------

  function renderQuote() {
    card.hidden = !source;
    if (!source) return;
    $('#export-name').textContent = quoteName();
    const waiting = phase === 'quoting';
    scope.hidden = editor.open || waiting || !quote || chapters.length < 2 || !!source.batch;
    // For the whole page: a chapter is chosen from the text as it is.
    $('#export-comments-row').hidden = editor.open || waiting || !quote || !comments || !!source.chapter;
    if (comments) {
      const amount = `${Number(comments.characters.toPrecision(2)).toLocaleString('en')} characters`;
      $('#export-comments').checked = comments.skipped;
      $('#export-comments-note').textContent = comments.skipped
        ? `This page has about ${amount} of comments. They won’t be in the file.` : `The file includes about ${amount} of comments.`;
    }
    $('#export-comments').disabled = phase !== 'quoted' || editor.open;
    $('#book-options').hidden = editor.open || waiting || !Number.isInteger(source.tabId);
    $('#export-editor').hidden = !editor.available || phase === 'starting';
    $('#edit-reset').hidden = !source.edits?.length || phase === 'starting' || editor.open;
    $('#book-options').disabled = phase !== 'quoted' || editor.open;
    $('#book-local').checked = !!source.multilingual;
    $('#book-single').checked = !source.batch;
    $('#book-batch').checked = !!source.batch && !source.m4b;
    $('#book-m4b').checked = !!source.m4b;
    $('#book-codec').hidden = !source.m4b;
    $('#book-details').hidden = !source.batch;
    $('#book-folder').hidden = !hasPicker();
    $('#book-folder-note').hidden = asDownload();
    $('#book-download-note').hidden = !asDownload();
    picker.disabled = phase !== 'quoted' || editor.open;
    $('#export-wait').textContent = waiting ? 'Working out how long it is and what it costs…' : '';
    $('#export-wait').hidden = !waiting;
    const shown = quote && !waiting;
    const facts = $('#export-facts');
    facts.hidden = editor.open || !shown || !quote.supported || (source.batch && dead === 'finished');
    if (shown && quote.supported) {
      const cost = costWords(estimate());
      const row = (term, ...value) => el('div', {}, el('dt', { textContent: term }), el('dd', {}, ...value));
      const voice = source.multilingual ? 'Kitten Mini · multilingual' : [ENGINES[quote.engine] ?? quote.engine, quote.model].filter(Boolean).join(' · ');
      const text = quote.characters != null
        ? `${quote.characters.toLocaleString('en')} characters${quote.clips ? `, in ${quote.clips} part${quote.clips === 1 ? '' : 's'}` : ''}` : null;
      facts.replaceChildren(...[
        voice ? row('Voice', voice) : null,
        lengthWords(quote.minutes) ? row('Length', lengthWords(quote.minutes)) : null,
        text ? row('Text', text) : null,
        review ? row(book ? 'At start' : 'To make', `${count(review.quote.clips, 'clip')} remaining · ${count(review.saved, 'clip')} reusable · ${source.m4b || metadata.download ? count(plan.length, 'chapter') : count(review.skipped.size, 'chapter') + ' in folder'}`) : null,
        review ? row('Generate', review.seconds ? `About ${duration(Math.ceil(review.seconds))} (${review.measured ? 'based on saved clips' : 'assuming real-time speech'}), plus encoding and saving.` : 'No new speech needed.') : null,
        review ? row('Disk', metadata.download
          ? `About ${size(review.output)} to download. Making it needs about ${size(review.temporary)} of browser storage. ${size(review.stored)} of saved clips.`
          : `About ${size(review.output)} in the folder and ${size(review.temporary)} more temporary space. ${size(review.stored)} of saved clips.`) : null,
        review?.temporary && !book ? row('Chrome', review.available == null
          ? 'Free space unknown. Check available storage before starting.'
          : `About ${size(review.available)} available for temporary files.`) : null,
        row(book ? 'Quoted' : review ? 'Cost left' : 'Cost', el('strong', { className: 'export-amount', textContent: cost.amount }),
          cost.detail ? el('span', { className: 'export-cost-detail', textContent: cost.detail }) : null,
          quote.nextPrice ? el('span', { className: 'export-cost-detail', textContent: `The price changes on ${dateOf(quote.nextPrice.from)}.` }) : null),
      ].filter(Boolean));
    } else facts.replaceChildren();
    const problem = $('#export-problem');
    problem.hidden = !(shown && !quote.supported) && !failure;
    problem.textContent = failure?.text ?? (shown && !quote.supported ? problemText(quote) : '');

    const open = shown && quote.supported && !dead && !editor.open;
    const expiryNote = $('#export-expiry');
    expiryNote.hidden = !(open && quote.expiresAt != null);
    expiryNote.textContent = open && quote.expiresAt != null
      ? `This price is good until ${timeOf(quote.expiresAt)}. Nothing is made, or paid for, until you press ${source.batch ? 'Make audiobook' : 'Make the MP3'}.` : '';

    const agreeRow = $('#export-agree-row');
    const uncertain = open && review?.uncertain.length;
    $('#book-retry-row').hidden = !uncertain;
    $('#book-retry-text').textContent = uncertain
      ? `The provider may already have charged for ${review.uncertain.join(' and ')}. Check your bill first. I agree to retry and risk a duplicate charge.` : '';
    $('#book-retry').disabled = phase === 'starting' || shortOnSpace();
    const agreeText = open && (!source.batch || review) ? costWords(estimate()).agree : null;
    agreeRow.hidden = !agreeText;
    $('#export-agree-text').textContent = agreeText ?? '';
    const agree = $('#export-agree');
    agree.checked = agreed;
    agree.disabled = phase === 'starting' || shortOnSpace();
    $('#book-clear').disabled = !!book || editor.open;
    if (!plan) $('#book-chapters-clear').hidden = true;
    $('#book-chapters-clear').inert = !!book || editor.open;

    const noticeBox = $('#export-notice');
    const lowSpace = open && !book && shortOnSpace();
    noticeBox.hidden = (!notice && !lowSpace) || editor.open;
    $('#export-notice-text').textContent = lowSpace ? spaceWarning() : notice?.text ?? '';
    const noticeAction = $('#export-notice-action');
    noticeAction.hidden = !lowSpace && !notice?.action;
    noticeAction.textContent = lowSpace ? 'Check space again' : notice?.action?.label ?? '';

    const startButton = $('#export-start');
    startButton.hidden = !open;
    startButton.disabled = !canStart() || (source.batch && !plan?.length);
    startButton.textContent = phase === 'starting' ? 'Starting…' : notice?.retry ? 'Try again' : 'Make the MP3';
    if (source.batch) startButton.textContent = book ? 'Making audiobook…' : 'Make audiobook';
    const cancel = $('#export-cancel-start');
    cancel.hidden = phase !== 'starting';
    const cancelRequested = !!activeStart?.cancelled;
    cancel.disabled = cancelRequested;
    cancel.textContent = cancelRequested ? 'Cancelling…' : 'Cancel';
    const retry = $('#export-retry');
    retry.hidden = editor.open || (!failure?.action && !failure?.retry);
    retry.textContent = failure?.action?.label ?? 'Try again';
    const close = $('#export-dismiss');
    close.hidden = phase === 'starting' || editor.open;
    close.textContent = open ? "Don't make it" : 'Close';
  }

  function render() {
    renderQuote();
    renderFiles();
  }

  // --- Wiring ---------------------------------------------------------------------------------------

  async function clearProgress(progress, chapter) {
    const target = progress ? 'the clips and charge warning for chapter ' + chapter : 'all saved audiobook clips and pending charge warnings';
    if (book || !doc.defaultView.confirm('Delete ' + target + '? Your saved files will stay in their folders. Regenerating clips may cost money again.')) return;
    const result = await client.clearBookProgress(progress);
    $('#book-clear-result').textContent = result.ok ? (progress ? 'Chapter progress deleted.' : 'Audiobook progress deleted.')
      : 'Could not delete progress. Stop any running audiobook and review a new quote.';
    if (source?.batch && !book) await requestQuote({ ...source });
  }
  $('#book-clear').addEventListener('click', () => clearProgress());
  $('#book-retry').addEventListener('change', render);
  for (const id of ['#book-title', '#book-author', '#book-art']) $(id).addEventListener('input', updateBookReview);
  $('#book-folder').addEventListener('click', async () => {
    const previous = source;
    try {
      const chosen = await doc.defaultView.showDirectoryPicker({ mode: 'readwrite' });
      if (previous !== source || book) return;
      folder = chosen;
      $('#book-folder').textContent = 'Folder · ' + chosen.name;
      await updateBookReview();
    } catch (error) {
      if (error.name === 'AbortError' || previous !== source || book) return;
      if (folder) return report('Could not open that folder. Tellry will keep using ' + folder.name + '.');
      pickerFailed = true;
      await updateBookReview();
      if (review) report('Tellry could not open a folder. It will make one file for you to save instead.');
    }
  });
  for (const id of ['#book-single', '#book-batch', '#book-m4b', '#book-local']) $(id).addEventListener('change', () => {
    if (phase !== 'quoted' || !source) return;
    const m4b = $('#book-m4b').checked;
    const batch = m4b || $('#book-batch').checked;
    $('#book-codec').textContent = '';
    report('');
    requestQuote({ ...source, batch, m4b, multilingual: $('#book-local').checked, chapter: batch ? undefined : source.chapter });
  });
  picker.addEventListener('change', async () => {
    if (phase !== 'quoted' || !source) return;
    const chapter = chapters.find(item => String(item.index) === picker.value);
    await requestQuote({ ...source, chapter });
    if (!scope.hidden) picker.focus();
  });
  // For this file only. The text changes, so edits made to it are gone: asked about first.
  $('#export-comments').addEventListener('change', async (event) => {
    if (phase !== 'quoted' || !source) return;
    if (!editor.confirmDiscard()) {
      render();
      return;
    }
    report('');
    await requestQuote({ ...source, edits: [], skipComments: event.target.checked });
    if (!$('#export-comments-row').hidden) $('#export-comments').focus();
  });
  $('#export-agree').addEventListener('change', (event) => {
    agreed = event.target.checked;
    render();
  });
  $('#export-start').addEventListener('click', () => start());
  $('#export-cancel-start').addEventListener('click', () => book ? book.abort() : cancelStart());
  $('#export-dismiss').addEventListener('click', () => {
    if (editor.confirmDiscard()) dismiss();
  });
  $('#export-retry').addEventListener('click', () => (failure?.action ? failure.action.run() : requestQuote({ ...source, title: source.title })));
  $('#export-notice-action').addEventListener('click', () => {
    if (shortOnSpace() && !dead) updateBookReview();
    else notice?.action?.run();
  });
  list.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    const entry = files.find((file) => file.id === button?.closest('.export-file')?.dataset.id);
    if (button && entry && !button.disabled) act(entry, button.dataset.action, button);
  });

  // How each file is going, as the backend tells every page.
  client.onProgress((exported) => {
    if (!exported?.id) return;
    if (book && !files.some(file => file.id === exported.id)) return;
    const before = exports.get(exported.id)?.state;
    updateStatus(exported.id, exported);
    const entry = files.find((file) => file.id === exported.id);
    if (!entry || exports.get(exported.id) !== exported) return;
    if (activeStart?.dispatched && quote?.id === exported.id) return showStarted(entry);
    renderFiles();
    if (before !== exported.state && exported.state === 'done') say(`${nameOf(entry)} is ready to save.`);
    if (before !== exported.state && exported.state === 'stopped') say(`${nameOf(entry)}: ${stopWords(exported)}`);
  });
  // A newer quote, asked for in another tab, replaces the one shown here (there's one at a time).
  client.watchQuote((id) => {
    if (activeStart?.dispatched || !quote?.id || !id || id === quote.id || dead) return;
    activeStart = null;
    phase = 'quoted';
    dead = 'replaced';
    notice = { text: 'A newer quote, asked for in another Tellry tab, has replaced this one.', action: requotable() ? requoteAction() : null };
    render();
    say(notice.text);
  });

  // A tab handed over by the popup's button: quoted here, once.
  async function takeRequest(request) {
    if (!request || !Number.isInteger(request.tabId)) return;
    await storage.remove(EXPORT_REQUEST_KEY).catch(() => {});
    if (book) {
      say('Finish or stop the current audiobook first.');
      return;
    }
    if (keepDraft()) return;
    resetBook();
    const asking = requestQuote({ tabId: request.tabId, title: typeof request.title === 'string' ? request.title : '' });
    $('#export-name').focus();
    await asking;
  }
  onStorage?.addListener((changes, area) => {
    if (area !== 'session') return;
    if (changes[EXPORT_REQUEST_KEY]?.newValue) takeRequest(changes[EXPORT_REQUEST_KEY].newValue);
    // Files made from another of Tellry's pages.
    if (changes[FILES_KEY]) {
      files = changes[FILES_KEY].newValue ?? [];
      Promise.all(files.filter((file) => !exports.has(file.id)).map(refresh)).then(renderFiles, renderFiles);
      renderFiles();
    }
  });

  files = (await storage.get(FILES_KEY))?.[FILES_KEY] ?? [];
  render();
  await Promise.all([store.expire().catch(() => {}).then(refreshBooks), ...files.map(refresh)]);
  renderFiles();
  await takeRequest((await storage.get(EXPORT_REQUEST_KEY).catch(() => ({})))?.[EXPORT_REQUEST_KEY]);
  return { requestQuote };
}
