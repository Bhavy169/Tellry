// Bundled voice IDs from https://cloud.google.com/text-to-speech/docs/voices (December 2026).
// Google Cloud returns a list of voice IDs, not a separate list of models.
// Only public, locale-prefixed identifiers fit this provider's synthesis format.
// Bare Gemini speaker names belong to the separate Gemini provider.
import bundled from './google-voices.json' with { type: 'json' };

const families = [
  'Chirp3-HD',
  'Neural2',
  'Studio',
  'Wavenet',
  'Standard',
  'Chirp-HD',
  'News',
  'Polyglot',
  'Casual',
];
const names = new Intl.DisplayNames(['en'], { type: 'language' });
const gender = { F: 'Female', M: 'Male', N: 'Neutral' };
const sexes = new Map([
  ['FEMALE', 'F'],
  ['MALE', 'M'],
  ['NEUTRAL', 'N'],
]);
export const CLOUD_CACHE = 'googleCloudVoiceCatalogV1';
export const DAY = 86400000;

export const localeName = (code) => {
  try {
    return names.of(code) || code;
  } catch {
    return code;
  }
};

export const cloudLocale = (s) => s?.voice?.match(/^([a-z]{2,3}-(?:[A-Z]{2}|\d{3}))-/)?.[1] || 'en-US';

// Offscreen playback has no storage API. Validate the same ID and family
// there, including newly discovered voices absent from the bundled snapshot.
export function splitVoice(id) {
  if (typeof id !== 'string' || id.length > 144) return null;
  const m = /^([a-z]{2,3}-(?:[A-Z]{2}|\d{3}))-([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*)-([A-Za-z0-9_]+)$/.exec(id);
  if (!m || m[2].length > 64 || m[2].toLowerCase() in Object.prototype) return null;
  return { locale: m[1], family: m[2], speaker: m[3] };
}

// Persist a bounded allowlist of public metadata, never request headers,
// user text, arbitrary API response fields or credential-derived identifiers.
export function parseCloudList(json, now = Date.now()) {
  const rows = json?.voices;
  if (!Array.isArray(rows) || rows.length > 15000) return null;
  const entries = new Map();
  for (const row of rows) {
    const id = row?.name,
      parsed = splitVoice(id);
    if (
      !parsed ||
      !Array.isArray(row.languageCodes) ||
      !row.languageCodes.some((l) => typeof l === 'string' && l.toLowerCase() === parsed.locale.toLowerCase())
    )
      continue;
    entries.set(id, sexes.get(row.ssmlGender) || '');
  }
  return entries.size ? { at: now, voices: [...entries] } : null;
}

let data = bundled,
  fetchedAt = 0,
  count = 0;
export const catalogInfo = () => ({ at: fetchedAt, count, languages: Object.keys(data).length });

export function installCloudList(record) {
  if (
    !Number.isSafeInteger(record?.at) ||
    record.at <= 0 ||
    record.at > Date.now() + 60000 ||
    record.at < fetchedAt ||
    !Array.isArray(record.voices) ||
    !record.voices.length ||
    record.voices.length > 15000
  )
    return false;
  const next = Object.create(null),
    seen = new Set();
  for (const pair of record.voices) {
    if (!Array.isArray(pair) || pair.length !== 2) return false;
    const [id, sex] = pair,
      parsed = splitVoice(id);
    if (!parsed || seen.has(id) || !['F', 'M', 'N', ''].includes(sex)) return false;
    seen.add(id);
    const { locale, family, speaker } = parsed;
    const group = (next[locale] ??= Object.create(null));
    (group[family] ??= []).push(speaker + ':' + sex);
  }
  for (const models of Object.values(next)) for (const voices of Object.values(models)) voices.sort();
  data = next;
  count = seen.size;
  fetchedAt = record.at;
  return true;
}

export async function restoreCloudList() {
  try {
    installCloudList((await chrome.storage.local.get(CLOUD_CACHE))[CLOUD_CACHE]);
  } catch {
    /* The built-in list remains available without local storage. */
  }
}

export function cloudLanguages(saved) {
  const codes = Object.keys(data);
  if (saved && !codes.includes(cloudLocale(saved))) codes.push(cloudLocale(saved));
  return codes
    .map((value) => ({ value, label: localeName(value), detail: value }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en'));
}

export function cloudFamilies(locale) {
  const available = Object.keys(data[locale] || {});
  return [
    ...families.filter((f) => available.includes(f)),
    ...available.filter((f) => !families.includes(f)).sort(),
  ];
}
export const cloudModels = (locale) => cloudFamilies(locale).map((f) => f.toLowerCase());

export function cloudVoices(s) {
  const locale = cloudLocale(s);
  const family = cloudFamilies(locale).find((f) => f.toLowerCase() === s?.model);
  return (data[locale]?.[family] || []).map((item) => {
    const [name, sex] = item.split(':');
    return { value: [locale, family, name].join('-'), label: name, detail: gender[sex] || '', locale };
  });
}

// Only an explicit language/model change can change the selected speaker.
export function chooseCloud(s, locale, model) {
  const models = cloudModels(locale);
  if (!models.length) return;
  const next = models.includes(model) ? model : models[0];
  const choices = cloudVoices({ model: next, voice: locale + '-' });
  const name = s.voice?.split('-').at(-1);
  s.model = next;
  s.voice = (choices.find((v) => v.label === name) || choices.find((v) => v.label === 'Kore') || choices[0]).value;
}
