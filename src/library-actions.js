import { libraryLink, libraryItems, editLibrary } from './library.js';
import { MAX_BACKUP_BYTES, makeLibraryBackup, parseLibraryBackup, restoreLibrary } from './library-backup.js';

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
  $('#sp-library-export').onclick = async () => {
    if (!confirm('Download a plain-text JSON file with titles, web addresses, progress, collections, bookmarks and notes? Keep it private. Offline document text and API key settings are excluded. Some private links may be omitted.')) return;
    try {
      const text = makeLibraryBackup(await libraryItems(storage));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
      a.download = 'tellry-library.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    } catch (e) { report(e); }
  };
  $('#sp-library-import').onclick = () => file.click();
  file.onchange = async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen) return;
    try {
      if (chosen.size > MAX_BACKUP_BYTES) throw new Error('Choose a library backup up to 2 MiB.');
      const incoming = parseLibraryBackup(await chosen.text());
      const existing = new Set((await libraryItems(storage)).map(item => item.id));
      const count = incoming.filter(item => !existing.has(item.id)).length;
      if (!count) return feedback('No new library items to restore.');
      if (!confirm('Add ' + count + ' new saved item(s) from this backup? Existing items stay unchanged. Offline documents need to be reopened separately. Only restore files you trust.')) return;
      const added = await restoreLibrary(storage, incoming);
      feedback(added === 1 ? 'Restored one library item.' : 'Restored ' + added + ' library items.');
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
