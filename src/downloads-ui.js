// Voice files live in the extension's Cache Storage. Only hash them on request,
// never on every settings-page visit. The worker uses the same pins and locks.
import { languageName } from './voice-catalog.js';
import { createModelDownloads, modelPacks, packForSettings } from './model-downloads.js';

const size = (bytes) => bytes < 1000 ? `${bytes} B`
  : bytes < 1e6 ? `${Math.ceil(bytes / 1000)} KB` : `${+(bytes / 1e6).toFixed(1)} MB`;

export function mountDownloads(root, current, manager = createModelDownloads()) {
  const $ = (selector) => root.querySelector(selector);
  const details = $('details');
  const select = $('select');
  const progress = $('progress');
  const notice = $('#download-notice');
  const action = $('#download-action');
  const cancel = $('#download-cancel');
  const check = $('#download-check');
  const remove = $('#download-remove');
  const clear = $('#download-clear');
  const packs = modelPacks();
  let snapshot, controller, retry, selectedByUser, active;
  const warning = $('#cache-warning');
  const showWarning = (value) => { warning.hidden = !value; };
  chrome.storage.local.get('modelCacheWarning').then((data) => showWarning(data.modelCacheWarning)).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.modelCacheWarning) showWarning(changes.modelCacheWarning.newValue);
  });
  $('button.dismiss').onclick = () => chrome.storage.local.remove('modelCacheWarning');

  function options() {
    const selected = select.value;
    const { settings, webGpu } = current();
    active = packForSettings(settings, webGpu)?.id;
    const records = new Map(snapshot?.packs.map((p) => [p.id, p]));
    const groups = new Map();
    for (const pack of packs) {
      const heading = records.get(pack.id)?.ready ? 'Ready offline' : pack.label.split(' · ')[0];
      if (!groups.has(heading)) {
        const group = document.createElement('optgroup');
        group.label = heading;
        groups.set(heading, group);
      }
      const suffix = pack.id === active ? ' (current)' : '';
      const [, , language, weights] = pack.id.split(':');
      const label = pack.engine === 'kitten' && language
        ? pack.label.split(' · ')[0] + ' · ' + languageName(language) + ' · ' + (weights === 'int4' ? '4-bit' : '8-bit')
        : pack.label;
      groups.get(heading).append(new Option(label + suffix, pack.id));
    }
    const ready = groups.get('Ready offline');
    groups.delete('Ready offline');
    select.replaceChildren(...(ready ? [ready] : []), ...groups.values());
    select.value = (selectedByUser && selected) || active || selected || packs[0].id;
  }

  function render() {
    const pack = packs.find((p) => p.id === select.value);
    const record = snapshot?.packs.find((p) => p.id === pack.id);
    const state = $('#download-state');
    state.classList.toggle('ready', !!record?.ready);
    state.textContent = !record ? 'Not checked' : record.ready ? 'Ready offline' :
      record.corrupt ? 'Damaged files' : record.bytes ? 'Some files saved' : 'Not downloaded';
    $('#download-size').textContent = `${size(pack.bytes)} in total`;
    $('#download-total').textContent = snapshot ? `${size(snapshot.bytes)} stored` : '';
    action.textContent = retry === pack.id ? 'Retry download' : record?.corrupt ? 'Repair' :
      record?.bytes ? 'Finish download' : 'Download now';
    action.hidden = !!record?.ready;
    action.disabled = select.disabled = check.disabled = remove.disabled = clear.disabled = !!controller;
    remove.hidden = !record?.removableBytes;
    remove.textContent = `Remove · ${size(record?.removableBytes || 0)}`;
    clear.hidden = !snapshot?.bytes;
    $('#shared-note').hidden = !record?.bytes || !!record.removableBytes;
  }

  async function run(kind) {
    if (controller) return;
    const id = select.value;
    if (kind === 'clear' && !confirm('Remove all downloaded voice files? Tellry will download them again when needed.')) return;
    controller = new AbortController();
    const { signal } = controller;
    cancel.hidden = kind === 'remove' || kind === 'clear';
    progress.hidden = false;
    progress.removeAttribute('value');
    const onProgress = ({ loaded, total }) => {
      if (total) progress.value = loaded / total;
    };
    const checking = 'Checking saved files…';
    notice.textContent = kind === 'download' ? 'Downloading and checking files…' : kind === 'inspect' ? checking : 'Removing files…';
    render();
    let result = '';
    try {
      if (kind === 'download') {
        await manager.download(id, { signal, onProgress });
        retry = null;
      }
      if (kind === 'remove' || kind === 'clear') {
        await manager.remove(kind === 'clear' ? packs.map((p) => p.id) : id);
        retry = null;
        result = 'Removed. Voices already loaded can keep playing.';
      }
    } catch (error) {
      if (kind === 'download') retry = id;
      result = signal.aborted ? 'Cancelled. Completed files are kept.' :
        error.name === 'QuotaExceededError' ? 'Not enough space. Remove unused files and retry.' :
        kind === 'download' ? 'Download failed. Check your connection and available space, then retry.' :
        'Could not remove all the files. Check the list and try again.';
    }
    snapshot = null;
    if (!signal.aborted) {
      notice.textContent = checking;
      progress.removeAttribute('value');
      cancel.hidden = false;
      try {
        snapshot = await manager.inspect({ signal, onProgress });
        if (kind === 'download' && !result && !snapshot.packs.find((p) => p.id === id)?.ready) {
          result = 'The files could not be verified. Retry the download.';
          retry = id;
        }
      } catch {
        result = signal.aborted ? 'Check cancelled.' : 'Could not check saved files. Check that browser storage is available.';
      }
    }
    controller = null;
    cancel.hidden = progress.hidden = true;
    options();
    render();
    notice.textContent = result;
  }

  details.ontoggle = () => {
    if (!details.open || controller) return;
    selectedByUser = false;
    options();
    run('inspect');
  };
  select.onchange = () => { selectedByUser = true; notice.textContent = ''; render(); };
  action.onclick = () => run('download');
  check.onclick = () => run('inspect');
  cancel.onclick = () => controller?.abort();
  remove.onclick = () => run('remove');
  clear.onclick = () => run('clear');

  // Follow engine, model and device changes until the user browses another pack.
  return () => {
    if (!details.open || controller) return;
    const { settings, webGpu } = current();
    if (active === packForSettings(settings, webGpu)?.id) return;
    options();
    render();
  };
}
