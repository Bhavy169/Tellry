// Modified 2026-12-22 for native Google Cloud TTS.
import { cloudSession } from './cloud-tts.js';
import { forSpeech, IN_BROWSER_ENGINES, DEVICE_MESSAGE, deviceError } from './on-device.js';
import { aheadWindow, playbackSettings } from './playback-settings.js';
import { chatHost, chatSettings, readChatPrefs } from './chat-prefs.js';
// Service worker: routes messages between the page (content script), the offscreen audio
// player, and chrome.tts. Kept stateless apart from chrome.storage.session so it survives restarts.
import { getSettings, updateSettings, originsFor, isWelcomeEngine } from './settings.js';
import { serverRefusal } from './server-transport.js';
import { createEngineAccess } from './engine-choice.js';
import { secrets, withEngineKey, SecretsLockedError, KEY_LOCK_ALARM } from './secrets.js';
import { KEYS_LOCKED_MESSAGE } from './key-modes.js';
import { READER_STATE_KEY, REMOTE_ACTIONS, nextReaderState, badgeFor, seekTarget, seekSentenceTarget } from './reader-state.js';
import { READER_TRANSCRIPT_KEY, normalizeTranscript } from './transcript-store.js';
import { errorCode, freeVoiceFor } from './diagnostics.js';
import { createPlacementStore, siteKey } from './player-placement.js';
import { loadPosition, writePosition, migratePositions } from './positions.js';
import { recordListening } from './daily-listening.js';
import { migrateLibrary, progressWriter, libraryItems, libraryLink } from './library.js';
import { geminiLibrary, geminiPersonalVoices, isCatalogVoice, GEMINI_LIBRARY_KEY, GEMINI_PERSONAL_KEY } from './gemini-voices.js';
import { PREVIEW_TEXT, previewTier, previewDecision, previewPrefs, safeSampleUrl } from './previews.js';
import { targetSettings, canReadWith, voiceTarget, voiceIdentity } from './voice-targets.js';
import { documentVoice, resolveDocumentSpeech } from './document-speech.js';
import { planFallback, decideFallback, backupLeft, activeBackup, backToMain, consentFacts, chunkingVoice, requiresSharingConsent } from './fallback.js';
import MODELS from './models.json' with { type: 'json' };
import { requestVoicePicker } from './voice-picker-request.js';
import { captureKindle } from './kindle-capture.js';
import { captureOcrRegion } from './ocr-capture.js';
import { isKindleUrl } from './kindle-data.js';
import { recordUsage, newRecordId, loadUsage, USAGE_LOCK } from './usage.js';
import { pricing, budgetStatus, budgetOn, admit, budgetNotice, requiresBudgetCheck, stopsAtLimit, budgetSettings } from './spending.js';
import { withLock } from './locks.js';
import { reconcile, reconciler, retryAfter, SYNC_ITEM, SYNC_STATE_KEY, SYNC_RETRY_ALARM } from './pref-sync.js';
import {
  shareUsage, collectUsage, isUsageSyncChange, SHARE_ALARM, SHARE_MINUTES, SHARE_STATE_KEY,
} from './usage-share.js';
import { followActionIcon } from './action-icon.js';
import { ttsWordSpan, voiceReportsWords, textLang as pageLang } from './word-timing.js';
import { createReadingQueue, originPattern, queueUrl } from './reading-queue.js';
import { protectedQueue } from './reading-crypto.js';
import { migrateCopies } from './library-copies.js';
import { idbValue } from './idb-kv.js';
import { createExportHandler, EXPORT_QUOTE_ALARM } from './export-flow.js';
import { bookCheckpoints, BOOK_TTL } from './book-checkpoints.js';
import { bookStore } from './book-store.js';
import { authorizeClip, exportCredentials } from './export-authority.js';
import { READER_DOC_PREFIX, READER_DOCS_KEY, MAX_READER_DOCS, isReaderDocId, readerDocId, readerDocOf } from './reader-doc.js';
import { isPdfUrl } from './pdf-text.js';
import { googleDocAt } from './google-docs.js';
import {
  SLEEP_TIMER_KEY, SLEEP_TIMER_ALARM, SLEEP_EXTEND_MINUTES, SLEEP_FADE_MS,
  normalizeSleepTimer, createSleepTimer, extendSleepTimer, isSleepTimerExpired,
} from './sleep-timer.js';
import { siteHostOf, resolveSettingsForHost, overrideForHost, setSiteOverride } from './site-prefs.js';

let creatingOffscreen = null;
const kindleRequests = new Map();
const ocrRequests = new Map();
const OCR_GRANT_TTL_MS = 5 * 60 * 1000;
const OCR_GRANTS_KEY = 'ocrCaptureGrants';
const ocrGrants = new Map(); // tabId -> { url, expiresAt }
const ocrGrantUrl = (url) => (typeof url === 'string' && url ? url.split('#')[0] : '');

async function issueOcrGrant(tabId, url = '') {
  const grant = { url: ocrGrantUrl(url), expiresAt: Date.now() + OCR_GRANT_TTL_MS };
  ocrGrants.set(tabId, grant);
  await withLock('narro-ocr-grants', async () => {
    const saved = (await chrome.storage.session.get(OCR_GRANTS_KEY))[OCR_GRANTS_KEY];
    const next = { ...(saved && typeof saved === 'object' ? saved : {}), [String(tabId)]: grant };
    await chrome.storage.session.set({ [OCR_GRANTS_KEY]: next });
  }).catch(() => {});
}

async function clearOcrGrant(tabId) {
  ocrGrants.delete(tabId);
  await withLock('narro-ocr-grants', async () => {
    const saved = (await chrome.storage.session.get(OCR_GRANTS_KEY))[OCR_GRANTS_KEY];
    if (!saved || typeof saved !== 'object' || !(String(tabId) in saved)) return;
    const next = { ...saved };
    delete next[String(tabId)];
    await chrome.storage.session.set({ [OCR_GRANTS_KEY]: next });
  }).catch(() => {});
}

async function consumeOcrGrant(tabId, senderUrl = '') {
  return withLock('narro-ocr-grants', async () => {
    const saved = (await chrome.storage.session.get(OCR_GRANTS_KEY))[OCR_GRANTS_KEY];
    const fromStorage = saved && typeof saved === 'object' ? saved[String(tabId)] : null;
    const grant = ocrGrants.get(tabId) || fromStorage || null;
    ocrGrants.delete(tabId);
    if (saved && typeof saved === 'object' && String(tabId) in saved) {
      const next = { ...saved };
      delete next[String(tabId)];
      await chrome.storage.session.set({ [OCR_GRANTS_KEY]: next }).catch(() => {});
    }
    if (!grant || !Number.isFinite(grant.expiresAt) || Date.now() > grant.expiresAt) return false;
    const normalizedSender = ocrGrantUrl(senderUrl);
    if (grant.url && normalizedSender && grant.url !== normalizedSender) return false;
    return true;
  });
}

// Keys in chrome.storage.session are for Tellry's pages and this worker only (Chrome's default); make
// sure nothing has opened them to content scripts. Then move any keys an older Tellry left in the
// settings, now rather than at the first save.
chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch(() => {});
// Chrome sync too: it holds the synced preferences, other computers' usage and any encrypted keys,
// and the content script never reads it. (chrome.storage.local stays readable there: the page
// script reads the settings without keys. It asks the worker for a position.)
chrome.storage.sync.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch(() => {});
secrets.migrate().catch((error) => console.error('Tellry: moving API keys out of the settings failed.', error));

// The idle lock (Passphrase mode): the alarm wakes this worker when the keys are due to lock. Reads
// find them locked from the deadline on anyway; this removes the unlocked key, which every page sees.
chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === KEY_LOCK_ALARM) secrets.expire().catch(() => {});
});
secrets.expire().catch(() => {}); // after a restart of the worker, an alarm may be due already

// When the keys change, lock or are reset, the player stops warming clips with the key it was given,
// and a key looked up meanwhile is looked up again.
let keyChanges = 0;
secrets.onChange(() => {
  keyChanges++;
  toOffscreen({ cmd: 'drop-keys' }, { create: false }).catch(() => {});
  // Voices someone made belong to the account whose key listed them (gemini-voices.js); a list is
  // also checked against the key it's shown with, but there's no reason to keep it past a change.
  chrome.storage.session.remove(GEMINI_PERSONAL_KEY).catch(() => {});
});

// The settings with the engine's key, for the player, as they are now: if the keys change while it's
// looked up, it's looked up again. While locked, says so in the words the player shows.
async function speechSettings(settings) {
  for (let tries = 0; ; tries++) {
    const changes = keyChanges;
    let speech;
    try {
      speech = await withEngineKey(settings);
    } catch (error) {
      if (error instanceof SecretsLockedError) throw new SecretsLockedError(KEYS_LOCKED_MESSAGE);
      throw error;
    }
    if (changes === keyChanges || tries >= 2) return speech;
  }
}

// Invalidate a pending start before awaiting any storage, even while a backup is
// still looking up its key or starting the player. Other tabs cannot pause it.
let speechTurn = 0;
let speakingTab = null;
// How many times each tab's reading page has gone (closed, reloaded or navigated away; see the
// `reader` port below). A sentence whose page has gone since it was asked for never starts.
const pagesGone = new Map();
const timesGone = (tabId) => pagesGone.get(tabId) ?? 0;

async function ensureOffscreen() {
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }
  if (contexts.length) return;
  creatingOffscreen ??= chrome.offscreen
    .createDocument({ url: 'offscreen.html', reasons: ['AUDIO_PLAYBACK', 'WORKERS'], justification: 'Play synthesized speech; run local Kokoro and offline OCR workers; process page images' })
    .finally(() => (creatingOffscreen = null));
  await creatingOffscreen;
}

const sendOffscreen = (msg) => chrome.runtime.sendMessage({ target: 'offscreen', ...msg });

