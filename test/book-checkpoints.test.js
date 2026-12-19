import test from 'node:test';
import assert from 'node:assert/strict';
import { bookCheckpoints, BOOK_TTL, retryToken } from '../src/book-checkpoints.js';
import { memoryValue } from '../src/idb-kv.js';
import { createExportHandler } from '../src/export-flow.js';
import { createExportRunner } from '../src/export-runner.js';
import { createMessageExportClient } from '../src/export-client.js';
import { makeBook, reviewBook, trackName } from '../src/audiobook.js';

// OPFS-like snapshots and atomic close. The root and the device key are the
// only state handed across a simulated full Chrome restart.
function directory() {
  const items = new Map();
  const missing = () => { throw new DOMException('Missing', 'NotFoundError'); };
  return {
    kind: 'directory', items,
    keys: () => items.keys(), entries: () => items.entries(), values: () => items.values(),
    async getDirectoryHandle(name, { create } = {}) {
      if (create && !items.has(name)) items.set(name, directory());
      return items.get(name) ?? missing();
    },
    async getFileHandle(name, { create } = {}) {
      if (create && !items.has(name)) {
        const handle = {
          kind: 'file', file: new File([], name),
          getFile: async () => handle.file,
          async createWritable() {
            const parts = [];
            return {
              async write(part) { parts.push(part); },
              async close() { handle.file = new File(parts, name); },
              async abort() {},
            };
          },
        };
        items.set(name, handle);
      }
      return items.get(name) ?? missing();
    },
    async removeEntry(name) { if (!items.delete(name)) missing(); },
  };
}
function profile() {
  const root = directory();
  let held = false;
  const locks = {
    async request(name, options, fn) {
      if (held) return fn(null);
      held = true;
      try { return await fn({ name }); } finally { held = false; }
    },
  };
  return { root, locks, storage: { getDirectory: async () => root }, device: memoryValue() };
}
const metadata = { title: 'Local title', author: 'Author' };
const texts = ['One secret.', 'Two 🌟.', 'Three.'];
const source = { tabId: 7 };
function restart(profile, { fail, encoderFails, locked, voice = 'sarah', sentences = texts, rate = 1, frame = new Blob(['mp3']) } = {}) {
  const checkpoints = bookCheckpoints(profile);
  const asked = [], encoded = [], data = {};
  const runner = createExportRunner({
    checkpoints, folder: Promise.resolve({}), removeFile: async () => {},
    createSink: async () => ({
      name: 'test', write: async () => {}, discard: async () => {},
      close: async () => ({ file: frame, bytes: frame.size }),
    }),
    getClip: async (job, text, signal, choice, mark) => {
      await mark();
      asked.push(text);
      if (text === fail) throw new Error('Lost response');
      return text;
    },
    decode: async text => new Float32Array(24000).fill(texts.indexOf(text) + 1),
    makeEncoder: () => ({
      async encode(samples) {
        encoded.push(samples.at(-1));
        if (encoderFails && encoded.length === 3) throw new Error('Worker stopped');
        return new Uint8Array(1);
      },
      flush: async () => new Uint8Array(1),
    }),
    urls: { create: file => URL.createObjectURL(file), revoke: url => URL.revokeObjectURL(url) },
    announce() {}, sampleRate: 24000, setTimer: () => 0,
  });
  const handle = createExportHandler({
    session: { get: async () => data, set: async v => Object.assign(data, v), remove: async k => delete data[k] },
    checkpoints,
    getSettings: async () => ({ engine: 'elevenlabs', elevenlabs: { model: 'demo', voice, apiKey: 'test-only' } }),
    hydrate: async settings => { if (locked) throw Object.assign(new Error('Locked'), { code: 'locked' }); return settings; },
    priceTable: async () => ({ elevenlabs: { demo: { prices: [{ per1kCharacters: rate }] } } }),
    sentencesFrom: async () => sentences.map((text, blockIndex) => typeof text === 'string' ? { text, blockIndex } : { blockIndex, ...text }),
    toOffscreen: async msg => {
      if (msg.cmd === 'export-start') return runner.start(msg);
      if (msg.cmd === 'export-status') { await runner.running?.done; return runner.status(msg.exportId); }
      if (msg.cmd === 'export-release') return runner.release(msg.exportId);
      assert.fail(msg.cmd);
    },
  });
  const client = createMessageExportClient({ runtime: { sendMessage: handle } });
  const batch = async folder => {
    const { quote, plan } = await client.quote({ ...source, batch: true });
    const review = await reviewBook(plan, quote, folder, metadata);
    return { plan, review, client, source, folder, metadata, signal: new AbortController().signal, report() {} };
  };
  return { checkpoints, asked, encoded, handle, batch, client };
}

