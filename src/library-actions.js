import { libraryLink, libraryItems, libraryMetadata, editLibrary } from './library.js';
import { makeLibraryBackup, restoreLibrary } from './library-backup.js';
import { encryptLibrary, MAX_LIBRARY_FILE, readLibraryFile } from './library-file.js';

// A Reader URL alone never starts speech. Only an explicit action in the
// panel can request playback, on a matching, still-active document.
export async function openSaved(item, markId) {
  const url = item.offline ? chrome.runtime.getURL('reader.html?library=' + item.id) : libraryLink(item.url);
  if (!url || chrome.extension?.inIncognitoContext) throw new Error('Open the original in a regular window to resume.');
  const tab = await chrome.tabs.create({ active: true, url });
  await new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(updated);
      chrome.tabs.onRemoved.removeListener(removed);
      if (error) reject(error);
      else resolve();
    };
    const updated = (id, change) => {
      if (id === tab.id && change.status === 'complete') finish();
    };
    const removed = id => {
      if (id === tab.id) finish(new Error('The tab closed.'));
    };
    const timeout = setTimeout(() => finish(new Error('The page is still loading. Use Read when it is ready.')), 30000);
    chrome.tabs.onUpdated.addListener(updated);
    chrome.tabs.onRemoved.addListener(removed);
    chrome.tabs.get(tab.id).then(current => {
      if (current.status === 'complete' && !current.pendingUrl && current.url !== 'about:blank') finish();
    }, finish);
  });
  const reply = await chrome.runtime.sendMessage({ type: 'library-read', id: item.id, tabId: tab.id, markId });
  if (!reply?.ok) throw new Error(reply?.error || 'Open Tellry on the page to resume.');
}

export function libraryActions(storage, feedback) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#sp-organize'), form = $('#sp-organize-form'), input = form.elements.namedItem('collection');
  const file = $('#sp-library-file');
  const report = e => feedback(e.message, true);
  $('#sp-organize-cancel').onclick = () => dialog.close();
  const box = $('#sp-backup'), controls = $('#sp-backup-form'), protect = $('#sp-protect');
  const password = $('#sp-password'), repeat = $('#sp-repeat'), submit = $('#sp-backup-submit');
  const error = $('#sp-backup-error');
  let pending = null, generation = 0;
  function clear() {
    generation++;
    password.value = repeat.value = error.textContent = '';
    pending = null;
    submit.disabled = protect.disabled = password.readOnly = repeat.readOnly = false;
  }
  function configure() {
    const restoring = !!pending;
    const secure = restoring || protect.checked;
    $('#sp-backup-title').textContent = restoring ? 'Unlock library backup' : 'Back up library';
    $('#sp-backup-description').hidden = $('#sp-protect-label').hidden = restoring;
    $('#sp-password-label').hidden = password.disabled = !secure;
    $('#sp-repeat-label').hidden = repeat.disabled = restoring || !secure;
    password.autocomplete = restoring ? 'current-password' : 'new-password';
    $('#sp-backup-hint').textContent = restoring ? 'Enter the password you used for this backup.' :
      secure ? 'Use at least 12 characters. Tellry cannot recover a forgotten password.' :
      'Anyone who opens this file can read your library details. Keep it private.';
    submit.textContent = restoring ? 'Unlock' : secure ? 'Download' : 'Download plain JSON';
    password.value = repeat.value = error.textContent = '';
  }
  function open(unlock) {
    clear();
    pending = unlock;
    protect.checked = true;
    configure();
    box.showModal();
    password.focus();
  }
  protect.onchange = configure;
  $('#sp-backup-cancel').onclick = () => box.close();
  box.onclose = clear;
  $('#sp-library-export').onclick = () => open(null);
  async function restore(incoming) {
    const existing = new Set((await libraryMetadata(storage)).map(item => item.id));
    const count = incoming.filter(item => !existing.has(item.id)).length;
    if (!count) return feedback('No new library items to restore.');
    if (!confirm('Add ' + count + ' new saved item(s) from this backup? Existing items stay unchanged. Offline documents need to be reopened separately. Only restore files you trust.')) return;
    const added = await restoreLibrary(storage, incoming);
    feedback(added === 1 ? 'Restored one library item.' : 'Restored ' + added + ' library items.');
  }
  controls.onsubmit = async e => {
    e.preventDefault();
    if (submit.disabled) return;
    const turn = generation;
    const unlock = pending, secure = protect.checked;
    submit.disabled = protect.disabled = password.readOnly = repeat.readOnly = true;
    error.textContent = '';
    try {
      if (unlock) {
        const items = await unlock(password.value);
        if (turn !== generation || !box.open) return;
        box.close();
        await restore(items);
        return;
      }
      if (secure && password.value !== repeat.value) throw new Error('The passwords do not match.');
      if (!secure && !confirm('Download an unencrypted JSON file with your library details?')) return;
      const items = await libraryItems(storage, { tolerateDamage: true });
      if (turn !== generation || !box.open) return;
      if (items.some(item => item.progressUnavailable) &&
          !confirm('Some saved positions are unreadable. Back up the library without those positions?')) return;
      if (turn !== generation || !box.open) return;
      const text = secure ? await encryptLibrary(items, password.value) : makeLibraryBackup(items);
      if (turn !== generation || !box.open) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      a.download = secure ? 'tellry-library-encrypted.json' : 'tellry-library.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      box.close();
    } catch (e) {
      if (!box.open && unlock) return report(e);
      if (turn !== generation || !box.open) return;
      error.textContent = e.message;
      password.focus();
      password.select();
    } finally {
      if (turn === generation) submit.disabled = protect.disabled = password.readOnly = repeat.readOnly = false;
    }
  };
  $('#sp-library-import').onclick = () => file.click();
  file.onchange = async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen) return;
    try {
      if (chosen.size > MAX_LIBRARY_FILE) throw new Error('Choose a library backup up to 3 MiB.');
      const backup = readLibraryFile(await chosen.text());
      if (backup.unlock) open(backup.unlock);
      else await restore(backup.items);
    } catch (e) { report(e); }
  };
  return item => {
    input.value = item.collection || '';
    form.onsubmit = async e => {
      e.preventDefault();
      dialog.close();
      try {
        if (!await editLibrary(storage, item.id, 'collection', { collection: input.value })) feedback('The item was removed.', true);
      } catch (e) { report(e); }
    };
    dialog.showModal();
    input.select();
  };
}
