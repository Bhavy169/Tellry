import { SUPERTONIC_LANGUAGES, getSettings } from './settings.js';
import { applyPack, hasWebGpu, modelPacks, packForSettings, readyPackIds } from './model-downloads.js';
import { chooseEngine } from './engine-access.js';

export async function readingLanguage(doc, api = globalThis.chrome?.i18n) {
  if (doc.lang && doc.lang !== 'und') return doc.lang;
  let sample = '';
  for (const block of doc.blocks) {
    sample += ' ' + block.text.slice(0, 4096 - sample.length);
    if (sample.length >= 4096) break;
  }
  if (sample.trim().length < 80 || !api?.detectLanguage) return '';
  try {
    const result = await api.detectLanguage(sample.slice(0, 4096));
    const match = result.isReliable && result.languages.find(item => item.percentage >= 70);
    return match && match.language !== 'und' ? match.language : '';
  } catch { return ''; }
}

export function matchingPack(settings, ready, gpu, lang) {
  const current = packForSettings(settings, gpu);
  function matches(pack) {
    if (!pack || !ready.has(pack.id)) return false;
    const [, name, variant] = pack.id.split(':');
    if (pack.engine === 'piper') return name.split('_')[0] === lang;
    if (pack.engine === 'kitten') return (variant || 'en') === lang;
    if (pack.engine === 'supertonic') return Object.hasOwn(SUPERTONIC_LANGUAGES, lang);
    if (pack.engine === 'phonon') return lang === 'en';
    return pack.engine === 'kokoro' && lang === 'en' && (gpu || name !== 'webgpu');
  }
  if (matches(current)) {
    return current.engine === 'supertonic' && settings.supertonic.language !== lang ? current : null;
  }
  const choices = modelPacks().filter(matches);
  return choices.find(pack => pack.engine === settings.engine) ?? choices[0] ?? null;
}

// No download, preview or change of default until the reader explicitly chooses a pack.
export function languageOffer(panel, say) {
  let version = 0;
  const use = panel.querySelector('button');
  const hide = () => { panel.hidden = true; use.onclick = null; };
  panel.querySelector('[data-dismiss]').onclick = hide;
  return async function offer(tag) {
    const request = ++version;
    hide();
    const lang = tag?.toLowerCase().split('-')[0];
    if (!lang) return;
    try {
      const [settings, ready] = await Promise.all([getSettings(), readyPackIds()]);
      if (request !== version || !ready.size) return;
      const gpu = [...ready].some(id => /^(?:kokoro:webgpu|phonon|supertonic):/.test(id)) && await hasWebGpu();
      const pack = matchingPack(settings, ready, gpu, lang);
      if (request !== version || !pack) return;
      const language = new Intl.DisplayNames(['en'], { type: 'language' }).of(lang);
      panel.querySelector('span').textContent = language + ' voice available offline: ' + pack.label;
      use.disabled = false;
      use.onclick = async () => {
        use.disabled = true;
        try {
          const [latest, ids] = await Promise.all([getSettings(), readyPackIds()]);
          if (request !== version || panel.hidden) return;
          if (!ids.has(pack.id)) return say('That voice is no longer downloaded.');
          const answer = await chooseEngine(latest, pack.engine, { applyLocalVoice(fresh) {
            applyPack(fresh, pack.id, gpu);
            if (pack.engine === 'supertonic') fresh.supertonic.language = lang;
          } });
          if (request === version) say(answer.status === 'chosen'
            ? 'Default voice changed for future readings.' : 'Another voice was chosen.');
        } catch { if (request === version) say('Could not change the default voice. Try Settings.'); }
        finally { if (request === version) hide(); }
      };
      panel.hidden = false;
    } catch { /* Reading works even when cache information is unavailable. */ }
  };
}