for (const stop of ['append', 'close', 'conflict']) test('M4B recovers from ' + stop + ' without repeating saved speech', async () => {
  const disk = profile(), folder = directory();
  const samples = new Uint8Array(192);
  samples.set([255, 243, 132, 196]);
  const options = { frame: new Blob([samples]), sentences: [{ text: 'First.', chapterTitle: 'First' }, { text: 'Last.', chapterTitle: 'Last' }] };
  const details = { ...metadata, m4b: true };
  const job = async app => {
    const { plan, quote } = await app.client.quote({ ...source, batch: true });
    const review = await reviewBook(plan, quote, folder, details);
    return { plan, review, metadata: details, source: { ...source, hasChapters: true }, folder, client: app.client,
      signal: new AbortController().signal, report() {} };
  };
  const first = restart(disk, options);
  const handle = await folder.getFileHandle('Local title.m4b', { create: true });
  const open = handle.createWritable;
  const full = () => { throw new DOMException('No space', 'QuotaExceededError'); };
  let aborted = false;
  handle.createWritable = async () => {
    const writer = await open();
    let writes = 0;
    return { ...writer,
      async write(part) {
        if (++writes === 2) {
          if (stop === 'append') full();
          if (stop === 'conflict') handle.file = new File(['other'], handle.file.name);
        }
        await writer.write(part);
      },
      async close() { if (stop === 'close') full(); await writer.close(); },
      async abort() { aborted = true; },
    };
  };
  await assert.rejects(makeBook(await job(first)), stop === 'conflict' ? /changed during/ : /Free space/);
  assert.equal(aborted, true);
  const saved = stop === 'append' ? 1 : 2;
  assert.deepEqual(first.asked, ['First.', 'Last.'].slice(0, saved));
  assert.equal(await handle.file.text(), stop === 'conflict' ? 'other' : '');
  if (stop === 'conflict') folder.items.delete('Local title.m4b'); // user moves their file away
  handle.createWritable = open;
  const second = restart(disk, { ...options, locked: saved === 2 });
  const retry = await job(second);
  assert.equal(retry.review.saved, saved);
  assert.equal(retry.review.quote.clips, 2 - saved);
  assert.equal((await makeBook(retry)).saved, 2);
  assert.deepEqual(second.asked, ['First.', 'Last.'].slice(saved));
  const finished = await folder.getFileHandle('Local title.m4b');
  assert.match(await finished.file.slice(0, 12).text(), /ftypM4B /);
  for (const track of retry.plan) assert.equal((await second.checkpoints.inspect(track.progress.key, 1)).saved, 0);
  await assert.rejects(job(second), /already exists/);
});

test('editing later paragraphs cannot hide a pending charge or reuse consent for a different attempt', async () => {
  const disk = profile(), folder = directory();
  const first = restart(disk, { fail: texts[0] });
  await assert.rejects(makeBook(await first.batch(folder)), /Lost response/);
  const edit = last => ({ ...source, edits: [{ index: 0, title: 'Entire document',
    original: texts.join('\n\n'), text: [...texts.slice(0, 2), last].join('\n\n') }] });
  const second = restart(disk, { fail: texts[0] });
  const changed = edit('New ending.');
  const batch = await second.client.quote({ ...changed, batch: true });
  const review = await reviewBook(batch.plan, batch.quote, folder, metadata);
  assert.deepEqual(review.uncertain, ['an earlier version of chapter 1']);
  assert.equal(review.saved, 0);
  const job = { ...batch, review, source: changed, client: second.client, folder, metadata,
    signal: new AbortController().signal, report() {} };
  await assert.rejects(makeBook(job), /charged/);
  const track = await second.client.quote({ ...changed, track: true });
  for (const retry of [undefined, 'old']) {
    await assert.rejects(second.handle({ type: 'export-start', quoteId: track.quote.id, retry }), { code: 'charge-uncertain' });
  }
  assert.deepEqual(second.asked, []);
  await assert.rejects(makeBook({ ...job, retry: true }), /Lost response/);
  const third = restart(disk);
  const revised = await third.client.quote({ ...edit('Another ending.'), track: true });
  assert.ok(revised.identity.progress.related);
  const old = retryToken(track.identity.progress);
  assert.notEqual(old, retryToken(revised.identity.progress));
  await assert.rejects(third.handle({ type: 'export-start', quoteId: revised.quote.id, retry: old }), { code: 'charge-uncertain' });
  const other = restart(disk);
  await other.client.clearBookProgress((await other.batch(folder)).plan[0].progress);
  await assert.rejects(third.handle({ type: 'export-start', quoteId: revised.quote.id,
    retry: retryToken(revised.identity.progress) }), { code: 'checkpoint-changed' });
  assert.ok((await third.batch(folder)).plan[0].progress.related, 'edited warning survives returning to the original');
  assert.equal((await restart(disk, { voice: 'other' }).batch(folder)).review.uncertain.length, 0);
  assert.deepEqual(third.asked, []);
});

