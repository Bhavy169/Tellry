import { discoverVoices } from './google-discovery.js';
import { CLOUD_CACHE, DAY, catalogInfo, installCloudList, restoreCloudList } from './google-catalog.js';
import { hasCloudSession } from './cloud-tts.js';
import { HISTORY_KEY, historyChoice } from './positions.js';
import { deviceVoice } from './on-device.js';
// The toolbar popup: read the selection or the page, control whatever is reading, and choose the
// voice, saved server and speed. Engines, keys and everything set once are on the settings page.
//
// Every change is saved with updateSettings, one field at a time, so a settings page open in a tab
// isn't overwritten. The popup follows changes made anywhere: settings, the reading state and the keys.

import { getSettings, updateSettings, bringUpToDate, KOKORO_VOICES } from './settings.js';
import { chatHost, chatKey, chatPreferences, readChatPrefs } from './chat-prefs.js';
import { secrets, secretIdFor, withEngineKey, SecretsLockedError } from './secrets.js';
import { keyVaultAdapter } from './key-vault-adapter.js';
import { setUpKeyUnlock } from './key-unlock.js';
import { watchForNewDay } from './new-day.js';
import { setUpNowReading } from './now-reading.js';
import { openVoicePicker, serverListKey } from './voice-picker.js';
import {
  describeVoice, applyChoice, loadElevenLabsVoices, loadOpenRouterModels, loadSystemVoices, loadLocalServerLists,
} from './voice-lists.js';
import { serverRefusal } from './server-transport.js';
import { isMessageHost } from './message-hosts.js';
import { CLOUD_ENGINES, ENGINE_NAMES } from './engine-info.js';
import { requestEngineAccess, hasEngineAccess, serviceName } from './engine-access.js';
import { switchProfile, syncProfiles, updateActiveProfile, profileLabel } from './local-profiles.js';
import { OPEN_SECTION_KEY } from './settings-sections.js';
import { setUpExportEntry } from './export-ui.js';
import { shortcutKeys } from './shortcuts.js';
import { enhanceSelect } from './select.js';
import { icon, updateRangeFill, rateText, clampRate, readingTime } from './ui.js';
import { isPdfUrl } from './pdf-text.js';
import { googleDocAt } from './google-docs.js';
import { setUpQueue } from './queue-ui.js';
import { followUpdateNotice } from './update-check.js';
import { followAccent } from './accent.js';
import { siteHostOf, overrideForHost, resolveSettingsForHost, setSiteOverride, removeSiteOverride } from './site-prefs.js';
import { targetSettings, voiceTarget } from './voice-targets.js';
import { SLEEP_TIMER_KEY, normalizeSleepTimer, isSleepTimerExpired, formatSleepTimer } from './sleep-timer.js';

// The popup in the saved theme colour, from the moment it opens.
followAccent({ getSettings });

const $ = (selector) => document.querySelector(selector);
let settings;
let activeTab = null;
let currentHost = '';
let chatPrefs;
let sleepTimer = null;
let sleepTick = null;
let readerState = null;
const sources = { models: {}, live: {} };
let serverList = null;
let serverLookup = null;
let unlock = null;
// The day the popup shows models and prices for; it follows the date while the popup is open.
let today = new Date();
let newDay = null;
const siteOverride = () => (currentHost ? overrideForHost(settings?.siteOverrides, currentHost) : null);
const effectiveSettings = () => resolveSettingsForHost(settings, currentHost, today);
function currentSources() {
  const localServer = serverList && serverList.key === serverListKey(effectiveSettings()) ? serverList.voices : [];
  return { ...sources, today, live: { ...sources.live, localServer } };
}

// The popup is drawn hidden (aria-busy on .popup) and shown once what decides where its buttons sit
// is known: whether a tab is reading (the Now reading bar above them), what the page in the tab is
// (a selection adds a line and a button), and whether the voice can read (a banner above them if
// not). So nothing moves under the pointer as it opens. At most REVEAL_MS after it starts, whatever
// is still on its way.
const REVEAL_MS = 400;
const reveal = () => $('.popup').removeAttribute('aria-busy');
const revealAnyway = setTimeout(reveal, REVEAL_MS);

// Whether unlocking would help the voice in use, so the popup offers it. Cloud voices always need a
// key; a local server only if one is saved for it (or might be: the vault can't always tell).
function unlockHelps(status) {
  const eff = effectiveSettings();
  if (CLOUD_ENGINES.has(eff.engine)) return true;
  if (eff.engine !== 'localServer') return false;
  const id = secretIdFor(eff, 'localServer');
  return status?.savedIds ? status.savedIds.includes(id) : !!status?.hasKeys;
}

// --- Messages: the status line, and a banner with the way out of a problem ---

function setStatus(text, isError = false) {
  $('#status').textContent = text;
  $('#status').classList.toggle('error', isError);
}