async function toOffscreen(msg, { create = true } = {}) {
  if (create) await ensureOffscreen();
  else if (creatingOffscreen || !(await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length || creatingOffscreen) return null;
  return sendOffscreen(msg);
}

function toTab(tabId, msg) {
  return chrome.tabs.sendMessage(tabId, msg).catch(() => {});
}

async function claimTab(tabId) {
  const { readerTab } = await chrome.storage.session.get('readerTab');
  await chrome.storage.session.set({ readerTab: tabId });
  if (readerTab != null && readerTab !== tabId) {
    await endReading(); // that tab's backup voice, if any, isn't this one's
    toTab(readerTab, { type: 'tts-event', event: 'preempted' });
  }
}

async function stopSpeech() {
  chrome.tts.stop();
  await toOffscreen({ cmd: 'stop' }, { create: false });
  await endReading();
}

// --- Backup voices (see fallback.js) ------------------------------------------------------------
// In chrome.storage.session, so a restarted service worker carries on:
// - SPEAKING_KEY: the sentence being read and its key-free voice identity, so a failure that arrives
//   after a stop never starts a backup and a removed backup's paused audio isn't reused;
// - FALLBACK_KEY: the backup reading this tab's reading, from the first failure until the reading
//   stops. `approved` covers price, `shared` covers external speech for this tab and reading scope.
//   Only an in-browser backup may stay active across readings.

const SPEAKING_KEY = 'readingSpeech';
const FALLBACK_KEY = 'readingFallback';

// The reading ends (a stop, or another tab reads): its backup goes, and any question still open
// with it, unless the reader chose to stay with that backup (then only the question goes).
async function endReading() {
  const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
  await chrome.storage.session.remove(SPEAKING_KEY);
  if (saved?.sticky && !requiresSharingConsent(saved.target)) {
    const { pending: _, shared, approved, ...kept } = saved;
    await chrome.storage.session.set({ [FALLBACK_KEY]: kept });
  } else {
    await chrome.storage.session.remove(FALLBACK_KEY);
  }
}

/**
 * The voice to read `tabId`'s sentences with: its backup while one reads (fallback.js activeBackup:
 * still listed, the same main voice, sharing and spending approved), else the main one. Every
 * request for the reading's audio (speaking, prefetching, looking in the cache) goes through here,
 * so a backup still waiting for the reader's answer gets nothing.
 */
async function readingVoice(tabId, settings, msg) {
  const speculative = msg.type === 'prefetch' || msg.type === 'cached';
  const session = await chrome.storage.session.get(speculative ? [FALLBACK_KEY, SPEAKING_KEY] : FALLBACK_KEY);
  const saved = session[FALLBACK_KEY];
  // Do not redirect speculative text to a remote primary while a question is open,
  // or while an automatic chat is using its own local voice.
  if (speculative && (saved?.pending || session[SPEAKING_KEY]?.localChat)) return null;
  const target = activeBackup(saved, settings, tabId, msg.fallbackScope);
  if (settings.onDeviceOnly && !IN_BROWSER_ENGINES.has(target?.engine)) return settings;
  return (target && targetSettings(settings, target)) || settings;
}

/** What the player shows of the backup reading `tabId`'s sentences ('speak' reply), or null. */
async function backupShown(tabId, settings, voice) {
  if (voice === settings) return null;
  const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
  return { voice: chunkingVoice(voice), ...(saved?.shown || {}), sticky: !!saved?.sticky };
}

// Parts of the settings page the player may open it at.
const OPTION_SECTIONS = ['fallbacks', 'usage', 'voices', 'listening'];

// Effective settings for a web page, applying any matching per-site speed/voice override without
// mutating the base settings. Derived from sender/tab URL, never from content-script messages.
function tabSettings(settings, tabUrl) {
  const host = siteHostOf(tabUrl);
  return resolveSettingsForHost(settings, host);
}

async function settingsForTabId(tabId, documentChoice) {
  const settings = await getSettings();
  if (documentChoice) return resolveDocumentSpeech(settings, documentChoice);
  const tab = Number.isInteger(tabId) ? await chrome.tabs.get(tabId).catch(() => null) : null;
  return tabSettings(settings, tab?.url);
}

// Who receives the text, and about what it costs, before an external backup reads.
const consent = (voice) => consentFacts(voice, { costs: MODELS.cost });

// A backup that costs money (spending.js requiresBudgetCheck) is skipped while the monthly limit holds paid
// voices back, whatever the main voice's failure: never asked about, as it would be refused. The
// offscreen document checks the limit again before any request.
async function usable(voice) {
  if (voice.onDeviceOnly && !IN_BROWSER_ENGINES.has(voice.engine)) return { ok: false, code: 'on-device-only' };
  if (requiresBudgetCheck(voice) && budgetOn(voice)) {
    const status = await Promise.resolve().then(async () => budgetStatus(await loadUsage(chrome.storage.local), voice)).catch(() => undefined);
    const unavailable = status === undefined && stopsAtLimit(budgetSettings(voice).whenReached);
    if (unavailable || !admit(status, voice.engine).allow) return { ok: false, code: 'budget' };
  }
  return canReadWith(voice, {
    hasAccess: (origins) => chrome.permissions.contains({ origins }),
    keyState: () => secrets.state(),
  });
}

/**
 * A sentence failed with `event` ({ seq, message, detail, reason }). If a backup can take over, the
 * tab is told to read the sentence again ('fallback') and its next sentences go to the backup;
 * otherwise the error goes to the tab (unless `sendError` is false), with the backups tried or
 * skipped (fallback.js planFallback). Resolves whether a backup took over.
 */
async function speechFailed(tabId, event, { sendError = true } = {}) {
  const session = await chrome.storage.session.get([SPEAKING_KEY, FALLBACK_KEY, 'readerTab']);
  const clip = session[SPEAKING_KEY];
  if (clip?.localChat && clip.tabId === tabId && clip.seq === event.seq) {
    if (sendError) await toTab(tabId, { type: 'tts-event', ...event });
    return false;
  }
  const plan = await planFallback({
    tabId,
    event,
    settings: event.reason ? await settingsForTabId(tabId, clip?.documentChoice) : null,
    readerTab: session.readerTab,
    speaking: session[SPEAKING_KEY],
    saved: session[FALLBACK_KEY],
    canUse: usable,
    consent,
    stillSpeaking: async () => {
      const now = (await chrome.storage.session.get(SPEAKING_KEY))[SPEAKING_KEY];
      return now?.tabId === tabId && now.seq === event.seq && now.scope === clip.scope;
    },
  });
  if (plan.state === null) await chrome.storage.session.remove(FALLBACK_KEY);
  else if (plan.state) await chrome.storage.session.set({ [FALLBACK_KEY]: plan.state });
  // A question for the reader counts as handled, like a backup taking over: the reading waits for it.
  const tookOver = plan.send?.event === 'fallback' || plan.send?.event === 'fallback-ask';
  if (plan.send && (tookOver || sendError)) await toTab(tabId, { type: 'tts-event', ...plan.send });
  return tookOver;
}

/** The reader's answer to a backup question (msg: { ask, choice }); see fallback.js decideFallback. */
async function fallbackDecided(tabId, msg) {
  const session = await chrome.storage.session.get([FALLBACK_KEY, 'readerTab']);
  const plan = await decideFallback({
    tabId,
    id: msg.ask,
    choice: msg.choice,
    settings: await settingsForTabId(tabId, session[SPEAKING_KEY]?.documentChoice),
    readerTab: session.readerTab,
    saved: session[FALLBACK_KEY],
    canUse: usable,
    consent,
  });
  // Only while that question is still the one saved: a stop or a new failure meanwhile wins.
  const latest = await chrome.storage.session.get([FALLBACK_KEY, SPEAKING_KEY, 'readerTab']);
  const now = latest[FALLBACK_KEY];
  const clip = latest[SPEAKING_KEY];
  if (!now?.pending || now.pending.id !== msg.ask || latest.readerTab !== tabId ||
      clip?.tabId !== tabId || clip.seq !== now.pending.seq || clip.localChat ||
      now.scope !== msg.fallbackScope || clip.scope !== now.scope) return { event: 'fallback-void' };
  if (plan.state === null) await chrome.storage.session.remove(FALLBACK_KEY);
  else if (plan.state) await chrome.storage.session.set({ [FALLBACK_KEY]: plan.state });
  return plan.send;
}

// --- Reading state: toolbar badge and the popup's remote controls -------------------------------

async function setReaderState(state) {
  if (state) await chrome.storage.session.set({ [READER_STATE_KEY]: state });
  else await chrome.storage.session.remove(READER_STATE_KEY);
  const badge = badgeFor(state);
  if (badge.color) await chrome.action.setBadgeBackgroundColor({ color: badge.color });
  if (badge.textColor) await chrome.action.setBadgeTextColor?.({ color: badge.textColor });
  await chrome.action.setBadgeText({ text: badge.text });
}

// Each change reads the state and writes it back, and a reading tab reports every sentence: one at
// a time, so a late position or transcript report can't bring back a reading that has just stopped.
let stateChanges = Promise.resolve();
function enqueueStateChange(work) {
  const run = stateChanges.then(work);
  stateChanges = run.catch(() => {});
  return run;
}

const STATUSES = ['playing', 'loading', 'paused', 'idle'];

async function clearTranscriptIfTab(tabId) {
  const saved = (await chrome.storage.session.get(READER_TRANSCRIPT_KEY))[READER_TRANSCRIPT_KEY];
  if (saved?.tabId === tabId) await chrome.storage.session.remove(READER_TRANSCRIPT_KEY);
}

// Use the same title for the extension's controls and the offscreen player's Media Session.
const playbackTitle = (tab) => tab.incognito ? 'Private page' : tab.title;

function reportState(tab, { status, sentenceIndex, sentenceCount, paragraphIndex, paragraphCount }) {
  if (!STATUSES.includes(status)) return Promise.reject(new Error('Unknown reading status.'));
  return enqueueStateChange(async () => {
    const current = (await chrome.storage.session.get(READER_STATE_KEY))[READER_STATE_KEY] ?? null;
    const next = nextReaderState(current, {
      tabId: tab.id, status, title: playbackTitle(tab), sentenceIndex, sentenceCount, paragraphIndex, paragraphCount,
    });
    if (next !== current) await setReaderState(next);
    if (status === 'idle') await clearTranscriptIfTab(tab.id);
  });
}

function reportTranscript(tab, msg) {
  if (tab?.incognito) return Promise.resolve({ ok: false, error: 'Transcript not stored for private tabs.' });
  const transcript = normalizeTranscript({
    tabId: tab.id,
    url: typeof msg.url === 'string' && msg.url ? msg.url : (tab.url ?? ''),
    title: typeof msg.title === 'string' && msg.title ? msg.title : (tab.title ?? ''),
    source: msg.source,
    sentences: msg.sentences,
    totalSentences: msg.totalSentences,
    startIndex: msg.startIndex,
    readingId: msg.readingId,
    truncated: msg.truncated === true,
  });
  if (!transcript) return Promise.resolve({ ok: false, error: 'Invalid transcript.' });
  return enqueueStateChange(async () => {
    const current = (await chrome.storage.session.get(READER_STATE_KEY))[READER_STATE_KEY] ?? null;
    // Never let an idle tab (e.g. pick mode preview) clobber another actively reading tab's transcript.
    if (current && current.tabId !== tab.id && current.status !== 'idle') {
      return { ok: false, ignored: true };
    }
    try {
      await chrome.storage.session.set({ [READER_TRANSCRIPT_KEY]: transcript });
    } catch {
      return { ok: false, error: 'Transcript could not be stored.' };
    }
    return { ok: true, count: transcript.sentences.length, truncated: transcript.truncated };
  });
}

function clearReaderState(tabId) {
  return enqueueStateChange(async () => {
    const current = (await chrome.storage.session.get(READER_STATE_KEY))[READER_STATE_KEY] ?? null;
    const next = current?.tabId === tabId ? null : current;
    if (next !== current) await setReaderState(next);
    await clearTranscriptIfTab(tabId);
  });
}

async function pauseForOtherAudio(tabId) {
  const { readerState } = await chrome.storage.session.get(READER_STATE_KEY);
  if (!readerState || readerState.tabId === tabId || !['playing', 'loading'].includes(readerState.status)) return;
  if ((await getSettings()).pauseForAudio !== true) return;
  const tab = await chrome.tabs.get(tabId);
  if (tab.audible && !tab.mutedInfo?.muted && !tab.incognito) {
    await chrome.tabs.sendMessage(readerState.tabId, { type: 'control', action: 'pause', reason: 'other-audio' });
  }
}

// From Tellry's popup, side panel or settings page, or the offscreen player's media keys: a control
// for whichever tab is reading. Only known actions are passed on; a jump to a paragraph or sentence
// only to one the reading tab reported having (the tab checks it again against what it's reading now).
async function remoteControl(msg) {
  if (!REMOTE_ACTIONS.includes(msg.action)) return { error: 'Unknown control.' };
  const { [READER_STATE_KEY]: state } = await chrome.storage.session.get(READER_STATE_KEY);
  if (!state || (msg.readingTab != null && state.tabId !== msg.readingTab)) return { error: 'Nothing is being read.' };
  const control = { type: 'control', action: msg.action };
  if (msg.action === 'seek-paragraph') {
    const paragraphIndex = seekTarget(state, msg.paragraphIndex);
    if (paragraphIndex === null) return { error: 'There is no such paragraph.' };
    control.paragraphIndex = paragraphIndex;
  }
  if (msg.action === 'seek-sentence') {
    const sentenceIndex = seekSentenceTarget(state, msg.sentenceIndex);
    if (sentenceIndex === null) return { error: 'There is no such sentence.' };
    control.sentenceIndex = sentenceIndex;
  }
  const reply = await chrome.tabs.sendMessage(state.tabId, control).catch(() => {
    clearReaderState(state.tabId);
    return null;
  });
  return reply?.error ? { error: String(reply.error) } : { ok: true };
}

chrome.tabs.onRemoved.addListener((tabId) => {
  clearReaderState(tabId);
  clearOcrGrant(tabId).catch(() => {});
  queue.tabRemoved(tabId).catch(queueFailed);
  for (const [key, request] of ocrRequests) {
    if (request.tabId !== tabId) continue;
    request.cancelled = true;
    toOffscreen({ cmd: 'ocr-cancel', tabId, requestId: request.requestId }, { create: false }).catch(() => {});
    ocrRequests.delete(key);
  }
});

// The reading page holds a port open while reading. Chrome closes it when the page is refreshed,
// navigated away or closed, so the audio stops with it instead of playing on in the background.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'reader' || !port.sender?.tab) return;
  const tabId = port.sender.tab.id;
  port.onDisconnect.addListener(async () => {
    // Counted before anything here is awaited: a sentence this page asked for that is still being
    // set up never starts. Another tab's sentence is left alone.
    pagesGone.set(tabId, timesGone(tabId) + 1);
    const { readerTab } = await chrome.storage.session.get('readerTab');
    await clearReaderState(tabId);
    if (readerTab !== tabId) return; // another tab is reading now
    await chrome.storage.session.remove('readerTab');
    await stopSpeech();
  });
});

// --- Usage (see usage.js) -----------------------------------------------------------------------

// Only the offscreen document reports clips: it has no storage of its own.
const libraryProgress = progressWriter(chrome.storage.local, chrome.storage.onChanged);
const fromOffscreen = (sender) => !sender.tab && sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('offscreen.html');

// The prices in models.json "cost", read once per run of the worker. If they can't be read, clips
// are counted as unpriced rather than lost, and the next clip tries again.
let pricesLoading = null;
function prices() {
  pricesLoading ??= fetch(chrome.runtime.getURL('models.json'))
    .then((response) => response.json())
    .then((models) => models?.cost ?? {})
    .catch(() => {
      pricesLoading = null;
      return {};
    });
  return pricesLoading;
}

function countUsage(record) {
  return recordUsage(chrome.storage.local, record, { extra: prices().then(pricing) });
}

// The level of spending last told to the reader this month, and the limit it was told against, so
// each is told once per limit (session storage: told again after Chrome restarts).
const BUDGET_TOLD_KEY = 'budgetTold';

