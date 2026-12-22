import { bookName, openBookFile } from './m4b.js';
import { openZipFile, ZIP_LIMIT } from './book-zip.js';
import { BLOCK_PAUSE, EXPORT_KBPS, EXPORT_SAMPLE_RATE } from './audio-export.js';
import { CHARS_PER_MINUTE } from './export-quote.js';
import { estimatedClipBytes, retryToken, sameProgress } from './book-checkpoints.js';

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

async function inFolder(folder, metadata, track, n, total) {
  const name = trackName(track, n, total);
  const file = await existing(folder, name);
  if (await complete(file, metadata, track, n, total)) return true;
  if (file?.size) throw new Error(name + ' already exists and does not match. Choose another folder or move it first.');
  return false;
}

// Folder handles and metadata never leave this page. Price the missing clips
// only, but allow for re-encoding a whole chapter and repeating the cover.
// `metadata.download` builds one file in Chrome's own storage instead of a folder.
export async function reviewBook(plan, quote, folder, metadata) {
  const oneFile = metadata.m4b || metadata.download;
  const skipped = new Set(), uncertain = [];
  if (metadata.m4b && folder) {
    const name = bookName(metadata.title);
    if ((await existing(folder, name))?.size) throw new Error(name + ' already exists. Change the title or choose another folder.');
  }
  let saved = 0, clips = 0, characters = 0, billed = 0, output = 0, temporary = 0;
  let recordedMs = 0, recordedSeconds = 0, stored = 0, retained = 0;
  let usd = { low: 0, likely: 0, high: 0 };
  for (const [i, track] of plan.entries()) {
    if (!metadata.m4b && folder && await inFolder(folder, metadata, track, i + 1, plan.length)) {
      skipped.add(i);
      continue;
    }
    const { progress, remaining } = track;
    if (progress.damaged) throw new Error('Saved progress for chapter ' + (i + 1) +
      ' is damaged. Check any charges before deleting that chapter’s progress.');
    if (progress.pending) uncertain.push(`chapter ${i + 1}, clip ${progress.saved + 1}`);
    if (progress.related) uncertain.push(`an earlier version of chapter ${i + 1}`);
    saved += progress.saved;
    clips += progress.total - progress.saved;
    characters += remaining.characters;
    billed += remaining.billed;
    if (!remaining.usd) usd = null;
    if (usd) for (const key of Object.keys(usd)) usd[key] += remaining.usd[key];
    const seconds = (progress.samples ?? progress.bytes / 4) / EXPORT_SAMPLE_RATE;
    recordedMs += progress.ms;
    recordedSeconds += seconds;
    stored += progress.bytes;
    const newSeconds = remaining.characters * 60 / CHARS_PER_MINUTE;
    const kbps = metadata.aac ? 96 : EXPORT_KBPS;
    const duration = seconds + newSeconds + progress.total * BLOCK_PAUSE;
    const encoded = Math.ceil(duration * kbps * 125) + 1024;
    output += encoded + (metadata.m4b ? 0 : tags(metadata, track, i + 1, plan.length, encoded).size);
    const samples = estimatedClipBytes(newSeconds, progress.total - progress.saved);
    // Chrome holds one encoded chapter at a time. An M4B or ZIP is written
    // chapter by chapter, but its new recovery clips accumulate until close.
    // Previously saved clips already count towards Chrome's current usage.
    const packetTable = metadata.aac ? 4 * (1 + Math.ceil(duration * 48000 / 1024)) : 0;
    temporary = Math.max(temporary, retained + samples + encoded + packetTable);
    if (oneFile) retained += samples;
  }
  if (metadata.m4b) {
    output += Math.ceil(output * 0.02) + (metadata.cover?.size ?? 0) + 4096;
  }
  if (metadata.download) {
    if (!metadata.m4b) output += plan.length * 512; // each chapter's two ZIP headers
    if (!metadata.m4b && output > ZIP_LIMIT) throw new Error('This audiobook is too large for one ZIP file. Choose One M4B audiobook instead.');
    temporary += output;
  }
  const measured = recordedSeconds > 0 && recordedMs > 0;
  const seconds = characters * 60 / CHARS_PER_MINUTE * (measured ? recordedMs / 1000 / recordedSeconds : 1);
  const cost = clips ? { ...quote.cost, usd } : { kind: 'free', usd, basis: 'free', rate: null };
  return { skipped, uncertain, saved, stored, measured, seconds, output, temporary,
    quote: { ...quote, cost, clips, characters: quote.engine === 'elevenlabs' ? billed : characters } };
}