/** Shows what went wrong, with buttons for what can be done about it: [{ label, run, primary }]. */
function showNotice(text, actions = []) {
  delete $('#notice').dataset.invalidServer;
  $('#notice').hidden = false;
  $('#notice-icon').innerHTML = icon('warn');
  $('#notice-text').textContent = text;
  $('#notice-actions').replaceChildren(...actions.map(({ label, run, primary }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = primary ? 'btn small primary' : 'btn small';
    button.textContent = label;
    button.addEventListener('click', run);
    return button;
  }));
}

function clearNotice() {
  $('#notice').hidden = true;
  $('#notice-actions').replaceChildren();
}

async function openSettings(section) {
  if (section) await chrome.storage.session.set({ [OPEN_SECTION_KEY]: section }).catch(() => {});
  chrome.runtime.openOptionsPage();
  window.close();
}

// --- The page in the active tab ---

// Pages Chrome keeps extensions out of.
const RESTRICTED = /^(chrome|edge|about|chrome-extension|chrome-search|devtools|view-source):|^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/;
// Tellry's own reader view (reader.html) is read like any page, though it's an extension page.
const READER_PAGE = chrome.runtime.getURL('reader.html');
let onReaderPage = false;
const canRead = (tab) => !!tab && tab.id != null && (onReaderPage || !RESTRICTED.test(tab.url || ''));

/**
 * Whether `tab` shows Tellry's reader page. Chrome 116 doesn't give an extension the address of its
 * own pages in tabs, but lists them among its contexts.
 */
async function isReaderTab(tab) {
  if (tab?.url) return tab.url.startsWith(READER_PAGE);
  if (tab?.id == null || !chrome.runtime.getContexts) return false;
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'], tabIds: [tab.id] }).catch(() => []);
  return contexts.some((context) => context.documentUrl?.startsWith(READER_PAGE));
}

// The active tab: words in the text selected on it (or 0), and whether it's a PDF in Chrome's viewer
// (read in Tellry's reader view). Opening the popup lets Tellry look at that tab; the reader page,
// which no script can be run in, says itself. A file on this computer Tellry can't look at is
// judged by its name.
async function lookAtPage(tab) {
  if (!canRead(tab)) return { words: 0, pdf: false };
  if (onReaderPage) {
    const answer = await chrome.tabs.sendMessage(tab.id, { type: 'ping' }).catch(() => null);
    return { words: Number.isInteger(answer?.words) ? answer.words : 0, pdf: false };
  }
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const text = getSelection()?.toString().trim() || '';
        return { words: text ? text.split(/\s+/).length : 0, pdf: document.contentType === 'application/pdf' };
      },
    });
    const { words: count, pdf } = frame?.result ?? {};
    return { words: Number.isInteger(count) ? count : 0, pdf: pdf === true };
  } catch {
    return { words: 0, pdf: isPdfUrl(tab.url ?? '') };
  }
}

let words = 0;
let onPdf = false;
// A document in Google Docs' editor: Tellry reads its text from Docs' own download of it (google-docs.js).
let onDoc = false;
function renderReadActions() {
  const selection = words > 0;
  $('#read').innerHTML = `${icon('play')} ${selection ? 'Read selection' : onPdf ? 'Read this PDF' : onDoc ? 'Read this document' : 'Read this page'}`;
  $('#read').title = selection ? 'Read the text selected on the page. Clear the selection to read the whole page.' : '';
  $('#selection-note').hidden = !selection;
  if (selection) {
    $('#selection-note').innerHTML = `${icon('check')} <span>${words} word${words === 1 ? '' : 's'} selected · ${readingTime(words, effectiveSettings().rate)}</span>`;
  }
  $('#read-page').hidden = !selection;
  // Where a Google Doc's sentences are on its page can't be seen: the player offers its paragraphs.
  $('#pick').title = onDoc ? 'Choose a paragraph of the document to start from' : 'Click any sentence on the page to start there';
  $('#latest').hidden = !!selection || !chatHost(currentHost);
  $('#read-row').classList.toggle('single', !selection && $('#latest').hidden);
  // While this tab is the one reading, "Now reading" is its control.
  $('#read-actions').hidden = !!readerState && readerState.tabId === activeTab?.id;
}

// Checks everything reading needs, offering the way out of anything missing, then starts.
async function startOnPage(mode) {
  clearNotice();
  setStatus('');
  if (!canRead(activeTab)) {
    showNotice("Chrome doesn't let extensions read this page. Open an ordinary web page and try again.");
    return;
  }
  if (chatPrefs?.separate && mode !== 'selection') return dispatchRead(mode);
  const eff = effectiveSettings();
  const engine = eff.engine;
  if (showServerProblem()) return;
  // A voice that needs a locked key can't read. (A local server without a key reads as usual.)
  if (unlock?.isLocked() && unlockHelps(unlock.status())) {
    setStatus('Unlock your API keys to read with this voice.', true);
    unlock.focus();
    return;
  }
  if (CLOUD_ENGINES.has(engine)) {
    let key = '';
    try {
      key = await secrets.get(secretIdFor(eff, engine));
    } catch (error) {
      if (error instanceof SecretsLockedError) {
        await unlock?.refresh('external');
        setStatus('Unlock your API keys to read with this voice.', true);
        unlock?.focus();
      } else {
        showNotice(error.message, [{ label: 'Open API keys', run: () => openSettings('keys'), primary: true }]);
      }
      return;
    }
    if (!key && !(engine === 'googlecloud' && await hasCloudSession())) {
      showNotice(`${ENGINE_NAMES[engine]} needs an API key before it can read.`, [
        { label: 'Add it in Settings', run: () => openSettings('voices'), primary: true },
      ]);
      return;
    }
  }
  const access = await requestEngineAccess(eff, engine);
  if (!access.granted) {
    showAccessNotice(access.message, () => startOnPage(mode));
    return;
  }
  return dispatchRead(mode);
}

