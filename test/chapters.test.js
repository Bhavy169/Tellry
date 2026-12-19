import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { chaptersOf } from '../src/chapters.js';
import { readerDocOf, renderDoc } from '../src/reader-doc.js';
import { buildSentences } from '../src/text.js';
import { pdfBlocks } from '../src/doc-formats.js';
import { pdfSentences } from '../src/pdf-text.js';

const { window } = new JSDOM('<article></article>');
globalThis.Node = window.Node;
globalThis.NodeFilter = window.NodeFilter;
globalThis.document = window.document;
const article = document.querySelector('article');
const sentences = () => buildSentences(article, { skipIncompleteLast: false });

test('article ranges find nested heading text once, at absolute sentence indexes', () => {
  article.innerHTML = '<p>Intro. More.</p><h2><em>Part one.</em>  More.</h2><p>Body.</p><h6>End</h6>';
  const items = sentences().map(({ range }) => ({ range }));
  assert.deepEqual(chaptersOf(items), [
    { index: 0, title: 'Beginning' },
    { index: 2, title: 'Part one. More.' },
    { index: 5, title: 'End' },
  ]);
});

test('all six heading levels are retained and labels are bounded', () => {
  article.innerHTML = [1, 2, 3, 4, 5, 6].map(n => `<h${n}>${'A'.repeat(200)}</h${n}>`).join('');
  const chapters = chaptersOf(sentences());
  assert.deepEqual(chapters.map(c => c.index), [0, 1, 2, 3, 4, 5]);
  assert.ok(chapters.every(c => c.title.length <= 120));
});

test('chapter labels use only the readable portions of a heading', () => {
  article.innerHTML = '<h2>Steps<span hidden>Answer</span>. <em>Next.</em><button>Copy</button></h2><p>Body.</p>' +
    '<h2>Summary<span aria-hidden="true">#</span></h2>';
  assert.deepEqual(chaptersOf(sentences()), [{ index: 0, title: 'Steps. Next.' }, { index: 3, title: 'Summary' }]);
});

function reader(blocks, title = '') {
  renderDoc(readerDocOf({ id: 'a'.repeat(32), blocks, title }), article);
  return chaptersOf(sentences());
}

test('Reader title alone and plain prose do not imply chapters', () => {
  assert.deepEqual(chaptersOf([]), []);
  assert.deepEqual(chaptersOf([{ text: 'Chapter one.' }]), []);
  assert.deepEqual(reader([{ kind: 'p', text: 'Intro.', chapter: -1 }], 'Book'), []);
});

test('Reader keeps headingless EPUB starts, with heading taking precedence at a shared start', () => {
  assert.deepEqual(reader([
    { kind: 'li', text: 'First. More.', chapter: 1 },
    { kind: 'li', text: 'Another.' },
    { kind: 'quote', text: 'Next.', chapter: 2 },
    { kind: 'h3', text: 'Finale', chapter: 3 },
  ], 'Book'), [
    { index: 0, title: 'Book' },
    { index: 1, title: 'Chapter 1' },
    { index: 4, title: 'Chapter 2' },
    { index: 5, title: 'Finale' },
  ]);
});

test('a long block needs only one ancestor lookup for its repeated sentence ranges', () => {
  let lookups = 0;
  const el = { closest() { lookups++; return null; } };
  const sentence = { range: { startContainer: { parentElement: el } } };
  assert.deepEqual(chaptersOf(Array(100_000).fill(sentence)), []);
  assert.equal(lookups, 1);
});

test('PDF starts use the actual readable page numbers, including gaps', () => {
  assert.deepEqual(reader([
    { kind: 'p', text: 'One. Two.', page: 2 },
    { kind: 'p', text: 'Three.', page: 2 },
    { kind: 'p', text: 'Four.', page: 7 },
  ]), [{ index: 0, title: 'Page 2' }, { index: 3, title: 'Page 7' }]);
});

test('explicit prose chapter labels take precedence over intermediate PDF pages', () => {
  assert.deepEqual(reader([
    { kind: 'p', text: 'Chapter I – Arrival', page: 1 },
    { kind: 'p', text: 'A cold day.', page: 2 },
    { kind: 'p', text: 'Chapter 2: Home', page: 3 },
    { kind: 'p', text: 'Chapter 3 is discussed later.', page: 4 },
  ]), [{ index: 0, title: 'Chapter I – Arrival' }, { index: 2, title: 'Chapter 2: Home' }]);
});

test('long prose without headings splits at paragraph breaks with no tiny final part', () => {
  const paragraphs = Array.from({ length: 13 }, (_, blockIndex) => ({
    text: 'word '.repeat(165), blockIndex, el: {},
  }));
  assert.deepEqual(chaptersOf(paragraphs), [{ index: 0, title: 'Part 1' }, { index: 10, title: 'Part 2' }]);
  assert.deepEqual(chaptersOf(paragraphs.slice(0, 11)), []);
});

test('a continued PDF paragraph marks the first sentence starting on the new page', () => {
  const sentences = pdfSentences([
    { page: 1, blocks: ['The river runs'] },
    { page: 2, blocks: ['through the city. Boats pass by.'] },
  ]);
  assert.deepEqual(reader(pdfBlocks({ sentences }).blocks), [
    { index: 0, title: 'Page 1' },
    { index: 1, title: 'Page 2' },
  ]);
});
