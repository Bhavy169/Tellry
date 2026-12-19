import test from 'node:test';
import assert from 'node:assert/strict';
import { bookName, openBookFile } from '../src/m4b.js';
import { createMp3Encoder } from '../src/mp3-encoder.js';
import { exportText } from '../src/export-text.js';
import { createExportHandler } from '../src/export-flow.js';

const original = [
  { text: 'Heading.', blockIndex: 0, chapterTitle: 'Start' },
  { text: 'Unwanted.', blockIndex: 1 },
  { text: 'Last.', blockIndex: 2, chapterTitle: 'End' },
];
const chapters = [{ index: 0, title: 'Start' }, { index: 2, title: 'End' }];
const edits = [{ ...chapters[0], original: 'Heading.\n\nUnwanted.', text: 'First.\nTwo.\nThree.' }];

test('drafts respect paragraph breaks and reject empty edits or changed source text', () => {
  const copy = exportText(original, chapters, edits);
  assert.equal(copy.preview[0].text, edits[0].original);
  assert.equal(copy.offsets.get(2), 3);
  assert.equal(copy.sentences[3], original[2]);
  assert.equal(new Set(copy.sentences.map(s => s.blockIndex)).size, 4);
  assert.throws(() => exportText(original, chapters, [{ ...edits[0], text: '  ' }]), /needs text/);
  assert.throws(() => exportText(original, chapters, [{ ...edits[0], original: 'Changed' }]), /source changed/);
});

test('preview includes spoken table headers and preserves language hints on unchanged paragraphs', () => {
  const items = [{ text: 'Remove.', blockIndex: 0 }, { text: 'Bonjour.', speechLabel: 'French', languageTag: 'fr', blockIndex: 1 }];
  const [section] = exportText(items, []).preview;
  assert.equal(section.text, 'Remove.\n\nFrench: Bonjour.');
  const edit = { ...section, original: section.text, text: 'French: Bonjour.' };
  assert.deepEqual(exportText(items, [], [edit]).sentences, [items[1]]);
});

test('batch identity, per-chapter recheck and speech use the same edited text', async () => {
  const data = {}, spoken = [];
  const handle = createExportHandler({
    session: { get: async () => data, set: async fields => Object.assign(data, fields), remove: async key => delete data[key] },
    getSettings: async () => ({ engine: 'kokoro', kokoro: { voice: 'af_heart' } }),
    hydrate: async s => s, priceTable: async () => ({}), sentencesFrom: async () => original,
    toOffscreen: async msg => { spoken.push(...msg.clips.map(c => c.text)); return { started: true }; },
  });
  const base = { type: 'export-quote', tabId: 41 };
  const old = await handle({ ...base, batch: true });
  const book = await handle({ ...base, edits, batch: true });
  assert.notEqual(old.plan[0].fingerprint, book.plan[0].fingerprint);
  assert.equal(old.plan[1].fingerprint, book.plan[1].fingerprint);
  for (const [i, chapter] of chapters.entries()) {
    const track = await handle({ ...base, track: true, chapter, edits });
    assert.deepEqual(track.identity, book.plan[i]);
    await handle({ type: 'export-start', quoteId: track.quote.id });
  }
  assert.deepEqual(spoken, ['First.', 'Two.', 'Three.', 'Last.']);
});

async function output(aac = false) {
  const parts = [];
  const handle = {
    file: new Blob(),
    getFile: async () => handle.file,
    createWritable: async () => ({ write: part => parts.push(part), async abort() {}, close() { handle.file = new Blob(parts); } }),
  };
  const writer = await openBookFile({ getFileHandle: async () => handle },
    { title: 'A / book', author: 'Zoë', aac, cover: new Blob(['cover'], { type: 'image/png' }) },
    new AbortController().signal);
  return { writer, handle, read: async () => Buffer.from(await handle.file.arrayBuffer()) };
}

test('M4B refuses to replace a destination changed during generation', async () => {
  const { writer, handle } = await output();
  const frame = new Uint8Array(192);
  frame.set([255, 243, 132, 196]);
  await writer.append('Chapter', new Blob([frame]));
  handle.file = new Blob(['Another book']);
  await assert.rejects(writer.finish(), /changed during export/);
  await writer.abort();
  assert.equal(await handle.file.text(), 'Another book');
});

test('M4B carries chapter samples, Nero timestamps, art and unmodified MP3 frames', async () => {
  const { writer, read } = await output();
  const enc = createMp3Encoder();
  const audio = new Blob([enc.encode(new Float32Array(24000)), enc.flush()]);
  await writer.append('Café', audio);
  await writer.append('終', audio);
  assert.equal(await writer.finish(), 'A   book.m4b');
  const bytes = await read();
  for (const marker of ['ftypM4B ', 'chap', 'chpl', 'Zoë', 'cover', 'Café', '終']) assert.ok(bytes.includes(marker));
  const nero = bytes.indexOf('chpl') + 12;
  assert.equal(bytes[nero], 2);
  assert.equal(bytes.readBigUInt64BE(nero + 1), 0n);
  assert.equal(Number(bytes.readBigUInt64BE(nero + 10 + Buffer.byteLength('Café'))), audio.size / 192 * 240000);
  assert.deepEqual(bytes.subarray(36, 36 + audio.size), Buffer.from(await audio.arrayBuffer()));
  assert.equal(bookName('CON'), 'Audiobook.m4b');
});

test('AAC packet sizes move into stsz and the decoder descriptor includes its length', async () => {
  const { writer, read } = await output(true);
  await assert.rejects(writer.append('Broken', new Blob([new Uint8Array(8)])), /Incomplete/);
  const trailer = Buffer.alloc(12);
  [3, 5, 2].forEach((value, i) => trailer.writeUInt32BE(value, i * 4));
  await writer.append('Only', new Blob(['abcdefgh', trailer]));
  await writer.finish();
  const data = await read();
  assert.ok(data.includes(Buffer.from([5, 2, 0x11, 0x88, 6, 1, 2])));
  assert.equal(data.readUInt32BE(data.indexOf('stsz') + 12), 2);
  assert.equal(data.readUInt32BE(data.indexOf('stsz') + 16), 3);
  assert.equal(data.readUInt32BE(data.indexOf('stsz') + 20), 5);
});

test('long chapter lists retain all markers in the text track without truncating chpl', async () => {
  const { writer, read } = await output();
  const frame = new Uint8Array(192);
  frame.set([255, 243, 132, 196]);
  for (let i = 1; i <= 256; i++) await writer.append('Chapter ' + i, new Blob([frame]));
  await writer.finish();
  const data = await read();
  assert.ok(data.includes('Chapter 256'));
  assert.ok(!data.includes('chpl'));
  assert.equal(data.readUInt32BE(data.lastIndexOf('stts') + 8), 256);
});