async function dispatchRead(mode) {
  const reply = await chrome.runtime.sendMessage({ type: 'start-reading', tabId: activeTab.id, mode }).catch((error) => ({ error: error.message }));
  if (reply?.error) {
    const blocked = /cannot access|cannot be scripted|extensions gallery/i.test(reply.error);
    showNotice(blocked ? "Chrome doesn't let extensions read this page. Open an ordinary web page and try again." : reply.error);
    return;
  }
  window.close();
}

// A permission grant cannot fix an invalid address. Keep the saved server editable.
function showServerProblem() {
  const blocked = serverRefusal(effectiveSettings());
  if (!blocked) {
    if ($('#notice').dataset.invalidServer) {
      delete $('#notice').dataset.invalidServer;
      clearNotice();
    }
    return false;
  }
  if (!$('#notice').dataset.invalidServer || $('#notice').hidden || $('#notice-text').textContent !== blocked.error) {
    showNotice(blocked.error, [{ label: 'Edit server in Settings', primary: true, run: () => openSettings('voices') }]);
    $('#notice').dataset.invalidServer = 'true';
  }
  return true;
}

function showAccessNotice(message, retry) {
  if (showServerProblem()) return;
  showNotice(message, [{
    label: 'Allow access',
    primary: true,
    run: async () => {
      const eff = effectiveSettings();
      const access = await requestEngineAccess(eff, eff.engine);
      if (!access.granted) showAccessNotice(access.message, retry);
      else {
        clearNotice();
        retry?.();
      }
    },
  }]);
}

// Problems worth saying as soon as the popup opens: a cloud voice without a key, or without access.
async function checkVoiceReady() {
  const eff = effectiveSettings();
  const engine = eff.engine;
  if (CLOUD_ENGINES.has(engine) && !unlock?.isLocked()) {
    const key = await secrets.get(engine).catch(() => null);
    if (key === '' && !(engine === 'googlecloud' && await hasCloudSession())) {
      showNotice(`${ENGINE_NAMES[engine]} needs an API key before it can read.`, [
        { label: 'Add it in Settings', run: () => openSettings('voices'), primary: true },
      ]);
      return;
    }
  }
  if (!(await hasEngineAccess(eff, engine))) {
    showAccessNotice(`Tellry needs access to ${serviceName(eff, engine)} to use this voice.`);
  }
}

// --- Voice, saved server and speed ---

// A reminder before Read, using the site's voice rather than the global default.
// The default system voice can change outside Tellry, so never promise it is offline.
function messagePrivacy({ engine, fallbacks, onDeviceOnly }) {
  if (onDeviceOnly || !isMessageHost(currentHost)) return '';
  const notes = [];
  if (engine === 'openrouter') notes.push('OpenRouter and the model provider receive the message text you play.');
  else if (CLOUD_ENGINES.has(engine)) notes.push(ENGINE_NAMES[engine] + ' receives the message text you play.');
  else if (engine === 'localServer') notes.push('Your speech server receives the message text you play.');
  else if (engine === 'system') notes.push('Online system voices send message text to their provider. The default voice can change.');
  const system = fallbacks?.some(voice => voice.engine === 'system');
  if (system || fallbacks?.some(voice => CLOUD_ENGINES.has(voice.engine) || voice.engine === 'localServer')) {
    notes.push('Tellry asks before a backup voice can send message text off your device, even for free.');
    if (system) notes.push('System backups can be online, and the default can change.');
  }
  return notes.join(' ');
}

function renderVoice() {
  const eff = effectiveSettings();
  const privacy = $('#message-privacy');
  const normalNotice = messagePrivacy(eff);
  privacy.textContent = chatPrefs?.separate
    ? 'Conversation playback uses two on-device Kokoro voices.' + (normalNotice ? ' Selections and exports still use your usual voice. ' + normalNotice : '')
    : normalNotice;
  privacy.hidden = !privacy.textContent;
  for (const button of [$('#read'), $('#read-page'), $('#pick'), $('#latest'), $('#unread')]) {
    if (privacy.hidden) button.removeAttribute('aria-describedby');
    else button.setAttribute('aria-describedby', privacy.id);
  }
  const about = describeVoice(eff, currentSources());
  $('#voice-icon').innerHTML = icon(about.icon);
  $('#voice-name').textContent = about.name;
  $('#voice-detail').textContent = eff.onDeviceOnly ? 'On-device only · ' + about.engineName : about.detail;
}