/**
 * Whether the offscreen document may synthesize a clip with `engine`, under the monthly limit
 * (see spending.js). Under the usage lock, so records that arrived first are counted first.
 */
function checkBudget(engine, { quiet = false } = {}) {
  return withLock(USAGE_LOCK, async () => {
    const settings = await getSettings();
    if (!budgetOn(settings)) return { allow: true };
    let status;
    try {
      status = budgetStatus(await loadUsage(chrome.storage.local), settings);
    } catch {
      return { unavailable: true, whenReached: budgetSettings(settings).whenReached };
    }
    const answer = admit(status, engine);
    if (!answer.allow) answer.whenReached = status.whenReached;
    // `quiet` (a preview): the decision only, and the notice stays untold for the next reading.
    if (!status || status.level === 'under' || quiet) return answer;
    // The notice can be shown again if session storage is unavailable. Its delivery
    // must never override a decision already made from the ledger.
    try {
      const { [BUDGET_TOLD_KEY]: told } = await chrome.storage.session.get(BUDGET_TOLD_KEY);
      const notice = budgetNotice(status, told);
      if (notice) {
        answer.notice = notice.text;
        await chrome.storage.session.set({ [BUDGET_TOLD_KEY]: notice.told });
      }
    } catch {
      // The next check will try to deliver the notice again.
    }
    return answer;
  });
}

// --- System voices (chrome.tts) -----------------------------------------------------------------

// Whether the chosen system voice says where each word starts (null: not known, as for Chrome's
// default voice); voices that don't send no 'word' events.
async function systemVoiceReportsWords(settings) {
  try {
    return voiceReportsWords(await chrome.tts.getVoices(), settings.system.voiceName);
  } catch {
    return null;
  }
}

function systemSpeak(tabId, seq, text, settings, lang = 'en') {
  const reportsWords = systemVoiceReportsWords(settings);
  const startedAt = Date.now();
  // Time heard: the time spent speaking, between start or resume and pause or the end, at the speed
  // read, so it's in the same terms as a clip's own seconds.
  let speakingSince = null;
  let spokenMs = 0;
  let told = false;
  const stopClock = () => {
    if (speakingSince !== null) spokenMs += Date.now() - speakingSince;
    speakingSince = null;
  };
  const tellHeard = () => {
    stopClock();
    if (told || spokenMs < 100) return;
    told = true;
    countUsage({ id: newRecordId(), kind: 'heard', engine: 'system', startedAt: Date.now(), heardMs: spokenMs * (settings.rate || 1) }).catch(() => {});
  };
  chrome.tts.speak(text, {
    voiceName: settings.system.voiceName || undefined,
    rate: settings.rate,
    enqueue: false,
    onEvent: (e) => {
      if (e.type === 'pause') stopClock();
      else if (e.type === 'resume') {
        speakingSince = Date.now();
        toTab(tabId, { type: 'tts-event', seq, event: 'started' });
      }
      else if (['end', 'interrupted', 'cancelled', 'error'].includes(e.type)) tellHeard();
      if (e.type === 'start') {
        // System voices are free and report no length; a sentence is counted made when it starts.
        speakingSince = Date.now();
        countUsage({ id: newRecordId(), engine: 'system', startedAt, ok: true, chars: [...text].length, ms: 0, attempts: 1 }).catch(() => {});
        toTab(tabId, { type: 'tts-event', seq, event: 'started' });
        // Word by word as they're spoken ('live'), not at all for this voice ('none'), or perhaps
        // ('unknown': Chrome's default voice, which it doesn't name). 'word' events follow if any come.
        reportsWords.then((live) => toTab(tabId, { type: 'tts-event', seq, event: 'words', source: live === null ? 'unknown' : live ? 'live' : 'none', words: [] }));
      } else if (e.type === 'word') {
        const span = ttsWordSpan(text, e.charIndex, e.length, lang);
        if (span) toTab(tabId, { type: 'tts-event', seq, event: 'word', ...span });
      } else if (e.type === 'end') toTab(tabId, { type: 'tts-event', seq, event: 'ended' });
      else if (e.type === 'error') speechFailed(tabId, { seq, event: 'error', message: e.errorMessage, code: 'local-voice', reason: 'unavailable' });
    },
  });
}

// --- Message handling ---------------------------------------------------------------------------

