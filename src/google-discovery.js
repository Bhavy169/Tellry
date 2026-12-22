import { cloudHeaders, cloudSession } from './cloud-tts.js';
import {
  CLOUD_CACHE,
  DAY,
  catalogInfo,
  installCloudList,
  parseCloudList,
  restoreCloudList,
} from './google-catalog.js';

const url = 'https://texttospeech.googleapis.com/v1/voices';
const errors = {
  400: 'Check the API key.',
  401: 'Check the API key or renew OAuth.',
  403: 'Check Cloud TTS access, API restrictions and project permissions.',
  429: 'Voice lookup quota reached. Try again later.',
};

export async function discoverVoices(key, signal) {
  if (!(await chrome.permissions.contains({ origins: ['https://texttospeech.googleapis.com/*'] })))
    throw new Error('permission');
  const headers = await cloudHeaders(key);
  if (signal.aborted) throw new Error('cancelled');
  const response = await fetch(url, {
    method: 'GET',
    headers,
    signal,
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw Object.assign(new Error('http'), { status: response.status });
  if (Number(response.headers?.get?.('content-length')) > 5000000) throw new Error('invalid');
  const record = parseCloudList(await response.json());
  if (!record) throw new Error('invalid');
  return record;
}

// Settings and the popup share discoverVoices. Only Settings mounts these controls.
// Never change the selected voice, submit text, or start a paid playback here.
export function mountDiscovery({ $, current, editing, changed }) {
  const button = $('#gc-refresh'),
    status = $('#gc-source');
  let restored = false;
  let pending = null,
    timer = null,
    dirty = false,
    revision = 0,
    lastAttempt = 0;
  const active = () => current().engine === 'googlecloud' && !current().onDeviceOnly;
  function describe() {
    const info = catalogInfo();
    return info.at
      ? 'Saved list · ' +
          info.count.toLocaleString() +
          ' voices · ' +
          info.languages +
          ' locales · ' +
          new Date(info.at).toLocaleString()
      : 'Using built-in voices.';
  }
  function show(text, error = false) {
    status.textContent = text;
    status.classList.toggle('error', error);
  }
  function cancel() {
    revision++;
    clearTimeout(timer);
    pending?.abort();
    pending = null;
    button.disabled = false;
    button.textContent = 'Refresh voices';
  }
  function failure(error) {
    if (Number.isInteger(error.status))
      return 'Google Cloud HTTP ' + error.status + '. ' + (errors[error.status] || 'Try again later.');
    if (error.code === 'missing-key') return error.message;
    if (error.message === 'permission') return 'Allow Google Cloud TTS access in your browser.';
    if (error.message === 'invalid' || error.name === 'SyntaxError')
      return 'Google returned no usable voice list.';
    return 'Could not refresh voices. Check your connection.';
  }
  async function lookup(force) {
    cancel();
    if (!active() || editing()) return;
    const id = revision;
    const controller = (pending = new AbortController());
    const valid = () => revision === id && active() && !editing();
    let timeout,
      expired = false;
    try {
      if (!restored) {
        await restoreCloudList();
        if (!valid()) return;
        restored = true;
        if (catalogInfo().at) changed();
      }
      const session = await cloudSession();
      if (!valid()) return;
      const key = current().googlecloud.apiKey;
      if (!session && !key?.trim()) {
        show(describe() + ' Add a key or use OAuth for automatic updates.');
        return;
      }
      if (!force && !dirty && Date.now() - catalogInfo().at < DAY) {
        show(describe());
        return;
      }
      dirty = false;
      lastAttempt = Date.now();
      button.disabled = true;
      button.textContent = 'Refreshing…';
      show('Checking Google Cloud for voices…');
      timeout = setTimeout(() => {
        expired = true;
        controller.abort();
      }, 12000);
      const record = await discoverVoices(key, controller.signal);
      if (!valid() || expired || key !== current().googlecloud.apiKey) {
        if (expired) throw new Error('timeout');
        return;
      }
      if (!installCloudList(record)) return show(describe());
      changed();
      try {
        await chrome.storage.local.set({ [CLOUD_CACHE]: record });
        if (valid()) show(describe());
      } catch {
        if (valid()) show('Voices updated for this tab. Could not save the list locally.', true);
      }
    } catch (error) {
      if (valid()) show((expired ? 'Voice lookup timed out.' : failure(error)) + ' ' + describe(), true);
    } finally {
      clearTimeout(timeout);
      if (id === revision) {
        pending = null;
        button.disabled = false;
        button.textContent = 'Refresh voices';
      }
    }
  }
  function sync() {
    if (!active()) {
      cancel();
      return;
    }
    if (editing() || pending) return;
    clearTimeout(timer);
    timer = setTimeout(() => lookup(false), dirty ? 450 : 0);
  }
  function credentialsChanged() {
    cancel();
    dirty = true;
    sync();
  }
  $('#googlecloud-key').addEventListener('input', credentialsChanged);
  $('#gc-refresh').onclick = () => lookup(true);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.googleCloudOAuth) credentialsChanged();
    if (area === 'local' && changes[CLOUD_CACHE]) {
      if (!active()) {
        restored = false;
        return;
      }
      const record = changes[CLOUD_CACHE].newValue;
      if (record?.at > catalogInfo().at && installCloudList(record)) {
        changed();
        if (!pending) show(describe());
      }
    }
  });
  window.addEventListener('pagehide', cancel);
  window.addEventListener('focus', () => {
    if (active() && !pending && Date.now() - catalogInfo().at >= DAY && Date.now() - lastAttempt > 60000) sync();
  });
  show(describe());
  return { sync, credentialsChanged };
}
