import { PARAGRAPH_STYLES, SENTENCE_STYLES, WORD_STYLES } from './reading-display.js';

const KEY = 'readingProfiles';
export const MAX_PROFILES = 20;

// Explicit allowlist. Never copy voices, servers, keys, custom pronunciations or site data.
export function snapshot(s) {
  const rate = Number.isFinite(s?.rate) && s.rate >= 0.5 && s.rate <= 3 ? s.rate : 1;
  const style = (key, values, fallback) => Object.hasOwn(values, s?.display?.[key]) &&
    typeof s.display[key] === 'string' ? s.display[key] : fallback;
  return {
    rate, autoScroll: s?.autoScroll !== false, highlightWords: s?.highlightWords === true,
    display: {
      sentence: style('sentence', SENTENCE_STYLES, 'yellow'),
      paragraph: style('paragraph', PARAGRAPH_STYLES, 'match'),
      word: style('word', WORD_STYLES, 'underline'),
      ruler: s?.display?.ruler === true, dim: s?.display?.dim === true,
    },
    speechRules: {
      skipCitations: s?.speechRules?.skipCitations === true,
      skipUrls: s?.speechRules?.skipUrls === true,
      skipParentheses: s?.speechRules?.skipParentheses === true,
    },
  };
}

export function applyReadingProfile(settings, profile) {
  const { display, speechRules, ...rest } = snapshot(profile);
  Object.assign(settings, rest);
  Object.assign(settings.display, display);
  Object.assign(settings.speechRules, speechRules);
}

export const presets = [
  ['Audiobook', { display: { sentence: 'underline', paragraph: 'none' } }],
  ['Study', { rate: 0.9, highlightWords: true, display: { ruler: true } }],
  ['Research', { speechRules: { skipCitations: true, skipUrls: true } }],
  ['Speed reading', { rate: 1.6, display: { paragraph: 'none' } }],
].map(([name, values], i) => ({ name, id: 'preset-' + i, values: snapshot(values) }));

export function savedProfiles(items) {
  return (Array.isArray(items) ? items : []).filter(item => typeof item?.name === 'string' &&
    item.name.trim() && typeof item.id === 'string' && /^[a-f0-9-]{36}$/.test(item.id) && item.values)
    .slice(0, MAX_PROFILES).map(({ id, name, values }) => ({ id, name: name.slice(0, 48), values: snapshot(values) }));
}

function describe({ rate, autoScroll, highlightWords, display, speechRules }) {
  const parts = [rate + '× speed', display.sentence === 'underline' ? 'sentence underline' : display.sentence + ' highlight'];
  if (highlightWords) parts.push('word tracking');
  if (display.ruler) parts.push('ruler');
  if (display.dim) parts.push('dim surrounding text');
  if (!autoScroll) parts.push('manual scrolling');
  const skip = [['skipUrls', 'links'], ['skipCitations', 'citations'], ['skipParentheses', 'parentheses']]
    .filter(([key]) => speechRules[key]).map(([, text]) => text);
  return parts.join(' · ') + (skip.length ? '. Skip ' + skip.join(', ') : '') + '.';
}

export function setUpReadingProfiles(root, { persistNow, getSettings, updateSettings }) {
  const $ = id => root.querySelector('#profile-' + id);
  const select = $('list');
  const message = text => { $('status').textContent = text; };
  const storage = chrome.storage.local;
  let choices = presets;
  let previous;
  const selected = () => choices.find(item => item.id === select.value);
  function preview() {
    const item = selected();
    $('summary').textContent = item ? describe(item.values) : '';
    $('delete').hidden = !item || presets.includes(item);
  }
  function render(items, desired = select.value) {
    choices = [...presets, ...savedProfiles(items)];
    select.replaceChildren(...choices.map(({ name, id }) => new Option(name, id)));
    select.value = choices.some(item => item.id === desired) ? desired : choices[0].id;
    preview();
  }
  let revision = 0;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY]) {
      revision++;
      render(changes[KEY].newValue);
    }
  });
  render([]);
  storage.get(KEY).then(result => { if (!revision) render(result[KEY]); }, () => message('Could not read saved profiles.'));
  select.onchange = () => { preview(); message(''); };

  async function run(action) {
    if (root.inert) return;
    root.inert = true;
    const focused = document.activeElement;
    try { await action(); }
    catch { message('Could not update profiles. Please try again.'); }
    finally {
      root.inert = false;
      if (focused?.isConnected && !focused.hidden) focused.focus();
      else $('apply').focus();
    }
  }
  $('apply').onclick = () => run(async () => {
    const item = selected();
    await persistNow();
    let before;
    await updateSettings(s => {
      before = snapshot(s);
      applyReadingProfile(s, item.values);
    });
    previous = { before, applied: item.values };
    $('undo').hidden = false;
    message(item.name + ' applied.');
  });
  $('undo').onclick = () => run(async () => {
    await persistNow();
    let restored = false;
    await updateSettings(s => {
      if (JSON.stringify(snapshot(s)) !== JSON.stringify(previous.applied)) return;
      applyReadingProfile(s, previous.before);
      restored = true;
    });
    $('undo').hidden = true;
    message(restored ? 'Previous settings restored.' : 'Settings have changed. Kept your newer edits.');
  });

  async function edit(change) {
    await navigator.locks.request('tellry-reading-profiles', async () => {
      const items = savedProfiles((await storage.get(KEY))[KEY]);
      const next = change(items);
      if (!next) return;
      await storage.set({ [KEY]: next.items });
      render(next.items, next.id);
      message(next.message);
    });
  }
  $('save').onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const name = $('name').value.trim();
      if (!name) return message('Enter a profile name.');
      await persistNow();
      const values = snapshot(await getSettings());
      await edit(items => {
        if (items.length >= MAX_PROFILES) return message('Remove a saved profile to make room for another.');
        if ([...presets, ...items].some(p => p.name.toLowerCase() === name.toLowerCase())) return message('Choose a different profile name.');
        const id = crypto.randomUUID();
        return { items: [...items, { name, id, values }], id, message: 'Saved ' + name + ' on this device.' };
      });
    });
  };
  $('delete').onclick = () => {
    const item = selected();
    if (!item || presets.includes(item) || !confirm('Delete the saved profile “' + item.name + '”? Your current settings will stay as they are.')) return;
    run(() => edit(items => ({ items: items.filter(p => p.id !== item.id), message: 'Profile removed.' })));
  };
}