async function handleFromTab(msg, tabId, title, tabUrl) {
  if (msg.type === 'chat-idle') {
    const { readerState } = await chrome.storage.session.get(READER_STATE_KEY);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    return { idle: !readerState && !!tab?.active && !tab.incognito && tab.url === tabUrl };
  }
  const page = timesGone(tabId); // the page that asked, before anything is awaited
  if (msg.type === 'speak') {
    speakingTab = tabId;
    speechTurn++;
  } else if ((msg.type === 'pause' || msg.type === 'stop') && (speakingTab === tabId || speakingTab === null)) {
    // After a worker restart the paused clip survives in session storage but
    // speakingTab is empty. Invalidate any pending resume before the first await.
    speechTurn++;
  }
  const turn = speechTurn;
  const overtaken = () => turn !== speechTurn || timesGone(tabId) !== page;
  if (['pause', 'resume', 'rate', 'stop'].includes(msg.type)) {
    const { readerTab } = await chrome.storage.session.get('readerTab');
    if (readerTab != null && readerTab !== tabId) return { ok: true, resumed: false };
  }
  const baseSettings = await getSettings();
  const host = siteHostOf(tabUrl);
  const documentChoice = msg.documentVoice && tabUrl?.split(/[?#]/)[0] === READER_PAGE
    ? documentVoice(msg.documentVoice) : null;
  const settings = documentChoice ? resolveDocumentSpeech(baseSettings, documentChoice) : resolveSettingsForHost(baseSettings, host);
  switch (msg.type) {
    case 'speak': {
      // The page that asked must still be there: a tab closed or reloaded meanwhile has had its
      // audio stopped already, and nothing would stop this sentence.
      if (overtaken()) return { ok: true };
      ++previewVersion;
      if (systemPreview) endSystemPreview(true);
      await claimTab(tabId);
      if (overtaken()) return { ok: true };
      const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
      if (saved) {
        // A new sentence: a question still open is void. `main`: the reader goes back to the main
        // voice here (the next paragraph or page, or chosen), keeping what was agreed to.
        const { pending: _, ...rest } = saved;
        const next = msg.main === true ? backToMain(saved) : saved.pending ? rest : saved;
        if (next === null) await chrome.storage.session.remove(FALLBACK_KEY);
        else if (next !== saved) await chrome.storage.session.set({ [FALLBACK_KEY]: next });
      }
      const voice = msg.localChat ? chatSettings(settings, msg.localChat) : await readingVoice(tabId, settings, msg);
      if (overtaken()) return { ok: true };
      const blocked = serverRefusal(voice);
      if (blocked) return blocked;
      if (msg.expectedFreeEngine && (voice.engine !== msg.expectedFreeEngine || requiresBudgetCheck(voice))) {
        return { error: 'The voice changed. Choose a free voice and try again.' };
      }
      const backup = msg.localChat ? null : await backupShown(tabId, settings, voice);
      if (overtaken()) return { ok: true };
      await chrome.storage.session.set({ [SPEAKING_KEY]: { tabId, seq: msg.seq, voice: voiceIdentity(voice), scope: msg.fallbackScope,
        ...(documentChoice && { documentChoice }), ...(msg.localChat && { localChat: true }) } });
      if (overtaken()) return { ok: true };
      if (voice.engine === 'system') {
        await toOffscreen({ cmd: 'stop' }, { create: false });
        if (overtaken()) return { ok: true }; // stopped, or another sentence asked for, meanwhile
        // Paused, Chrome holds a new sentence paused too, until a resume or stop: a sentence asked
        // for while paused (Play after a pause between paragraphs, a jump) would never start.
        chrome.tts.stop();
        systemSpeak(tabId, msg.seq, msg.text, voice, pageLang(msg.lang));
        return { ok: true, backup };
      } else {
        chrome.tts.stop();
        // A per-site voice override still obeys host-permission checks, key lookup, and budget limits.
        if (voice !== baseSettings) {
          const origins = originsFor(voice);
          if (origins && !(await chrome.permissions.contains({ origins }).catch(() => false))) {
            return { error: "Tellry doesn't have access to this site's voice yet. Allow access in Tellry's popup or settings.", code: 'no-access' };
          }
        }
        // Only the key of the voice in use goes to the player. While keys are locked, a backup that
        // needs none of them reads on; with none, the page offers to unlock, as before.
        let speech;
        try {
          speech = await speechSettings(voice);
        } catch (error) {
          const event = { seq: msg.seq, event: 'error', message: error.message, code: 'locked', reason: 'locked' };
          if (error instanceof SecretsLockedError && await speechFailed(tabId, event, { sendError: false })) return { ok: true };
          throw error;
        }
        // Gemini can ask for a wait of up to a minute (engines.js): too long if a backup can read on.
        const backupReady = speech.engine === 'gemini' && !msg.localChat && await backupLeft({
          settings, voice, saved: (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY], canUse: usable,
        });
        if (overtaken()) return { ok: true }; // stopped, or another sentence asked for, meanwhile
        // Starting the offscreen document takes a moment, and a Stop in it finds no document to stop:
        // the turn is checked again once it's there, right before the sentence is sent.
        await ensureOffscreen();
        if (overtaken()) return { ok: true };
        // Use the resolved voice here. A fallback or a settings change can redirect playback
        // after the page has prepared a long list for a downloaded voice.
        const local = IN_BROWSER_ENGINES.has(speech.engine);
        await sendOffscreen({
          cmd: 'speak', tabId, seq: msg.seq, text: msg.text,
          prefetch: Array.isArray(msg.prefetch) ? msg.prefetch.slice(0, local ? aheadWindow(speech).clips : 3) : undefined,
          ...(msg.tablePlayback === true && local && { tablePlayback: true }),
          ...(backupReady && { backupReady }),
          startAt: msg.startAt, title, settings: speech, lang: pageLang(msg.lang),
        });
      }
      return { ok: true, backup }; // the voice reading, so the player can say so
    }
    case 'fallback-decision':
      return fallbackDecided(tabId, msg);
    case 'fallback-stay': {
      // "Stay with …": the backup reading now reads on past this reading, until the reader goes back.
      const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
      if (saved?.tabId === tabId && activeBackup(saved, settings, tabId, msg.fallbackScope)) {
        await chrome.storage.session.set({ [FALLBACK_KEY]: { ...saved, sticky: true } });
      }
      return { ok: true };
    }
    case 'fallback-back': {
      // "Back to …": the main voice reads from the next sentence, in this tab or (a backup kept
      // past its reading) any.
      const saved = (await chrome.storage.session.get(FALLBACK_KEY))[FALLBACK_KEY];
      if (saved && (saved.tabId === tabId || saved.sticky)) {
        const next = backToMain({ ...saved, tabId });
        if (next) await chrome.storage.session.set({ [FALLBACK_KEY]: next });
        else await chrome.storage.session.remove(FALLBACK_KEY);
      }
      return { ok: true };
    }
    case 'cached': {
      const voice = await readingVoice(tabId, settings, msg);
      if (!voice || voice.engine === 'system' || serverRefusal(voice) || !Array.isArray(msg.texts)) return { index: -1 };
      return (await toOffscreen({ cmd: 'cached', texts: msg.texts, settings: voice }, { create: false })) ?? { index: -1 };
    }
    case 'prefetch':
      if (Array.isArray(msg.texts)) {
        const voice = await readingVoice(tabId, settings, msg);
        if (!voice || voice.engine === 'system' || serverRefusal(voice)) return { ok: true };
        const changes = keyChanges;
        const speech = await withEngineKey(voice).catch((error) => {
          if (error instanceof SecretsLockedError) return null; // nothing to warm while locked
          throw error;
        });
        if (speech && changes === keyChanges && turn === speechTurn) {
          await ensureOffscreen();
          if (turn === speechTurn) await sendOffscreen({ cmd: 'prefetch', texts: msg.texts.slice(0, 3), settings: speech, lang: pageLang(msg.lang) });
        }
      }
      return { ok: true };
    case 'pause':
      if (overtaken()) return { ok: true };
      chrome.tts.pause();
      await toOffscreen({ cmd: 'pause' }, { create: false });
      return { ok: true };
    case 'resume': {
      await stopPreview(true);
      const voice = msg.localChat ? chatSettings(settings, msg.localChat) : await readingVoice(tabId, settings, msg);
      const clip = (await chrome.storage.session.get(SPEAKING_KEY))[SPEAKING_KEY];
      if (overtaken() || clip?.tabId !== tabId || clip.seq !== msg.seq || clip.voice !== voiceIdentity(voice)) {
        return { resumed: false };
      }
      if (voice.engine === 'system') {
        chrome.tts.resume();
        return { resumed: await chrome.tts.isSpeaking() };
      }
      return (await toOffscreen({ cmd: 'resume', tabId, seq: msg.seq }, { create: false })) ?? { resumed: false };
    }
    case 'rate':
      await toOffscreen({ cmd: 'rate', rate: msg.rate }, { create: false });
      return { ok: true };
    case 'save-rate': {
      // The player's speed buttons: the content script can't save settings itself. If this site has
      // a speed override, update that override; otherwise update the default speed.
      const rate = Number(msg.rate);
      if (!Number.isFinite(rate)) return { error: 'Invalid speed.' };
      const clamped = Math.round(Math.min(3, Math.max(0.5, rate)) * 10) / 10;
      await updateSettings((s) => {
        if (host && overrideForHost(s.siteOverrides, host)?.rate !== undefined) {
          s.siteOverrides = setSiteOverride(s.siteOverrides, host, { rate: clamped });
        } else {
          s.rate = clamped;
        }
      });
      return { ok: true };
    }
    case 'stop':
      if (overtaken()) return { ok: true };
      speakingTab = null;
      speechTurn++;
      await stopSpeech();
      return { ok: true };
    case 'open-options':
      // `section`: a part of the settings to open at (the player's "Fallback settings", or Voices for
      // a voice blend a server turned down).
      if (OPTION_SECTIONS.includes(msg.section)) await chrome.tabs.create({ url: chrome.runtime.getURL(`options.html#${msg.section}`) });
      else chrome.runtime.openOptionsPage();
      return { ok: true };
    case 'open-voice-picker':
      // The player's voice line. Nothing is taken from the message: the settings page shows the
      // picker on the saved main voice, with lists only the extension's own pages load.
      await requestVoicePicker(chrome.storage.session).catch(() => {});
      await chrome.runtime.openOptionsPage();
      return { ok: true };
    case 'use-free-voice': {
      // The player's "Switch to … (free)" after a voice failed. The page doesn't choose the voice:
      // it's the one diagnostics.js offers for the engine in use, which runs on this computer.
      const engine = freeVoiceFor(settings.engine);
      if (!engine) return { error: 'There is no free voice to switch to.' };
      if (msg.expectedFreeEngine && msg.expectedFreeEngine !== engine) {
        return { error: 'The voice changed. Choose a free voice and try again.' };
      }
      if (overrideForHost(baseSettings.siteOverrides, host)?.voice) {
        await updateSettings((s) => {
          if (!overrideForHost(s.siteOverrides, host)?.voice || resolveSettingsForHost(s, host).engine !== settings.engine) return;
          s.siteOverrides = setSiteOverride(s.siteOverrides, host, { voice: voiceTarget(s, engine) });
        });
      } else {
        await engineAccess.choose(engine, baseSettings);
      }
      const saved = await getSettings();
      if (resolveSettingsForHost(saved, host).engine !== engine) {
        return { error: 'The voice changed. Choose a free voice and try again.' };
      }
      return { ok: true, engine };
    }
  }
  return null;
}

// Where the on-page player sits on each site. Every page's moves are saved here, one change at a
// time, so none is lost to a reload straight after it or to another site saving at the same moment.
const placements = createPlacementStore(chrome.storage.local);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen' || msg.target === 'pages' || msg.target === 'export') return; // not for us
  if (msg.target === 'background' && msg.type === 'welcome-engine') {
    if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('welcome.html') ||
        sender.frameId !== 0 || !isWelcomeEngine(msg.engine)) return;
    updateSettings(s => { s.engine = msg.engine; })
      .then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'listening-time') {
    if (sender.id !== chrome.runtime.id || !sender.tab || sender.tab.incognito || sender.frameId !== 0) return;
    Promise.resolve(recordListening(chrome.storage.local, msg))
      .then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'read-position') {
    if (!sender.tab || sender.tab.incognito || sender.frameId > 0 || typeof msg.key !== 'string' || !msg.key) return;
    // Only the requested sentence anchor ever crosses into the page.
    loadPosition(chrome.storage.local, msg.key, true).then(entry => {
      if (!entry) return sendResponse(null);
      const { sentence, index, sentenceCount, updatedAt, time } = entry;
      sendResponse({ sentence, index, sentenceCount, updatedAt, time });
    }, () => sendResponse(null));
    return true;
  }
  if (msg.type === 'write-position') {
    if (!sender.tab || sender.tab.incognito || sender.frameId > 0 || typeof msg.key !== 'string' || !msg.key) return;
    const progress = typeof msg.completed === 'boolean'
      ? libraryProgress(msg.key, msg.completed, msg.entry && msg.place &&
          { ...msg.place, index: msg.entry.index, sentence: msg.entry.sentence }).catch(() => {}) : null;
    Promise.all([writePosition(chrome.storage.local, msg.key, msg.entry, true), progress])
      .then(([changed]) => sendResponse({ changed }), () => sendResponse({ changed: false }));
    return true;
  }
  if (msg.target === 'background' && msg.type === 'usage-record') {
    if (!fromOffscreen(sender)) return;
    // Answered only once saved, so the offscreen document sends again if this worker stops first.
    countUsage(msg.record).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  if (msg.target === 'background' && msg.type === 'model-cache-error' && fromOffscreen(sender)) {
    chrome.storage.local.set({ modelCacheWarning: true }).catch(() => {});
    return false;
  }
  if (msg.target === 'background' && msg.type === 'model-download-allowed') {
    if (!fromOffscreen(sender)) return;
    getSettings().then(
      s => sendResponse({ allowed: !s.strictOffline }),
      () => sendResponse({ allowed: false }),
    );
    return true;
  }
  if (msg.target === 'background' && msg.type === 'google-cloud-session') {
    if (!fromOffscreen(sender)) return;
    cloudSession().then(session => sendResponse({checked:true, session}), () => sendResponse({checked:false}));
    return true;
  }
  if (msg.target === 'background' && msg.type === 'remote-speech-allowed') {
    if (!fromOffscreen(sender)) return;
    getSettings().then((s) => sendResponse({ allowed: !s.onDeviceOnly }), () => sendResponse({ allowed: false }));
    return true;
  }
  if (msg.target === 'background' && msg.type === 'budget-check') {
    if (!fromOffscreen(sender)) return;
    checkBudget(msg.engine, { quiet: msg.quiet === true }).then(sendResponse, () => sendResponse({ unavailable: true }));
    return true;
  }
  if (msg.type === 'export-authorize-clip') {
    if (sender.id !== chrome.runtime.id || sender.tab || sender.url !== chrome.runtime.getURL('offscreen.html')) return;
    authorizeClip(msg.receipt, {
      getSettings: getSpeechSettings, hydrate: exportCredentials, priceTable, checkBudget, countUsage,
      forSynthesis: msg.cacheOnly !== true, pendingUsage: msg.pendingUsage,
    })
      .then((speech) => sendResponse({ speech }), (e) => sendResponse({ code: e.code || 'unavailable' }));
    return true;
  }
  if (msg.target === 'background' && msg.type === 'tts-event') {
    if (!fromOffscreen(sender)) return; // only the player's own events reach a tab
    const { tabId, target, type, ...rest } = msg;
    // A failure a backup voice could get past (rest.reason) is decided here first.
    if (rest.event === 'error' && rest.reason) speechFailed(tabId, rest).catch(() => toTab(tabId, { type: 'tts-event', ...rest }));
    else toTab(tabId, { type: 'tts-event', ...rest });
    return;
  }
  if (msg.type === 'reader-state' && sender.tab) {
    // The queue hears it first, in the order the page sent it (before a later reader-finished).
    if (sender.frameId === 0 && !sender.tab.incognito) queue.readerState(pageOf(sender), msg.status, pageTitle(sender.tab.title)).catch(queueFailed);
    reportState(sender.tab, msg).then(() => sendResponse({ ok: true }), (e) => sendResponse({ error: e.message }));
    return true;
  }
  // Live transcript for Tellry's side panel (validated and bounded in transcript-store.js).
  if (msg.type === 'reader-transcript' && sender.tab) {
    if (sender.frameId !== undefined && sender.frameId !== 0) {
      sendResponse({ ok: false });
      return;
    }
    reportTranscript(sender.tab, msg).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  // The page read to its end, or found nothing to read: the reading queue moves on.
  if (msg.type === 'reader-finished') {
    if (!sender.tab || sender.frameId !== 0) return;
    if (sender.tab.incognito) return sendResponse({ ok: true });
    queue.finished(pageOf(sender), { outcome: msg.outcome === 'no-text' ? 'no-text' : 'finished', selection: !!msg.selection })
      .then(() => sendResponse({ ok: true }), (e) => sendResponse({ error: e.message }));
    return true;
  }
  // From Tellry's popup or settings page (which can also be open in a tab), or the offscreen player.
  if (msg.type === 'remote-control' && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    remoteControl(msg).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  // Gemini's voice library, for Tellry's own pages: from the copy kept for a day, or loaded with
  // the saved key. Never asks for access: without it the page is told so (code 'no-access'); while
  // keys are locked, code 'locked'. A kept copy is answered either way. `personal`: the voices the
  // key's account made, too, as { personal: { voices } | { error, code } }: only with that key.
  if (msg.type === 'gemini-voices' && isNarroPage(sender)) {
    loadGeminiLibrary({ refresh: msg.refresh === true, personal: msg.personal === true }).then(sendResponse, (e) => sendResponse({ error: e.message, code: e.code }));
    return true;
  }
  // A voice preview, from Tellry's pages. msg: { target?: { engine, options }, trigger: 'auto' |
  // 'explicit', sampleUrl? }. Whether an automatic one may cost money comes from the saved settings.
  if (msg.type === 'preview' && isNarroPage(sender)) {
    playPreview(msg).then(sendResponse, (e) => sendResponse({ error: e.message, code: e.code }));
    return true;
  }
  if (msg.type === 'preview-stop' && isNarroPage(sender)) {
    stopPreview().then(() => sendResponse({ ok: true }), (e) => sendResponse({ error: e.message }));
    return true;
  }
  // The reading queue's controls, from Tellry's own pages only.
  if (msg.type === 'queue' && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    queueMessage(msg, sender).then(sendResponse, (e) => sendResponse(e.code === 'queue-unreadable'
      ? { code: e.code, error: e.message, recoveryId: e.recoveryId }
      : { error: e.message }));
    return true;
  }
  // Exporting as MP3: a quote first, then the export of exactly what was quoted.
  if (typeof msg.type === 'string' && msg.type.startsWith('export-') && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    exportMessage(msg, sender).then(sendResponse, (e) => sendResponse({ error: e.message, code: e.code }));
    return true;
  }
  // The popup's "Open in reader view", for the tab it was opened on; Tellry's own pages only.
  if (msg.type === 'open-reader' && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    openReader(msg.tabId).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  // A PDF's text, for Tellry's own pages: { url, pages, by, requestId } (see pdf-extract.js).
  if ((msg.type === 'pdf-read' || msg.type === 'pdf-cancel') && sender.url?.startsWith(chrome.runtime.getURL(''))) {
    const { type, target, ...rest } = msg;
    const cmd = type;
    (cmd === 'pdf-read' ? toOffscreen({ cmd, ...rest }) : toOffscreen({ cmd, requestId: rest.requestId }, { create: false }))
      .then((result) => sendResponse(result ?? { ok: true }), (e) => sendResponse({ error: e.message }));
    return true;
  }
  // The popup's and the reader page's Read button: never a web page's content script.
  if (msg.type === 'arm-chat' && isNarroPage(sender)) {
    chrome.tabs.get(msg.tabId).then(tab => activateChat(tab)).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (msg.type === 'start-reading' && isNarroPage(sender)) {
    startReading(msg.tabId, msg.mode).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  if (msg.type === 'library-read' && sender.url === chrome.runtime.getURL('sidepanel.html')) {
    readSavedItem(msg).then(sendResponse, e => sendResponse({ error: e.message }));
    return true;
  }
  // The popup's "Read screen region (OCR)" button: Tellry's own pages only.
  if (msg.type === 'start-ocr-region' && isNarroPage(sender)) {
    startRegionOcr(msg.tabId).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  // Rendered PDF page images from Tellry's reader view (pdf-ocr.js), or visible Google Docs
  // canvas tiles from the top frame of a Google Doc (google-docs-highlight.js).
  const allowPageOcr = isNarroPage(sender) || (sender.tab && sender.frameId === 0 && !!googleDocAt(sender.url || sender.tab.url));
  if (msg.type === 'ocr-page-image' && allowPageOcr) {
    if (typeof msg.requestId !== 'string' || !msg.requestId || msg.requestId.length > 80 || typeof msg.dataUrl !== 'string') {
      sendResponse({ error: 'Invalid OCR page request.' });
      return;
    }
    const tabId = sender.tab?.id ?? null;
    const key = `${tabId ?? 'page'}:${msg.requestId}`;
    const request = { cancelled: false, tabId, requestId: msg.requestId };
    ocrRequests.set(key, request);
    Promise.resolve().then(async () => {
      if (request.cancelled) throw new Error('OCR cancelled.');
      await ensureOffscreen();
      if (request.cancelled) throw new Error('OCR cancelled.');
      return sendOffscreen({ cmd: 'ocr-image', dataUrl: msg.dataUrl, tabId, requestId: msg.requestId,
        ...(isNarroPage(sender) && msg.pdfLanguage && { pdfLanguage: msg.pdfLanguage }) });
    }).then(sendResponse, (error) => sendResponse({ error: error.message })).finally(() => ocrRequests.delete(key));
    return true;
  }
  // Screen-region and image OCR from a tab's top frame (ocr-overlay.js -> content.js).
  // Requires a short-lived, single-use grant issued by a popup or context-menu OCR action.
  if (msg.type === 'ocr-capture-region') {
    if (!sender.tab || sender.frameId !== 0 || typeof msg.requestId !== 'string' || !msg.requestId || msg.requestId.length > 80) {
      sendResponse({ error: 'Invalid screen region OCR request.' });
      return;
    }
    const tabId = sender.tab.id;
    const key = `${tabId}:${msg.requestId}`;
    const request = { cancelled: false, tabId, requestId: msg.requestId };
    ocrRequests.set(key, request);
    consumeOcrGrant(tabId, sender.url || sender.tab.url || '').then(async (granted) => {
      if (!granted) throw new Error('Start screen-region OCR from Tellry’s popup or context menu first.');
      if (request.cancelled) throw new Error('OCR cancelled.');
      const capture = await captureOcrRegion(msg, sender);
      await toTab(tabId, { type: 'ocr-captured', requestId: msg.requestId });
      if (request.cancelled) throw new Error('OCR cancelled.');
      await ensureOffscreen();
      if (request.cancelled) throw new Error('OCR cancelled.');
      return sendOffscreen({
        cmd: 'ocr-image',
        dataUrl: capture.screenshot,
        crop: capture.crop,
        viewport: capture.viewport,
        tabId,
        requestId: msg.requestId,
      });
    }).then(sendResponse, (error) => sendResponse({ error: error.message })).finally(() => ocrRequests.delete(key));
    return true;
  }
  if (msg.type === 'ocr-cancel') {
    if ((!isNarroPage(sender) && (!sender.tab || sender.frameId !== 0)) || typeof msg.requestId !== 'string' || !msg.requestId || msg.requestId.length > 80) return;
    const tabId = sender.tab?.id ?? null;
    const key = `${tabId ?? 'page'}:${msg.requestId}`;
    const request = ocrRequests.get(key);
    if (request) request.cancelled = true;
    toOffscreen({ cmd: 'ocr-cancel', tabId, requestId: msg.requestId }, { create: false })
      .then((result) => sendResponse(result ?? { ok: true }), (error) => sendResponse({ error: error.message }));
    return true;
  }
  // Open OCR text recognised on a tab in Tellry's reader view (sanitized through readerDocOf).
  if (msg.type === 'open-ocr-reader') {
    if (!sender.tab || sender.frameId !== 0 || !Array.isArray(msg.blocks)) return;
    openOcrReader(sender.tab, sender.url, msg).then(sendResponse, (error) => sendResponse({ error: error.message }));
    return true;
  }
  if (msg.type === 'kindle-extract') {
    if (!sender.tab || sender.frameId !== 0 || !isKindleUrl(sender.url) || typeof msg.requestId !== 'string' || msg.requestId.length > 80) {
      sendResponse({ error: 'Invalid Kindle extraction request.' });
      return;
    }
    const key = `${sender.tab.id}:${msg.requestId}`;
    const request = { cancelled: false };
    kindleRequests.set(key, request);
    captureKindle(msg, sender).then(async (capture) => {
      await toTab(sender.tab.id, { type: 'kindle-captured', requestId: msg.requestId });
      if (request.cancelled) throw new Error('Kindle extraction cancelled.');
      await ensureOffscreen();
      if (request.cancelled) throw new Error('Kindle extraction cancelled.');
      return chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'kindle-extract', tabId: sender.tab.id, requestId: msg.requestId, ...capture });
    }).then(sendResponse, (error) => sendResponse({ error: error.message })).finally(() => kindleRequests.delete(key));
    return true;
  }
  if (msg.type === 'kindle-cancel') {
    if (!sender.tab || sender.frameId !== 0 || !isKindleUrl(sender.url) || typeof msg.requestId !== 'string' || msg.requestId.length > 80) return;
    const request = kindleRequests.get(`${sender.tab.id}:${msg.requestId}`);
    if (request) request.cancelled = true;
    toOffscreen({ cmd: 'kindle-cancel', tabId: sender.tab.id, requestId: msg.requestId }, { create: false })
      .then(sendResponse, (error) => sendResponse({ error: error.message }));
    return true;
  }
  // The player's position for the page's site: the site is the sending page's host name, never one
  // the page names, and nothing else of its address is kept.
  if (msg.type === 'player-placement' || msg.type === 'save-player-placement') {
    if (!sender.tab || sender.frameId !== 0) return;
    // The player already tracks moves, presets and resets in the current document.
    if (sender.tab.incognito) return sendResponse(msg.type === 'player-placement' ? { placement: null, shared: null } : { ok: true });
    const site = siteKey(sender.url);
    const work = msg.type === 'player-placement'
      ? placements.load(site)
      : placements.save(site, msg.placement).then(() => ({ ok: true }));
    work.then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  // Sleep timer (sleep-timer.js): controllable from Tellry's pages and the reading tab's top frame.
  if (['sleep-timer-set', 'sleep-timer-extend', 'sleep-timer-clear', 'sleep-timer-status'].includes(msg.type)) {
    if (!isNarroPage(sender) && !(sender.tab && sender.frameId === 0)) return;
    handleSleepTimer(msg).then(sendResponse, (e) => sendResponse({ error: e.message }));
    return true;
  }
  if (sender.tab) {
    // With the message, only Tellry's own code for the error (see diagnostics.js), such as 'locked'.
    if (msg.documentVoice && (sender.tab.incognito || sender.frameId !== 0 || !isNarroPage(sender))) delete msg.documentVoice;
    handleFromTab(msg, sender.tab.id, playbackTitle(sender.tab), sender.url || sender.tab.url)
      .then(sendResponse, (e) => sendResponse({ error: e.message, code: errorCode(e) }));
    return true;
  }
});

// Tellry's popup or settings page (which can be open in a tab), never a web page's content script.
const isNarroPage = (sender) => !!sender.url?.startsWith(chrome.runtime.getURL(''));

async function getSpeechSettings() { return forSpeech(await getSettings()); }

async function loadGeminiLibrary({ refresh, personal }) {
  const settings = await getSettings();
  if (settings.onDeviceOnly) throw deviceError();
  // Only when Google must be asked: access already granted, then the Gemini key and no other. While
  // keys are locked, secrets.get throws SecretsLockedError (code 'locked').
  const geminiKey = async () => {
    const origins = originsFor(settings, 'gemini');
    if (!(await chrome.permissions.contains({ origins }).catch(() => false))) {
      throw Object.assign(new Error('Tellry has no access to Google Gemini yet.'), { code: 'no-access' });
    }
    return secrets.get('gemini');
  };
  const library = await geminiLibrary(geminiKey, { storage: chrome.storage.local, refresh });
  if (!personal) return library;
  const own = await geminiPersonalVoices(geminiKey, { storage: chrome.storage.session, refresh })
    .then(({ voices, stale, error, code }) => ({ voices, stale, error, code }), (error) => ({ voices: [], error: error.message, code: error.code }));
  return { ...library, personal: own };
}

// --- Voice previews (see previews.js) -------------------------------------------------------------

let systemPreview = false; // a preview is speaking through chrome.tts
let previewVersion = 0;

// The offscreen player has no storage access. Retarget the current local
// reading without interrupting it or starting an idle player.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const { oldValue, newValue } = changes.settings;
  const { readAheadMinutes } = playbackSettings(newValue);
  if (readAheadMinutes !== playbackSettings(oldValue).readAheadMinutes) {
    toOffscreen({ cmd: 'read-ahead', readAheadMinutes }, { create: false }).catch(() => {});
  }
});

// Stop pending requests and discard old backup approvals when protection is enabled.
// The tab independently updates its effective voice at the current sentence.
chrome.storage.onChanged.addListener((changes, area) => {
  const change = changes.settings;
  if (area !== 'local' || !change?.newValue?.onDeviceOnly || change.oldValue?.onDeviceOnly) return;
  ++previewVersion;
  ++speechTurn;
  chrome.tts.stop();
  systemPreview = false;
  chrome.storage.session.remove(FALLBACK_KEY).catch(() => {});
  toOffscreen({ cmd: 'on-device-only' }, { create: false }).catch(() => {});
});

async function playPreview(msg) {
  const version = ++previewVersion;
  const cancelled = { code: 'cancelled', error: 'Preview replaced.' };
  // A resume can overtake a slow key lookup, permission check or player startup.
  async function dispatch(fields) {
    await ensureOffscreen();
    if (version !== previewVersion) return cancelled;
    return sendOffscreen({ cmd: 'preview', ...fields });
  }
  const settings = await getSettings();
  const custom = msg.pronunciation;
  if (custom !== undefined && (!custom || typeof custom.text !== 'string' || !custom.text.trim() ||
      custom.text.length > 400 || msg.trigger !== 'explicit')) return { error: 'Check the pronunciation sample.' };
  const voice = custom ? chatSettings(settings, { lang: custom.lang, voice: custom.voice })
    : msg.target ? targetSettings(settings, msg.target) : settings;
  if (settings.onDeviceOnly && !IN_BROWSER_ENGINES.has(voice?.engine)) {
    return { allowed: false, code: 'on-device-only', error: DEVICE_MESSAGE };
  }
  if (!voice) return { error: 'That voice is no longer available.', code: 'unknown-voice' };
  const blocked = serverRefusal(voice);
  if (blocked) return blocked;
  const sampleUrl = voice.engine === 'elevenlabs' ? safeSampleUrl(msg.sampleUrl) : null;
  const tier = previewTier(voice, { sampleUrl });
  const decision = previewDecision(tier, msg.trigger === 'auto' ? 'auto' : 'explicit', previewPrefs(settings), {
    voice, serverTerms: msg.serverTerms,
  });
  if (!decision.allowed) return { allowed: false, code: decision.code, tier };
  // Never over a reading that's playing or about to, whichever voice reads it: the player only
  // knows its own audio, not the computer's voice.
  const state = (await chrome.storage.session.get(READER_STATE_KEY))[READER_STATE_KEY];
  if (state && state.status !== 'paused') return { allowed: true, tier, code: 'reading', error: 'Reading is playing.' };
  if (version !== previewVersion) return cancelled;
  await haltPreview();
  if (version !== previewVersion) return cancelled;
  if (custom) return dispatch({ settings: voice, pronunciation: custom.text, persist: false });
  if (voice.engine === 'system') {
    // Not while the computer's voice holds a paused reading either: chrome.tts.speak would end it.
    if (state && settings.engine === 'system') return { allowed: true, tier, code: 'reading', error: 'Reading is playing.' };
    systemPreview = true;
    chrome.tts.speak(PREVIEW_TEXT, {
      voiceName: voice.system?.voiceName || undefined,
      rate: voice.rate,
      enqueue: false,
      onEvent: (e) => {
        if (!['end', 'interrupted', 'cancelled', 'error'].includes(e.type)) return;
        if (version !== previewVersion) return;
        systemPreview = false;
        chrome.runtime.sendMessage({ target: 'pages', type: 'preview-ended' }).catch(() => {});
      },
    });
    return { allowed: true, ok: true, tier };
  }
  // A Gemini voice that isn't Google's own may be one an account made: its preview is made with the
  // key in use each time, and never kept on disk, so another account can't hear it.
  const ownVoice = voice.engine === 'gemini'
    && !isCatalogVoice(voice.gemini?.voice, (await chrome.storage.local.get(GEMINI_LIBRARY_KEY))[GEMINI_LIBRARY_KEY]?.voices);
  const persist = tier !== 'free' && !ownVoice;
  // A sample recording, or a preview made before, plays with no key: first ask for that.
  const kept = ownVoice ? { code: 'not-kept' } : await dispatch({ settings: voice, sampleUrl, persist, keptOnly: true });
  if (kept?.code !== 'not-kept') return { allowed: true, tier, ...kept };
  // To make one, the voice's key must be saved and readable, and its access already granted: a
  // preview never asks Chrome for access. Then only this voice's key goes to the player.
  const access = await canReadWith(voice, {
    hasAccess: (origins) => chrome.permissions.contains({ origins }),
    keyState: () => secrets.state(),
  });
  if (!access.ok) return { allowed: true, tier, code: access.code, error: PREVIEW_ACCESS_ERRORS[access.code] || 'This voice can\'t be used now.' };
  const speech = await withEngineKey(voice);
  const result = await dispatch({ settings: speech, persist });
  return { allowed: true, tier, ...result };
}

const PREVIEW_ACCESS_ERRORS = {
  'no-key': 'No API key for this voice.',
  locked: "Your API keys are locked. Unlock them in Tellry's settings.",
  unreadable: "Tellry can't read your API keys.",
  'no-access': 'Tellry has no access to this voice yet.',
};

async function stopPreview(interrupted = false) {
  ++previewVersion;
  await haltPreview(interrupted);
}

function endSystemPreview(interrupted) {
  if (systemPreview) {
    systemPreview = false;
    chrome.tts.stop();
    if (interrupted) chrome.runtime.sendMessage({ target: 'pages', type: 'preview-ended' }).catch(() => {});
  }
}

async function haltPreview(interrupted = false) {
  endSystemPreview(interrupted);
  await toOffscreen({ cmd: 'preview-stop', interrupted }, { create: false });
}

// --- Entry points: popup, keyboard shortcuts, context menu --------------------------------------

async function readSavedItem({ tabId, id, markId }) {
  const item = (await libraryItems(chrome.storage.local, { id, tolerateDamage: !!markId })).find(entry => entry.id === id);
  const expectedUrl = item?.offline ? chrome.runtime.getURL('reader.html?library=' + id) : libraryLink(item?.url);
  const tab = await chrome.tabs.get(tabId);
  if (!expectedUrl || !tab.active || tab.incognito || tab.pendingUrl || tab.url !== expectedUrl) {
    return { error: 'Check the opened page. Use the Tellry toolbar button if the site needs access.' };
  }
  const mark = markId && item.marks.find(m => m.id === markId);
  if (markId && !mark) return { error: 'That bookmark was removed.' };
  const page = await ensureContent(tabId);
  if (!page?.pong || page.pdf || page.url !== expectedUrl) return { error: 'Open this document with Tellry to read it.' };
  const target = mark || (!item.completed && item.anchor);
  return chrome.tabs.sendMessage(tabId, { type: 'control', action: 'library', expectedUrl, fromStart: item.completed && !mark,
    ...(mark && { bookmark: true }), anchor: target ? { index: target.index, sentence: target.sentence } : null }, { frameId: 0 });
}

async function activateChat(tab) {
  if (!tab?.url?.startsWith('https://') || tab.incognito) return;
  const host = new URL(tab.url).hostname;
  if (chatHost(host) && (await readChatPrefs(host)).auto) await ensureContent(tab.id);
}

async function ensureContent(tabId) {
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: 'ping' });
    if (res?.pong) return res;
  } catch {}
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
  return chrome.tabs.sendMessage(tabId, { type: 'ping' }, { frameId: 0 }).catch(() => null);
}

