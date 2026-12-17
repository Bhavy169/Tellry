// One local key per exact host. Never put these choices in settings, sync or backups.
import { languageChoice } from './language-reading.js';
import { MESSAGE_HOSTS } from './message-hosts.js';
import { KOKORO_VOICES } from './settings.js';
import { forSpeech } from './on-device.js';

export function chatHost(host) {
  return ['discord', 'chatgpt', 'claude', 'gemini'].find(name => MESSAGE_HOSTS[name].includes(host));
}

export const chatKey = host => 'chatReading:' + host;

export function chatPreferences(host, value = {}) {
  const site = chatHost(host);
  const voice = (id, fallback) => Object.hasOwn(KOKORO_VOICES, id) ? id : fallback;
  return {
    auto: !!site && site !== 'discord' && value?.auto === true,
    skipOwn: value?.skipOwn === true,
    skipCode: value?.skipCode !== false,
    skipCitations: value?.skipCitations !== false,
    skipReasoning: value?.skipReasoning !== false,
    separate: value?.separate === true,
    mine: voice(value?.mine, 'am_michael'),
    reply: voice(value?.reply, 'af_heart'),
    discordName: site === 'discord' && typeof value?.discordName === 'string' ? value.discordName.trim().slice(0, 80) : '',
  };
}

export async function readChatPrefs(host) {
  const key = chatKey(host);
  return chatPreferences(host, (await chrome.storage.local.get(key))[key]);
}

// Automatic reading and speaker pairs cannot inherit a remote backup or send text to
// a provider. A content script can only request a local voice, never a new endpoint.
export function chatSettings(settings, voice) {
  if (!voice) return settings;
  const local = forSpeech({ ...settings, onDeviceOnly: true, fallbacks: [] });
  // Multilingual playback uses the same local-only channel. Rebuild the
  // target from known names here too, including in the service worker.
  if (typeof voice === 'object') {
    const choice = languageChoice(voice.lang, voice);
    return { ...local, engine: 'kitten', kitten: { model: 'kitten-2-mini', language: choice.lang,
      voice: choice.voice, weights: settings.kitten?.weights === 'int4' ? 'int4' : 'int8' } };
  }
  if (!Object.hasOwn(KOKORO_VOICES, voice)) return local;
  return { ...local, engine: 'kokoro', kokoro: { ...settings.kokoro, voice } };
}
