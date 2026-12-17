import { languageChoice, languages, languageKey } from './language-reading.js';
import { normalizeReplacements, MAX_SPEECH_RULES } from './speech-rules.js';

export function setUpLanguages(root, storage = chrome.storage.local) {
  const $ = name => root.querySelector('#language-' + name);
  const lang = $('code'), voice = $('voice'), dictionary = $('dictionary'), save = $('save'), status = $('status');
  const option = (label, value) => new root.ownerDocument.defaultView.Option(label, value);
  for (const [code, [label]] of Object.entries(languages)) lang.add(option(label, code));
  let revision = 0;
  async function load() {
    const token = ++revision;
    const code = lang.value;
    voice.disabled = dictionary.disabled = save.disabled = true;
    status.textContent = '';
    try {
      const key = languageKey(code);
      const data = (await storage.get(key))[key];
      if (token !== revision) return;
      voice.replaceChildren(...languages[code].slice(1).map(id => option(id[0].toUpperCase() + id.slice(1), id)));
      voice.value = languageChoice(code, data).voice;
      dictionary.value = normalizeReplacements(data?.rules).map(r => r.find + ' = ' + r.replace).join('\n');
      voice.disabled = dictionary.disabled = save.disabled = false;
    } catch { if (token === revision) status.textContent = 'Could not load language preferences.'; }
  }
  lang.addEventListener('change', load);
  save.addEventListener('click', async () => {
    const rows = dictionary.value.split('\n').filter(s => s.trim()).map(s => {
      const i = s.indexOf('=');
      return i > 0 ? { find: s.slice(0, i).trim(), replace: s.slice(i + 1).trim() } : null;
    });
    const rules = normalizeReplacements(rows);
    if (rules.length !== rows.length) {
      status.textContent = 'Use one word = pronunciation per line, up to ' + MAX_SPEECH_RULES + ' entries and 200 characters on either side.';
      return;
    }
    const code = lang.value;
    lang.disabled = save.disabled = voice.disabled = dictionary.disabled = true;
    try {
      await storage.set({ [languageKey(code)]: { voice: voice.value, rules } });
      status.textContent = languages[code][0] + ' preferences saved for your next reading.';
    } catch { status.textContent = 'Could not save language preferences.'; }
    finally { lang.disabled = save.disabled = voice.disabled = dictionary.disabled = false; }
  });
  load();
}
