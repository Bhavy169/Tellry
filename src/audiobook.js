// ID3v2.4. Keep the audio file on disk, even while adding the tags.
const utf8 = value => new TextEncoder().encode(value);
const size = n => Uint8Array.of(n >> 21 & 127, n >> 14 & 127, n >> 7 & 127, n & 127);
function frame(id, data) {
  return new Blob([id, size(data.size), Uint8Array.of(0, 0), data]);
}
const field = (id, text) => frame(id, new Blob([Uint8Array.of(3), utf8(text)]));

export function tags({ title, author, cover }, track, number, total, bytes) {
  const frames = [field('TIT2', track.title), field('TALB', title), field('TRCK', number + '/' + total),
    field('TXXX', 'Tellry\0' + track.fingerprint + '/' + bytes)];
  if (author) frames.push(field('TPE1', author));
  if (cover) frames.push(frame('APIC', new Blob([Uint8Array.of(3), cover.type, Uint8Array.of(0, 3, 0), cover])));
  const data = new Blob(frames);
  return new Blob(['ID3', Uint8Array.of(4, 0, 0), size(data.size), data]);
}

export function trackName(track, number, total) {
  const name = Array.from(track.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim()).slice(0, 55).join('');
  return String(number).padStart(Math.max(2, String(total).length), '0') + ' - ' + (name || 'Chapter') + '.mp3';
}

async function existing(folder, name) {
  try { return await (await folder.getFileHandle(name)).getFile(); }
  catch (error) { if (error.name === 'NotFoundError') return null; throw error; }
}

export async function complete(file, metadata, track, number, total) {
  if (!file?.size) return false;
  const header = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  const offset = 10 + header.slice(6).reduce((s, b) => s * 128 + b, 0);
  const expected = tags(metadata, track, number, total, file.size - offset);
  if (offset !== expected.size || offset >= file.size) return false;
  const bytes = new Uint8Array(await file.slice(0, offset).arrayBuffer());
  const match = new Uint8Array(await expected.arrayBuffer());
  return bytes.every((b, i) => b === match[i]);
}

export async function artwork(file) {
  if (!file) return null;
  const png = file.type === 'image/png';
  const sig = png ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  if ((!png && file.type !== 'image/jpeg') || file.size > 2 * 1024 * 1024 || sig.some((b, i) => b !== bytes[i])) {
    throw new Error('Choose a JPEG or PNG cover up to 2 MB.');
  }
  return file;
}

// The folder is chosen afresh on every run. A completed track is its own
// checkpoint. A different file at that path must never be overwritten.
export async function makeBook({ folder, metadata, plan, source, client, signal, report }) {
  const check = () => signal.throwIfAborted();
  const total = plan.length;
  let skipped = 0;
  for (let i = 0; i < total; i++) {
    check();
    const track = plan[i], n = i + 1;
    const name = trackName(track, n, total);
    const file = await existing(folder, name);
    if (await complete(file, metadata, track, n, total)) { skipped++; continue; }
    if (file?.size) throw new Error(name + ' already exists and does not match. Choose another folder or move it first.');
    report('Checking chapter ' + n + ' of ' + total + '…');
    check();
    const { quote, identity, message } = await client.quote({
      tabId: source.tabId, track: true, multilingual: source.multilingual,
      ...(source.hasChapters && { chapter: { index: track.index, title: track.title } }),
    });
    if (!quote?.supported || identity?.fingerprint !== track.fingerprint || identity.terms !== track.terms || signal.aborted) {
      if (quote?.id) await client.dismiss(quote);
      check();
      throw new Error(message || 'Text, voice or price changed. Review a new quote before continuing.');
    }
    const cancel = () => client.cancel(quote.id);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const started = await client.start(quote);
      if (!started.ok) throw new Error(started.message || 'Could not start chapter ' + n + '. Check your voice and quote again.');
      let result;
      do {
        check();
        result = await client.status(quote.id);
        if (result.state !== 'running') break;
        report('Chapter ' + n + ' of ' + total + ' · ' + result.completed + ' of ' + result.total + ' clips');
        await new Promise(resolve => setTimeout(resolve, 500));
      } while (true);
      check();
      if (result.state !== 'done' || !result.file?.url) throw new Error(result.message || 'Chapter ' + n + ' did not finish. Check the voice and spending limit.');
      const response = await fetch(result.file.url, { signal });
      if (!response.ok) throw new Error('The temporary audio is unavailable.');
      const audio = await response.blob();
      if (!audio.size || audio.size !== result.file.bytes) throw new Error('Incomplete audio. Try the chapter again.');
      const handle = await folder.getFileHandle(name, { create: true });
      const writer = await handle.createWritable({ mode: 'exclusive' });
      try {
        if ((await handle.getFile()).size) throw new Error(name + ' already exists.');
        check();
        await writer.write(tags(metadata, track, n, total, audio.size));
        await writer.write(audio);
        check();
        await writer.close();
      } catch (e) { await writer.abort().catch(() => {}); throw e; }
    } finally {
      signal.removeEventListener('abort', cancel);
      // The chapter is either saved or will be made from scratch next time.
      // Drop the temporary result without masking the original failure.
      await client.release(quote.id).catch(() => {});
    }
  }
  return { saved: total - skipped, skipped };
}
