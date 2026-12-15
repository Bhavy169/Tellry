// The settings page's Listening section (settings-sections.js): pronunciation & skip rules with a
// live "Try it" preview, per-site voice & speed overrides, and default sleep timer fade-out.
// Built exclusively with section-kit.js DOM helpers (textContent only, never innerHTML).

import { ENGINES } from './settings.js';
import {
  MAX_SPEECH_RULES, MAX_RULE_TEXT, normalizeSpeechRules, normalizeReplacement, applySpeechRulesMapped, newRuleId,
} from './speech-rules.js';
import {
  MAX_SITE_OVERRIDES, normalizeHost, normalizeSiteOverrides, setSiteOverride, removeSiteOverride,
} from './site-prefs.js';
import { voiceTarget, targetSettings } from './voice-targets.js';
import { describeVoice } from './voice-lists.js';
import { exportDictionary, previewDictionary, MAX_DICTIONARY_BYTES } from './pronunciation-dictionary.js';
import { downloadFile, plural, h, idPrefix, addSectionStyles, say, listeners } from './section-kit.js';

const DEFAULT_SAMPLE = 'See https://example.com/guide [1] (optional) for API details.';

const LISTENING_CSS = `
.listening-section .ls-list { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.listening-section .ls-item {
  display: flex; flex-wrap: wrap; align-items: center; gap: 9px; padding: 9px 11px;
  border: 1px solid var(--border); border-radius: 10px; background: var(--field);
  transition: border-color .14s ease, opacity .14s ease;
}
.listening-section .ls-item:hover { border-color: var(--border-strong); }
.listening-section .ls-item > input[type="checkbox"] {
  width: 15px; height: 15px; margin: 0; accent-color: var(--green); cursor: pointer; flex: none;
}
.listening-section .ls-item.disabled { opacity: .6; }
.listening-section .ls-item .btn.danger {
  background: transparent; color: var(--error); border-color: color-mix(in srgb, var(--error) 42%, var(--border)); box-shadow: none;
}
.listening-section .ls-item .btn.danger:hover:not(:disabled) {
  background: var(--error); color: var(--danger-fg); border-color: var(--error);
}
.listening-section .ls-rule-fields { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: 1 1 260px; min-width: 0; }
.listening-section .ls-rule-fields input[type="text"] { flex: 1 1 120px; min-width: 90px; background: var(--bg); }
.listening-section .ls-preview { max-height: 14rem; overflow: auto; padding-left: 2rem; margin: 0; }
.listening-section .ls-preview li { padding: 4px; white-space: pre-wrap; overflow-wrap: anywhere; }
.listening-section .ls-item .ls-rule-flags { width: 100%; }
.listening-section .ls-moves { margin-left: auto; display: flex; gap: 5px; }
.listening-section .ls-arrow { color: var(--muted); font-weight: 600; flex: none; }
.listening-section .ls-rule-flags { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 12px; color: var(--muted); }
.listening-section .ls-flag { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; font-weight: 500; }
.listening-section .ls-flag input { width: 14px; height: 14px; margin: 0; accent-color: var(--green); cursor: pointer; }
.listening-section .ls-form-row { display: flex; flex-wrap: wrap; align-items: end; gap: 10px; }
.listening-section .ls-form-row .field { flex: 1 1 160px; min-width: 0; }
.listening-section .ls-try-out {
  padding: 10px 12px; border-radius: 9px;
  background: color-mix(in srgb, var(--info-bg) 45%, var(--field));
  border: 1px solid var(--border); border-left: 3px solid var(--green);
  font-size: 13px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; min-height: 40px;
}
.listening-section .ls-try-out.empty { color: var(--muted); font-style: italic; }
.listening-section .ls-site-meta { flex: 1 1 200px; min-width: 0; display: grid; gap: 2px; }
.listening-section .ls-site-host { font-weight: 650; overflow-wrap: anywhere; }
.listening-section .ls-site-detail { font-size: 12px; color: var(--muted); }
`;

const LISTENING_STYLE_ID = 'narro-listening-section-style';

