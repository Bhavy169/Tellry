import { normalizeReplacements } from './speech-rules.js';

// A small selection from the pinned Mini catalogue. Keep the model metadata
// and download URLs out of the content script. Tests check every key.
export const languages = {
  en: ['English', 'eleanor', 'otis', 'iris'], fr: ['French', 'camille', 'louis', 'chloe'],
  de: ['German', 'lena', 'jonas'], es: ['Spanish', 'lucia', 'javier'],
  it: ['Italian', 'giulia', 'marco'], pt: ['Portuguese', 'beatriz', 'rafael'],
  ja: ['Japanese', 'yuki', 'haruto', 'sakura'], ko: ['Korean', 'seoyeon', 'minjun'],
  ru: ['Russian', 'anastasia', 'dmitri'], hi: ['Hindi', 'priya', 'arjun'],
  da: ['Danish', 'freja', 'mads'], fi: ['Finnish', 'aino', 'eero'],
  nl: ['Dutch', 'sanne', 'daan'], sv: ['Swedish', 'astrid', 'oskar'],
  sw: ['Swahili', 'zawadi', 'baraka'], tr: ['Turkish', 'elif', 'zeynep'],
};
const base = tag => String(tag || '').toLowerCase().split('-')[0];
export const languageKey = code => 'languageReading:' + code;

export function languageChoice(code, value) {
  const lang = Object.hasOwn(languages, code) ? code : 'en';
  const choices = languages[lang].slice(1);
  return { lang, voice: choices.includes(value?.voice) ? value.voice : choices[0] };
}

export async function paragraphLanguage(sentences, index, fallback, api = globalThis.chrome?.i18n) {
  const first = sentences[index];
  if (first.languageTag && first.languageTag !== 'und') return base(first.languageTag);
  const el = first.range?.startContainer?.parentElement || first.el;
  const hint = el?.closest?.('[lang]');
  if (hint && hint !== el.ownerDocument.documentElement && hint.lang && hint.lang !== 'und') return base(hint.lang);
  let start = index;
  while (start && sentences[start - 1].blockIndex === first.blockIndex) start--;
  let sample = '';
  for (let n = start; n < sentences.length && sentences[n].blockIndex === first.blockIndex && sample.length < 2048; n++) {
    sample += sentences[n].text.slice(0, 2048 - sample.length) + ' ';
  }
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(sample)) return 'ja';
  if (/\p{Script=Hangul}/u.test(sample)) return 'ko';
  if (api?.detectLanguage && sample.trim().length >= 24) {
    try {
      const result = await api.detectLanguage(sample.slice(0, 2048));
      const match = result.isReliable && result.languages.find(item => item.percentage >= 75);
      if (match && match.language !== 'und') return base(match.language);
    } catch { /* A short or unsupported paragraph uses the page language. */ }
  }
  return base(fallback);
}

// Snapshot only the local language preferences for this reading. Language
// detection is lazy, so opening a book never waits on thousands of paragraphs.
export async function languageReader(storage) {
  const prefs = await storage.get(Object.keys(languages).map(languageKey));
  const memo = new WeakMap();
  return async (sentences, index, fallback) => {
    const block = sentences[index].blockIndex;
    if (memo.has(sentences[index])) return memo.get(sentences[index]);
    const code = await paragraphLanguage(sentences, index, fallback);
    const value = Object.hasOwn(languages, code) && prefs[languageKey(code)];
    const route = { choice: languageChoice(code, value), rules: normalizeReplacements(value?.rules) };
    for (let n = index; n < sentences.length && sentences[n].blockIndex === block; n++) memo.set(sentences[n], route);
    return route;
  };
}
