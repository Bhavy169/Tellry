// One local key per exact host. Never put these choices in settings, sync or backups.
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
  if (!Object.hasOwn(KOKORO_VOICES, voice)) return local;
  return { ...local, engine: 'kokoro', kokoro: { ...settings.kokoro, voice } };
}
