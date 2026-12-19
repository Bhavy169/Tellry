// The settings page owns the draft. Never persist it with file history.
export function exportEditor($, apply, changed) {
  const toggle = $('#export-edit'), panel = $('#edit-panel'), picker = $('#edit-chapter');
  const text = $('#edit-text'), accept = $('#edit-apply');
  let sections = [], draft;
  const current = () => sections[picker.selectedIndex];

  function validate() {
    const empty = !text.value.trim();
    accept.disabled = empty;
    picker.disabled = empty;
    text.setCustomValidity(empty ? 'Enter some text or restore the original.' : '');
    $('#edit-restore').disabled = text.value === current().text;
  }
  function select() {
    text.value = draft.get(current().index) ?? current().text;
    text.scrollTop = 0;
    validate();
  }
  function close() {
    draft = null;
    text.value = '';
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
    draft = new Map();
    for (const section of sections) {
      const option = picker.ownerDocument.createElement('option');
      option.textContent = section.title;
      option.value = String(section.index);
      picker.append(option);
      if (section.edit != null) draft.set(section.index, section.edit);
    }
    $('#edit-scope').hidden = sections.length < 2;
    toggle.hidden = true;
    toggle.setAttribute('aria-expanded', 'true');
    panel.hidden = false;
    select();
    changed();
    text.focus();
  });
  picker.addEventListener('change', select);
  text.addEventListener('input', () => {
    draft.set(current().index, text.value);
    validate();
  });
  $('#edit-restore').addEventListener('click', () => {
    draft.delete(current().index);
    select();
    text.focus();
  });
  $('#edit-cancel').addEventListener('click', cancel);
  accept.addEventListener('click', () => {
    if (!draft || accept.disabled) return;
    const edits = sections.map(({ index, title, text }) => ({ index, title, original: text, text: draft.get(index) }))
      .filter(item => item.text != null && item.text !== item.original);
    apply(edits);
  });

  return {
    get open() { return !!draft; },
    get available() { return !!sections.length; },
    load(preview, source) {
      close();
      const edits = new Map(source?.edits?.map(item => [item.index, item.text]));
      sections = (preview ?? []).filter(s => !source.chapter || s.index === source.chapter.index)
        .map(s => ({ ...s, edit: edits.get(s.index) }));
      toggle.textContent = sections.some(s => s.edit != null) ? 'Review edited text' : 'Preview and edit text';
    },
  };
}