function addListeningStyles(doc) {
  addSectionStyles(doc);
  if (doc.getElementById(LISTENING_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = LISTENING_STYLE_ID;
  style.textContent = LISTENING_CSS;
  doc.head.append(style);
}

function voiceSummary(settings, target, sources) {
  if (!target) return '';
  const resolved = targetSettings(settings, target, sources?.today);
  if (resolved) {
    const about = describeVoice(resolved, sources);
    return about?.name ? `${about.name}${about.detail ? ` (${about.detail})` : ''}` : ENGINES[target.engine]?.label || target.engine;
  }
  return ENGINES[target.engine]?.label || target.engine;
}

export const LISTENING_SECTION = {
  id: 'listening',
  label: 'Listening',
  icon: 'sliders',
  before: 'display',
  mount(panel, { page }) {
    page.ready.then(() => mountListening(panel, page));
  },
};

/**
 * Builds the Listening section inside `panel`. Exported for unit tests.
 */
export function mountListening(panel, page) {
  const doc = panel.ownerDocument;
  const p = idPrefix(panel);
  const id = (name) => `${p}-${name}`;
  const x = (tag, attributes, ...children) => h(doc, tag, attributes, ...children);
  const clean = listeners();

  addListeningStyles(doc);
  panel.classList.add('data-section', 'listening-section');

  // --- Pronunciation & skip rules ---
  const skipUrlsBox = x('input', { id: id('skip-urls'), type: 'checkbox', role: 'switch' });
  const skipCitationsBox = x('input', { id: id('skip-citations'), type: 'checkbox', role: 'switch' });
  const skipParensBox = x('input', { id: id('skip-parens'), type: 'checkbox', role: 'switch' });

  const findInput = x('input', { id: id('rule-find'), type: 'text', placeholder: 'e.g. API or Dr.' });
  const replaceInput = x('input', { id: id('rule-replace'), type: 'text', placeholder: 'e.g. A P I (empty to skip)' });
  const matchCaseInput = x('input', { id: id('rule-case'), type: 'checkbox' });
  const wholeWordInput = x('input', { id: id('rule-word'), type: 'checkbox', checked: true });
  const addRuleBtn = x('button', { type: 'submit', class: 'btn primary small' }, 'Add rule');
  const ruleStatus = x('p', { class: 'note ds-status', role: 'status', 'aria-live': 'polite' });
  const rulesList = x('ul', { class: 'ls-list', 'aria-label': 'Pronunciation replacement rules' });
  const rulesEmpty = x('p', { class: 'ds-empty' });
  const fieldError = `Enter text to find. Both fields allow up to ${MAX_RULE_TEXT} characters and no control characters.`;
  const search = x('input', { type: 'text', id: id('rule-search'), placeholder: 'Search original or spoken text', 'aria-label': 'Search dictionary' });
  const count = x('span', { class: 'note', role: 'status' });
  const orderHint = x('p', { class: 'note', hidden: true }, 'Clear the search to reorder all entries.');
  const fileInput = x('input', { type: 'file', accept: '.json,application/json', hidden: true, id: id('rule-file') });
  const importBtn = x('button', { type: 'button', class: 'btn small' }, 'Import JSON');
  const exportBtn = x('button', { type: 'button', class: 'btn small' }, 'Export all');
  const confirmBtn = x('button', { type: 'button', class: 'btn primary small' }, 'Confirm import');
  const cancelBtn = x('button', { type: 'button', class: 'btn small' }, 'Cancel');
  const summary = x('p', { class: 'note' });
  const previewList = x('ol', { class: 'ls-preview', tabindex: '0', 'aria-label': 'Entries to append' });
  const preview = x('div', { class: 'ds-panel', hidden: true },
    x('p', { class: 'ds-panel-title' }, 'Review import'), summary, previewList,
    x('div', { class: 'ds-buttons' }, cancelBtn, confirmBtn),
  );
  let pending;
  let fileRequest = 0;

  const addRuleForm = x('form', { class: 'ds-panel' },
    x('p', { class: 'ds-panel-title' }, 'Pronunciation dictionary'),
    x('p', { class: 'note' }, 'Rules run from top to bottom. Later rules can change earlier results. Leave “Speak as” empty to skip a match.'),
    x('div', { class: 'ls-form-row' },
      x('label', { class: 'field', for: id('rule-find') }, x('span', {}, 'Find'), findInput),
      x('label', { class: 'field', for: id('rule-replace') }, x('span', {}, 'Speak as'), replaceInput),
    ),
    x('div', { class: 'ls-rule-flags' },
      x('label', { class: 'ls-flag' }, wholeWordInput, 'Whole word'),
      x('label', { class: 'ls-flag' }, matchCaseInput, 'Match case'),
      addRuleBtn,
    ),
  );

  const tryInput = x('textarea', { id: id('try-input'), rows: '2' });
  tryInput.value = DEFAULT_SAMPLE;
  const tryOutput = x('div', { id: id('try-output'), class: 'ls-try-out', 'aria-live': 'polite' });

  const speechGroup = x('div', { class: 'group' },
    x('h3', {}, 'Pronunciation & skip rules'),
    x('p', { class: 'note' }, 'Adjusts what is spoken without changing text on the page or breaking sentence highlighting.'),
    x('label', { class: 'switch-row', for: id('skip-urls') },
      x('span', {}, 'Skip URLs', x('span', { class: 'sub' }, 'Leaves out http://, https://, and www. web addresses.')),
      skipUrlsBox,
    ),
    x('label', { class: 'switch-row', for: id('skip-citations') },
      x('span', {}, 'Skip citations', x('span', { class: 'sub' }, 'Leaves out markers like [1], [12], [citation needed], and [edit].')),
      skipCitationsBox,
    ),
    x('label', { class: 'switch-row', for: id('skip-parens') },
      x('span', {}, 'Skip parenthetical remarks', x('span', { class: 'sub' }, 'Leaves out text inside (parentheses).')),
      skipParensBox,
    ),
    addRuleForm,
    x('div', { class: 'ls-form-row' },
      x('div', { class: 'field' }, search), count, fileInput, importBtn, exportBtn,
    ),
    ruleStatus, preview, orderHint,
    rulesEmpty,
    rulesList,
    x('div', { class: 'ds-sub-group' },
      x('label', { class: 'field', for: id('try-input') }, x('span', {}, 'Try it — original text'), tryInput),
      x('div', { class: 'field' }, x('span', {}, 'Spoken text'), tryOutput),
    ),
  );

  // --- Per-site voice & speed overrides ---
  const hostInput = x('input', { id: id('site-host'), type: 'text', placeholder: 'e.g. en.wikipedia.org', maxlength: '253' });
  const rateSelect = x('select', { id: id('site-rate') });
  rateSelect.append(x('option', { value: '' }, 'Use default speed'));
  for (let r = 5; r <= 30; r++) {
    const val = (r / 10).toFixed(1);
    rateSelect.append(x('option', { value: val }, `${val}×`));
  }
  const useVoiceBox = x('input', { id: id('site-voice'), type: 'checkbox' });
  const useVoiceLabel = x('span', {}, 'Use current voice');
  const addSiteBtn = x('button', { type: 'submit', class: 'btn primary small' }, 'Save site override');
  const siteStatus = x('p', { class: 'note ds-status', role: 'status', 'aria-live': 'polite' });
  const sitesList = x('ul', { class: 'ls-list', 'aria-label': 'Per-site voice and speed overrides' });
  const sitesEmpty = x('p', { class: 'ds-empty' }, 'No per-site overrides yet. Add a hostname above or save one from Tellry\'s popup.');

  const addSiteForm = x('form', { class: 'ds-panel' },
    x('p', { class: 'ds-panel-title' }, 'Add or update a site override'),
    x('div', { class: 'ls-form-row' },
      x('label', { class: 'field', for: id('site-host') }, x('span', {}, 'Hostname'), hostInput),
      x('label', { class: 'field', for: id('site-rate') }, x('span', {}, 'Speed override'), rateSelect),
    ),
    x('label', { class: 'check-row', for: id('site-voice') }, useVoiceBox, useVoiceLabel),
    x('div', { class: 'ds-buttons' }, addSiteBtn),
    siteStatus,
  );

  const sitesGroup = x('div', { class: 'group' },
    x('h3', {}, 'Per-site voice & speed overrides'),
    x('p', { class: 'note' }, 'Automatically use a custom speed and/or voice on specific websites. Site voices still follow your API keys, permissions, and monthly spending limit.'),
    addSiteForm,
    sitesEmpty,
    sitesList,
  );

  // --- Sleep timer defaults ---
  const fadeOutBox = x('input', { id: id('sleep-fade'), type: 'checkbox', role: 'switch' });
  const sleepGroup = x('div', { class: 'group' },
    x('h3', {}, 'Sleep timer'),
    x('label', { class: 'switch-row', for: id('sleep-fade') },
      x('span', {}, 'Gentle fade-out before pausing', x('span', { class: 'sub' }, 'Gradually lowers volume over 5 seconds when a timed sleep timer finishes.')),
      fadeOutBox,
    ),
  );

  panel.replaceChildren(
    x('header', { class: 'panel-head' },
      x('h2', {}, 'Listening'),
      x('p', { class: 'lead' }, 'Fine-tune how text is spoken, set custom speeds or voices per website, and configure the sleep timer.'),
    ),
    speechGroup,
    sitesGroup,
    sleepGroup,
  );

  // --- Render helpers ---

  function getRules() {
    return normalizeSpeechRules(page.settings().speechRules);
  }

  function saveRules(next) {
    page.settings().speechRules = normalizeSpeechRules(next);
    page.save();
    renderTryIt();
  }

  function renderTryIt() {
    const { text: result, expansionLimited } = applySpeechRulesMapped(tryInput.value, getRules());
    tryOutput.textContent = result || '(skipped — nothing spoken)';
    if (expansionLimited) tryOutput.append(' (Skipped a rule that expanded the text too far.)');
    tryOutput.classList.toggle('empty', !result);
  }

  function closePreview() {
    fileRequest++;
    pending = null;
    preview.hidden = true;
    previewList.replaceChildren();
  }

  function filterRules() {
    const query = search.value.trim().toLowerCase();
    const rows = rulesList.children;
    let shown = 0;
    for (const row of rows) {
      const fields = row.querySelectorAll('input[type="text"]');
      row.hidden = !!query && !Array.from(fields).some(field => field.value.toLowerCase().includes(query));
      if (!row.hidden) shown++;
    }
    for (const button of rulesList.querySelectorAll('[data-move]')) {
      button.disabled = shown !== rows.length || button.dataset.edge === 'true';
    }
    count.textContent = query ? `${shown} of ${rows.length}` : `${rows.length} / ${MAX_SPEECH_RULES}`;
    exportBtn.disabled = !rows.length;
    rulesEmpty.hidden = shown > 0;
    rulesEmpty.textContent = rows.length ? 'No matching entries.' : 'No pronunciation rules yet.';
    orderHint.hidden = !shown || shown === rows.length;
  }

  function renderRules() {
    const rules = getRules();
    skipUrlsBox.checked = rules.skipUrls;
    skipCitationsBox.checked = rules.skipCitations;
    skipParensBox.checked = rules.skipParentheses;

    const list = rules.replacements;
    rulesList.replaceChildren(...list.map((rule, index) => {
      const enabledBox = x('input', { type: 'checkbox', 'aria-label': `Enable rule for ${rule.find}` });
      enabledBox.checked = rule.enabled;

      const editFind = x('input', { type: 'text', 'aria-label': `Find text for entry ${index + 1}` });
      editFind.value = rule.find;

      const editReplace = x('input', { type: 'text', 'aria-label': `Speak as for entry ${index + 1}`, placeholder: '(skip)' });
      editReplace.value = rule.replace;

      const wordBox = x('input', { type: 'checkbox' });
      wordBox.checked = rule.wholeWord;
      const caseBox = x('input', { type: 'checkbox' });
      caseBox.checked = rule.matchCase;

      const deleteBtn = x('button', { type: 'button', class: 'btn small danger', 'aria-label': `Delete rule for ${rule.find}` }, 'Delete');

      function updateRule(patch) {
        const current = getRules();
        const position = current.replacements.findIndex(item => item.id === rule.id);
        if (position < 0) return;
        const next = normalizeReplacement({ ...current.replacements[position], ...patch });
        if (!next) {
          editFind.value = rule.find;
          editReplace.value = rule.replace;
          say(ruleStatus, fieldError, true);
          return;
        }
        rule = next;
        current.replacements[position] = next;
        saveRules(current);
        enabledBox.setAttribute('aria-label', `Enable rule for ${rule.find}`);
        deleteBtn.setAttribute('aria-label', `Delete rule for ${rule.find}`);
        li.classList.toggle('disabled', !rule.enabled);
        say(ruleStatus, '');
      }

      enabledBox.addEventListener('change', () => updateRule({ enabled: enabledBox.checked }));
      editFind.addEventListener('change', () => updateRule({ find: editFind.value }));
      editReplace.addEventListener('change', () => updateRule({ replace: editReplace.value }));
      wordBox.addEventListener('change', () => updateRule({ wholeWord: wordBox.checked }));
      caseBox.addEventListener('change', () => updateRule({ matchCase: caseBox.checked }));
      deleteBtn.addEventListener('click', () => {
        const current = getRules();
        saveRules({ ...current, replacements: current.replacements.filter((item) => item.id !== rule.id) });
        renderRules();
        say(ruleStatus, `Deleted rule for "${rule.find}".`);
      });

      function moveButton(direction, delta) {
        const button = x('button', {
          type: 'button', class: 'btn small', 'data-move': direction,
          'data-edge': String(!list[index + delta]), 'aria-label': `Move entry ${index + 1} ${direction}`,
        }, direction === 'up' ? '↑' : '↓');
        button.addEventListener('click', () => {
          const current = getRules();
          const items = current.replacements;
          const to = index + delta;
          if (items[index]?.id !== rule.id || !items[to]) return;
          [items[index], items[to]] = [items[to], items[index]];
          saveRules(current);
          renderRules();
          const row = rulesList.children[to];
          const same = row.querySelector(`[data-move="${direction}"]:enabled`);
          (same || row.querySelector('[data-move]:enabled'))?.focus();
          say(ruleStatus, `Moved “${rule.find}” to position ${to + 1} of ${items.length}.`);
        });
        return button;
      }

      const li = x('li', { class: `ls-item${rule.enabled ? '' : ' disabled'}` },
        x('span', { class: 'ls-arrow' }, String(index + 1)),
        enabledBox,
        x('div', { class: 'ls-rule-fields' },
          editFind,
          x('span', { class: 'ls-arrow', 'aria-hidden': 'true' }, '→'),
          editReplace,
        ),
        x('div', { class: 'ls-rule-flags' },
          x('label', { class: 'ls-flag' }, wordBox, 'Whole word'),
          x('label', { class: 'ls-flag' }, caseBox, 'Match case'),
          x('div', { class: 'ls-moves' }, moveButton('up', -1), moveButton('down', 1), deleteBtn),
        ),
      );
      li.addEventListener('focusout', event => {
        if (search.value && !li.contains(event.relatedTarget)) filterRules();
      });
      return li;
    }));
    filterRules();
    renderTryIt();
  }

  function renderSites() {
    const settings = page.settings();
    const sources = page.sources();
    const currentLabel = voiceSummary(settings, voiceTarget(settings), sources);
    useVoiceLabel.textContent = currentLabel ? `Use current voice (${currentLabel})` : 'Use current voice';

    const list = normalizeSiteOverrides(settings.siteOverrides);
    sitesEmpty.hidden = list.length > 0;
    sitesList.replaceChildren(...list.map((entry) => {
      const details = [];
      if (entry.rate !== undefined) details.push(`${entry.rate.toFixed(1)}× speed`);
      if (entry.voice) details.push(voiceSummary(settings, entry.voice, sources));
      const deleteBtn = x('button', { type: 'button', class: 'btn small danger', 'aria-label': `Delete override for ${entry.host}` }, 'Delete');
      deleteBtn.addEventListener('click', () => {
        page.settings().siteOverrides = removeSiteOverride(page.settings().siteOverrides, entry.host);
        page.save();
        renderSites();
        say(siteStatus, `Removed override for ${entry.host}.`);
      });
      return x('li', { class: 'ls-item' },
        x('div', { class: 'ls-site-meta' },
          x('span', { class: 'ls-site-host' }, entry.host),
          x('span', { class: 'ls-site-detail' }, details.join(' · ')),
        ),
        deleteBtn,
      );
    }));
  }

  function renderAll() {
    renderRules();
    renderSites();
    fadeOutBox.checked = page.settings().sleepFadeOut !== false;
  }

  // --- Events ---
  clean.on(skipUrlsBox, 'change', () => saveRules({ ...getRules(), skipUrls: skipUrlsBox.checked }));
  clean.on(skipCitationsBox, 'change', () => saveRules({ ...getRules(), skipCitations: skipCitationsBox.checked }));
  clean.on(skipParensBox, 'change', () => saveRules({ ...getRules(), skipParentheses: skipParensBox.checked }));
  clean.on(tryInput, 'input', renderTryIt);
  clean.on(search, 'input', filterRules);
  clean.on(exportBtn, 'click', () => {
    const list = getRules().replacements;
    downloadFile(doc, 'tellry-pronunciation.json', exportDictionary(list), 'application/json');
    say(ruleStatus, `Exported ${plural(list.length, 'entry', 'entries')}.`);
  });
  clean.on(importBtn, 'click', () => fileInput.click());
  clean.on(fileInput, 'change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    closePreview();
    const request = fileRequest;
    const before = getRules().replacements;
    say(ruleStatus, 'Reading dictionary…');
    try {
      if (file.size > MAX_DICTIONARY_BYTES) throw new Error('Choose a JSON file up to 1 MiB.');
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (request !== fileRequest) return;
      const entries = previewDictionary(text, before);
      const terms = new Set(before.map(rule => rule.find.toLowerCase()));
      let repeated = 0;
      previewList.replaceChildren(...entries.map(rule => {
        const key = rule.find.toLowerCase();
        if (terms.has(key)) repeated++;
        terms.add(key);
        const flags = [
          rule.wholeWord ? 'Whole word' : 'Anywhere',
          rule.matchCase ? 'Match case' : 'Ignore case',
          rule.enabled ? 'Enabled' : 'Disabled',
        ];
        return x('li', {}, x('bdi', {}, JSON.stringify(rule.find)), ' → ',
          x('bdi', {}, rule.replace ? JSON.stringify(rule.replace) : '(skip)'),
          x('span', { class: 'ds-sub' }, flags.join(' · ')));
      }));
      summary.textContent = `Append ${entries.length} after your ${before.length} existing entries. No entries will be replaced.`
        + (repeated ? ` Repeated original text in ${repeated} entries. Check the order carefully.` : '');
      pending = { before: exportDictionary(before), entries };
      preview.hidden = false;
      say(ruleStatus, '');
      previewList.focus();
    } catch (error) {
      if (request === fileRequest) say(ruleStatus, error instanceof TypeError ? 'Choose a UTF-8 JSON file.' : error.message, true);
    }
  });
  clean.on(cancelBtn, 'click', () => {
    closePreview();
    importBtn.focus();
    say(ruleStatus, 'Import cancelled.');
  });
  clean.on(confirmBtn, 'click', () => {
    if (!pending) return;
    const { before, entries } = pending;
    const current = getRules();
    closePreview();
    importBtn.focus();
    if (before !== exportDictionary(current.replacements)) {
      say(ruleStatus, 'The dictionary changed. Choose the file again to review the new order.', true);
      return;
    }
    current.replacements.push(...entries);
    saveRules(current);
    search.value = '';
    renderRules();
    say(ruleStatus, `Imported ${plural(entries.length, 'entry', 'entries')}.`);
  });

  clean.on(addRuleForm, 'submit', (event) => {
    event.preventDefault();
    const current = getRules();
    if (current.replacements.length >= MAX_SPEECH_RULES) {
      say(ruleStatus, `You can save up to ${MAX_SPEECH_RULES} pronunciation rules.`, true);
      return;
    }
    const candidate = normalizeReplacement({
      id: newRuleId(),
      find: findInput.value,
      replace: replaceInput.value,
      matchCase: matchCaseInput.checked,
      wholeWord: wholeWordInput.checked,
      enabled: true,
    });
    if (!candidate) {
      say(ruleStatus, fieldError, true);
      findInput.focus();
      return;
    }
    saveRules({ ...current, replacements: [...current.replacements, candidate] });
    search.value = '';
    findInput.value = '';
    replaceInput.value = '';
    matchCaseInput.checked = false;
    wholeWordInput.checked = true;
    renderRules();
    say(ruleStatus, `Added rule for "${candidate.find}".`);
    findInput.focus();
  });

  clean.on(addSiteForm, 'submit', (event) => {
    event.preventDefault();
    const host = normalizeHost(hostInput.value);
    if (!host) {
      say(siteStatus, 'Enter a valid hostname (for example, en.wikipedia.org).', true);
      hostInput.focus();
      return;
    }
    const rate = rateSelect.value ? Number(rateSelect.value) : undefined;
    const voice = useVoiceBox.checked ? voiceTarget(page.settings()) : undefined;
    if (rate === undefined && !voice) {
      say(siteStatus, 'Choose a speed override, the current voice, or both.', true);
      return;
    }
    const existing = normalizeSiteOverrides(page.settings().siteOverrides);
    if (existing.length >= MAX_SITE_OVERRIDES && !existing.some((item) => item.host === host)) {
      say(siteStatus, `You can save up to ${MAX_SITE_OVERRIDES} site overrides.`, true);
      return;
    }
    page.settings().siteOverrides = setSiteOverride(existing, host, {
      rate: rate ?? null,
      voice: voice ?? null,
    });
    page.save();
    hostInput.value = '';
    rateSelect.value = '';
    useVoiceBox.checked = false;
    renderSites();
    say(siteStatus, `Saved override for ${host}.`);
  });

  clean.on(fadeOutBox, 'change', () => {
    page.settings().sleepFadeOut = fadeOutBox.checked;
    page.save();
  });

  clean.on(panel, 'refresh', renderAll);

  renderAll();
  return { refresh: renderAll, destroy() { closePreview(); clean.off(); } };
}
