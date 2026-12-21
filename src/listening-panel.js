import { listeningClock } from './listening.js';
import { libraryId, libraryItems, resetUnreadableLibrary, editLibrary, matchesLibrary, LIBRARY_KEY, progressId, openProgress, applyProgress } from './library.js';
import { libraryActions, openSaved } from './library-actions.js';
import { clearCopies, eraseCopy } from './library-copies.js';

const $ = selector => document.querySelector(selector);
function node(tag, text, css) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (css) el.className = css;
  return el;
}

export function listeningPanel({ privateWindow, feedback, follow }) {
  const storage = chrome.storage.local;
  const shelf = $('#sp-shelf'), editor = $('#sp-editor'), form = $('#sp-mark-form');
  const browse = $('#sp-browse'), results = $('#sp-matches'), more = $('#sp-more');
  const interval = $('#sp-interval');
  const organize = !privateWindow && libraryActions(storage, feedback);
  const filter = $('#sp-collection'), search = $('#sp-library-search');
  let active = null, identity = null, items = [], edit = null;
  let timer, tick = 0, request = 0;
  const report = e => feedback(e.message, true);
  function button(label, fn, css = 'btn small') {
    const el = node('button', label, css);
    el.type = 'button';
    el.onclick = () => Promise.resolve().then(fn).catch(report);
    return el;
  }
  async function ask(action, data = {}) {
    const reading = active;
    if (!reading) throw new Error('Start reading the document first.');
    const reply = await chrome.tabs.sendMessage(reading.tabId, {
      type: 'listening', action, readingId: reading.readingId, ...data,
    }, { frameId: 0 }).catch(() => null);
    if (!reply || active !== reading) throw new Error('The reading changed. Try again.');
    if (reply.error) throw new Error(reply.error);
    return reply;
  }

  function saveButton() {
    const saved = items.some(item => item.id === identity?.id);
    $('#sp-save').hidden = $('#sp-bookmark').hidden = !identity;
    $('#sp-save').textContent = saved ? 'Saved' : 'Save';
    $('#sp-save').disabled = saved;
    $('#sp-save').title = saved ? 'In your library' : 'Save to your library on this device';
  }

  // Only run the clock while the side panel is visible and playing.
  // Each response belongs to one reading, even after a fast tab switch.
  async function progress() {
    clearTimeout(timer);
    timer = null;
    const generation = ++tick;
    if (!active || document.hidden) return;
    try {
      const data = await ask('progress');
      if (generation !== tick) return;
      $('#sp-times').textContent = '≈ ' + listeningClock(data.elapsed) + ' elapsed · ' +
        listeningClock(data.remaining) + ' left · ' + data.percent + '%' +
        (data.chapterRemaining == null ? '' : ' · ≈ ' + listeningClock(data.chapterRemaining) + ' left in chapter');
      $('#sp-buffer').textContent = Number.isFinite(data.buffered)
        ? listeningClock(Math.floor(data.buffered)) + ' ready' : '';
      $('#sp-timing progress').value = data.percent;
      $('#sp-timing').hidden = false;
      if (!privateWindow && data.key && identity?.key !== data.key) {
        const id = await libraryId(data.key);
        if (generation !== tick) return;
        identity = { key: data.key, id, title: active.title, url: active.url };
        saveButton();
        renderLibrary();
      }
    } catch {
      if (generation === tick) $('#sp-timing').hidden = true;
    }
    if (generation === tick && active?.playing && !document.hidden) timer = setTimeout(progress, 1000);
  }

  function update(transcript, status) {
    const id = transcript?.readingId;
    if (active?.readingId !== id || active?.tabId !== transcript?.tabId) {
      ++request;
      if (browse.open) browse.close();
      if (editor.open && !edit?.markId) editor.close();
      identity = null;
      active = id ? { ...transcript } : null;
      $('#sp-timing').hidden = true;
      $('#sp-tools').hidden = $('#sp-jumps').hidden = !active;
      saveButton();
      renderLibrary();
    }
    if (active) {
      active.playing = status === 'playing';
      const play = identity && $('#sp-saved article[data-id="' + identity.id + '"] button.primary');
      if (play) play.textContent = active.playing ? 'Now playing' : 'Resume';
    }
    progress();
  }
  document.addEventListener('visibilitychange', progress);
  // Audio can finish generating while paused. Coalesce notifications, then
  // ask the reading tab for its current position just as the clock does.
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (msg.type !== 'tts-event' || msg.event !== 'buffer' || !active || active.playing ||
        document.hidden || timer != null || msg.tabId !== active.tabId ||
        sender?.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('offscreen.html')) return;
    timer = setTimeout(progress, 300);
  });
  interval.onchange = () => {
    for (const [id, sign, label] of [['rewind', '−', 'Back'], ['forward', '+', 'Forward']]) {
      const button = $('#sp-' + id);
      button.textContent = sign + interval.value + ' s';
      button.title = label + ' about ' + interval.value + ' seconds';
      button.setAttribute('aria-label', button.title);
    }
  };
  interval.onchange();
  for (const [id, direction] of [['rewind', -1], ['forward', 1]]) {
    $('#sp-' + id).onclick = () => ask('skip', { seconds: direction * Number(interval.value) }).then(follow, report);
  }

  function showBrowse(search) {
    results.replaceChildren();
    $('#sp-browse-title').textContent = search ? 'Find in transcript' : 'Chapters';
    const input = $('#sp-search input'), message = $('#sp-count');
    $('#sp-search').hidden = !search;
    input.value = '';
    more.hidden = true;
    message.textContent = search ? 'Search the full reading. Choose a sentence to play it.' : '';
    browse.showModal();
    if (search) input.focus();
    async function load(query, from = 0) {
      const token = ++request;
      if (!from) results.replaceChildren();
      more.hidden = true;
      try {
        const page = await ask(search ? 'search' : 'chapters', { query, from });
        if (token !== request || !browse.open) return;
        const previous = results.childElementCount;
        for (const item of page.items) {
          const choice = button(item.title, async () => {
            try {
              await ask('jump', { index: item.index });
              browse.close();
              follow();
            } catch (e) { message.textContent = e.message; }
          }, 'sp-result');
          choice.prepend(node('small', 'Sentence ' + (item.index + 1)));
          results.append(choice);
        }
        const count = results.childElementCount;
        message.textContent = count ? count + (page.next ? '+' : '') + (count === 1 ? ' result' : ' results') :
          search ? 'No matching sentences.' : 'No headings or chapter breaks found in this reading.';
        more.hidden = !page.next;
        more.onclick = () => load(query, page.next);
        if (from) results.children[previous]?.focus();
      } catch (e) { if (token === request) message.textContent = e.message; }
    }
    $('#sp-search').onsubmit = e => { e.preventDefault(); load(input.value); };
    if (!search) load('');
  }
  $('#sp-find').onclick = () => showBrowse(true);
  $('#sp-chapters').onclick = () => showBrowse(false);
  $('#sp-close').onclick = () => browse.close();

  function showEditor(doc, anchor, existing) {
    edit = { ...doc, ...anchor, entry: existing ? null : anchor, markId: existing?.id };
    form.elements.namedItem('name').value = existing?.name || 'Sentence ' + (anchor.index + 1);
    form.elements.namedItem('note').value = existing?.note || '';
    $('#sp-mark-info').textContent = 'Saved only on this device, with the document in your library.';
    editor.showModal();
    form.elements.namedItem('name').select();
  }
  $('#sp-cancel').onclick = () => editor.close();
  form.onsubmit = async e => {
    e.preventDefault();
    const submit = form.querySelector('button.primary');
    if (submit.disabled) return;
    submit.disabled = true;
    const draft = edit;
    try {
      const changed = await editLibrary(storage, draft.id, 'bookmark', {
        ...draft, name: form.elements.namedItem('name').value, note: form.elements.namedItem('note').value,
      });
      if (!changed) throw new Error('The saved item was removed.');
      if (draft === edit) editor.close();
      feedback('Bookmark saved in Library → Saved items.');
    } catch (e) { $('#sp-mark-info').textContent = e.message; }
    finally { submit.disabled = false; }
  };
  $('#sp-save').onclick = async () => {
    try {
      const doc = identity;
      const entry = doc && await ask('anchor');
      if (doc && entry.key === doc.key) {
        await editLibrary(storage, doc.id, 'save', { ...doc, entry });
        feedback('Saved in Library → Saved items.');
      }
    } catch (e) { report(e); }
  };
  $('#sp-bookmark').onclick = async () => {
    try {
      const doc = identity;
      const anchor = await ask('anchor');
      if (anchor.key === doc?.key) showEditor(doc, anchor);
    } catch (e) { report(e); }
  };

  let opening = false;
  async function begin(item, mark) {
    if (opening) return;
    opening = true;
    feedback('');
    try {
      if (item.id === identity?.id) {
        await ask(mark ? 'bookmark' : 'continue', { key: identity.key, index: mark?.index, sentence: mark?.sentence });
      } else await openSaved(item, mark?.id);
      follow();
    } finally { opening = false; }
  }

  function renderLibrary() {
    const view = shelf.value, recent = view === 'recent';
    $('#sp-recent-list').hidden = !recent;
    $('#sp-recent-empty').hidden = !recent || $('#sp-recent-list').childElementCount > 0;
    const list = $('#sp-saved');
    list.hidden = recent;
    $('#sp-library-controls').hidden = recent;
    $('#sp-library-info').textContent = recent ? 'Continue listening where you left off.' :
      'Saved on this device. Choose Keep offline in Reader view to save imported text.';
    if (recent) return;
    const names = [...new Set(items.map(i => i.collection).filter(Boolean))].sort((a,b) => a.localeCompare(b));
    const previous = filter.value;
    filter.replaceChildren(new Option('All collections', ''), ...names.map(name => new Option(name, name)));
    if (names.includes(previous)) filter.value = previous;
    filter.hidden = !names.length;
    $('#sp-collections').replaceChildren(...names.map(name => new Option(name, name)));
    list.replaceChildren();
    // Reorder on a new view, keeping focus and open controls stable while
    // progress arrives in the current view.
    items.sort((a, b) => b.updated - a.updated);
    for (const item of items) {
      if (!matchesLibrary(item, view, filter.value, search.value)) continue;
      list.append(savedCard(item));
    }
    emptyMessage(list);
  }
  function emptyMessage(list) {
    if (!list.childElementCount) list.append(node('p', items.length ? 'No matching saved items.' : 'Nothing here yet. Press Save or Bookmark during playback.', 'note'));
  }
  function savedCard(item) {
    const here = item.id === identity?.id;
    const card = node('article', '', 'sp-recent-item');
    card.dataset.id = item.id;
    card.append(node('h3', item.title, 'sp-recent-title'));
    const source = item.offline ? 'Offline copy' : item.url ? new URL(item.url).host : here ? 'Reading now' : 'Reopen in Reader view';
    card.append(node('p', [item.collection, source].filter(Boolean).join(' · '), 'note'));
    const bar = node('progress');
    bar.max = 1;
    bar.setAttribute('aria-label', 'Reading progress');
    const status = node('p', '', 'note');
    showPlace(item, bar, status);
    card.append(bar, status);
    const tools = node('div', '', 'sp-tools');
    const canPlay = here || item.offline || item.url;
    if (canPlay && !item.progressUnavailable) tools.append(button(here && active?.playing ? 'Now playing' : item.completed ? 'Read again' : 'Resume',
      () => begin(item), 'btn small primary'));
    const fave = button(item.favourite ? 'Unfavourite' : 'Favourite', () => editLibrary(storage, item.id, 'favourite'));
    fave.setAttribute('aria-pressed', String(item.favourite));
    tools.append(fave, button('Collection', () => organize(item)));
    const manage = node('details'), actions = node('div', '', 'sp-tools');
    manage.append(node('summary', 'Manage item'), actions);
    if (item.offline) actions.append(button('Remove offline copy', () => {
      if (confirm('Delete saved text from this device? Your bookmarks and notes will stay.'))
        return editLibrary(storage, item.id, 'discard', { erase: eraseCopy });
    }));
    actions.append(button(item.completed ? 'Mark unfinished' : 'Mark completed',
      () => editLibrary(storage, item.id, 'completed', { value: !item.completed }), 'btn small sp-completion'),
      button('Remove', () => {
        if (confirm('Remove this library item, its offline copy, bookmarks and notes?')) return editLibrary(storage, item.id, 'remove', { erase: eraseCopy });
      }, 'btn small ghost'));
    if (item.progressUnavailable) actions.querySelector('.sp-completion').disabled = true;
    card.append(tools, manage);
    for (const mark of item.marks) {
      const row = node('div', '', 'sp-mark');
      const jump = button(mark.name, () => begin(item, mark), 'sp-result');
      jump.disabled = !canPlay;
      row.append(jump);
      if (mark.note) row.append(node('p', mark.note));
      const actions = node('div', '', 'sp-tools');
      actions.append(button('Edit', () => showEditor(item, { index: mark.index }, mark), 'btn small ghost'),
        button('Delete', () => {
          if (confirm('Delete this bookmark and its note?')) return editLibrary(storage, item.id, 'unmark', { markId: mark.id });
        }, 'btn small ghost'));
      row.append(actions);
      card.append(row);
    }
    return card;
  }
  function showPlace(item, bar, status) {
    bar.value = item.completed ? 1 : item.progress || 0;
    status.textContent = item.progressUnavailable ? 'Position unavailable. Back up your notes before removing and saving this item again.' :
      item.completed ? 'Completed' : item.progress == null ? 'Unfinished' :
      Math.floor(item.progress * 100) + '% read' + (item.remaining != null ? ' · ≈ ' + listeningClock(item.remaining) + ' left' : '');
  }
  filter.onchange = renderLibrary;
  search.oninput = renderLibrary;
  shelf.onchange = renderLibrary;
  async function refresh() {
    const reset = $('#sp-library-reset');
    reset.hidden = true;
    reset.onclick = null;
    try {
      items = await libraryItems(storage, { tolerateDamage: true });
    } catch (error) {
      items = [];
      renderLibrary();
      const snapshot = error.unreadableLibrary;
      if (snapshot) {
        reset.hidden = false;
        reset.onclick = async () => {
          if (!confirm('Permanently delete the unreadable library, including all saved positions in it, notes, bookmarks and offline copies? You can then restore a backup file. Recent history and the queue stay separate.')) return;
          try {
            await resetUnreadableLibrary(storage, snapshot, clearCopies);
            feedback('Library reset. Choose Restore to open a backup file.');
          } catch (e) { report(e); }
        };
      }
      throw error;
    }
    saveButton();
    renderLibrary();
  }

  async function refreshPlace(id, stored) {
    const item = items.find(i => i.id === id);
    if (!item) return;
    if (item.progressUnavailable) return refresh();
    const place = await openProgress(id, stored).catch(() => null);
    if (!place) return refresh();
    const completed = item.completed;
    applyProgress(item, place);
    if (shelf.value === 'recent') return;
    const list = $('#sp-saved');
    const card = list.querySelector('article[data-id="' + id + '"]');
    if (!matchesLibrary(item, shelf.value, filter.value, search.value)) {
      card?.remove();
      emptyMessage(list);
    } else if (!card) {
      list.querySelector(':scope > p')?.remove();
      list.prepend(savedCard(item));
    } else {
      showPlace(item, card.querySelector('progress'), card.querySelector('progress + p'));
      if (completed !== item.completed) {
        const play = card.querySelector('button.primary');
        if (play) play.textContent = id === identity?.id && active?.playing ? 'Now playing' : item.completed ? 'Read again' : 'Resume';
        card.querySelector('.sp-completion').textContent = item.completed ? 'Mark unfinished' : 'Mark completed';
      }
    }
  }
  if (!privateWindow) {
    // Keep asynchronous decryption in event order, including the initial load.
    let updates = refresh().catch(report);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (LIBRARY_KEY in changes) {
        updates = updates.then(refresh).catch(report);
        return;
      }
      for (const [key, change] of Object.entries(changes)) {
        const id = progressId(key);
        if (id)
          updates = updates.then(() => refreshPlace(id, change.newValue)).catch(report);
      }
    });
  }
  return { update, jump: index => ask('jump', { index }).catch(report) };
}