// A PDF open in Chrome's own viewer is read in Tellry's reader view instead: its text isn't in the
// tab. A file on this computer (file://), where Tellry may not even run, goes there too, to be chosen.
async function startReading(tabId, mode = 'toggle') {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (mode === 'latest' || mode === 'unread') {
    if (!chatHost(siteHostOf(tab?.url))) return { error: 'Open a supported chat first.' };
    await ensureContent(tabId);
    return chrome.tabs.sendMessage(tabId, { type: 'control', action: mode, expectedUrl: tab.url }, { frameId: 0 });
  }
  if (tab?.url?.startsWith('file:') && isPdfUrl(tab.url)) return openPdfReader(tab, tab.url, { read: mode });
  const page = await ensureContent(tabId);
  if (page?.pdf && tab) return openPdfReader(tab, page.url, { read: mode });
  return chrome.tabs.sendMessage(tabId, { type: 'control', action: mode });
}

async function startRegionOcr(tabId) {
  if (!Number.isInteger(tabId)) return { error: 'No active tab.' };
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const page = await ensureContent(tabId);
  await issueOcrGrant(tabId, page?.url || tab?.url || '');
  return chrome.tabs.sendMessage(tabId, { type: 'control', action: 'ocr-region' });
}

async function startImageOcr(tabId, srcUrl) {
  if (!Number.isInteger(tabId)) return { error: 'No active tab.' };
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const page = await ensureContent(tabId);
  await issueOcrGrant(tabId, page?.url || tab?.url || '');
  return chrome.tabs.sendMessage(tabId, { type: 'control', action: 'ocr-image', srcUrl: typeof srcUrl === 'string' ? srcUrl : '' });
}

