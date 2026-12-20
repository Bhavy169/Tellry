import { editSession } from './export-edits.js';
import { draftControls } from './export-draft-ui.js';

// Working text, search fields and history live only in this editor. A saved
// draft contains only the changed chapters, never the accepted price.
export function exportEditor($, apply, changed, store) {
  const toggle = $('#export-edit'), panel = $('#edit-panel'), picker = $('#edit-chapter');
  const text = $('#edit-text'), accept = $('#edit-apply'), status = $('#edit-status');
  const undo = $('#edit-undo'), redo = $('#edit-redo');
  const search = $('#edit-search'), find = $('#edit-find'), query = $('#edit-query');
  const replacement = $('#edit-replacement'), all = $('#edit-all'), matchCase = $('#edit-case');
  const count = $('#edit-count');
  let sections = [], original, source, draft, edits, ordinal = -1;
  const current = () => picker.selectedIndex;
  const options = () => ({ term: query.value, only: all.checked ? null : current(), matchCase: matchCase.checked });

  function report(message, error = false) {
    status.dataset.error = String(error);
    status.textContent = message;
  }
  const saved = draftControls($, report, store);

  function validate() {
    report('');
    edits = null;
    try { edits = draft.edits(); }
    catch (error) { report(error.message, true); }
    const empty = !text.value.trim();
    accept.disabled = !edits;
    text.setCustomValidity(empty ? 'Enter some text or restore the original.' : '');
    $('#edit-restore').disabled = text.value === sections[current()].text;
    undo.disabled = !draft.canUndo;
    redo.disabled = !draft.canRedo;
    saved.refresh();
  }

  function show(chapter = current()) {
    picker.selectedIndex = chapter;
    text.value = draft.texts[chapter];
    text.scrollTop = 0;
    validate();
  }
  function changedText() {
    saved.edited();
    matches();
  }
  function highlight({ chapter, start, length }) {
    if (current() !== chapter || text.value !== draft.texts[chapter]) show(chapter);
    text.focus();
    text.setSelectionRange(start, start + length);
  }
  function matches(index = null, after) {
    if (!draft || search.hidden) return;
    const { count: total, match } = draft.search(options(), index ?? 0, after);
    ordinal = index == null || !total ? -1 : match.ordinal;
    if (ordinal >= 0) highlight(match);
    else if (after) highlight(after);
    count.textContent = !query.value ? '' : !total ? 'No matches' : ordinal < 0
      ? total + (total === 1 ? ' match' : ' matches') : (ordinal + 1) + ' of ' + total;
    for (const id of ['prev', 'next', 'replace', 'replace-all']) $('#edit-' + id).disabled = !total;
  }
  function navigate(back) {
    matches(ordinal < 0 ? (back ? -1 : 0) : ordinal + (back ? -1 : 1));
  }
  function replace(every) {
    const target = Math.max(0, ordinal);
    try {
      const { replaced: n, inserted } = draft.replace(options(), target, replacement.value, every);
      if (!n) return;
      saved.edited();
      show();
      text.focus();
      matches(every ? null : 0, every ? undefined : inserted);
      if (edits) report('Replaced ' + n + (n === 1 ? ' match.' : ' matches.'));
    } catch (error) { report(error.message, true); }
  }
  function history(forward) {
    const change = draft.move(forward);
    if (!change) return;
    show(change.chapter);
    highlight(change);
    changedText();
  }
  function reveal(open) {
    search.hidden = !open;
    find.setAttribute('aria-expanded', String(open));
    if (open) {
      matches();
      query.focus();
      query.select();
    } else text.focus();
  }
  function close() {
    saved.close();
    draft = edits = null;
    text.value = query.value = replacement.value = '';
    search.hidden = true;
    find.setAttribute('aria-expanded', 'false');
    all.checked = true;
    matchCase.checked = false;
    count.textContent = '';
    report('');
    picker.replaceChildren();
    toggle.hidden = false;
    toggle.setAttribute('aria-expanded', 'false');
    panel.hidden = true;
  }
  function cancel() {
    close();
    changed();
    toggle.focus();
  }
  toggle.addEventListener('click', () => {
    if (draft) return cancel();
    draft = editSession(sections);
    for (const section of sections) {
      const option = picker.ownerDocument.createElement('option');
      option.textContent = section.title;
      option.value = String(section.index);
      picker.append(option);
    }
    $('#edit-scope').hidden = $('#edit-all-label').hidden = sections.length < 2;
    toggle.hidden = true;
    toggle.setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    show(0);
    changed();
    text.focus();
    saved.open(original, source, () => edits?.length ? edits : null, changes => {
      const map = new Map(changes.map(item => [item.index, item.text]));
      const entries = sections.map((section, i) => [i, map.get(section.index) ?? section.text]);
      const first = sections.findIndex(section => map.has(section.index));
      if (first < 0) throw Error('No matching edits.');
      draft.change(entries);
      show(first);
      matches();
      text.focus();
    });
  });

  picker.addEventListener('change', () => { show(); matches(); });
  text.addEventListener('input', event => {
    draft.change([[current(), text.value]], event.inputType === 'insertText');
    validate();
    changedText();
  });
  text.addEventListener('beforeinput', event => {
    if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
      event.preventDefault();
      history(event.inputType === 'historyRedo');
    }
  });
  panel.addEventListener('keydown', event => {
    if (event.isComposing || event.altKey) return;
    const key = event.key.toLowerCase();
    const command = event.ctrlKey || event.metaKey;
    if (command && key === 's') {
      event.preventDefault();
      $('#edit-save').click();
    } else if (command && (key === 'f' || key === 'h')) {
      event.preventDefault();
      reveal(true);
    } else if (command && (key === 'z' || key === 'y') && event.target !== query && event.target !== replacement) {
      event.preventDefault();
      history(key === 'y' || event.shiftKey);
    } else if (!search.hidden && key === 'escape') {
      event.preventDefault();
      reveal(false);
    } else if (!search.hidden && (key === 'f3' || (command && key === 'g') || (key === 'enter' && event.target === query))) {
      event.preventDefault();
      navigate(event.shiftKey);
    } else if (key === 'enter' && event.target === replacement) {
      event.preventDefault();
      replace(false);
    }
  });
  undo.addEventListener('click', () => history(false));
  redo.addEventListener('click', () => history(true));
  find.addEventListener('click', () => reveal(search.hidden));
  query.addEventListener('input', () => matches());
  all.addEventListener('change', () => matches());
  matchCase.addEventListener('change', () => matches());
  $('#edit-prev').addEventListener('click', () => navigate(true));
  $('#edit-next').addEventListener('click', () => navigate(false));
  $('#edit-replace').addEventListener('click', () => replace(false));
  $('#edit-replace-all').addEventListener('click', () => replace(true));
  $('#edit-restore').addEventListener('click', () => {
    draft.change([[current(), sections[current()].text]]);
    show();
    changedText();
    text.focus();
  });
  $('#edit-cancel').addEventListener('click', cancel);
  accept.addEventListener('click', () => {
    if (draft && edits) apply(edits);
  });

  return {
    get open() { return !!draft; },
    get available() { return !!sections.length; },
    load(preview, next) {
      close();
      original = preview;
      source = next;
      const applied = new Map(source?.edits?.map(item => [item.index, item.text]));
      sections = (preview ?? []).filter(s => !source.chapter || s.index === source.chapter.index)
        .map(s => ({ ...s, edit: applied.get(s.index) }));
      toggle.textContent = sections.some(s => s.edit != null) ? 'Review edited text' : 'Preview and edit text';
    },
  };
}