test('restart after lost reply: quote just the rest, require fresh retry consent and replay the saved PCM', async () => {
  const disk = profile(), folder = directory();
  const first = restart(disk, { fail: texts[1] });
  const original = await first.batch(folder);
  await assert.rejects(makeBook(original), /Lost response/);
  assert.deepEqual(first.asked, texts.slice(0, 2));
  const second = restart(disk);
  const job = await second.batch(folder);
  const { review, plan: [track] } = job;
  assert.equal(review.saved, 1);
  assert.equal(review.quote.clips, 2);
  assert.equal(review.quote.characters, 12);
  assert.equal(review.quote.cost.usd.likely, 0.012);
  assert.ok(review.output > 0 && review.temporary > review.output && review.seconds > 0);
  assert.deepEqual(review.uncertain, ['chapter 1, clip 2']);
  assert.doesNotMatch(JSON.stringify(track), /One secret|test-only/);
  await assert.rejects(makeBook(job), /may have been charged/);
  const { quote } = await second.client.quote({ ...source, track: true });
  for (const retry of [undefined, 'outdated']) {
    await assert.rejects(second.handle({ type: 'export-start', quoteId: quote.id, retry }), { code: 'charge-uncertain' });
  }
  assert.deepEqual(second.asked, []);
  assert.deepEqual(await makeBook({ ...job, retry: true }), { saved: 1, skipped: 0, cleanupPending: false });
  assert.deepEqual(second.asked, texts.slice(1));
  assert.deepEqual(second.encoded, [1, 2, 3]);
  assert.equal((await second.checkpoints.inspect(track.progress.key, 3)).saved, 0);
  const done = await second.batch(folder);
  assert.equal(done.review.quote.cost.kind, 'free');
  assert.equal(done.review.output + done.review.temporary + done.review.seconds, 0);
  assert.equal((await makeBook(done)).skipped, 1);
  folder.items.delete(trackName(track, 1, 1));
  await assert.rejects(makeBook(done), /removed/);
});

test('failed encoding preserves all clips, changed source, pricing or voice cannot silently use the old approval', async () => {
  const disk = profile(), folder = directory();
  const first = restart(disk, { encoderFails: true });
  await assert.rejects(makeBook(await first.batch(folder)), /encoder failed/);
  const second = restart(disk, { locked: true });
  const job = await second.batch(folder);
  assert.equal(job.review.saved, 3);
  assert.equal(job.review.quote.cost.kind, 'free');
  assert.equal(job.review.seconds, 0);
  for (const change of [{ voice: 'other' }, { sentences: ['New text.', ...texts.slice(1)] }, { rate: 2 }]) {
    const different = restart(disk, change);
    if (!change.rate) assert.equal((await different.batch(folder)).review.saved, 0);
    await assert.rejects(makeBook({ ...job, client: different.client }), /changed/);
    assert.equal(different.asked.length, 0);
  }
  assert.equal((await makeBook(job)).saved, 1);
  assert.deepEqual(second.asked, []);
  assert.deepEqual(second.encoded, [1, 2, 3]);
});

test('encrypted audio, failed decryption, lost key and deleted progress never silently cause a new request', async () => {
  const disk = profile(), folder = directory();
  const first = restart(disk, { fail: texts[1] });
  await assert.rejects(makeBook(await first.batch(folder)));
  const second = restart(disk);
  const job = await second.batch(folder);
  const track = disk.root.items.values().next().value.items.get(job.plan[0].progress.key);
  const handle = track.items.get('0');
  const original = handle.file;
  const bytes = new Uint8Array(await original.arrayBuffer());
  assert.equal((await disk.device.get()).extractable, false);
  assert.equal(Buffer.from(bytes).includes(Buffer.from(new Float32Array(100).fill(1).buffer)), false);
  bytes[bytes.length - 1] ^= 1;
  handle.file = new File([bytes], '0');
  await assert.rejects(makeBook({ ...job, retry: true }), /damaged/);
  handle.file = original;
  await disk.device.set(undefined);
  await assert.rejects(makeBook({ ...job, retry: true }), /damaged/);
  const { quote } = await second.client.quote({ ...source, track: true });
  await second.client.clearBookProgress();
  await assert.rejects(second.handle({ type: 'export-start', quoteId: quote.id, retry: job.plan[0].progress.pending }),
    { code: 'checkpoint-changed' });
  await assert.rejects(makeBook({ ...job, retry: true }), /changed/);
  assert.deepEqual(second.asked, []);
});

