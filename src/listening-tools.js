import { CONSENT, STATS, changeStats, dayKey, librarySummary } from './daily-listening.js';
import { libraryItems } from './library.js';
import { listeningClock } from './listening.js';
import { KOKORO_VOICES, PHONON_VOICES, SUPERTONIC_VOICES } from './settings.js';
import { PREVIEW_TEXT } from './previews.js';

// Only English in-browser previews. The player supplies the passage, so neither
// user text nor a server target can enter a comparison request.
export function comparisonVoices() {
  return Object.entries({ kokoro: ['Kokoro', KOKORO_VOICES], phonon: ['Phonon', PHONON_VOICES], supertonic: ['Supertonic', SUPERTONIC_VOICES] })
    .flatMap(([engine, [name, voices]]) => Object.entries(voices).map(([voice, label]) => ({
      label: name + ' · ' + label,
      target: { engine, options: engine === 'supertonic' ? { voice, language: 'en' } : { voice } },
    })));
}

export function setupListeningTools(doc, api) {
  const get = id => doc.getElementById(id);
  const voices = comparisonVoices();
  const stop = get('compare-stop'), status = get('compare-status');
  get('compare-passage').textContent = PREVIEW_TEXT;
  let version = 0;
  async function sample(entry) {
    const request = ++version;
    status.textContent = entry ? 'Preparing ' + entry.label + '…' : '';
    try {
      const result = await api.runtime.sendMessage(entry
        ? { type: 'preview', trigger: 'explicit', target: entry.target }
        : { type: 'preview-stop' });
      if (request !== version) return;
      status.textContent = result?.ok ? (entry ? 'Last sample · ' + entry.label : 'Stopped')
        : result?.error || 'Sample unavailable. Check model downloads.';
    } catch {
      if (request === version) status.textContent = 'Could not reach the player.';
    }
  }
  stop.onclick = () => sample(null);
  for (const side of ['A', 'B']) {
    const row = doc.createElement('div');
    row.className = 'switch-row';
    const select = doc.createElement('select');
    select.setAttribute('aria-label', 'Voice ' + side);
    for (const voice of voices) {
      const option = doc.createElement('option');
      option.textContent = voice.label;
      select.append(option);
    }
    select.selectedIndex = side === 'A' ? 0 : 1;
    const play = doc.createElement('button');
    play.type = 'button';
    play.textContent = 'Play ' + side;
    play.className = 'btn small';
    play.onclick = () => sample(voices[select.selectedIndex]);
    row.append(select, play);
    stop.before(row);
  }

  const storage = api.storage.local;
  const toggle = get('track-time'), clear = get('clear-time'), info = get('time-status');
  const totals = get('daily-time'), progress = get('book-progress');
  let revision = 0;
  async function refresh() {
    const request = ++revision;
    try {
      const data = await storage.get([CONSENT, STATS]);
      if (revision !== request) return;
      toggle.checked = !!data[CONSENT];
      toggle.disabled = false;
      const days = { [dayKey(new Date())]: 0, ...data[STATS] };
      totals.replaceChildren(...Object.keys(days).sort().reverse().map(day => {
        const line = doc.createElement('div');
        line.textContent = day + ' · ' + listeningClock(days[day] / 1000);
        return line;
      }));
    } catch {
      info.textContent = 'Daily totals unavailable.';
    }
  }
  async function update(action) {
    toggle.disabled = clear.disabled = true;
    try {
      await changeStats(storage, action);
      info.textContent = action === 'clear' ? 'Daily totals cleared.' : '';
    } catch {
      info.textContent = 'Could not update daily totals.';
    } finally {
      clear.disabled = false;
      await refresh();
    }
  }
  toggle.onchange = () => update(toggle.checked ? 'enable' : 'disable');
  clear.onclick = () => {
    if (doc.defaultView.confirm('Clear all daily listening totals on this device?')) update('clear');
  };
  const show = get('show-progress');
  show.onclick = async () => {
    if (progress.textContent) {
      progress.replaceChildren();
      show.textContent = 'Show Library progress';
      return;
    }
    show.disabled = true;
    try {
      const items = await libraryItems(storage, { tolerateDamage: true });
      progress.textContent = librarySummary(items);
      for (const item of items) {
        const line = doc.createElement('div');
        const value = item.progressUnavailable ? 'Unavailable' : item.completed ? 'Completed'
          : item.progress > 0 ? Math.min(99, Math.max(1, Math.round(item.progress * 100))) + '%' : 'Not started';
        line.textContent = item.title + ' · ' + value;
        progress.append(line);
      }
    } catch { progress.textContent = 'Library progress unavailable.'; }
    show.textContent = 'Hide Library progress';
    show.disabled = false;
  };
  api.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes[CONSENT] || changes[STATS])) refresh();
  });
  refresh();
  return refresh;
}
