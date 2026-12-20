// Opt-in, local only. Requires a build, Chrome with AAC, ffprobe and ffmpeg.
// Default 256 x 60 s. Allow 2 GB of scratch space in the temporary directory.
// TELLRY_BOOK_WAV optionally supplies an offline narration to repeat between cues.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { launchWithExtension, speechLikeWav, startServer, until } from './smoke-kit.mjs';

const count = Number(process.argv[2] || 256);
assert.ok(Number.isInteger(count) && count >= 2 && count <= 512);
const narration = process.env.TELLRY_BOOK_WAV;
const bundle = await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { bookAAC, supportsBookAAC } from './src/book-aac.js';
  export { bookCheckpoints } from './src/book-checkpoints.js';
  export { exportAudio, decodeToMono, EXPORT_SAMPLE_RATE } from './src/audio-export.js';
  export { createExportFile, exportDirectory, removeExportFile } from './src/export-file.js';
  export { makeBook } from './src/audiobook.js';
` }, bundle: true, globalName: 'api', write: false });
const server = await startServer({
  '/': { body: '<!doctype html><script src="/bundle.js"></script>' },
  '/bundle.js': { type: 'text/javascript', body: bundle.outputFiles[0].text },
  '/voice': { type: 'audio/wav', body: narration ? readFileSync(narration) : speechLikeWav() },
});
const dir = mkdtempSync(join(tmpdir(), 'tellry-long-book-'));
const labels = Array.from({ length: count }, (_, i) => 'Lesson ' + (i + 1) + ' — 水');
const frequencies = labels.map((_, i) => 300 + i * 10);
let chrome;
try {
  chrome = await launchWithExtension('dist');
  const page = await chrome.browser.newPage();
  await page.goto(server.origin);
  const cdp = await page.createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
  // Exercise a real Chromium OPFS quota failure in this disposable origin.
  // Never fill the drive. Only the small pre-dispatch marker should survive.
  const override = quotaSize => cdp.send('Storage.overrideQuotaForOrigin', { origin: server.origin, quotaSize });
  const used = await page.evaluate(async () => {
    const store = api.bookCheckpoints(), key = 'b'.repeat(64) + '-0';
    await store.run(await store.inspect(key, 1), checkpoint => checkpoint.mark(0));
    return (await navigator.storage.estimate()).usage;
  });
  await override(used + 65536);
  try {
    const result = await page.evaluate(async () => {
      const store = api.bookCheckpoints();
      const key = 'b'.repeat(64) + '-0';
      try {
        // Silence now fits even in this quota. Use incompressible samples.
        const noise = Float32Array.from({ length: 240000 }, () => Math.random() * 2 - 1);
        await store.run(await store.inspect(key, 1), checkpoint => checkpoint.save(0, noise, 10));
      } catch (error) {
        const state = await store.inspect(key, 1);
        return { error: error.name, saved: state.saved, pending: !!state.pending };
      }
    });
    assert.deepEqual(result, { error: 'QuotaExceededError', saved: 0, pending: true });
  } finally {
    await override();
  }
  assert.equal(await page.evaluate(async () => {
    const store = api.bookCheckpoints(), key = 'b'.repeat(64) + '-0';
    await store.run(await store.inspect(key, 1), checkpoint => checkpoint.save(0, new Float32Array(240000), 10));
    const state = await store.inspect(key, 1);
    await store.commit(key, 1);
    return state.saved === 1 && !state.pending;
  }), true);
  console.log('Quota denial preserved the pending marker. Saving succeeded after restoring the quota.');
  let heap = 0, buffers = 0;
  const sample = async n => {
    const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage');
    heap = Math.max(heap, usedSize);
    buffers = Math.max(buffers, backingStorageSize);
    if (!(n % 32) || n === count) console.log('Chapter', n, 'of', count, { usedSize, backingStorageSize });
  };
  await page.exposeFunction('sample', sample);
  console.log(chrome.version, narration ? 'offline narration' : 'synthetic bursts');
  // Keep the long export independent of the debugging protocol's call timeout.
  await page.evaluate(({ labels, frequencies }) => {
    async function run() {
      const { bookAAC, supportsBookAAC, bookCheckpoints, exportAudio, decodeToMono, EXPORT_SAMPLE_RATE: rate,
        exportDirectory, createExportFile, removeExportFile, makeBook } = api;
      if (!await supportsBookAAC()) throw new Error('This browser has no usable AAC encoder.');
      const origin = await navigator.storage.getDirectory();
      const temp = await exportDirectory();
      const store = bookCheckpoints();
      const signal = new AbortController().signal;
      const voice = await decodeToMono(await (await fetch('/voice')).blob(), rate);
      const plan = [];
      for (const [index, title] of labels.entries()) {
        const key = 'a'.repeat(64) + '-' + index;
        plan.push({ index, title, fingerprint: key, terms: 'test', progress: await store.inspect(key, 1, key) });
      }
      let file, url, firstMinute, checkpointBytes = 0, maxTempBytes = 0;
      const start = performance.now();
      // Stand in for quote messages and a speech provider only. Re-encode
      // every minute and keep the actual OPFS checkpoints until finalisation.
      const client = {
        quote: async ({ chapter: { index } }) => ({ quote: { supported: true, id: index }, identity: plan[index] }),
        async start({ id }) {
          const track = plan[id];
          const sink = await createExportFile(temp, String(id));
          const result = await store.run(track.progress, checkpoint => exportAudio({
            clips: [{ text: track.title }], encoder: bookAAC(), sink, checkpoint, signal, sampleRate: rate,
            async getClip(text, signal, choice, mark) { await mark(); return voice; },
            async decode(input) {
              const pcm = new Float32Array(rate * 60);
              for (let i = 0; i < pcm.length; i++) {
                pcm[i] = i < rate || i >= pcm.length - rate
                  ? 0.25 * Math.sin(2 * Math.PI * frequencies[id] * i / rate) : input[(i - rate) % input.length];
              }
              if (id === 0) firstMinute = pcm;
              return pcm;
            },
          }));
          if (!result.ok) throw new Error(result.message);
          if (id === 0) {
            const progress = await store.inspect(track.progress.key, 1);
            const replay = await store.run(progress, checkpoint => checkpoint.load(0));
            if (replay.length !== firstMinute.length) throw new Error('Recovery clip length changed.');
            const peak = firstMinute.reduce((max, value) => Math.max(max, Math.abs(value)), 1);
            for (let i = 0; i < replay.length; i++) {
              if (!(Math.abs(replay[i] - firstMinute[i]) <= 0.51 * peak / 32767)) throw new Error('Unexpected recovery sample.');
            }
            firstMinute = null;
          }
          file = result.file;
          url = URL.createObjectURL(file);
          maxTempBytes = Math.max(maxTempBytes, file.size);
          const folder = await (await origin.getDirectoryHandle('tellry-audiobook-v1')).getDirectoryHandle(track.progress.key);
          checkpointBytes += (await (await folder.getFileHandle('0')).getFile()).size;
          return result;
        },
        status: async () => ({ state: 'done', file: { url, bytes: file.size } }),
        async release(id) {
          URL.revokeObjectURL(url);
          await removeExportFile(temp, file.name);
          file = null;
          await window.sample(id + 1);
          return { ok: true };
        },
        async commit({ key, total }) { await store.commit(key, total); return { ok: true }; },
      };
      const result = await makeBook({ plan, client, folder: origin, metadata: { m4b: true, aac: true, title: 'Lessons' },
        source: { hasChapters: true }, report() {}, signal });
      const elapsedMs = Math.round(performance.now() - start);
      await window.sample(labels.length);
      for (const folder of [temp, await origin.getDirectoryHandle('tellry-audiobook-v1')]) {
        for await (const name of folder.keys()) throw new Error('Temporary file left behind: ' + name);
      }
      const book = await (await origin.getFileHandle(result.name)).getFile();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(book);
      link.download = book.name;
      link.click();
      return { elapsedMs, checkpointBytes, maxTempBytes, name: result.name, bytes: book.size };
    }
    run().then(summary => { window.result = summary; }, error => { window.result = { error: error.stack || String(error) }; });
  }, { labels, frequencies });
  const result = await until(() => page.evaluate(() => window.result), 'book export', { timeout: 1800000, every: 1000 });
  if (result.error) throw new Error(result.error);
  const path = join(dir, result.name);
  await until(() => statSync(path, { throwIfNoEntry: false })?.size === result.bytes, 'download', { timeout: 60000 });
  console.log({ ...result, sampledPeakJsHeap: heap, sampledPeakBackingStorage: buffers });
  const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_chapters', '-show_streams', '-show_format', path]));
  assert.equal(info.streams[0].codec_name, 'aac');
  assert.equal(info.format.tags.title, 'Lessons');
  assert.deepEqual(info.chapters.map(c => c.tags.title), labels);
  let end = 0;
  for (const chapter of info.chapters) {
    assert.equal(chapter.start, end);
    assert.ok(Math.abs(Number(chapter.end_time) - Number(chapter.start_time) - 60) < 0.1);
    end = chapter.end;
  }
  assert.ok(Math.abs(Number(info.chapters.at(-1).end_time) - Number(info.format.duration)) < 0.001);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-i', path, '-map', '0:a:0', '-f', 'null', '-']);
  const probes = new Set([count - 1, 0, Math.floor(count / 2), Math.floor(count / 2) - 1, 1]);
  for (const i of probes) {
    const chapter = info.chapters[i];
    for (const at of [Number(chapter.start_time) + 0.25, Number(chapter.end_time) - 0.75]) {
      const pcm = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-ss', String(at), '-i', path,
        '-t', '0.5', '-map', '0:a:0', '-ar', '24000', '-f', 's16le', '-']);
      assert.equal(pcm.length, 24000);
      let crossings = 0;
      for (let n = 2; n < pcm.length; n += 2) if (pcm.readInt16LE(n - 2) <= 0 && pcm.readInt16LE(n) > 0) crossings++;
      assert.ok(Math.abs(2 * crossings - frequencies[i]) <= 4, 'Wrong cue at ' + at + ' s: ' + 2 * crossings);
    }
  }
  console.log('Full decode, chapter names/times and', probes.size * 2, 'seeks passed.', info.format.duration, 'seconds.');
} finally {
  await chrome?.close();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
}
