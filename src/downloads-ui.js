// Voice files live in the extension's Cache Storage. Only hash them on request,
// never on every settings-page visit. The worker uses the same pins and locks.
import { languageName } from './voice-catalog.js';
import { createModelDownloads, modelPacks, packForSettings, readyPackIds, suggestPack } from './model-downloads.js';

const size = (bytes) => bytes < 1000 ? `${bytes} B`
  : bytes < 1e6 ? `${Math.ceil(bytes / 1000)} KB`
  : bytes < 1e9 ? `${+(bytes / 1e6).toFixed(1)} MB` : `${+(bytes / 1e9).toFixed(1)} GB`;

export function hardwareAdvice(webGpu, memory) {
  if (memory && memory <= 4) return 'For limited memory, try Kitten TTS 2 Nano with 4-bit weights or a single Piper voice.';
  return webGpu ? 'WebGPU is available. Try Kokoro on WebGPU for English, or Piper for a smaller download.'
    : 'For CPU playback, try Kokoro on CPU for English or Piper for a smaller download.';
}

export function metered(connection) {
  return !!(connection?.saveData || connection?.metered || connection?.type === 'cellular');
}

export function mountDownloads(root, current, usePack, manager = createModelDownloads()) {
  const document = root.ownerDocument;
  const { navigator, Option } = document.defaultView;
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
  const saved = $('#saved-packs');
  const checks = $('#voice-checks');
  saved.onchange = () => { selectedByUser = true; options(); render(); };
  let snapshot, controller, retry, selectedByUser, active;
  const use = $('#download-use');
  const offer = $('#offline-offer');
  const offerButton = offer.querySelector('button');
  let ready = new Set();
  let remaining;
  let scan = 0;
  let restricted = false;

  function offerReady() {
    const { settings, webGpu } = current();
    const pack = suggestPack(settings, ready, webGpu, navigator.onLine === false);
    offer.hidden = !pack || !!controller;
    if (!pack) return;
    offer.querySelector('span').textContent = pack.label + ' is ready offline.';
    offerButton.onclick = () => choose(pack, offerButton);
  }

  async function choose(pack, button) {
    if (controller || !ready.has(pack.id)) return;
    button.disabled = true;
    try {
      if (!await usePack(pack, current().webGpu)) throw new Error();
      selectedByUser = false;
      notice.textContent = pack.label + ' selected.';
    } catch {
      const message = 'Could not select this voice. Try again.';
      notice.textContent = message;
      offer.querySelector('span').textContent = message;
    } finally {
      button.disabled = false;
    }
  }

  async function scanReady() {
    const { settings } = current();
    if (navigator.onLine !== false && !settings.onDeviceOnly && !settings.strictOffline) return;
    const mine = ++scan;
    const ids = await readyPackIds().catch(() => new Set());
    if (mine !== scan || controller || details.open) return;
    ready = ids;
    offerReady();
  }

  function network() {
    $('#download-metered').hidden = !metered(navigator.connection);
  }
  navigator.connection?.addEventListener?.('change', network);
  network();
  document.defaultView.addEventListener('online', offerReady);
  document.defaultView.addEventListener('offline', scanReady);
  document.defaultView.addEventListener('focus', () => { if (!details.open) scanReady(); });
  scanReady();

  async function storage() {
    try {
      const { quota, usage } = await navigator.storage.estimate();
      remaining = Math.max(0, quota - usage);
    } catch {
      remaining = undefined;
    }
    if (details.open) render();
  }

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
    saved.disabled = !!controller || !snapshot?.packs.some(p => p.ready || p.bytes);
    if (!controller && saved.disabled) saved.checked = false;
    for (const pack of packs) {
      if (saved.checked && !records.get(pack.id)?.bytes && !records.get(pack.id)?.ready) continue;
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
    if (select.selectedIndex < 0) select.selectedIndex = 0;
  }

  function render() {
    const pack = packs.find((p) => p.id === select.value);
    // An asynchronous refresh can beat the details toggle that fills the list.
    if (!pack) return;
    saved.disabled = !!controller || !snapshot?.packs.some(p => p.ready || p.bytes);
    const { settings } = current();
    const primary = snapshot?.packs.find(p => p.id === pack.id);
    const damaged = snapshot?.packs.filter(p => p.corrupt).length;
    const messages = [
      navigator.onLine === false ? 'Browser offline. Use a downloaded voice.' : 'Browser reports a connection. This check does not test servers.',
      settings.strictOffline ? 'Strict offline is on. New files cannot download during playback.' :
        settings.onDeviceOnly ? 'Only on-device voices can play.' : 'External voices are allowed.',
      !primary ? 'Checking the selected voice...' : primary.ready ? 'Selected voice files verified.' :
        primary.corrupt ? 'Selected voice files damaged. Choose Repair.' : 'Selected voice needs a download.',
      snapshot && (ready.size + (ready.size === 1 ? ' voice pack' : ' voice packs') + ' ready offline.' + (damaged ? ' Damaged packs: ' + damaged + '.' : '')),
      Number.isFinite(remaining) && size(remaining) + ' browser storage available.',
    ];
    checks.replaceChildren(...messages.filter(Boolean).map(message => {
      const item = document.createElement('li');
      item.textContent = message;
      return item;
    }));
    const record = snapshot?.packs.find((p) => p.id === pack.id);
    const state = $('#download-state');
    state.classList.toggle('ready', !!record?.ready);
    state.textContent = !record ? 'Not checked' : record.ready ? 'Ready offline' :
      record.corrupt ? 'Damaged files' : record.bytes ? 'Some files saved' : 'Not downloaded';
    const { webGpu } = current();
    const unsupported = !webGpu && pack.id.startsWith('kokoro:webgpu:');
    $('#download-recommendation').textContent = unsupported ? 'WebGPU unavailable. Choose the CPU version of this voice.' : hardwareAdvice(webGpu, navigator.deviceMemory);
    $('#download-size').textContent = size(pack.bytes) + ' in total' +
      (record && !record.ready ? ' · about ' + size(record.missingBytes) + ' to download' : '');
    $('#download-storage').textContent = Number.isFinite(remaining)
      ? 'About ' + size(remaining) + ' of browser storage available.' + (record?.missingBytes > remaining ? ' This download may not fit.' : '')
      : 'Browser storage estimate unavailable.';
    use.hidden = !record?.ready || unsupported;
    use.disabled = !!controller;
    use.onclick = () => choose(pack, use);
    offerReady();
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
    if (kind === 'clear' && !confirm('Remove all downloaded voice files? You may need to download them again.')) return;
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
    ++scan;
    ready = new Set(snapshot?.packs.filter((p) => p.ready).map((p) => p.id));
    controller = null;
    storage();
    cancel.hidden = progress.hidden = true;
    options();
    render();
    notice.textContent = result;
  }

  for (const event of ['online', 'offline']) document.defaultView.addEventListener(event, () => {
    if (details.open) render();
  });
  details.ontoggle = () => {
    if (controller) return;
    if (!details.open) return scanReady();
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
    const { settings, webGpu } = current();
    const limited = settings.onDeviceOnly || settings.strictOffline;
    if (limited && !restricted && !details.open) scanReady();
    restricted = limited;
    offerReady();
    if (!details.open || controller) return;
    if (active === packForSettings(settings, webGpu)?.id) return render();
    options();
    render();
  };
}
