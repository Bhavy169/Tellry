import test from 'node:test';
import assert from 'node:assert/strict';
import { chapterRemaining, resumeTarget, listeningTimes, playbackTime, listeningClock, passages, chapterPage, timeJump } from '../src/listening.js';

test('chapter estimates and rewind account for playback speed and document boundaries', () => {
  const times = [0, 10, 20, 30, 40];
  const chapters = [{ index: 0 }, { index: 2 }];
  assert.equal(chapterRemaining(chapters, times, 1, 12, 2), 4);
  assert.equal(chapterRemaining(chapters, times, 2, 20, 1), 20);
  assert.equal(chapterRemaining([], times, 1, 12, 1), null);
  assert.deepEqual(resumeTarget(times, 2, 1, false), { index: 1, fraction: 0.5 });
  assert.deepEqual(resumeTarget(times, 2, 1, true), { index: 1, fraction: 0 });
  assert.deepEqual(resumeTarget(times, 1, 3, false), { index: 0, fraction: 0 });
});
import { libraryId, libraryItems, libraryLink, editLibrary, libraryProgress } from '../src/library.js';
import { normalizeTranscript, transcriptWindow, MAX_TRANSCRIPT_BYTES } from '../src/transcript-store.js';
import { fingerprint } from '../src/positions.js';
import { fakeArea } from './helpers/fake-storage.js';

test('transcript follows a late sentence in a long book with absolute paragraph indexes', () => {
  const text = '\u0001'.repeat(4100) + ' Searchable text after the display limit.';
  const sentences = Array.from({ length: 50000 }, (_, i) => ({ text: i >= 44900 ? text : String(i) }));
  const paragraphs = Array.from({ length: 25000 }, (_, i) => ({ start: 2*i, end: 2*i+1 }));
  const window = transcriptWindow(sentences, paragraphs, 45000);
  const raw = { tabId: 2, source: 'reader', readingId: '3'.repeat(32), ...window };
  const transcript = normalizeTranscript(raw);
  assert.equal(transcript.readingId, raw.readingId);
  assert.equal(transcript.totalSentences, 50000);
  assert.ok(transcript.startIndex > 44000);
  assert.equal(transcript.sentences[45000 - transcript.startIndex].paragraphIndex, 22500);
  assert.ok(Buffer.byteLength(JSON.stringify(transcript)) <= MAX_TRANSCRIPT_BYTES);
  assert.equal(normalizeTranscript({ ...raw, startIndex: -1 }), null);
  assert.equal(normalizeTranscript({ ...raw, startIndex: 50000 }), null);
  assert.equal(passages(sentences, 'display limit', 45000).items[0].index, 45000);
});

test('time estimates scale with speed and clamp to the current sentence within a clip', () => {
  const times = listeningTimes([{ text: 'word '.repeat(165) }, { text: '音'.repeat(165) }]);
  assert.deepEqual([...times], [0, 60, 120]);
  assert.equal(playbackTime(times, 1, { start: 0, end: 1, duration: 100 }, 70), 84);
  assert.equal(playbackTime(times, 0, { start: 0, end: 1, duration: 100 }, 70), 60);
  assert.equal(listeningClock(3723.25), '1:02:03');
  assert.equal(listeningClock(59.8), '1:00');
  assert.deepEqual(timeJump(times, 15, 15, 2), { index: 0, fraction: .75 });
  assert.deepEqual(timeJump(times, 5, -30, 1), { index: 0, fraction: 0 });
  assert.deepEqual(timeJump(times, 15, 10, 1, true), { index: 1, fraction: 0 });
  assert.equal(timeJump(times, 110, 30, 1).index, 1);
  assert.equal(timeJump(times, 10, 25, 1), null);
});

test('literal search and chapter paging keep absolute sentence numbers without duplicates', () => {
  const list = Array.from({ length: 82 }, (_, index) => ({ index, text: index % 2 ? 'A [Note]' : 'other', title: String(index) }));
  const page = passages(list, '[NOTE]');
  assert.equal(page.items.length, 40);
  assert.equal(page.next, 81);
  assert.deepEqual(passages(list, '[note]', page.next).items, [{ index: 81, title: 'A [Note]' }]);
  assert.deepEqual(passages(list, '  ').items, []);
  assert.equal(chapterPage(list).next, 40);
  assert.equal(chapterPage(list, 40).items[0].index, 40);
  assert.equal(chapterPage(list, 80).next, undefined);
});

test('only saved documents get completion history, and bookmarks survive a restart or another read', async () => {
  const storage = fakeArea(), key = 'reader:synthetic', id = await libraryId(key);
  await libraryProgress(storage, key, true);
  assert.deepEqual(await libraryItems(storage), []);
  const doc = { title: 'My book', url: 'file:///example.epub', text: 'Not retained', note: 'Test note' };
  const mark = index => editLibrary(storage, id, 'bookmark', { ...doc, index, name: 'Test ' + index, sentence: fingerprint('Not retained') });
  await Promise.all([mark(4), mark(0), editLibrary(storage, id, 'favourite')]);
  const read = async () => (await libraryItems(storage))[0];
  const item = await read();
  assert.equal(item.url, '');
  assert.ok(item.favourite);
  assert.deepEqual(item.marks.map(m => m.index), [0, 4]);
  assert.doesNotMatch(JSON.stringify(item), /Not retained|example\.epub|reader:synthetic/);
  await libraryProgress(storage, key, true);
  assert.equal((await read()).completed, true);
  await editLibrary(storage, id, 'bookmark', { markId: item.marks[0].id, name: 'Start', note: 'Edited', index: 17 });
  assert.equal((await read()).marks[0].index, 0);
  assert.equal((await read()).marks[0].note, 'Edited');
  await libraryProgress(storage, key, false);
  assert.equal((await read()).completed, false);
  await editLibrary(storage, id, 'unmark', { markId: item.marks[1].id });
  assert.equal((await read()).marks.length, 1);
  await editLibrary(storage, id, 'remove');
  assert.equal(await editLibrary(storage, id, 'bookmark', { markId: item.marks[0].id, name: 'Late' }), false);
  assert.deepEqual(await libraryItems(storage), []);
});

test('library retains web links only, never extension pages, credentialled URLs or local paths', () => {
  for (const url of ['chrome-extension://example/reader.html', 'file:///a.txt', 'https://name@example.org', 'about:blank', 'data:,dummy']) {
    assert.equal(libraryLink(url), '');
  }
  assert.equal(libraryLink('https://example.test/book#chapter'), 'https://example.test/book#chapter');
});
