import { readerOf } from './reading-display.js';
import { normaliseTarget, targetSettings, voiceTarget } from './voice-targets.js';
import { IN_BROWSER_ENGINES, forSpeech } from './on-device.js';
import { normalizeSpeechRules } from './speech-rules.js';

// The worker needs only these two fields. Pronunciations stay in Reader.
export function documentVoice(raw) {
  const voice = normaliseTarget(raw?.voice);
  if (!voice || !Number.isFinite(raw.rate) || raw.rate < 0.5 || raw.rate > 3) return null;
  if (voice.engine === 'localServer' && !voice.profile) return null;
  return { voice, rate: raw.rate };
}

export function documentChoices(raw) {
  const playback = documentVoice(raw);
  return playback && { ...playback, ...(raw.reader && { reader: readerOf(raw.reader) }), speechRules: normalizeSpeechRules(raw.speechRules) };
}

export function currentChoices(settings) {
  const effective = forSpeech(settings);
  return documentChoices({ ...effective, voice: voiceTarget(effective) });
}

// A document cannot opt a reader into a different external provider or server.
// If the provider is no longer selected, keep the text in the browser.
export function resolveDocumentSpeech(settings, raw) {
  const base = forSpeech(settings);
  const pref = documentVoice(raw);
  if (!base || !pref) return base;
  const { voice, rate } = pref;
  const allowed = IN_BROWSER_ENGINES.has(voice.engine) ||
    (!base.onDeviceOnly && voice.engine === base.engine &&
      (voice.engine !== 'localServer' || voice.profile === voiceTarget(base).profile));
  const selected = allowed && targetSettings(base, voice);
  return { ...(selected || base), engine: selected ? voice.engine : 'kokoro', rate,
    ...(raw.speechRules && { speechRules: normalizeSpeechRules(raw.speechRules) }) };
}
