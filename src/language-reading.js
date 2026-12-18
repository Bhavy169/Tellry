import { normalizeReplacements, matchOffsets } from './speech-rules.js';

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

export function sentenceLanguageHint(first) {
  if (first.languageTag && first.languageTag !== 'und') return first.languageTag;
  const el = first.range?.startContainer?.parentElement || first.el;
  const hint = el?.closest?.('[lang]');
  return hint && hint !== el.ownerDocument.documentElement && hint.lang && hint.lang !== 'und' ? hint.lang : '';
}

export async function paragraphLanguage(sentences, index, fallback, api = globalThis.chrome?.i18n) {
  const first = sentences[index];
  const hint = sentenceLanguageHint(first);
  if (hint) return base(hint);
  // Check the sentence first. A single kana word elsewhere in the paragraph
  // must not switch the entire block to Japanese.
  const sample = first.text.slice(0, 2048);
  const letters = sample.match(/\p{L}/gu)?.length || 0;
  const dominant = pattern => (sample.match(pattern)?.length || 0) > letters / 2;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(sample) &&
      dominant(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu)) return 'ja';
  if (dominant(/\p{Script=Hangul}/gu)) return 'ko';
  if (dominant(/\p{Script=Devanagari}/gu) && base(fallback) === 'hi') return 'hi';
  const detected = await detect(sample, api);
  if (detected) return detected;
  let start = index;
  while (start && sentences[start - 1].blockIndex === first.blockIndex && index - start < 4) start--;
  let context = '';
  for (let n = start; n < sentences.length && n <= index + 4 && sentences[n].blockIndex === first.blockIndex && context.length < 2048; n++) {
    context += sentences[n].text.slice(0, 2048 - context.length) + ' ';
  }
  return (context.trim() !== sample.trim() && await detect(context, api)) || base(fallback);
}

async function detect(sample, api) {
  if (api?.detectLanguage && sample.trim().length >= 24) {
    try {
      const result = await api.detectLanguage(sample.slice(0, 2048));
      const match = result.isReliable && result.languages.find(item => item.percentage >= 75);
      if (match && match.language !== 'und') return base(match.language);
    } catch { /* A short or unsupported paragraph uses the page language. */ }
  }
  return null;
}

// Snapshot only the local language preferences for this reading. Language
// detection is lazy, so opening a book never waits on thousands of paragraphs.
export async function languageReader(storage) {
  const prefs = await storage.get(Object.keys(languages).map(languageKey));
  const memo = new WeakMap();
  const routes = new Map();
  return async (sentences, index, fallback) => {
    if (memo.has(sentences[index])) return memo.get(sentences[index]);
    const code = await paragraphLanguage(sentences, index, fallback);
    if (!routes.has(code)) {
      const value = Object.hasOwn(languages, code) && prefs[languageKey(code)];
      routes.set(code, { choice: languageChoice(code, value), rules: normalizeReplacements(value?.rules), expand: code === 'en' && value?.expand === true });
    }
    const route = routes.get(code);
    memo.set(sentences[index], route);
    return route;
  };
}

// Keep user pronunciations first. Use the mapped literal replacement path so
// highlighting still points into the original sentence, including after a date.
export function languageRules(route, text, settings) {
  if (!route) return settings;
  const replacements = [...route.rules, ...(settings?.replacements || [])];
  if (route.expand) {
    const names = new Map([['Dr.', 'Doctor'], ['Prof.', 'Professor'], ['Mr.', 'Mister'], ['Mrs.', 'Missus']]);
    const matches = text.matchAll(/(?<![\p{L}\p{N}_/.-])(?:(?:Dr|Prof|Mr|Mrs)\.(?=\s+\p{Lu})|\d{4}-\d{2}-\d{2}|\d{1,3}(?:,\d{3})+(?:\.\d+)?|API|CPU|GPU|PDF|URL|HTML)(?![\p{L}\p{N}_/-])/gu);
    const seen = new Map();
    for (const match of matches) {
      const [find] = match;
      if (seen.has(find)) {
        seen.get(find).add(match.index);
        continue;
      }
      if (seen.size >= 32) continue;
      const offsets = new Set([match.index]);
      seen.set(find, offsets);
      let replace = names.get(find);
      if (find.includes('-')) {
        const d = new Date(find + 'T00:00:00Z');
        if (!Number.isFinite(+d) || !d.toISOString().startsWith(find)) continue;
        replace = d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
      } else if (find.includes(',')) replace = find.replaceAll(',', '');
      else if (!replace) replace = [...find].join(' ');
      replacements.push({ id: 'expand-' + seen.size, find, replace, matchCase: true, [matchOffsets]: offsets });
    }
  }
  return { ...settings, replacements };
}