function renderServer() {
  const eff = effectiveSettings();
  const profiles = eff.localServerProfiles ?? [];
  // The list only matters once there's a choice.
  const show = eff.engine === 'localServer' && profiles.length > 1;
  $('#server-field').hidden = !show;
  if (!show) return;
  const select = $('#server');
  select.replaceChildren(...profiles.map((profile) => new Option(profileLabel(profile), profile.id)));
  select.value = voiceTarget(eff).profile;
}

let rateTimer = null;
let rateEditing = false;
function renderRate() {
  const range = $('#rate');
  if (!rateEditing) range.value = String(effectiveSettings().rate);
  const rate = Number(range.value);
  $('#rate-out').textContent = rateText(rate);
  range.setAttribute('aria-valuetext', `${rate.toFixed(1)} times`);
  updateRangeFill(range);
  for (const chip of document.querySelectorAll('[data-preset]')) chip.setAttribute('aria-pressed', String(Math.abs(Number(chip.dataset.preset) - rate) < 0.01));
}

function setRate(value, { now = false } = {}) {
  const rate = clampRate(value);
  $('#rate').value = String(rate);
  rateEditing = true;
  renderRate();
  if (activeTab && words) renderReadActions();
  clearTimeout(rateTimer);
  const save = () => {
    rateTimer = null;
    updateSettings((s) => {
      if (currentHost && overrideForHost(s.siteOverrides, currentHost)) {
        s.siteOverrides = setSiteOverride(s.siteOverrides, currentHost, { rate });
      } else {
        s.rate = rate;
      }
    })
      .catch((error) => setStatus(`Couldn't save the speed: ${error.message}`, true))
      .finally(() => { rateEditing = false; });
  };
  if (now) save();
  else rateTimer = setTimeout(save, 150);
}

function renderSiteBar() {
  const bar = $('#site-bar');
  if (!currentHost || onReaderPage) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const override = siteOverride();
  bar.classList.toggle('active', !!override);
  $('#site-label').textContent = override ? `Custom for ${currentHost}` : `This site: ${currentHost}`;
  $('#site-save').hidden = !!override;
  $('#site-reset').hidden = !override;
}

function renderSleepBar() {
  const active = sleepTimer && !isSleepTimerExpired(sleepTimer) ? sleepTimer : null;
  if (!active && sleepTimer) sleepTimer = null;
  const bar = $('#sleep-bar');
  bar.classList.toggle('active', !!active);
  $('#sleep-status').textContent = active ? `Sleep: ${formatSleepTimer(active)}` : 'Sleep timer';
  $('#sleep-presets').hidden = !!active;
  $('#sleep-active').hidden = !active;
  if (active?.mode === 'minutes' && !sleepTick) {
    sleepTick = setInterval(renderSleepBar, 1000);
  } else if (active?.mode !== 'minutes' && sleepTick) {
    clearInterval(sleepTick);
    sleepTick = null;
  }
}

function renderFoot(mac) {
  const local = effectiveSettings().engine === 'localServer';
  if (local) {
    $('#foot-hint').textContent = 'Servers are added in Settings';
    $('#settings-link').textContent = 'Manage servers';
  } else {
    const keys = shortcutKeys('Alt', mac).map((key) => key.label).join('');
    $('#foot-hint').textContent = `${keys} + click a sentence to jump`;
    $('#settings-link').textContent = 'All settings';
  }
}

function render() {
  unlock?.render(); // whether the voice in use needs the keys unlocked
  renderVoice();
  renderServer();
  showServerProblem();
  renderRate();
  renderSiteBar();
  renderSleepBar();
  renderReadActions();
  renderFoot(isMac);
}

// --- Lists from a provider or the browser, for the voice chooser ---

let cloudAttempt = 0;
async function loadLive(engine) {
  if (engine === 'googlecloud') {
    // Stay local until the user opens the chooser. A site override can make
    // Google Cloud the effective provider even when it is not the default.
    if (!catalogInfo().at) await restoreCloudList();
    const active = () => effectiveSettings().engine === engine && !settings.onDeviceOnly;
    if (!active() || Date.now() - catalogInfo().at < DAY || Date.now() - cloudAttempt < 60000) return;
    cloudAttempt = Date.now();
    const key = await secrets.get(engine).catch(() => '');
    if (!active() || (!key && !await hasCloudSession())) return;
    const task = new AbortController();
    const stop = () => task.abort();
    const dialog = $('#voice-dialog');
    dialog.addEventListener('close', stop, {once:true});
    const timeout = setTimeout(stop, 12000);
    try {
      const record = await discoverVoices(key, task.signal);
      if (!active() || task.signal.aborted || !installCloudList(record)) return;
      await chrome.storage.local.set({[CLOUD_CACHE]:record});
    } finally {
      clearTimeout(timeout);
      dialog.removeEventListener('close', stop);
    }
  } else if (engine === 'elevenlabs') {
    const key = await secrets.get('elevenlabs').catch(() => '');
    if (key) sources.live.elevenlabs = await loadElevenLabsVoices(key);
  } else if (engine === 'openrouter') {
    sources.live.openrouter = await loadOpenRouterModels();
  } else if (engine === 'system') {
    sources.live.system = await loadSystemVoices();
  } else if (engine === 'localServer') {
    // Keep permission, key and request on one snapshot, even if another page changes the site.
    const eff = effectiveSettings();
    const key = serverListKey(eff);
    serverLookup?.abort();
    const lookup = new AbortController();
    serverLookup = lookup;
    const current = () => !lookup.signal.aborted && key === serverListKey(effectiveSettings());
    if (!key || !(await hasEngineAccess(eff)) || !current()) return;
    const { localServer } = await withEngineKey(eff);
    if (!current()) return;
    const { voices } = await loadLocalServerLists(localServer, { signal: lookup.signal });
    if (!current()) return;
    serverList = { key, voices };
  }
  renderVoice();
}

