// A local restriction on speech, independent of permission grants, keys, and price.
// Even a loopback server can forward text. Chrome can route system voices online.
export const IN_BROWSER_ENGINES = new Set(['kokoro', 'supertonic', 'piper', 'kitten']);
// Candidate clips, not queued requests. The player stops at five minutes of measured audio.
export const LOCAL_AHEAD_CLIPS = 512;
export const DEVICE_MESSAGE = 'On-device only is on. Choose an in-browser voice in Settings → Voices.';

export function deviceVoice(settings) {
  return settings?.onDeviceOnly && !IN_BROWSER_ENGINES.has(settings.engine) ? 'kokoro' : settings?.engine;
}

// Project for playback only. Never overwrite the saved main voice or fallback chain.
export function forSpeech(settings) {
  if (!settings?.onDeviceOnly) return settings;
  return {
    ...settings, engine: deviceVoice(settings),
    fallbacks: (settings.fallbacks ?? []).filter((voice) => IN_BROWSER_ENGINES.has(voice?.engine)),
  };
}

export function deviceError() {
  return Object.assign(new Error(DEVICE_MESSAGE), { code: 'on-device-only' });
}

// Dedicated workers have no storage API. Their extension host answers each cache
// miss independently, including requests from already-running speech and exports.
export async function modelDownloadAllowed() {
  try {
    if (globalThis.chrome?.storage?.local) {
      const { settings } = await chrome.storage.local.get('settings');
      return !settings?.strictOffline;
    }
    const reply = await chrome.runtime.sendMessage({ target: 'background', type: 'model-download-allowed' });
    return reply?.allowed === true;
  } catch {
    return false;
  }
}

// Check again at the point of transmission. An older tab, prefetch, retry or export
// can outlive its settings snapshot. Offscreen documents only have chrome.runtime.
export async function requireRemoteSpeech() {
  if (globalThis.location?.protocol !== 'chrome-extension:') return; // non-extension test hosts
  try {
    if (chrome.storage?.local) {
      const { settings } = await chrome.storage.local.get('settings');
      if (!settings?.onDeviceOnly) return;
    } else {
      const reply = await chrome.runtime.sendMessage({ target: 'background', type: 'remote-speech-allowed' });
      if (reply?.allowed === true) return;
    }
  } catch {
    throw Object.assign(new Error('Could not check the on-device setting. Try again.'), { code: 'on-device-only' });
  }
  throw deviceError();
}
