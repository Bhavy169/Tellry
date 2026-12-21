import { draftId, exportDrafts } from './export-drafts.js';

function reason(error) {
  if (error.code === 'draft-changed') return error.message;
  if (error.name === 'QuotaExceededError') return 'Chrome is out of storage. Free space before saving.';
  return 'Could not access this draft. Check this Chrome profile and available storage.';
}

// No lookup or decryption of draft text on a normal read or quote.
export function draftControls($, report, remember, store = exportDrafts()) {
  const save = $('#edit-save'), load = $('#edit-load'), shelf = $('#saved-drafts');
  const list = $('#draft-list'), status = $('#draft-status');
  const doc = shelf.ownerDocument;
  const confirm = message => doc.defaultView.confirm(message);
  const disabled = !!globalThis.chrome?.extension?.inIncognitoContext;
  shelf.hidden = save.hidden = disabled;
  let active, generation = 0;

  function refresh() {
    save.disabled = !active?.id || active.busy || !active.dirty();
    load.hidden = !active?.revision;
    load.disabled = !!active?.busy;
    save.textContent = active?.revision ? 'Update draft' : 'Save draft';
  }

  async function open(preview, source, dirty, restore) {
    if (disabled) return;
    const entry = { dirty, restore, version: 0, title: [source.title || 'Untitled', source.chapter?.title].filter(Boolean).join(' — ') };
    active = entry;
    refresh();
    try {
      const id = await draftId(preview, source.chapter);
      const revision = await store.revision(id);
      if (active !== entry) return;
      Object.assign(entry, { id, revision });
      refresh();
    } catch (error) {
      if (active === entry) report(reason(error), true);
    }
  }
  function close() {
    active = null;
    refresh();
  }

  async function act(writing) {
    const entry = active;
    if (!entry?.id || entry.busy) return;
    const { id, revision, title, version } = entry;
    try {
      const edits = entry.dirty();
      if (writing && (!edits || (revision && !confirm('Replace the saved draft for this text with your current edits?')))) return;
      entry.busy = true;
      refresh();
      if (writing) {
        entry.revision = await store.save(id, revision, title, edits);
        if (active === entry) remember(id, edits);
        if (active === entry) report(entry.version === version
          ? 'Draft saved on this device. Save again after further edits.'
          : 'Draft saved. Save again to include your latest edits.');
        if (shelf.open) showList();
      } else {
        const saved = await store.load(id, revision);
        if (active !== entry) return;
        if (entry.version !== version) return report('Your edits changed while loading. Choose Load draft again to replace them.', true);
        entry.restore(saved.edits);
        remember(id, saved.edits);
        report('Draft loaded. Review the changes and apply them for a new estimate. Undo restores your previous text.');
      }
    } catch (error) {
      if (active === entry) report(reason(error), true);
    } finally {
      entry.busy = false;
      if (active === entry) refresh();
    }
  }
  save.addEventListener('click', () => act(true));
  load.addEventListener('click', () => act(false));

  function button(label, fn) {
    const el = doc.createElement('button');
    el.type = 'button';
    el.className = 'link-button';
    el.textContent = label;
    el.addEventListener('click', async () => {
      el.disabled = true;
      try { await fn(el); }
      catch (error) { if (el.isConnected) status.textContent = reason(error); }
      finally { el.disabled = false; }
    });
    return el;
  }

  async function showList() {
    const mine = ++generation;
    list.replaceChildren();
    status.textContent = '';
    if (disabled || !shelf.open) return;
    let rows;
    try { rows = await store.list(); }
    catch (error) { if (mine === generation) status.textContent = reason(error); return; }
    if (mine !== generation || !shelf.open) return;
    if (!rows.length) status.textContent = 'No saved drafts.';
    for (const { id, title, savedAt, revision, unreadable } of rows) {
      const row = doc.createElement('div'), label = doc.createElement('span');
      row.className = 'draft-row';
      label.textContent = unreadable ? 'Unreadable draft' : title;
      row.append(label);
      if (!unreadable) {
        const date = doc.createElement('small');
        date.className = 'note';
        date.textContent = new Date(savedAt).toLocaleString();
        label.append(date);
        let copy;
        row.append(button('View edits', async el => {
          if (copy) {
            copy.remove();
            copy = null;
            el.textContent = 'View edits';
            return;
          }
          const saved = await store.load(id, revision);
          if (mine !== generation || !shelf.open) return;
          copy = doc.createElement('textarea');
          copy.className = 'draft-copy';
          copy.autocomplete = 'off';
          copy.spellcheck = false;
          copy.readOnly = true;
          copy.dir = 'auto';
          copy.setAttribute('aria-label', 'Edited chapters from ' + title);
          copy.value = saved.edits.map(edit => edit.text).join('\n\n');
          row.append(copy);
          el.textContent = 'Hide edits';
          copy.focus();
          copy.select();
        }));
      }
      row.append(button('Delete…', async () => {
        if (!confirm('Delete this saved draft? This cannot be undone. Open edits and audiobook progress will stay.')) return;
        await store.remove(id, revision);
        remember(id, []);
        if (active?.id === id && active.revision === revision) {
          active.revision = null;
          refresh();
        }
        await showList();
        shelf.querySelector('summary').focus();
      }));
      list.append(row);
    }
  }
  shelf.addEventListener('toggle', showList);
  return { open, close, refresh, edited() { if (active) active.version++; } };
}
