import { languageRules, languageChoice, languages, languageKey } from './language-reading.js';
import { applySpeechRules, normalizeReplacements, MAX_SPEECH_RULES } from './speech-rules.js';

export function setUpLanguages(root, storage = chrome.storage.local) {
  const $ = name => root.querySelector('#language-' + name);
  const lang = $('code'), voice = $('voice'), dictionary = $('dictionary'), save = $('save'), status = $('status');
  const sample = $('sample'), expand = $('expand'), listen = $('preview');
  const option = (label, value) => new root.ownerDocument.defaultView.Option(label, value);
  for (const [code, [label]] of Object.entries(languages)) lang.add(option(label, code));
  let revision = 0;
  async function load() {
    const token = ++revision;
    listen.disabled = expand.disabled = true;
    $('expand-row').hidden = lang.value !== 'en';
    $('result').textContent = '';
    sample.value = '';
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
      expand.checked = code === 'en' && data?.expand === true;
      expand.disabled = false;
      voice.disabled = dictionary.disabled = save.disabled = false;
    } catch { if (token === revision) status.textContent = 'Could not load language preferences.'; }
  }
  lang.addEventListener('change', load);
  function entries() {
    const rows = dictionary.value.split('\n').filter(s => s.trim()).map(s => {
      const i = s.indexOf('=');
      return i > 0 ? { find: s.slice(0, i).trim(), replace: s.slice(i + 1).trim() } : null;
    });
    const rules = normalizeReplacements(rows);
    if (rules.length !== rows.length) {
      status.textContent = 'Use one word = pronunciation per line, up to ' + MAX_SPEECH_RULES + ' entries and 200 characters on either side.';
      return;
    }
    return { voice: voice.value, rules, ...(expand.checked && { expand: true }) };
  }
  function preview() {
    listen.disabled = true;
    $('result').textContent = '';
    if (dictionary.disabled || !sample.value.trim()) return;
    const prefs = entries();
    if (!prefs) return;
    const text = applySpeechRules(sample.value, languageRules(prefs, sample.value));
    $('result').textContent = !text ? 'Nothing to read.' : text.length > 400 ? 'Try a shorter sample.' : text;
    listen.disabled = !text || text.length > 400;
    return text;
  }
  for (const input of [sample, dictionary, expand]) input.addEventListener('input', preview);
  listen.onclick = async () => {
    const text = preview();
    if (listen.disabled) return;
    const token = revision;
    status.textContent = 'Preparing the local voice...';
    try {
      const result = await chrome.runtime.sendMessage({ type: 'preview', trigger: 'explicit',
        pronunciation: { text, lang: lang.value, voice: voice.value } });
      if (token === revision) status.textContent = result?.error || (result?.ok ? 'Playing locally.' : 'Preview unavailable.');
    } catch { if (token === revision) status.textContent = 'Preview unavailable.'; }
  };
  save.addEventListener('click', async () => {
    const prefs = entries();
    if (!prefs) return;
    const code = lang.value;
    lang.disabled = save.disabled = voice.disabled = dictionary.disabled = true;
    try {
      await storage.set({ [languageKey(code)]: prefs });
      status.textContent = languages[code][0] + ' preferences saved for your next reading.';
    } catch { status.textContent = 'Could not save language preferences.'; }
    finally { lang.disabled = save.disabled = voice.disabled = dictionary.disabled = false; }
  });
  load();
}