async function save(change) {
  newDay?.check(); // a change made just after midnight is made to today's choices
  try {
    await updateSettings(change);
    settings = await getSettings();
    render();
  } catch (error) {
    setStatus(`Couldn't save: ${error.message}`, true);
  }
}

// A choice in the chooser: { voice } | { model } | { language } | { weights } (voice-lists.js applyChoice).
function chooseFromPicker(change) {
  return save((s) => {
    if (currentHost && overrideForHost(s.siteOverrides, currentHost)) {
      const copy = resolveSettingsForHost(structuredClone(s), currentHost, today);
      applyChoice(copy, change, sources);
      bringUpToDate(copy, today);
      s.siteOverrides = setSiteOverride(s.siteOverrides, currentHost, { voice: voiceTarget(copy) });
      return;
    }
    applyChoice(s, change, sources, deviceVoice(s));
    if (s.engine === 'localServer') updateActiveProfile(s);
    bringUpToDate(s); // never a model that has shut down, even one chosen as it did
  });
}

async function useServer(id) {
  await save((s) => {
    if (currentHost && overrideForHost(s.siteOverrides, currentHost)) {
      const selected = targetSettings(s, { engine: 'localServer', profile: id });
      if (selected) s.siteOverrides = setSiteOverride(s.siteOverrides, currentHost, { voice: voiceTarget(selected) });
    } else {
      syncProfiles(s);
      switchProfile(s, id);
    }
  });
  // Chrome may need to let Tellry reach the new server's address; the popup can close while it asks.
  const eff = effectiveSettings();
  if (eff.engine !== 'localServer' || voiceTarget(eff).profile !== id) return;
  const access = await requestEngineAccess(eff);
  if (serverListKey(eff) !== serverListKey(effectiveSettings())) return;
  if (!access.granted) return showAccessNotice(access.message, () => loadLive('localServer').catch(() => {}));
  clearNotice();
  loadLive('localServer').catch(() => {});
}

// --- Start ---

let isMac = false;

// --- The page in other forms: reader view ---

const READER_PROBLEMS = {
  'no-text': "Tellry didn't find any text to show on this page.",
  'unsupported-page': "Kindle books can't be shown in reader view. Tellry reads them on Kindle's own page.",
  'too-long': 'This page is too long for reader view.',
  'needs-access': "Tellry can't see this page's text. Reload the page and try again.",
  'not-found': 'This tab has closed.',
};

async function setUpChat() {
  const site = chatHost(currentHost);
  if (!site) return;
  const discord = site === 'discord';
  const autoAllowed = !discord && !activeTab.incognito && activeTab.url.startsWith('https://');
  const dialog = $('#chat-dialog');
  const form = $('#chat-form');
  const fields = form.elements;
  const origins = ['https://' + currentHost + '/*'];
  $('#chat-tools').hidden = false;
  $('#latest').textContent = discord ? 'Read latest message' : 'Read latest reply';
  $('#unread').hidden = !discord;
  $('#latest').addEventListener('click', () => startOnPage('latest'));
  $('#unread').addEventListener('click', () => startOnPage('unread'));
  $('#discord-user').hidden = !discord;
  $('#auto-section').hidden = !autoAllowed;
  $('#chat-host').textContent = currentHost + ' · Saved on this device';
  for (const field of [fields.mine, fields.reply]) {
    for (const [id, name] of Object.entries(KOKORO_VOICES)) field.add(new Option(name, id));
  }
  const arm = () => {
    if (autoAllowed && chatPrefs.auto) chrome.runtime.sendMessage({ type: 'arm-chat', tabId: activeTab.id }).catch(() => {});
  };
  chatPrefs = await readChatPrefs(currentHost).catch(() => chatPreferences(currentHost));
  if (chatPrefs.separate) renderVoice();
  arm();
  function refresh() {
    $('#chat-voices').hidden = !fields.separate.checked;
    $('#chat-access').hidden = !autoAllowed || !fields.auto.checked;
  }
  $('#chat-options').addEventListener('click', () => {
    for (const [key, value] of Object.entries(chatPrefs)) {
      if (typeof value === 'boolean') fields[key].checked = value;
      else fields[key].value = value;
    }
    $('#chat-status').textContent = '';
    refresh();
    dialog.showModal();
  });
  form.addEventListener('change', refresh);
  $('#chat-cancel').addEventListener('click', () => dialog.close());
  $('#chat-access').addEventListener('click', async () => {
    const granted = await chrome.permissions.request({ origins }).catch(() => false);
    $('#chat-status').textContent = granted ? 'Access granted. Save to enable automatic reading.' : 'Open Tellry on each visit instead.';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const values = {};
    for (const field of fields) if (field.name) values[field.name] = field.type === 'checkbox' ? field.checked : field.value;
    if (!autoAllowed) values.auto = chatPrefs.auto;
    const prefs = chatPreferences(currentHost, values);
    try {
      await chrome.storage.local.set({ [chatKey(currentHost)]: prefs });
      chatPrefs = prefs;
      renderVoice();
      arm();
      dialog.close();
      setStatus('Saved chat settings for ' + currentHost + '.');
    } catch {
      $('#chat-status').textContent = 'Could not save. Try again.';
    }
  });
}

