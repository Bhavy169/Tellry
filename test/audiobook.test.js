import test from 'node:test';
import assert from 'node:assert/strict';
import { tags, artwork, complete, makeBook, trackName } from '../src/audiobook.js';
import { createExportHandler } from '../src/export-flow.js';
import { authorizeClip } from '../src/export-authority.js';

const track = { title: 'River / road', fingerprint: 'abc', terms: 'free' };
const metadata = { title: 'Voyage', author: 'Zoë' };

test('tags preserve Unicode, chapter numbering, cover and matching resume data', async () => {
  const cover = await artwork(new Blob([Uint8Array.of(255,216,255,0)], { type: 'image/jpeg' }));
  const data = { ...metadata, cover };
  const file = new Blob([tags(data, track, 1, 12, 4), 'data']);
  assert.match(await file.text(), /ID3.*TIT2.*TALB.*Voyage.*TRCK.*1\/12.*Zoë.*APIC/s);
  assert.equal(await complete(file, data, track, 1, 12), true);
  assert.equal(await complete(file.slice(0, -1), data, track, 1, 12), false);
  assert.equal(await complete(file, data, { ...track, fingerprint: 'changed' }, 1, 12), false);
  assert.doesNotMatch(trackName(track, 1, 12), /[/]/);
  await assert.rejects(artwork(new Blob(['fake'], { type: 'image/png' })));
});

test('a changed track or price stops before Start, and existing files are protected', async () => {
  const absent = async () => { throw new DOMException('', 'NotFoundError'); };
  const job = { plan: [track], metadata, source: {}, signal: new AbortController().signal, report() {} };
  for (const identity of [{ ...track, terms: 'paid' }, { ...track, fingerprint: 'other' }]) {
    const client = { quote: async () => ({ identity, quote: { supported: true, id: 'x' } }), dismiss: async () => {} };
    await assert.rejects(makeBook({ ...job, client, folder: { getFileHandle: absent } }), /changed/);
  }
  const folder = { getFileHandle: async () => ({ getFile: async () => new Blob(['private']) }) };
  await assert.rejects(makeBook({ ...job, folder }), /already exists/);
});

test('batch and chapter quotes match, keep local routes and avoid a cloud key', async () => {
  const data = {};
  const session = { get: async () => data, set: async v => Object.assign(data,v), remove: async k => delete data[k] };
  const settings = { engine: 'openai', openai: { voice: 'nova' } };
  const getSettings = async () => settings;
  const hydrate = async s => { assert.equal(s.engine, 'kitten'); return s; };
  const priceTable = async () => ({});
  let sent;
  const handle = createExportHandler({ session, getSettings, hydrate, priceTable,
    languageStorage: { get: async () => ({ 'languageReading:fr': { voice: 'louis', rules: [{ find: 'API', replace: 'interface' }] } }) },
    sentencesFrom: async () => [
      { text: 'Bonjour API.', languageTag: 'fr', chapterTitle: 'Salut', blockIndex: 0 },
      { text: 'Hallo.', languageTag: 'de', blockIndex: 1 },
      { text: 'Next.', languageTag: 'en', chapterTitle: 'Next', blockIndex: 2 },
    ],
    toOffscreen: async msg => { sent = msg; return { started: true }; },
  });
  const request = { type: 'export-quote', multilingual: true };
  const book = await handle({ ...request, batch: true });
  assert.equal(book.quote.billing, 'none');
  assert.equal(book.plan.length, 2);
  const chapter = await handle({ ...request, track: true, chapter: book.chapters[0] });
  assert.deepEqual(chapter.identity, book.plan[0]);
  await handle({ type: 'export-start', quoteId: chapter.quote.id });
  assert.deepEqual(sent.clips.map(c => [c.text, c.choice.voice]), [['Bonjour interface.', 'louis'], ['Hallo.', 'lena']]);
  assert.equal((await authorizeClip(sent.receipt, { getSettings, hydrate, priceTable })).engine, 'kitten');
});