async function openOcrReader(tab, senderUrl, { title = '', blocks = [], lang = 'en' } = {}) {
  if (tab?.incognito) return PRIVATE_READER;
  const uniqueUrl = `https://ocr.tellry.local/${crypto.randomUUID()}`;
  const id = await readerDocId(uniqueUrl);
  const doc = readerDocOf({
    id,
    url: senderUrl || tab?.url || '',
    title: typeof title === 'string' && title.trim() ? title : (tab?.title || 'Recognised text'),
    lang,
    blocks,
  });
  if (!doc) return { code: 'no-text' };
  const kept = await keepReaderDoc(doc);
  if (!kept.ok) return kept;
  const createProps = { url: `${READER_PAGE}?doc=${id}` };
  if (Number.isInteger(tab?.index)) createProps.index = tab.index + 1;
  if (Number.isInteger(tab?.id)) createProps.openerTabId = tab.id;
  if (Number.isInteger(tab?.windowId)) createProps.windowId = tab.windowId;
  await chrome.tabs.create(createProps);
  return { ok: true };
}

// --- Reader view --------------------------------------------------------------------------------
// A page's text alone, in Tellry's reader page (reader.html, src/reader.js). The page's script hands
// over its text as plain blocks; it is kept in chrome.storage.session (Tellry's pages and this
// worker only; emptied when Chrome closes) under an id made from the page's address, so the same
// page opens at the same reader address and reading picks up where it stopped.

const READER_PAGE = chrome.runtime.getURL('reader.html');
// In spanning mode Chrome cannot open an extension page in an incognito tab.
// Refuse before putting private text in the shared reader cache or URLs in a new tab.
const PRIVATE_READER = { code: 'private-reader', error: 'Reader view is unavailable in Incognito. You can still read web pages in place.' };
// Reader documents take at most this share of chrome.storage.session, which also keeps the
// reading state and the export quote.
const READER_SHARE = 0.4;

async function keepReaderDoc(doc) {
  return withLock('narro-reader-docs', async () => {
    const store = chrome.storage.session;
    const room = (store.QUOTA_BYTES ?? 10 * 1024 * 1024) * READER_SHARE;
    const bytes = new TextEncoder().encode(JSON.stringify(doc)).length;
    if (bytes > room) return { code: 'too-long' };
    const { [READER_DOCS_KEY]: kept } = await store.get(READER_DOCS_KEY);
    const list = (Array.isArray(kept) ? kept : []).filter((d) => isReaderDocId(d?.id) && d.id !== doc.id && Number.isFinite(d.bytes));
    // The oldest go, to make room and keep only a few.
    let total = bytes;
    const keep = [];
    for (const d of list) {
      if (keep.length + 1 >= MAX_READER_DOCS || total + d.bytes > room) continue;
      keep.push(d);
      total += d.bytes;
    }
    const gone = list.filter((d) => !keep.includes(d)).map((d) => `${READER_DOC_PREFIX}${d.id}`);
    if (gone.length) await store.remove(gone);
    const entry = { [`${READER_DOC_PREFIX}${doc.id}`]: doc };
    try {
      await store.set({ ...entry, [READER_DOCS_KEY]: [{ id: doc.id, bytes }, ...keep] });
    } catch {
      // Full all the same: this page's text alone, or nothing.
      await store.remove([READER_DOCS_KEY, ...keep.map((d) => `${READER_DOC_PREFIX}${d.id}`)]);
      try {
        await store.set({ ...entry, [READER_DOCS_KEY]: [{ id: doc.id, bytes }] });
      } catch {
        return { code: 'too-long' };
      }
    }
    return { ok: true };
  });
}

// Chrome refused to run Tellry's script on the page: it has no access to that site.
const noSiteAccess = (error) => /cannot access|permission|host/i.test(String(error?.message ?? ''));

/**
 * Opens the PDF at `url` in reader view (reader-pdf.js), in a new tab beside `tab`. `read`: a
 * reading control ('toggle', 'pick', …) to start once its text is in, for Tellry's Read on the PDF.
 */
async function openPdfReader(tab, url, { read = '' } = {}) {
  if (tab.incognito) return PRIVATE_READER;
  const start = read === 'pick' ? 'pick' : read ? 'toggle' : '';
  const query = `pdf=${encodeURIComponent(url ?? '')}${start ? `&read=${start}` : ''}`;
  await chrome.tabs.create({ url: `${READER_PAGE}?${query}`, index: tab.index + 1, openerTabId: tab.id, windowId: tab.windowId });
  return { ok: true, reader: 'pdf' };
}

// Opens the page in tab `tabId` in reader view, in a new tab beside it. Resolves to { ok } or { code }.
async function openReader(tabId) {
  const tab = Number.isInteger(tabId) ? await chrome.tabs.get(tabId).catch(() => null) : null;
  if (!tab) return { code: 'not-found' };
  if (tab.incognito) return PRIVATE_READER;
  if (tab.url?.startsWith(READER_PAGE)) return { ok: true, already: true };
  if (tab.url?.startsWith('file:') && isPdfUrl(tab.url)) return openPdfReader(tab, tab.url);
  try {
    await ensureContent(tabId);
  } catch (error) {
    return { code: noSiteAccess(error) ? 'needs-access' : 'unreadable' };
  }
  const text = await chrome.tabs.sendMessage(tabId, { type: 'reader-text' }, { frameId: 0 }).catch(() => null);
  if (!text) return { code: 'unreadable' };
  if (text.code === 'pdf') return openPdfReader(tab, text.url);
  // A Google Doc that Docs didn't send: why, in Tellry's own words (google-docs.js DOC_PROBLEMS).
  if (text.code === 'google-docs') return { code: text.code, ...(typeof text.error === 'string' ? { error: text.error } : {}) };
  if (text.code) return { code: text.code };
  // Chrome may not show the address of an extension's own pages: the page itself says it.
  if (typeof text.url === 'string' && text.url.startsWith(READER_PAGE)) return { ok: true, already: true };
  let id;
  try {
    id = await readerDocId(text.url);
  } catch {
    return { code: 'unreadable' };
  }
  const doc = readerDocOf({ ...text, id });
  if (!doc) return { code: 'no-text' };
  const kept = await keepReaderDoc(doc);
  if (!kept.ok) return kept;
  await chrome.tabs.create({ url: `${READER_PAGE}?doc=${id}`, index: tab.index + 1, openerTabId: tab.id, windowId: tab.windowId });
  return { ok: true };
}

// From the context menu there's nowhere else to say why a page didn't open: the reader page says.
async function openReaderFromMenu(tab) {
  if (tab.incognito) return;
  const result = await openReader(tab.id).catch(() => ({ code: 'unreadable' }));
  if (result.ok) return;
  const problem = ['no-text', 'unsupported-page', 'too-long', 'needs-access', 'google-docs'].includes(result.code) ? result.code : 'unreadable';
  await chrome.tabs.create({ url: `${READER_PAGE}?problem=${problem}`, index: tab.index + 1, openerTabId: tab.id, windowId: tab.windowId });
}

// Popups and side panels can send without a tab. Use the sending document, never
// the last focused window (which may belong to a different browsing context).
async function privateSource(sender) {
  if (sender.tab) return sender.tab.incognito;
  if (!sender.documentId) return false;
  const [context] = await chrome.runtime.getContexts({ documentIds: [sender.documentId] }).catch(() => []);
  return !context || context.incognito;
}

// --- Exporting as MP3 (export-flow.js) ----------------------------------------------------------

const PRIVATE_EXPORT = { code: 'private-export', error: 'Saving audio is unavailable in Incognito.' };

async function exportMessage(msg, sender) {
  // Leave cancellation, dismissal and cleanup available.
  if ((msg.type === 'export-quote' || msg.type === 'export-start' || msg.type.startsWith('export-book-')) && await privateSource(sender)) return PRIVATE_EXPORT;
  return handleExport(msg);
}

async function priceTable() {
  try {
    return (await (await fetch(chrome.runtime.getURL('models.json'))).json()).cost ?? {};
  } catch {
    return {};
  }
}

// The reading list an export quote is for: sentences a page sent (a PDF's), or the tab's. A tab Tellry
// can't read says why, by its code: needs-access (no access to its site: the popup's button gives it
// until the tab moves on), unreadable, or pdf (a PDF in Chrome's viewer, whose text reader view reads).
// Where the page has comments under its article, { sentences, comments } (reading-scope.js commentsOn).
async function sentencesFrom(msg) {
  if (Array.isArray(msg.sentences) && !Object.hasOwn(msg, 'tabId')) return msg.sentences;
  if (!Number.isInteger(msg.tabId)) throw Object.assign(new Error('Say which tab, or which sentences, to export.'), { code: 'no-source' });
  const refuse = (code, message) => Object.assign(new Error(message), { code });
  const tab = await chrome.tabs.get(msg.tabId).catch(() => null);
  if (!tab) throw refuse('unreadable', 'That tab has closed.');
  if (tab.incognito) throw refuse(PRIVATE_EXPORT.code, PRIVATE_EXPORT.error);
  const pdf = "A PDF in Chrome's viewer: its text is read in reader view.";
  if (tab?.url?.startsWith('file:') && isPdfUrl(tab.url)) throw refuse('pdf', pdf);
  let page;
  try {
    page = await ensureContent(msg.tabId);
  } catch (error) {
    throw refuse(noSiteAccess(error) ? 'needs-access' : 'unreadable', error.message);
  }
  if (page?.pdf) throw refuse('pdf', pdf);
  const res = await chrome.tabs.sendMessage(msg.tabId, { type: 'reading-sentences', ...(msg.multilingual && { multilingual: true }),
    ...(typeof msg.skipComments === 'boolean' && { skipComments: msg.skipComments }) }).catch((error) => { throw refuse('unreadable', error.message); });
  if (res?.error) throw Object.assign(new Error(res.error), { code: res.code });
  return res?.comments ? { sentences: res.sentences ?? [], comments: res.comments } : res?.sentences ?? [];
}