function setUpPageTools() {
  const reader = $('#open-reader');
  const privateTab = !!activeTab?.incognito;
  const privateHint = 'Reader view is unavailable in Incognito. You can still read web pages in place.';
  reader.disabled = privateTab || onReaderPage || !canRead(activeTab);
  reader.title = privateTab ? privateHint : onReaderPage ? 'This is reader view.' : reader.disabled ? "Chrome doesn't let extensions read this page." : '';
  reader.addEventListener('click', async () => {
    reader.disabled = true;
    setStatus('Opening in reader view…');
    const result = await chrome.runtime.sendMessage({ type: 'open-reader', tabId: activeTab.id }).catch((error) => ({ error: error.message }));
    reader.disabled = false;
    if (result?.ok) {
      setStatus('');
      window.close();
    } else setStatus(READER_PROBLEMS[result?.code] ?? result?.error ?? "Tellry couldn't read this page. Reload it and try again.", true);
  });
  // A PDF from this computer or the web, in reader view.
  const pdf = $('#open-pdf');
  pdf.disabled = privateTab;
  if (privateTab) pdf.title = privateHint;
  pdf.addEventListener('click', async () => {
    const index = Number.isInteger(activeTab?.index) ? activeTab.index + 1 : undefined;
    await Promise.resolve(chrome.tabs.create({ url: `${READER_PAGE}?pdf`, index })).catch(() => {});
    window.close();
  });
  // A local document (EPUB, Word, Markdown, text, HTML, PDF) or pasted text, in reader view.
  const file = $('#open-file');
  if (file) {
    file.disabled = privateTab;
    if (privateTab) file.title = privateHint;
    file.addEventListener('click', async () => {
      const index = Number.isInteger(activeTab?.index) ? activeTab.index + 1 : undefined;
      await Promise.resolve(chrome.tabs.create({ url: `${READER_PAGE}?open`, index })).catch(() => {});
      window.close();
    });
  }
  // Drag-to-select screenshot OCR on the active tab (runs locally via bundled Tesseract.js).
  const ocrRegion = $('#ocr-region');
  if (ocrRegion) {
    ocrRegion.disabled = !canRead(activeTab);
    ocrRegion.title = ocrRegion.disabled
      ? "Chrome doesn't let extensions read this page."
      : 'Recognise text on this computer and read it with your selected voice';
    ocrRegion.addEventListener('click', async () => {
      ocrRegion.disabled = true;
      setStatus('Select a region on the page…');
      const result = await chrome.runtime.sendMessage({ type: 'start-ocr-region', tabId: activeTab.id }).catch((error) => ({ error: error.message }));
      ocrRegion.disabled = false;
      if (result?.ok) {
        setStatus('');
        window.close();
      } else {
        const blocked = /cannot access|cannot be scripted|extensions gallery/i.test(result?.error ?? '');
        setStatus(blocked ? "Chrome doesn't let extensions read this page." : result?.error ?? "Tellry couldn't start screen region OCR on this page.", true);
      }
    });
  }
}

// A newer release (update-check.js): a line under the footer, drawn from what's stored before the
// popup is shown; a check, if the day's is due, never holds it up, and its answer only adds the line.
function setUpUpdateLine() {
  const line = $('#update-line');
  const link = $('#update-link');
  let first = true;
  const notice = followUpdateNotice({
    chrome,
    getSettings,
    show(found) {
      line.hidden = !found;
      // Found by a check while the popup is open, it's said too; what was known as it opened is just there.
      $('#update-said').textContent = found && !first ? `Tellry ${found.latest} is out.` : '';
      first = false;
      if (!found) return;
      link.textContent = `Tellry ${found.latest} is out`;
      link.href = found.url;
    },
  });
  link.addEventListener('click', (event) => {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return; // the browser's own new tab
    event.preventDefault();
    Promise.resolve(chrome.tabs.create({ url: link.href })).catch(() => {});
    window.close();
  });
  $('#update-later').addEventListener('click', () => {
    line.hidden = true;
    $('#settings-link').focus();
    notice.dismiss().catch(() => {});
  });
}

