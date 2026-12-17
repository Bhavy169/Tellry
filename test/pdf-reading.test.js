import './pdf-node-runtime.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makePdf } from './pdf-fixture.js';
import { extractPdfText } from '../src/pdf-extract.js';
import { arrangePdf, PDF_DEFAULTS, PDF_ORIGINAL } from '../src/pdf-reading.js';

const text = result => result.sentences.map(s => s.text).join(' ');
const read = async pages => (await extractPdfText(makePdf(pages), { readerLayout: true })).layouts;

test('recurring margin text goes away, body text and originals stay recoverable', async () => {
  const layouts = await read([1, 2, 3].map(n => [
    [50, 764, 11, 'Mountain Journal ' + n], [50, 620, 12, 'The same refrain.'],
    [50, 590, 12, 'A unique story ' + n + '.'], [50, 35, 10, 'Publisher name'],
  ]));
  const clean = text(arrangePdf(layouts));
  assert.equal(clean.match(/same refrain/g).length, 3);
  assert.doesNotMatch(clean, /Journal|Publisher/);
  assert.match(text(arrangePdf(layouts, PDF_ORIGINAL)), /Mountain Journal 2/);
  assert.match(text(arrangePdf(layouts.slice(0, 2))), /Publisher/);
});

test('document controls skip citations, small numbered notes and references independently', async () => {
  const layouts = await read([[
    [60, 680, 12, 'Here is a result [23].'], [60, 665, 12, 'Continue.'], [60, 650, 12, 'Body.'],
    [60, 90, 8, '1. A footnote.'], [60, 78, 8, 'continuation.'],
  ], [[60, 650, 12, 'References'], [60, 620, 12, 'Smith 2023.'], [60, 570, 12, 'Appendix A'], [60, 540, 12, 'Keep this.']]]);
  const selected = change => text(arrangePdf(layouts, { ...PDF_DEFAULTS, ...change }));
  assert.match(selected({}), /\[23\].*footnote.*Smith/);
  assert.doesNotMatch(selected({ notes: true }), /footnote|continuation/);
  assert.match(selected({ citations: true }), /result\. Continue.*footnote/);
  assert.doesNotMatch(selected({ references: true }), /References|Smith/);
  assert.match(selected({ references: true }), /Appendix A.*Keep this/);
});

test('forced columns work on short pairs and preserve scanned page gaps', async () => {
  const layouts = await read([[[50, 660, 12, 'One.'], [340, 660, 12, 'Three.'],
    [50, 640, 12, 'Two.'], [340, 640, 12, 'Four.']], []]);
  const arranged = arrangePdf(layouts, { ...PDF_DEFAULTS, order: 'columns' });
  assert.equal(text(arranged), 'One. Two. Three. Four.');
  assert.deepEqual(arranged.emptyPageNumbers, [2]);
  assert.equal(text(arrangePdf(layouts, PDF_ORIGINAL)), 'One. Three. Two. Four.');
});

test('Reader can hide standalone margin sections without blanking a header-only page', async () => {
  const header = [48, 760, 11, 'Weekly Journal'];
  const columns = [0, 1, 2].flatMap(i => [
    [48, 680 - i * 15, 12, 'Left column prose.'], [320, 680 - i * 15, 12, 'Right column prose.'],
  ]);
  const layouts = await read([[header, ...columns], [header, ...columns], [header]]);
  const result = arrangePdf(layouts);
  assert.deepEqual(result.sentences.filter(s => s.text.includes('Journal')).map(s => s.page), [3]);
  assert.deepEqual(result.emptyPageNumbers, []);
  assert.equal(text(arrangePdf(layouts, PDF_ORIGINAL)).match(/Weekly Journal/g).length, 3);
});
