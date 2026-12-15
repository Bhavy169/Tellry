import { listeningClock } from './listening.js';
import { libraryId, libraryItems, editLibrary, LIBRARY_KEY } from './library.js';

const $ = selector => document.querySelector(selector);
function node(tag, text, css) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (css) el.className = css;
  return el;
}

export function listeningPanel({ feedback, open, follow }) {
  const storage = chrome.storage.local;
  const shelf = $('#sp-shelf'), editor = $('#sp-editor'), form = $('#sp-mark-form');
  const browse = $('#sp-browse'), results = $('#sp-matches'), more = $('#sp-more');
  const interval = $('#sp-interval');
  let active = null, identity = null, items = [], version = 0, edit = null;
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

  // Only refresh the clock while the side panel is visible and playing.
  // Each response belongs to one reading, even after a fast tab switch.
  async function progress() {
    clearTimeout(timer);
    const generation = ++tick;
    if (!active || document.hidden) return;
    try {
      const data = await ask('progress');
      if (generation !== tick) return;
      $('#sp-times').textContent = '≈ ' + listeningClock(data.elapsed) + ' elapsed · ' +
        listeningClock(data.remaining) + ' left · ' + data.percent + '%';
      $('#sp-timing progress').value = data.percent;
      $('#sp-timing').hidden = false;
      if (data.key && identity?.key !== data.key) {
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
    if (active) active.playing = status === 'playing';
    progress();
  }
  document.addEventListener('visibilitychange', progress);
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
    edit = { ...doc, ...anchor, markId: existing?.id };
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
      if (doc && (await ask('anchor')).key === doc.key) {
        await editLibrary(storage, doc.id, 'save', doc);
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

  function renderLibrary() {
    const view = shelf.value, recent = view === 'recent';
    $('#sp-recent-list').hidden = !recent;
    $('#sp-recent-empty').hidden = !recent || $('#sp-recent-list').childElementCount > 0;
    const list = $('#sp-saved');
    list.hidden = recent;
    $('#sp-library-info').textContent = recent ? 'Continue listening where you left off.' :
      'Saved on this device. Start reading an item to use its bookmarks.';
    if (recent) return;
    list.replaceChildren();
    for (const item of items) {
      if (view === 'favourites' && !item.favourite || view === 'completed' && !item.completed ||
          view === 'unfinished' && item.completed) continue;
      const here = item.id === identity?.id;
      const card = node('article', '', 'sp-recent-item');
      card.append(node('h3', item.title, 'sp-recent-title'));
      const source = here ? 'Reading now' : item.url ? 'Web page' : 'Reopen the document in Reader view';
      card.append(node('p', source + (item.completed ? ' · Completed' : ' · Unfinished'), 'note'));
      const tools = node('div', '', 'sp-tools');
      if (!here && item.url) tools.append(button('Open', () => open(item)));
      tools.append(button(item.favourite ? 'Unfavourite' : 'Favourite', () => editLibrary(storage, item.id, 'favourite')),
        button(item.completed ? 'Mark unfinished' : 'Mark completed', () => editLibrary(storage, item.id, 'completed', { value: !item.completed })),
        button('Remove', () => {
          if (confirm('Remove this library item and all its bookmarks and notes?')) return editLibrary(storage, item.id, 'remove');
        }, 'btn small ghost'));
      card.append(tools);
      for (const mark of item.marks) {
        const row = node('div', '', 'sp-mark');
        const jump = button(mark.name, async () => {
          if (item.id !== identity?.id) throw new Error('Start reading this item first.');
          await ask('bookmark', { key: identity.key, index: mark.index, sentence: mark.sentence });
          follow();
        }, 'sp-result');
        jump.disabled = !here;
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
      list.append(card);
    }
    if (!list.childElementCount) list.append(node('p', 'Nothing here yet. Press Save or Bookmark during playback.', 'note'));
  }
  shelf.onchange = renderLibrary;
  async function refresh() {
    const current = ++version;
    const next = await libraryItems(storage);
    if (version !== current) return;
    items = next;
    saveButton();
    renderLibrary();
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && LIBRARY_KEY in changes) refresh().catch(report);
  });
  refresh().catch(report);
  return { update, jump: index => ask('jump', { index }).catch(report) };
}