async function offerHistory() {
  if (!activeTab || activeTab.incognito || chrome.extension?.inIncognitoContext) return;
  const storage = chrome.storage.local;
  const section = $('#history-choice');
  if (typeof (await storage.get(HISTORY_KEY))[HISTORY_KEY] === 'boolean') return;
  section.hidden = false;
  for (const [id, value] of [['allow', true], ['decline', false]]) {
    $('#history-' + id).onclick = async () => {
      try {
        await historyChoice(storage, value);
        section.hidden = true;
        $('#read').focus();
      } catch { setStatus('Could not save your history preference.', true); }
    };
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && HISTORY_KEY in changes) section.hidden = true;
  });
}

async function init() {
  setUpUpdateLine();
  today = new Date();
  settings = await getSettings();
  if (deviceVoice(settings) === 'googlecloud') await restoreCloudList();
  isMac = (await chrome.runtime.getPlatformInfo().catch(() => ({}))).os === 'mac';
  $('#open-sidepanel').innerHTML = icon('sidepanel');
  $('#settings').innerHTML = icon('gear');
  $('#voice-chevron').innerHTML = icon('down');
  $('#sleep-icon').innerHTML = icon('moon');
  enhanceSelect($('#server'));

  const modelsLoad = fetch(chrome.runtime.getURL('models.json')).then((res) => (res.ok ? res.json() : {})).catch(() => ({}));
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  await offerHistory().catch(() => {});
  onReaderPage = await isReaderTab(activeTab);
  currentHost = onReaderPage ? '' : siteHostOf(activeTab?.url ?? '');
  const storedSleep = (await chrome.storage.session.get(SLEEP_TIMER_KEY).catch(() => ({})))[SLEEP_TIMER_KEY];
  sleepTimer = normalizeSleepTimer(storedSleep);
  if (sleepTimer && isSleepTimerExpired(sleepTimer)) sleepTimer = null;
  sources.models = await modelsLoad;

  // Locked keys (key-vault-adapter.js): only unlocking is offered here; the rest is under API keys.
  const vault = await keyVaultAdapter();
  unlock = setUpKeyUnlock($('#unlock'), vault, {
    needsKey: unlockHelps,
    why: () => {
      const eff = effectiveSettings();
      return eff.engine === 'localServer' ? 'Your server needs its key to read.' : `${ENGINE_NAMES[eff.engine]} needs its key to read.`;
    },
    openSettings: () => openSettings('keys'),
    onStatus: (status, reason) => {
      if (reason === 'unlock') {
        setStatus('Keys unlocked.');
        clearNotice();
        $('#read').focus();
      }
    },
  });
  await unlock.ready;

  // Its first state after it's set up is what was stored (or a newer change): the bar is drawn then.
  let settingUpNow = true;
  let nowKnown;
  const nowDrawn = new Promise((resolve) => { nowKnown = resolve; });
  setUpNowReading($('#now'), {
    onError: (text) => setStatus(text, true),
    onChange: (state) => {
      readerState = state;
      $('#reading-hint').hidden = !state;
      if (settings) renderReadActions();
      if (!settingUpNow) nowKnown();
    },
  });
  settingUpNow = false;

  render();

  $('#open-sidepanel').addEventListener('click', () => {
    if (!chrome.sidePanel?.open) {
      setStatus('Side panel is not available in this browser.', true);
      return;
    }
    const windowId = activeTab?.windowId;
    if (windowId == null) {
      setStatus("Tellry couldn't find a browser window to open the side panel.", true);
      return;
    }
    // Called synchronously inside the click handler so Chrome keeps the user gesture.
    Promise.resolve(chrome.sidePanel.open({ windowId })).then(
      () => window.close(),
      (error) => setStatus(error?.message || "Tellry couldn't open the side panel.", true),
    );
  });
  $('#settings').addEventListener('click', () => openSettings());
  $('#settings-link').addEventListener('click', () => openSettings(effectiveSettings().engine === 'localServer' ? 'voices' : undefined));
  $('#read').addEventListener('click', () => startOnPage(words > 0 ? 'selection' : 'toggle'));
  $('#read-page').addEventListener('click', () => startOnPage('toggle'));
  $('#pick').addEventListener('click', () => startOnPage('pick'));
  $('#server').addEventListener('change', () => useServer($('#server').value));
  $('#voice').addEventListener('click', () => openVoicePicker($('#voice-dialog'), {
    getSettings: effectiveSettings,
    getSources: currentSources,
    loadLive,
    choose: chooseFromPicker,
    openSettings,
    opener: $('#voice'),
  }));
  $('#rate').addEventListener('input', () => setRate($('#rate').value));
  $('#rate').addEventListener('change', () => setRate($('#rate').value, { now: true }));
  $('#slower').addEventListener('click', () => setRate(Number($('#rate').value) - 0.1));
  $('#faster').addEventListener('click', () => setRate(Number($('#rate').value) + 0.1));
  for (const chip of document.querySelectorAll('[data-preset]')) chip.addEventListener('click', () => setRate(chip.dataset.preset, { now: true }));
  $('#site-save').addEventListener('click', () => {
    if (!currentHost) return;
    const eff = effectiveSettings();
    save((s) => {
      s.siteOverrides = setSiteOverride(s.siteOverrides, currentHost, { rate: eff.rate, voice: voiceTarget(eff) });
    }).then(() => setStatus(`Saved voice and speed for ${currentHost}.`));
  });
  $('#site-reset').addEventListener('click', () => {
    if (!currentHost) return;
    save((s) => {
      s.siteOverrides = removeSiteOverride(s.siteOverrides, currentHost);
    }).then(() => setStatus(`Cleared custom settings for ${currentHost}.`));
  });
  for (const chip of document.querySelectorAll('[data-sleep-min]')) {
    chip.addEventListener('click', async () => {
      const res = await chrome.runtime.sendMessage({ type: 'sleep-timer-set', mode: 'minutes', minutes: Number(chip.dataset.sleepMin) }).catch(() => null);
      if (res?.ok) {
        sleepTimer = normalizeSleepTimer(res.timer);
        renderSleepBar();
      }
    });
  }
  for (const chip of document.querySelectorAll('[data-sleep-mode]')) {
    chip.addEventListener('click', async () => {
      const res = await chrome.runtime.sendMessage({ type: 'sleep-timer-set', mode: chip.dataset.sleepMode }).catch(() => null);
      if (res?.ok) {
        sleepTimer = normalizeSleepTimer(res.timer);
        renderSleepBar();
      }
    });
  }
  $('#sleep-extend').addEventListener('click', async () => {
    const res = await chrome.runtime.sendMessage({ type: 'sleep-timer-extend', minutes: 5 }).catch(() => null);
    if (res?.ok) {
      sleepTimer = normalizeSleepTimer(res.timer);
      renderSleepBar();
    }
  });
  $('#sleep-cancel').addEventListener('click', async () => {
    const res = await chrome.runtime.sendMessage({ type: 'sleep-timer-clear' }).catch(() => null);
    if (res?.ok) {
      sleepTimer = null;
      renderSleepBar();
    }
  });

  // Changes made anywhere else: the settings page, the player's speed buttons, another popup.
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area === 'session' && SLEEP_TIMER_KEY in changes) {
      sleepTimer = normalizeSleepTimer(changes[SLEEP_TIMER_KEY].newValue);
      renderSleepBar();
      return;
    }
    if (area === 'local' && changes[CLOUD_CACHE] && effectiveSettings().engine === 'googlecloud' &&
        changes[CLOUD_CACHE].newValue?.at > catalogInfo().at && installCloudList(changes[CLOUD_CACHE].newValue)) {
      renderVoice();
      $('#voice-dialog').dispatchEvent(new Event('refresh'));
    }
    if (area !== 'local' || !changes.settings) return;
    settings = bringUpToDate(await getSettings(), today);
    render();
    $('#voice-dialog').dispatchEvent(new Event('refresh'));
  });
  // The date changing while the popup is open: the models still offered and the prices in force.
  newDay = watchForNewDay((day) => {
    today = day;
    bringUpToDate(settings, today);
    render();
    $('#voice-dialog').dispatchEvent(new Event('refresh'));
  }, { shownFor: today });

  await setUpChat();
  setUpPageTools();
  // Save as audio: the settings page quotes the page in this tab (Tellry may read it until it moves on).
  setUpExportEntry($('#save-audio'), {
    tab: activeTab,
    canSave: canRead(activeTab) && (onReaderPage || /^(https?|file):/.test(activeTab?.url ?? '')),
    openSettings,
  });
  // The reading queue: web pages (and what a reader view shows) can be added.
  setUpQueue($('#queue'), {
    mode: 'popup',
    privateWindow: !activeTab || !!activeTab.incognito || !!chrome.extension?.inIncognitoContext,
    canAdd: canRead(activeTab) && (onReaderPage || /^https?:/.test(activeTab?.url ?? '')),
    setStatus,
    openSettings,
  }).catch(() => {});
  ({ words, pdf: onPdf } = await lookAtPage(activeTab));
  onDoc = !onPdf && !!googleDocAt(activeTab?.url ?? '');
  // Text selected in Docs' menus or side panels isn't the document: Read reads the document.
  if (onDoc) words = 0;
  renderReadActions();
  // A voice that can't read yet says so in a banner above the buttons: drawn before they're shown.
  if (!chatPrefs?.separate || words > 0) await checkVoiceReady().catch(() => {});
  await nowDrawn;
  clearTimeout(revealAnyway);
  reveal();
  // The voice line names voices that only a provider or the browser can list.
  const engine = effectiveSettings().engine;
  if (['elevenlabs', 'openrouter', 'system'].includes(engine)) loadLive(engine).catch(() => {});
}

init();
