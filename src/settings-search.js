// Only index the public controls. A search must never expose saved addresses, keys or user text.
const destinations = [
  ['voices', 'Voice engine', 'model cloud local server openai gemini google cloud tts chirp elevenlabs kokoro phonon kitten piper supertonic', '#engine-heading'],
  ['voices', 'On-device only', 'privacy local speech', '#on-device-only'],
  ['voices', 'Strict offline', 'prevent model downloads', '#strict-offline'],
  ['voices', 'Downloaded voices', 'offline storage remove cache packs troubleshoot diagnostics playback', '#voice-downloads'],
  ['fallbacks', 'Backup voices', 'failed engine fallback cost consent'],
  ['reading', 'Reading profiles', 'presets audiobook research study speed reading', '#reading-profiles'],
  ['reading', 'Reading speed', 'rate faster slower', '[data-key="rate"]'],
  ['reading', 'Prepare audio ahead', 'read-ahead buffer buffering downloaded voices minutes prefetch offline', '[data-key="readAheadMinutes"]'],
  ['reading', 'Pauses between sentences', 'pacing delay silence breaks gaps', '[data-key="sentencePauseMs"]'],
  ['reading', 'Pauses between paragraphs', 'pacing delay silence breaks gaps', '[data-key="paragraphPauseMs"]'],
  ['reading', 'Pauses between table rows', 'pacing delay silence breaks gaps cells', '[data-key="rowPauseMs"]'],
  ['reading', 'Reading history', 'remember progress clear recent', '#remember-reading'],
  ['voices', 'Compare voices', 'sample audition local A B', '#compare-voices'],
  ['reading', 'Daily listening totals', 'statistics time library progress completed books', '#show-progress'],
  ['reading', 'Rewind on resume', 'smart interruptions pause sentence back five seconds saved reading', '[data-key="rewindOnResume"]'],
  ['reading', 'Scroll to follow', 'automatic scroll', '[data-key="autoScroll"]'],
  ['reading', 'Say row and column headings with table values', 'article content tables', '[data-key="tableLabels"]'],
  ['reading', 'Skip footnotes and references', 'bibliography', '[data-key="skipNotes"]'],
  ['reading', 'Skip comments', 'article readers discussion replies questions answers', '[data-key="skipComments"]'],
  ['reading', 'Skip repeated headings', 'headers', '[data-key="skipRepeatedHeaders"]'],
  ['reading', 'Read code blocks', 'skip programming', '[data-key="readCodeBlocks"]'],
  ['reading', 'Read mathematical expressions as text', 'math formulas skip equations', '[data-key="readMath"]'],
  ['reading', 'Pause for other audio', 'video music media headphones', '#pause-other-audio'],
  ['reading', 'Multilingual reading', 'automatic switching paragraph languages pronunciation dictionary voices', '[data-key="switchLanguages"]'],
  ['reading', 'Offline text recognition', 'ocr scan pdf kindle image language english french german spanish italian portuguese japanese dutch', '#ocr-language'],
  ['listening', 'Pronunciation dictionary', 'substitution word replacement import export rules', '#section-listening-rule-find'],
  ['listening', 'Skip rules', 'links urls parentheses citations references', '#section-listening-skip-urls'],
  ['listening', 'Settings by site', 'website speed override domain', '#section-listening-site-host'],
  ['listening', 'Sleep timer', 'fade out', '#section-listening-sleep-fade'],
  ['display', 'Word highlighting', 'underline tracking', '[data-key="highlightWords"]'],
  ['display', 'Reading ruler', 'band follow line dim', '[data-key="display.ruler"]'],
  ['display', 'Appearance', 'accent colour color theme text font sentence paragraph'],
  ['queue', 'Reading queue', 'next page playlist'],
  ['export', 'Save as audio', 'download mp3 m4b export quote audiobook chapters cover author multilingual preview edit text find replace undo redo save encrypted drafts'],
  ['keys', 'API keys', 'credentials passphrase idle lock unlock session vault add change replace delete reset retry unreadable'],
  ['shortcuts', 'Shortcuts and help', 'updates keys keyboard remap playback shortcuts support feedback'],
  ['usage', 'Usage and spending limit', 'budget cost price stop statistics csv monthly'],
  ['backups', 'Backups and sync', 'restore import export saved preferences servers'],
];

export function searchSettings(query, sections) {
  const words = query.toLowerCase().trim().split(/\s+/);
  const exact = words.join(' ');
  const matches = destinations.flatMap(([id, title, synonyms, selector]) => {
    const section = sections.find(item => item.id === id);
    if (!section) return [];
    const text = (title + ' ' + section.label + ' ' + synonyms).toLowerCase();
    if (!words.every(word => text.includes(word))) return [];
    return [{ id, title, section: section.label, selector }];
  });
  const index = matches.findIndex(item => item.title.toLowerCase() === exact);
  if (index > 0) matches.unshift(...matches.splice(index, 1));
  return matches;
}

export function setUpSettingsSearch(doc, sections, open) {
  const dialog = doc.querySelector('#settings-search');
  const trigger = doc.querySelector('#find-setting');
  const input = dialog.querySelector('input');
  const results = dialog.querySelector('.search-results');
  const count = dialog.querySelector('[role=status]');
  function jump(item) {
    dialog.close();
    open(item.id);
    // Wait for lazy sections and custom dropdowns before focusing the control.
    doc.defaultView.requestAnimationFrame(() => {
      const panel = doc.getElementById('section-' + item.id);
      if (!panel || panel.hidden) return;
      const target = item.selector && panel.querySelector(item.selector);
      const el = target?.closest('.custom-select')?.querySelector('button') ?? target;
      const destination = el?.getClientRects().length ? el : panel.querySelector('h2') ?? panel;
      if (destination.tabIndex < 0) destination.tabIndex = -1;
      destination.focus({ preventScroll: true });
      destination.scrollIntoView({ block: 'center' });
    });
  }
  function render() {
    const matches = searchSettings(input.value, sections);
    results.replaceChildren(...matches.map(item => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = item.title;
      const section = doc.createElement('span');
      section.textContent = item.section;
      button.append(section);
      button.onclick = () => jump(item);
      return button;
    }));
    results.scrollTop = 0;
    count.textContent = matches.length ? matches.length + (matches.length === 1 ? ' result' : ' results') : 'No matches. Try a shorter search.';
  }
  trigger.onclick = () => {
    input.value = '';
    render();
    dialog.showModal();
    input.focus();
  };
  dialog.querySelector('.close-search').onclick = () => dialog.close();
  input.oninput = render;
  doc.addEventListener('keydown', event => {
    if (event.key !== '/' || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented ||
        event.target.closest?.('dialog, input, select, textarea, [contenteditable]') || doc.querySelector('dialog[open]')) return;
    event.preventDefault();
    trigger.click();
  });
  dialog.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      dialog.close();
    } else if (event.key === 'Enter' && event.target === input) {
      event.preventDefault();
      results.firstElementChild?.click();
    } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      const items = [input, ...results.children];
      const index = items.indexOf(doc.activeElement);
      items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
    }
  });
}
