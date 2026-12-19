import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { automaticText } from '../src/reading-scope.js';
import { sentencesOf } from '../src/text.js';
import { readerBlocks } from '../src/reader-doc.js';
import { applySpeechRulesToChunkMapped, locateInSpokenChunk } from '../src/speech-rules.js';

function article(t, body, settings) {
  const { window } = new JSDOM('<article>' + body + '</article>', { url: 'https://reading.test/post' });
  t.after(() => window.close());
  return automaticText(window.document, window.location, null, settings);
}

test('spoken labels use visible table headers without shifting word positions or changing the cell', t => {
  const { blocks, options } = article(t, '<table><tr><th>Place</th><th>Price</th><th hidden>Hidden</th></tr>' +
    '<tr><th scope="row">Paris</th><td>Five euros.</td><td>Other.</td></tr></table>', { tableLabels: true });
  const list = sentencesOf(blocks, options);
  const i = list.findIndex(s => s.text === 'Five euros.');
  assert.ok(i >= 0);
  const chunk = applySpeechRulesToChunkMapped(list, i, i);
  assert.equal(chunk.text, 'Paris, Price: Five euros.');
  assert.equal(list[i].range.toString(), 'Five euros.');
  assert.equal(locateInSpokenChunk(chunk, 0, 5), null);
  const start = chunk.text.indexOf('Five');
  assert.deepEqual(locateInSpokenChunk(chunk, start, start + 4), { sentence: i, start: 0, end: 4 });
  const reader = readerBlocks(blocks).blocks;
  assert.ok(reader.some(b => b.text === chunk.text));
  assert.ok(!JSON.stringify(reader).includes('Hidden'));
});

test('spanning cells do not acquire a guessed header', t => {
  const { blocks } = article(t, '<table><tr><th>A</th><th>B</th></tr><tr><td colspan="2">Both.</td></tr></table>', { tableLabels: true });
  assert.ok(blocks.some(b => b.text === 'Both.'));
  assert.ok(blocks.every(b => !b.speechLabel));
});

test('lessons keep inline code, visible values and transcripts without control text or hidden answers', t => {
  const html = '<p>Call <code>run()</code> now.</p><code style="display:block">Example.</code>' +
    '<div style="content-visibility:hidden">Answer.</div><div style="opacity:0"><p>Duplicate.</p></div>' +
    '<video>Fallback.</video><div role="button">Play</div><span role="slider">0:00</span>' +
    '<p style="opacity:.5">Transcript.</p><table><tr><th>Size<span style="opacity:0">Sort</span></th></tr>' +
    '<tr><td>Small.</td></tr></table>';
  const { blocks } = article(t, html, { tableLabels: true });
  assert.deepEqual(blocks.map(b => b.text), ['Call run() now.', 'Transcript.', 'Size', 'Small.']);
  assert.equal(blocks.at(-1).speechLabel, 'Size');
  assert.ok(article(t, html, { readCodeBlocks: true }).blocks.some(b => b.text === 'Example.'));
});

test('filters keep ordinary prose and only suppress repeated headings, marked notes and formulas', t => {
  const html = '<h2>Journal</h2><p>Journal</p>'.repeat(3) +
    '<p>Read this.</p><pre>Example code.</pre><div class="katex">Formula</div>' +
    '<div role="doc-endnotes">A note.</div><ol class="references"><li>References here.</li></ol>';
  const filtered = article(t, html, { skipNotes: true, skipRepeatedHeaders: true });
  assert.deepEqual(filtered.blocks.map(b => b.text), ['Journal', 'Journal', 'Journal', 'Journal', 'Read this.']);
  const all = article(t, html, { readMath: true, readCodeBlocks: true }).blocks.map(b => b.text);
  for (const text of ['A note.', 'References here.', 'Formula', 'Example code.']) assert.ok(all.includes(text), text);
  assert.equal(all.filter(b => b === 'Journal').length, 6);
});