// The numbered MP3s of a book, tagged as they would be in a folder.
async function openBookZip(folder, metadata, plan, signal) {
  const zip = await openZipFile(folder, bookName(metadata.title, '.zip'), signal);
  let n = 0;
  return { ...zip, append(title, audio) {
    const track = plan[n++];
    return zip.append(trackName(track, n, plan.length), new Blob([tags(metadata, track, n, plan.length, audio.size), audio]));
  } };
}

// Recheck each decision after approval. A missing file or checkpoint may
// increase the approved cost, so never fall back to synthesizing it.
export async function makeBook(job) {
  const { folder, metadata, signal } = job;
  let book;
  try {
    if (metadata.m4b) book = await openBookFile(folder, metadata, signal);
    else if (metadata.download) book = await openBookZip(folder, metadata, job.plan, signal);
    return await writeChapters(job, book);
  } catch (error) {
    await book?.abort();
    if (error?.name === 'QuotaExceededError') {
      throw new Error(metadata.download ? 'The audiobook does not fit in browser storage. Free some disk space and try again.'
        : 'The audiobook does not fit in this folder. Free space or choose another folder.', { cause: error });
    }
    throw error;
  }
}

async function writeChapters({ folder, metadata, plan, source, client, signal, report, review, retry = false }, book) {
  const check = () => signal.throwIfAborted();
  const total = plan.length;
  let skipped = 0, cleanupPending = false;
  async function commit(track) {
    if (track.progress && !(await client.commit(track.progress))?.ok) cleanupPending = true;
  }
  for (let i = 0; i < total; i++) {
    check();
    const track = plan[i], n = i + 1;
    const name = trackName(track, n, total);
    if (!book && await inFolder(folder, metadata, track, n, total)) {
      if (track.progress && track.progress.saved === track.progress.total) await commit(track);
      skipped++;
      continue;
    }
    if (review?.skipped.has(i)) throw new Error('A finished chapter was removed. Check a new quote.');
    if (retryToken(track.progress) && !retry) throw new Error('A request may have been charged. Confirm before retrying.');
    report('Checking chapter ' + n + ' of ' + total + '…');
    check();
    const { quote, identity, message } = await client.quote({
      tabId: source.tabId, track: true, multilingual: source.multilingual,
      ...(source.edits && { edits: source.edits }), ...(typeof source.skipComments === 'boolean' && { skipComments: source.skipComments }),
      ...(metadata.aac && { aac: true }),
      ...(source.hasChapters && { chapter: { index: track.index, title: track.title } }),
    });
    if (!quote?.supported || identity?.fingerprint !== track.fingerprint || identity.terms !== track.terms ||
        !sameProgress(identity.progress, track.progress) || signal.aborted) {
      if (quote?.id) await client.dismiss(quote);
      check();
      throw new Error(message || 'Text, voice, price or saved progress changed. Review a new quote before continuing.');
    }
    const cancel = () => client.cancel(quote.id);
    signal.addEventListener('abort', cancel, { once: true });
    try {
      const started = await client.start(quote, retry && retryToken(track.progress));
      if (started.quote?.id) await client.dismiss(started.quote);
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
      if (book) {
        await book.append(track.title, audio);
        continue;
      }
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
      if (!await complete(await handle.getFile(), metadata, track, n, total)) throw new Error('Could not verify the saved chapter.');
      await commit(track);
    } finally {
      signal.removeEventListener('abort', cancel);
      // Release the temporary encoded chapter separately from resumable audio.
      if (!(await client.release(quote.id).catch(() => null))?.ok) cleanupPending = true;
    }
  }
  if (book) {
    report(metadata.m4b ? 'Saving chapter markers and book details…' : 'Finishing the ZIP file…');
    const name = await book.finish();
    for (const track of plan) await commit(track);
    return { name, saved: total, skipped, cleanupPending };
  }
  return { saved: total - skipped, skipped, cleanupPending };
}