const checkpoints = bookCheckpoints();
const BOOK_CLEANUP = 'tellry-audiobook-cleanup';
async function scheduleBookCleanup(when) {
  const alarm = await chrome.alarms.get(BOOK_CLEANUP);
  if (!alarm || alarm.scheduledTime > when) await chrome.alarms.create(BOOK_CLEANUP, { when });
}
async function expireBookAudio() {
  for (const store of [() => checkpoints.clear(), () => bookStore().expire()]) {
    const next = await store().catch(() => Date.now() + 3600_000);
    if (next) await scheduleBookCleanup(next).catch(() => {});
  }
}
chrome.runtime.onStartup?.addListener(expireBookAudio);
chrome.runtime.onInstalled?.addListener(expireBookAudio);

const handleExport = createExportHandler({
  checkpoints,
  getSettings: getSpeechSettings, session: chrome.storage.session, sentencesFrom, priceTable, toOffscreen, alarms: chrome.alarms,
  async prepareStart(progress) {
    if (progress) await scheduleBookCleanup(Date.now() + BOOK_TTL);
    await ensureOffscreen();
  },
  sendStart: sendOffscreen, hydrate: exportCredentials,
});
// A quote holds the text it's for: an expired one is cleared when its alarm goes off, and at every start
// of this worker (in case it went off while Chrome was closed).
chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === EXPORT_QUOTE_ALARM) handleExport.expire().catch(() => {});
  if (alarm.name === BOOK_CLEANUP) expireBookAudio();
});
handleExport.expire().catch(() => {});

// --- Reading queue ------------------------------------------------------------------------------
// Pages to read one after another (src/reading-queue.js). Its list is kept in the extension's own
// IndexedDB, out of reach of content scripts; this worker can stop at any time, so every step is
// saved, and the events below (and recover() when the worker starts) carry it on.

const pageOf = (sender) => ({ tabId: sender.tab.id, documentId: sender.documentId });
const queueFailed = (error) => console.error('Tellry: reading queue', error);

const queue = createReadingQueue({
  store: protectedQueue(idbValue('reading-queue')),
  lock: (fn) => navigator.locks.request('narro-reading-queue', fn),
  env: {
    readerUrl: (url) => `${READER_PAGE}?pdf=${encodeURIComponent(url)}`,
    async getTab(tabId) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || tab.incognito) return null;
      const url = tab.url || await readerTabAddress(tab);
      return { id: tab.id, status: tab.status, active: tab.active, windowId: tab.windowId, url, pendingUrl: tab.pendingUrl };
    },
    async openTab(url, { active, windowId, pdf }) {
      // A PDF in Tellry's reader view (which downloads it with the same site access).
      const address = pdf ? this.readerUrl(url) : url;
      const tab = await chrome.tabs.create({ url: address, active, ...(windowId != null ? { windowId } : {}) })
        .catch(() => chrome.tabs.create({ url: address, active })); // that window has closed
      return { id: tab.id, status: tab.status };
    },
    // Not startReading(): a PDF in Chrome's viewer is for the queue to open in reader view itself.
    async startReading(tabId, matches) {
      let page;
      try {
        page = await ensureContent(tabId);
      } catch (error) {
        return { code: noSiteAccess(error) ? 'needs-access' : 'unreadable' };
      }
      if (!matches(page?.url)) return { code: 'page-changed' };
      if (page.pdf) return { code: 'pdf' };
      // Bind Start and the ensuing status reports to the top document. A navigation
      // between this check and delivery must never send Start to its replacement.
      let documentId;
      let expectedUrl = page.url;
      if (page.url.startsWith(READER_PAGE)) {
        const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'], tabIds: [tabId] }).catch(() => []);
        documentId = contexts.find((context) => context.documentUrl === page.url)?.documentId;
      } else {
        const [top] = await chrome.scripting.executeScript({ target: { tabId }, func: () => location.href }).catch(() => []);
        if (matches(top?.result)) {
          documentId = top.documentId;
          // Docs may have added its first tab since the ping. Start checks the exact query.
          if (googleDocAt(page.url)) expectedUrl = top.result;
        }
      }
      if (!documentId) return { code: 'page-changed' };
      const start = (url) => chrome.tabs.sendMessage(tabId, { type: 'control', action: 'start', expectedUrl: url }, { documentId }).catch(() => null);
      let res = await start(expectedUrl);
      // If Docs normalized the URL during delivery, retry one explicit rejection
      // only after the same document confirms the new address still matches.
      if (res?.code === 'page-changed' && googleDocAt(expectedUrl)) {
        const live = await chrome.tabs.sendMessage(tabId, { type: 'ping' }, { documentId }).catch(() => null);
        if (live?.pong && live.url !== expectedUrl && matches(live.url)) res = await start(live.url);
      }
      if (!res || res.code === 'page-changed') return { code: 'page-changed' };
      return res.ok ? { ok: true, documentId } : { code: 'unreadable' };
    },
    // Navigation can replace the document even between the ping and the control.
    stopReading: (tabId, documentId) => chrome.tabs.sendMessage(tabId, { type: 'control', action: 'stop' }, { documentId }).catch(() => {}),
    pauseReading: (tabId, documentId) => chrome.tabs.sendMessage(tabId, { type: 'control', action: 'pause' }, { documentId }).catch(() => {}),
    pageAlive: (tabId, documentId, matches) => chrome.tabs.sendMessage(tabId, { type: 'ping' }, documentId ? { documentId } : { frameId: 0 })
      .then((res) => !!res?.pong && (!matches || matches(res.url)), () => false),
    hasAccess: (url) => chrome.permissions.contains({ origins: [originPattern(url)] }).catch(() => false),
    // chrome.storage.session empties when Chrome (or Tellry) restarts, not when this worker does.
    async isNewSession() {
      const { queueSession } = await chrome.storage.session.get('queueSession');
      if (queueSession) return false;
      await chrome.storage.session.set({ queueSession: true });
      return true;
    },
    // Broadcasts reach private extension pages too. Only a checked get returns the list.
    broadcast: () => chrome.runtime.sendMessage({ type: 'queue-changed' }).catch(() => {}),
  },
});

// A tab's title as the page's own: Tellry's reader page names itself after the text it shows
// ("<title> · Tellry reader view"), and only "Tellry reader view" while the text is still coming.
const pageTitle = (title) => (typeof title === 'string' ? title.replace(/^Tellry reader view$/, '').replace(/ · Tellry reader view$/, '') : '');

// Where a tab with Tellry's reader page in it is (Chrome 116 doesn't give an extension its own
// pages' addresses in tabs, but lists them among its contexts), or null for any other tab.
async function readerTabAddress(tab) {
  if (tab.url) return tab.url.startsWith(READER_PAGE) ? tab.url : null;
  const contexts = await chrome.runtime.getContexts?.({ contextTypes: ['TAB'], tabIds: [tab.id] }).catch(() => []) ?? [];
  return contexts.find((context) => context.documentUrl?.startsWith(READER_PAGE))?.documentUrl ?? null;
}

// The page that a reader view tab shows, to queue instead of the reader page itself: a PDF's
// address, or the address of the page whose text it shows. A PDF chosen from this computer can't
// be queued (Tellry opens a file only when it's chosen).
async function readerOriginal(address, tab) {
  const params = new URL(address).searchParams;
  const title = pageTitle(tab.title);
  if (params.get('pdf')) return { url: params.get('pdf'), title, pdf: true };
  const id = params.get('doc');
  if (!isReaderDocId(id)) return null;
  const key = `${READER_DOC_PREFIX}${id}`;
  const doc = readerDocOf((await chrome.storage.session.get(key))[key]);
  return doc ? { url: doc.url, title: doc.title || title } : null;
}

// Whether the tab shows a PDF (in Chrome's viewer), as the page says; by its address only when
// Tellry can't ask it.
async function tabShowsPdf(tab) {
  const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.contentType }).catch(() => []);
  return answer ? answer.result === 'application/pdf' : isPdfUrl(tab.url);
}

// Adds a page by address, or the page in a tab (read there when its turn comes, if still open).
async function addToQueue({ url, title, tabId, pdf }) {
  if (Number.isInteger(tabId)) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return { code: 'not-found' };
    if (tab.incognito) return { code: 'private-queue' };
    const reader = await readerTabAddress(tab);
    if (reader) {
      const original = await readerOriginal(reader, tab);
      return original ? queue.add(original) : { code: 'not-queueable' };
    }
    // Chrome shows a tab's address only on sites Tellry may read (or the tab the popup was opened on).
    if (!tab.url) return { code: 'needs-access' };
    if (await tabShowsPdf(tab)) return queue.add({ url: tab.url, title: tab.title, pdf: true });
    return queue.add({ url: tab.url, title: tab.title, tabId });
  }
  // By address (a link, or typed): one ending in .pdf is taken for a PDF; one that doesn't say so
  // is found to be one when it opens.
  return queue.add({ url, title, pdf: pdf === true || (pdf !== false && isPdfUrl(url)) });
}

async function queueMessage(msg, sender) {
  // The queue is only for identifiable, regular extension documents.
  if ((!sender.tab && !sender.documentId) || await privateSource(sender) !== false) return { code: 'private-queue' };
  switch (msg.action) {
    case 'get': return queue.get();
    case 'add':
      if (Array.isArray(msg.items)) {
        const results = [];
        for (const item of msg.items.slice(0, 50)) results.push(await addToQueue(item ?? {}));
        return { results };
      }
      return addToQueue(msg);
    case 'remove': return queue.remove(msg.id);
    case 'move': return queue.move(msg.id, msg.to);
    case 'retry': return queue.retry(msg.id);
    case 'clear':
      if ('recoveryId' in msg || 'confirmed' in msg) {
        if (msg.which !== 'all' || msg.confirmed !== true || !msg.recoveryId) return { code: 'confirmation-required' };
        return queue.clearUnreadable(msg.recoveryId);
      }
      return queue.clear(msg.which === 'all' ? 'all' : 'finished');
    case 'play': return queue.play();
    case 'pause': return queue.pause();
    case 'stop': return queue.stop();
    case 'skip': return queue.skip();
    // Site access the queued pages need, to ask for in one go (a page must ask, on a click).
    case 'origins': return { origins: await queue.neededOrigins() };
    // Whether an address can be queued, and the access reading it needs.
    case 'check': {
      const href = queueUrl(msg.url);
      return href ? { ok: true, url: href, origin: originPattern(href) } : { code: 'invalid-url' };
    }
  }
  return { code: 'unknown-action' };
}

// (Chrome's tabs.onUpdated takes no filter, unlike Firefox's: other changes are dropped here.)
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.audible === true && !tab?.mutedInfo?.muted && !tab?.incognito) {
    pauseForOtherAudio(tabId).catch(() => {});
  }
  if (change.status === 'complete') activateChat(tab).catch(() => {});
  if (change.status === 'loading' || change.url) {
    clearOcrGrant(tabId).catch(() => {});
  }
  if (change.status === 'loading') {
    // Navigating or reloading a paused reading tab tears down its content script (which no longer
    // holds the lifeline port while paused), so clear any stale session state & transcript now.
    clearReaderState(tabId);
    chrome.storage.session.get('readerTab').then(({ readerTab }) => {
      if (readerTab === tabId) return chrome.storage.session.remove('readerTab');
    }).catch(() => {});
  }
  if (change.status) queue.tabUpdated(tabId, change).catch(queueFailed);
});
chrome.permissions.onAdded.addListener(() => queue.accessChanged().catch(queueFailed));
// Whatever woke this worker, the queue is reconciled with the open tabs before it handles anything.
queue.recover().catch(queueFailed);

// Retry after an interrupted upgrade. A failed migration never replaces the
// original record, and future writes use the protected format independently.
async function migrateReadingData() {
  const storage = chrome.storage.local;
  if ((await storage.get('readingDataVersion')).readingDataVersion === 1) return;
  const results = await Promise.allSettled([migratePositions(storage), migrateLibrary(storage), migrateCopies()]);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  await storage.set({ readingDataVersion: 1 });
}
migrateReadingData().catch(() => console.warn('Reading data upgrade incomplete. Tellry will retry on the next start.'));