test('aging and manual deletion respect the active lock and only touch audiobook storage', async () => {
  const disk = profile(), key = 'a'.repeat(64) + '-0';
  const unrelated = await disk.root.getDirectoryHandle('music', { create: true });
  const store = bookCheckpoints(disk);
  const empty = await store.inspect(key, 2);
  await store.run(empty, async checkpoint => {
    await checkpoint.save(0, Float32Array.of(1, 2), 23);
    await assert.rejects(store.clear(true), { code: 'busy' });
    await checkpoint.mark(1);
  });
  await assert.rejects(store.run(empty, () => assert.fail()), { code: 'checkpoint-changed' });
  const expiry = await store.clear();
  assert.ok(expiry > Date.now() + BOOK_TTL - 60_000);
  assert.equal((await store.inspect(key, 2)).saved, 1);
  assert.equal(await bookCheckpoints({ ...disk, now: () => Date.now() + BOOK_TTL + 1 }).clear(), undefined);
  assert.deepEqual(await store.inspect(key, 2), empty);
  assert.equal(disk.root.items.get('music'), unrelated);
});

test('no request if writing the marker fails, no lost warning if audio storage fails after dispatch', async () => {
  for (const failAt of [1, 2]) {
    const disk = profile(), folder = directory();
    const run = restart(disk);
    const job = await run.batch(folder);
    const root = await disk.root.getDirectoryHandle('tellry-audiobook-v1', { create: true });
    const track = await root.getDirectoryHandle(job.plan[0].progress.key, { create: true });
    let writes = 0;
    const open = track.getFileHandle;
    track.getFileHandle = async (...args) => {
      const file = await open(...args);
      return { ...file, async createWritable() {
        if (++writes === failAt) throw new DOMException('No space', 'QuotaExceededError');
        return file.createWritable();
      } };
    };
    await assert.rejects(makeBook(job), /Chrome ran out of space/);
    assert.equal(run.asked.length, failAt - 1);
    const after = await restart(disk).batch(folder);
    assert.equal(after.review.uncertain.length, 1);
    await assert.rejects(makeBook(after), /charged/);
    assert.equal((await makeBook({ ...after, retry: true })).saved, 1);
  }
});

test('moving a chapter by one sentence preserves its saved audio and uncertain request', async () => {
  const disk = profile();
  const chapters = [{ chapterTitle: 'Start', text: 'First.' }, { chapterTitle: 'Next', text: texts[0] }, ...texts.slice(1)];
  const first = restart(disk, { sentences: chapters });
  const { plan } = await first.client.quote({ ...source, batch: true });
  const progress = plan[1].progress;
  await first.checkpoints.run(progress, async storage => {
    await storage.mark(0);
    await storage.save(0, new Float32Array(100), 100);
    await storage.mark(1);
  });
  chapters.splice(1, 0, 'Inserted sentence.');
  const second = restart(disk, { sentences: chapters });
  const next = await second.client.quote({ ...source, batch: true });
  const moved = next.plan[1].progress;
  assert.equal(moved.key, progress.key);
  assert.equal(moved.saved, 1);
  assert.ok(moved.pending);
  const track = await second.client.quote({ ...source, track: true, chapter: next.chapters[1] });
  assert.deepEqual(track.identity.progress, moved);
});

test('a damaged chapter can be skipped if finished or removed without clearing other warnings', async () => {
  const disk = profile(), folder = directory();
  const app = restart(disk);
  const done = await app.batch(folder);
  await makeBook(done);
  const broken = done.plan[0].progress;
  const other = await app.checkpoints.inspect('f'.repeat(64) + '-5', 2);
  for (const state of [broken, other]) await app.checkpoints.run(state, storage => storage.mark(0));
  const root = disk.root.items.values().next().value;
  root.items.get(broken.key).items.get('0').file = new File(['damaged'], '0');
  const saved = await app.batch(folder);
  assert.equal(saved.review.skipped.size, 1);
  await assert.rejects(app.batch(directory()), /chapter 1 is damaged/);
  assert.equal((await app.client.clearBookProgress(saved.plan[0].progress)).ok, true);
  assert.ok((await app.checkpoints.inspect(other.key, 2)).pending);
  assert.equal((await app.batch(directory())).review.quote.clips, 3);
});
