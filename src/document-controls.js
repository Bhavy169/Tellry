import { ENGINES, getSettings, KOKORO_VOICES, PHONON_VOICES, SUPERTONIC_VOICES } from './settings.js';
import { voiceTarget } from './voice-targets.js';
import { MAX_RULE_TEXT, MAX_SPEECH_RULES } from './speech-rules.js';
import { currentChoices, documentChoices, resolveDocumentSpeech } from './document-speech.js';
import { documentPreferences } from './document-preferences.js';

const byId = id => document.getElementById('document-' + id);
const skips = ['skipUrls', 'skipCitations', 'skipParentheses'];
const panel = byId('speech'), form = panel.querySelector('form');
const rate = byId('rate'), select = byId('voice'), rules = byId('rules');
const message = byId('message'), badge = byId('badge'), add = byId('add');
let store, targets, style;
const display = byId('display');
display.onchange = () => style?.scope(display.checked);

function ruleRow(rule = {}) {
  const row = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = 'Pronunciation';
  row.append(legend);
  for (const [name, title] of Object.entries({
    find: 'Find', replace: 'Say', enabled: 'Enabled', wholeWord: 'Whole words', matchCase: 'Match case',
  })) {
    const label = document.createElement('label'), input = document.createElement('input');
    input.name = name;
    if (name === 'find' || name === 'replace') {
      input.maxLength = MAX_RULE_TEXT;
      input.required = name === 'find';
      input.value = rule[name] ?? '';
      label.append(title + ' ', input);
    } else {
      input.type = 'checkbox';
      input.checked = rule[name] ?? name !== 'matchCase';
      label.append(input, ' ' + title);
    }
    row.append(label);
  }
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'secondary';
  remove.textContent = 'Remove pronunciation';
  remove.onclick = () => {
    row.remove();
    add.disabled = false;
    add.focus();
  };
  row.append(remove);
  rules.append(row);
  add.disabled = rules.childElementCount >= MAX_SPEECH_RULES;
  return row;
}
add.onclick = () => ruleRow().elements.namedItem('find').focus();

function fill(settings, choices) {
  display.checked = !!choices.reader;
  targets = [];
  select.replaceChildren();
  function option(voice, label) {
    const { engine, options } = voice;
    const name = options.voice || options.voiceName || options.voiceId || 'Default';
    select.add(new Option(label || ENGINES[engine].label + ' · ' + name, String(targets.length)));
    targets.push(voice);
  }
  option(choices.voice);
  for (const engine of ['kitten', 'piper']) option(voiceTarget(settings, engine));
  for (const [engine, voices] of Object.entries({ kokoro: KOKORO_VOICES, phonon: PHONON_VOICES, supertonic: SUPERTONIC_VOICES })) {
    for (const [voice, name] of Object.entries(voices)) {
      option(voiceTarget({ ...settings, [engine]: { ...settings[engine], voice } }, engine),
        ENGINES[engine].label + ' · ' + name);
    }
  }
  rate.value = choices.rate;
  for (const key of skips) form.elements[key].checked = choices.speechRules[key];
  rules.replaceChildren();
  add.disabled = false;
  for (const rule of choices.speechRules.replacements) ruleRow(rule);
}

function draft() {
  const speechRules = Object.fromEntries(skips.map(key => [key, form.elements[key].checked]));
  speechRules.replacements = Array.from(rules.children, ({ elements: e }) => ({
    find: e.namedItem('find').value, replace: e.namedItem('replace').value,
    enabled: e.enabled.checked, wholeWord: e.wholeWord.checked, matchCase: e.matchCase.checked,
  }));
  const choices = documentChoices({ reader: display.checked && style?.current(), voice: targets[select.value], rate: rate.valueAsNumber, speechRules });
  if (choices?.speechRules.replacements.length !== speechRules.replacements.length) return null;
  return choices;
}

function activate(choices, settings, edit, label) {
  style?.restore(choices?.reader, settings.display.reader);
  document.dispatchEvent(new CustomEvent('tellry-document-speech', { detail: { choices, edit } }));
  const fallback = choices && resolveDocumentSpeech(settings, choices).engine !== choices.voice.engine;
  badge.textContent = label;
  message.textContent = fallback ? 'Saved provider unavailable. Using Kokoro in this tab.' :
    edit ? 'Preferences applied. Press Read aloud to start.' : '';
}

async function change(action) {
  const owner = store;
  const choices = action === 'forget' || action === 'current' ? null : draft();
  if (!choices && action !== 'forget' && action !== 'current') {
    message.textContent = 'Check your speed and pronunciation entries.';
    return;
  }
  const group = form.querySelector('fieldset');
  group.disabled = true;
  try {
    const settings = await getSettings();
    if (owner !== store) return;
    if (action === 'save') await owner.save(choices);
    if (action === 'forget') await owner.forget();
    if (owner !== store) return;
    if (!choices) fill(settings, currentChoices(settings));
    if (action === 'current') {
      style?.restore(null, settings.display.reader);
      message.textContent = 'Defaults loaded. Apply or save to use them.';
      return;
    }
    activate(choices, settings, true, action === 'save' ? '· Saved' : choices ? '· This tab' : '');
  } catch {
    if (owner === store) message.textContent = 'Could not update document preferences. Try again.';
  } finally {
    group.disabled = false;
  }
}
form.onsubmit = event => {
  event.preventDefault();
  change(event.submitter?.value === 'once' ? 'once' : 'save');
};
byId('current').onclick = () => change('current');
byId('forget').onclick = () => change('forget');
document.addEventListener('tellry-document-rate', event => {
  rate.value = event.detail;
  badge.textContent = '· This tab';
  message.textContent = 'Speed changed for this tab. Save to remember it.';
});

export async function showDocumentControls(doc, contentKey, tab, styleControls) {
  style = styleControls;
  panel.hidden = true;
  store = null;
  if (!tab || tab.incognito || chrome.extension?.inIncognitoContext) return;
  const owner = store = documentPreferences(chrome.storage.local, doc, contentKey);
  const settings = await getSettings();
  let choices, failed = false;
  try { choices = await owner.load(); }
  catch {
    failed = true;
    choices = currentChoices({ ...settings, engine: 'kokoro' });
  }
  if (owner !== store) return;
  fill(settings, choices || currentChoices(settings));
  activate(choices, settings, false, failed ? '· Unavailable' : choices ? '· Saved' : '');
  if (failed) message.textContent = 'Could not read preferences. Using Kokoro until you save or forget them.';
  panel.hidden = false;
}