chrome.commands.onCommand.addListener(async (command, tab) => {
  // Global shortcuts have no default keys; people can set them at chrome://extensions/shortcuts.
  if (command === 'stop-reading') {
    const res = await remoteControl({ action: 'stop' }).catch(() => null);
    if (res?.error && tab?.id != null) toTab(tab.id, { type: 'control', action: 'stop' });
    return;
  }
  const action = { 'play-pause': 'toggle', 'pick-start': 'pick', 'read-selection': 'selection', 'read-latest': 'latest' }[command];
  if (action && tab?.id != null) startReading(tab.id, action).catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'read-selection', title: 'Read selection aloud', contexts: ['selection'] });
  chrome.contextMenus.create({ id: 'read-from-here', title: 'Read aloud from here', contexts: ['selection'] });
  chrome.contextMenus.create({ id: 'pick-start', title: 'Choose where to start reading…', contexts: ['page'] });
  chrome.contextMenus.create({ id: 'open-reader', title: 'Open in reader view', contexts: ['page'] });
  chrome.contextMenus.create({ id: 'open-sidepanel', title: 'Open Tellry side panel', contexts: ['page', 'selection'] });
  chrome.contextMenus.create({ id: 'read-screen-region', title: 'Read screen region (OCR)', contexts: ['page'] });
  chrome.contextMenus.create({ id: 'read-image', title: 'Read text in image', contexts: ['image'] });
  chrome.contextMenus.create({
    id: 'open-pdf-link', title: 'Open PDF in Tellry', contexts: ['link'],
    targetUrlPatterns: ['*://*/*.pdf', '*://*/*.PDF', '*://*/*.pdf?*', '*://*/*.PDF?*'],
  });
  // The reading queue: this page, or a link's page, to read after the others.
  chrome.contextMenus.create({ id: 'queue-page', title: 'Add page to reading queue', contexts: ['page'], documentUrlPatterns: ['http://*/*', 'https://*/*'] });
  chrome.contextMenus.create({ id: 'queue-link', title: 'Add link to reading queue', contexts: ['link'], targetUrlPatterns: ['http://*/*', 'https://*/*'] });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id == null) return;
  if (info.menuItemId === 'open-reader') {
    openReaderFromMenu(tab).catch(() => {});
    return;
  }
  if (info.menuItemId === 'open-sidepanel') {
    if (chrome.sidePanel?.open && tab?.windowId != null) {
      Promise.resolve(chrome.sidePanel.open({ windowId: tab.windowId })).catch(() => {});
    }
    return;
  }
  if (info.menuItemId === 'read-image') {
    startImageOcr(tab.id, info.srcUrl).catch(() => {});
    return;
  }
  if (info.menuItemId === 'read-screen-region') {
    startRegionOcr(tab.id).catch(() => {});
    return;
  }
  if (info.menuItemId === 'open-pdf-link') {
    if (/^https?:/.test(info.linkUrl ?? '')) openPdfReader(tab, info.linkUrl).catch(() => {});
    return;
  }
  // (A menu has nowhere to say what happened: the queue's list in the popup and settings shows it.)
  if (info.menuItemId === 'queue-page') {
    if (!tab.incognito) addToQueue({ tabId: tab.id }).catch(queueFailed);
    return;
  }
  if (info.menuItemId === 'queue-link') {
    if (!tab.incognito && typeof info.linkUrl === 'string') addToQueue({ url: info.linkUrl }).catch(queueFailed);
    return;
  }
  const mode = { 'read-selection': 'selection', 'read-from-here': 'from-selection', 'pick-start': 'pick' }[info.menuItemId];
  if (mode) startReading(tab.id, mode).catch(() => {});
});

// Choosing a cloud engine or a local server asks for access to it, and Chrome closes the popup
// while it asks. Once access is granted, switch to the engine chosen, if it's still the latest
// choice and still fits the settings (see engine-choice.js). Also on every start of this worker: a
// grant may have come while it was stopped part-way.
const engineAccess = createEngineAccess({
  permissions: chrome.permissions,
  session: chrome.storage.session,
  getSettings,
  updateSettings,
});
const settleEngineChoice = () => engineAccess.settle().catch((error) => console.error('Tellry: the engine chosen could not be applied.', error));
chrome.permissions.onAdded.addListener(settleEngineChoice);
settleEngineChoice();

// --- Theme colour (accent-colours.js): the toolbar icon in it (action-icon.js) ---
// Nothing is drawn with the default colour: the packaged icon shows.
followActionIcon();

// --- Preference sync (pref-sync.js) ---
// Off unless turned on in the settings. A reconcile runs a second after the settings or the synced
// copy change, and once each time the worker starts (so nothing is missed while it slept). With sync
// off, it reads only its own state in chrome.storage.local and never touches chrome.storage.sync.
// One that fails (Chrome sync unavailable, a write refused, the settings not saved) is tried again
// by an alarm, later after each failure in a row (retryAfter), so a change made here never waits for
// the next one to reach the synced copy; the alarm follows the sync state each reconcile saves.
const syncSoon = reconciler(() => reconcile({
  local: chrome.storage.local,
  sync: chrome.storage.sync,
  hasAccess: (origins) => chrome.permissions.contains({ origins }),
}).catch((error) => {
  // Failed before it could say so in its state: tried again in a minute.
  chrome.alarms?.create(SYNC_RETRY_ALARM, { delayInMinutes: 1 });
  throw error;
}));
function followSyncState(state) {
  const minutes = retryAfter(state);
  if (minutes) chrome.alarms?.create(SYNC_RETRY_ALARM, { delayInMinutes: minutes });
  else Promise.resolve(chrome.alarms?.clear(SYNC_RETRY_ALARM)).catch(() => {});
}
chrome.storage.onChanged.addListener((changes, area) => {
  if ((area === 'local' && 'settings' in changes) || (area === 'sync' && SYNC_ITEM in changes)) syncSoon();
  if (area === 'local' && SYNC_STATE_KEY in changes) followSyncState(changes[SYNC_STATE_KEY].newValue);
});
chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_RETRY_ALARM) syncSoon();
});
syncSoon();

// --- Usage from other computers (usage-share.js) ---
// Only while preference sync is on and usage was chosen on this computer: an alarm sends this
// computer's counts every SHARE_MINUTES (written only if they changed), and another computer's new
// copy is taken a few seconds after Chrome sync brings it. Otherwise the alarm is cleared and
// chrome.storage.sync isn't touched for usage.
const shareSoon = reconciler(() => shareUsage({ local: chrome.storage.local, sync: chrome.storage.sync }), { delay: 2000 });
const collectSoon = reconciler(() => collectUsage({ local: chrome.storage.local, sync: chrome.storage.sync }), { delay: 3000 });
// Also while a copy is still owed a deletion from Chrome sync (usage sync turned off, Chrome refused).
const sharing = (state) => state?.enabled === true || state?.pendingRemoval === true;
function followShareState(state) {
  if (sharing(state)) {
    // Kept if already set, so the time to the next send isn't put back by every send.
    Promise.resolve().then(() => chrome.alarms?.get(SHARE_ALARM)).then((alarm) => {
      if (!alarm) chrome.alarms?.create(SHARE_ALARM, { periodInMinutes: SHARE_MINUTES });
    }).catch(() => {});
  } else {
    Promise.resolve(chrome.alarms?.clear(SHARE_ALARM)).catch(() => {});
  }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && isUsageSyncChange(changes)) collectSoon();
  if (area === 'local' && SHARE_STATE_KEY in changes) followShareState(changes[SHARE_STATE_KEY].newValue);
});
chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === SHARE_ALARM) shareSoon();
});
chrome.storage.local.get(SHARE_STATE_KEY).then((items) => {
  followShareState(items?.[SHARE_STATE_KEY]);
  if (sharing(items?.[SHARE_STATE_KEY])) shareSoon();
}).catch(() => {});

// --- Sleep timer (sleep-timer.js) ---------------------------------------------------------------
// Kept in chrome.storage.session so it survives service-worker restarts and clears when Chrome
// closes. Timed timers use chrome.alarms so they fire reliably even if the worker slept.

let sleepFading = false;

async function notifySleepTimer(timer) {
  const { readerTab, [READER_STATE_KEY]: readerState } = await chrome.storage.session.get(['readerTab', READER_STATE_KEY]);
  const tabs = new Set([readerTab, readerState?.tabId].filter((id) => Number.isInteger(id)));
  for (const tabId of tabs) toTab(tabId, { type: 'sleep-timer-changed', timer });
}

async function clearSleepTimer() {
  await chrome.storage.session.remove(SLEEP_TIMER_KEY);
  await Promise.resolve(chrome.alarms?.clear(SLEEP_TIMER_ALARM)).catch(() => {});
  await notifySleepTimer(null);
}

async function cancelSleepFadeIfActive() {
  if (!sleepFading) return;
  await toOffscreen({ cmd: 'fade-cancel' }, { create: false }).catch(() => {});
}

async function handleSleepTimer(msg) {
  switch (msg.type) {
    case 'sleep-timer-status': {
      const stored = (await chrome.storage.session.get(SLEEP_TIMER_KEY))[SLEEP_TIMER_KEY];
      const timer = normalizeSleepTimer(stored);
      // The alarm can run slightly after the deadline. A status read during
      // that gap must leave the pending pause (and its alarm) intact.
      if (!timer || isSleepTimerExpired(timer)) return { ok: true, timer: null };
      return { ok: true, timer };
    }
    case 'sleep-timer-set': {
      const settings = await getSettings();
      const timer = createSleepTimer(msg, { defaultFadeOut: settings.sleepFadeOut });
      if (!timer) return { error: 'Invalid sleep timer.' };
      await chrome.storage.session.set({ [SLEEP_TIMER_KEY]: timer });
      if (timer.mode === 'minutes') {
        chrome.alarms?.create(SLEEP_TIMER_ALARM, { when: timer.endsAt });
      } else {
        await Promise.resolve(chrome.alarms?.clear(SLEEP_TIMER_ALARM)).catch(() => {});
      }
      await cancelSleepFadeIfActive();
      await notifySleepTimer(timer);
      return { ok: true, timer };
    }
    case 'sleep-timer-extend': {
      const settings = await getSettings();
      const stored = (await chrome.storage.session.get(SLEEP_TIMER_KEY))[SLEEP_TIMER_KEY];
      const timer = extendSleepTimer(stored, msg.minutes ?? SLEEP_EXTEND_MINUTES, { defaultFadeOut: settings.sleepFadeOut });
      if (!timer) return { error: 'Invalid sleep timer.' };
      await chrome.storage.session.set({ [SLEEP_TIMER_KEY]: timer });
      chrome.alarms?.create(SLEEP_TIMER_ALARM, { when: timer.endsAt });
      await cancelSleepFadeIfActive();
      await notifySleepTimer(timer);
      return { ok: true, timer };
    }
    case 'sleep-timer-clear':
      await clearSleepTimer();
      await cancelSleepFadeIfActive();
      return { ok: true, timer: null };
  }
  return { error: 'Unknown sleep timer action.' };
}

async function onSleepTimerAlarm(scheduledTime) {
  const { [SLEEP_TIMER_KEY]: stored, readerTab, [READER_STATE_KEY]: readerState } = await chrome.storage.session.get([
    SLEEP_TIMER_KEY, 'readerTab', READER_STATE_KEY,
  ]);
  const timer = normalizeSleepTimer(stored);
  if (!timer || timer.mode !== 'minutes' || scheduledTime < timer.endsAt) return;
  await clearSleepTimer();
  const targetTabId = readerState?.tabId ?? readerTab;
  if (timer.fadeOut) {
    sleepFading = true;
    let fadeResult = null;
    try {
      fadeResult = await toOffscreen({ cmd: 'fade-pause', durationMs: SLEEP_FADE_MS }, { create: false }).catch(() => null);
    } finally {
      sleepFading = false;
    }
    // If the user set/extended a timer while fading out, restore volume & resume playback cleanly.
    const renewed = normalizeSleepTimer((await chrome.storage.session.get(SLEEP_TIMER_KEY))[SLEEP_TIMER_KEY]);
    if (fadeResult?.ended) {
      const { tabId, seq } = fadeResult.ended;
      await toTab(tabId, { type: 'tts-event', event: 'ended', seq, pauseAtEnd: !renewed });
      return;
    }
    if (fadeResult?.cancelled || renewed) {
      await toOffscreen({ cmd: 'fade-cancel' }, { create: false }).catch(() => {});
      return;
    }
  }
  if (Number.isInteger(targetTabId)) {
    await toTab(targetTabId, { type: 'control', action: 'pause', reason: 'sleep-timer' });
  } else {
    chrome.tts.pause();
    await toOffscreen({ cmd: 'pause' }, { create: false }).catch(() => {});
  }
}

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === SLEEP_TIMER_ALARM) onSleepTimerAlarm(alarm.scheduledTime).catch(() => {});
});
// If the worker woke up after a timer already expired, handle it cleanly.
chrome.storage.session.get(SLEEP_TIMER_KEY).then((items) => {
  const timer = normalizeSleepTimer(items?.[SLEEP_TIMER_KEY]);
  if (timer && isSleepTimerExpired(timer)) onSleepTimerAlarm().catch(() => {});
}).catch(() => {});
