import './pdf-node-runtime.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { isPdfUrl, pageBlocks, pageLines, parsePageRange, pdfSentences } from '../src/pdf-text.js';
import { extractPdfText, fetchPdf } from '../src/pdf-extract.js';
import { chunkEnd, chunkText } from '../src/chunks.js';
import { makePdf } from './pdf-fixture.js';

// A text item as PDF.js gives it.
const item = (str, x, y, { size = 12, width = str.length * size * 0.5, eol = false } = {}) => ({ str, transform: [size, 0, 0, size, x, y], width, height: size, hasEOL: eol });

test('PDF addresses are recognized by their path', () => {
  assert.equal(isPdfUrl('https://example.com/papers/a.PDF?download=1'), true);
  assert.equal(isPdfUrl('https://example.com/pdf/viewer'), false);
  assert.equal(isPdfUrl('not a url'), false);
});

test('page ranges: single pages, ranges, open ends, all, in order and once each', () => {
  assert.deepEqual(parsePageRange('', 4), [1, 2, 3, 4]);
  assert.deepEqual(parsePageRange('all', 3), [1, 2, 3]);
  assert.deepEqual(parsePageRange('3, 1-2, 2', 5), [1, 2, 3]);
  assert.deepEqual(parsePageRange('4-', 6), [4, 5, 6]);
  assert.deepEqual(parsePageRange('-2', 6), [1, 2]);
  assert.deepEqual(parsePageRange('2–3', 6), [2, 3], 'an en dash works too');
  assert.throws(() => parsePageRange('0', 5), RangeError);
  assert.throws(() => parsePageRange('7', 5), /There's no page 7: the PDF has 5/);
  assert.throws(() => parsePageRange('4-2', 5), /runs backwards/);
  assert.throws(() => parsePageRange('two', 5), /isn't a page number/);
  assert.throws(() => parsePageRange(',', 5), /No pages/);
  assert.throws(() => parsePageRange('1', 0), /no pages/);
});

test('page ranges by printed label', () => {
  const labels = ['i', 'ii', '1', '2', 'A-1'];
  assert.deepEqual(parsePageRange('ii-2', 5, { labels, by: 'label' }), [2, 3, 4]);
  assert.deepEqual(parsePageRange('1', 5, { labels, by: 'label' }), [3], 'label 1 is the third page');
  assert.deepEqual(parsePageRange('A-1', 5, { labels, by: 'label' }), [5], 'a label with a dash is not a range');
  assert.throws(() => parsePageRange('iii', 5, { labels, by: 'label' }), /no page labelled "iii"/);
  assert.deepEqual(parsePageRange('1', 5, { labels }), [1], 'by place unless asked');
});

test('lines join pieces on one baseline, with spaces only where there is a gap', () => {
  const lines = pageLines([
    item('Hel', 72, 700, { width: 18 }), item('lo', 90, 700, { width: 12 }), item('world', 106, 700),
    item('Next line', 72, 686),
    { type: 'beginMarkedContent' },
  ]);
  assert.deepEqual(lines.map((l) => l.text), ['Hello world', 'Next line']);
});

test('paragraphs come from gaps between lines; hyphenated words and page numbers are mended', () => {
  const blocks = pageBlocks([
    item('The first paragraph has an exam-', 72, 700),
    item('ple of hyphenation across lines.', 72, 686),
    item('A second paragraph starts after', 72, 650),
    item('a larger gap. It has two sentences.', 72, 636),
    item('7', 300, 40),
  ]);
  assert.deepEqual(blocks, [
    'The first paragraph has an example of hyphenation across lines.',
    'A second paragraph starts after a larger gap. It has two sentences.',
  ]);
});

test('sentences keep their page, and a paragraph carried over a page break reads as one', () => {
  const sentences = pdfSentences([
    { page: 2, blocks: ['Title', 'This paragraph runs on to the'] },
    { page: 3, blocks: ['next page without a break. Then it ends.', 'New paragraph here.'] },
  ]);
  assert.deepEqual(sentences.map((s) => [s.text, s.blockIndex, s.page]), [
    ['Title', 0, 2],
    ['This paragraph runs on to the next page without a break.', 1, 2],
    ['Then it ends.', 1, 3],
    ['New paragraph here.', 2, 3],
  ]);
  // They group into clips as a web page's sentences do.
  assert.equal(chunkText(sentences, 1, chunkEnd(sentences, 1)), 'This paragraph runs on to the next page without a break. Then it ends.');
});

const columns = [
  ['The stream starts in the hills.', 'At dusk the boats return.'],
  ['It runs through a narrow valley.', 'The crews tie up at the quay.'],
  ['It ends at the harbour.', 'The village falls quiet.'],
];
const rowsOfText = columns.flatMap(([left, right], i) =>
  [[48, 700 - i * 15, 12, left], [320, 700 - i * 15, 12, right]]);

test('two prose columns stay separate even with end-of-line markers and split words', () => {
  const items = columns.flatMap(([left, right], i) => [
    item(left.slice(0, 3), 48, 700 - i * 15),
    item(left.slice(3), 66, 700 - i * 15, { eol: true }),
    item(right, 320, 699 - i * 15),
  ]);
  assert.deepEqual(pageBlocks(items), [0, 1].map(side => columns.map(row => row[side]).join(' ')));
  assert.deepEqual(pageLines(items).map(line => line.text), [...columns.map(row => row[0]), ...columns.map(row => row[1])]);
});

test('short paragraph endings and column breaks keep their own words', () => {
  const rows = [...columns, ['Wind-', 'Rain.']];
  const items = rows.flatMap(([l, r], i) => [item(l, 48, 700 - i * 15), item(r, 320, 700 - i * 15)]);
  assert.deepEqual(pageBlocks(items), [0, 1].map(side => rows.map(row => row[side]).join(' ')));
});

test('tables, short pairs and uncertain layouts keep their original row order', () => {
  const rows = columns.map(([l, r], i) => [item(l, 48, 700 - i * 15), item(r, 320, 700 - i * 15)]);
  for (const sample of [
    rows.slice(0, 2),
    rows.map(([l], i) => [l, item(String(i), 320, 700 - i * 15)]),
    rows.map(([l, r]) => [l, { ...r, dir: 'rtl' }]),
    rows.map(([l, r]) => [l, { ...r, transform: [0, 12, -12, 0, ...r.transform.slice(4)] }]),
    rows.map(([l, r], i) => [l, r, item('extra', 560, 700 - i * 15)]),
    rows.map(([l, r], i) => [l, i === 1 ? item(r.str, 399, 685) : r]),
  ]) {
    assert.deepEqual(pageLines(sample.flat()).map(line => line.text), sample.map(row => row.map(p => p.str).join(' ')));
  }
});

// --- With PDF.js, on synthetic PDFs ------------------------------------------------------------

test('PDF.js reads the left column before the right, keeping the heading and footer in place', async () => {
  const result = await extractPdfText(makePdf([[
    [48, 720, 14, 'Field observations'], ...rowsOfText, [48, 650, 12, 'End of report.'],
  ]]));
  assert.deepEqual(result.pages[0].blocks, [
    'Field observations', columns.map(row => row[0]).join(' '), columns.map(row => row[1]).join(' '), 'End of report.',
  ]);
  assert.ok(result.sentences.every(s => s.page === 1));
});

const book = () => makePdf([
  [[200, 400, 24, 'A Short Book']],
  [
    [72, 700, 12, 'Chapter one begins here. The text runs on to a sec-'],
    [72, 686, 12, 'ond line of the same paragraph.'],
    [72, 650, 12, 'Another paragraph (with brackets) follows.'],
    [300, 40, 10, '2'],
  ],
  [
    [72, 700, 12, 'Chapter two is on the last page.'],
    [300, 40, 10, 'Page 3 of 3'],
  ],
], { labels: '0 << /S /r >> 1 << /S /D >>' });

test('PDF.js reads a synthetic PDF into a reading list with pages and labels', async () => {
  const result = await extractPdfText(book());
  assert.equal(result.numPages, 3);
  assert.deepEqual(result.labels, ['i', '1', '2']);
  assert.deepEqual(result.pages.map((p) => [p.page, p.label]), [[1, 'i'], [2, '1'], [3, '2']]);
  assert.deepEqual(result.sentences.map((s) => [s.text, s.page]), [
    ['A Short Book', 1],
    ['Chapter one begins here.', 2],
    ['The text runs on to a second line of the same paragraph.', 2],
    ['Another paragraph (with brackets) follows.', 2],
    ['Chapter two is on the last page.', 3],
  ]);
});

test('PDF.js reads just the pages asked for, by place or label', async () => {
  const byPlace = await extractPdfText(book(), { pages: '3' });
  assert.deepEqual(byPlace.sentences.map((s) => s.page), [3]);
  const byLabel = await extractPdfText(book(), { pages: '1', by: 'label' });
  assert.deepEqual([...new Set(byLabel.sentences.map((s) => s.page))], [2]);
  await assert.rejects(extractPdfText(book(), { pages: '9' }), (error) => error.code === 'range');
});

test('PDF errors say what is wrong', async () => {
  await assert.rejects(extractPdfText(new TextEncoder().encode('not a pdf at all')), (error) => error.code === 'invalid');
  await assert.rejects(extractPdfText(makePdf([[]])), (error) => error.code === 'no-text' && /scanned/.test(error.message));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(extractPdfText(book(), { signal: controller.signal }), (error) => error.code === 'cancelled');
  await assert.rejects(fetchPdf('javascript:alert(1)'), (error) => error.code === 'invalid');
});

test('remote HTTP, lookalikes, embedded credentials and network files never reach fetch', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(book()));
  for (const url of ['http://example.test', 'http://localhost.example.test', 'http://127.0.0.1.example.test',
    'http://localhost@example.test', 'https://user:pass@example.test', 'file://server/share/a.pdf']) {
    await assert.rejects(fetchPdf(url), { code: 'insecure' });
  }
  assert.equal(request.mock.callCount(), 0);
});

test('only direct HTTPS uses site credentials, including for signed-in PDFs', async (t) => {
  const modes = [];
  t.mock.method(globalThis, 'fetch', async (_, { credentials, redirect }) => {
    modes.push([credentials, redirect]);
    return new Response(book());
  });
  for (const url of ['https://example.test', 'http://localhost', 'http://127.0.0.2', 'http://[::1]',
    'file:///C:/a.pdf', 'blob:chrome-extension://narro/1']) {
    assert.deepEqual(await fetchPdf(url), book());
  }
  assert.deepEqual(modes, ['include', 'omit', 'omit', 'omit', 'same-origin', 'same-origin'].map(mode => [mode, 'manual']));
});

test('opaque redirects and cancellation stop an authenticated download without retry', async (t) => {
  const controller = new AbortController();
  const request = t.mock.method(globalThis, 'fetch', async () => ({ type: 'opaqueredirect', status: 0 }));
  await assert.rejects(fetchPdf('https://example.test/a.pdf'), { code: 'redirect' });
  request.mock.mockImplementation(() => {
    controller.abort();
    throw new TypeError('aborted');
  });
  await assert.rejects(fetchPdf('https://example.test/a.pdf', { signal: controller.signal }), { code: 'cancelled' });
  assert.equal(request.mock.callCount(), 2);
});

test('a real redirect is stopped before contacting its target', async (t) => {
  const paths = [];
  const server = http.createServer((req, res) => {
    paths.push(req.url);
    if (req.url === '/start') res.writeHead(307, { Location: '/target' });
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  await assert.rejects(fetchPdf(`http://127.0.0.1:${server.address().port}/start`), { code: 'redirect' });
  assert.deepEqual(paths, ['/start']);
});

test('a PDF is fetched from an address and refused when too large', async () => {
  globalThis.fetch = async () => new Response(book(), { status: 200, headers: { 'content-type': 'application/pdf' } });
  const bytes = await fetchPdf('https://example.test/book.pdf');
  assert.equal(new TextDecoder().decode(bytes.subarray(0, 5)), '%PDF-');
  globalThis.fetch = async () => new Response('x', { status: 200, headers: { 'content-length': String(200 * 1024 * 1024) } });
  await assert.rejects(fetchPdf('https://example.test/huge.pdf'), (error) => error.code === 'too-large');
  globalThis.fetch = async () => new Response('', { status: 404 });
  await assert.rejects(fetchPdf('https://example.test/missing.pdf'), (error) => error.code === 'fetch');
});

test('a PDF from a site that refuses requests with cookies is fetched again without them', async () => {
  const modes = [];
  globalThis.fetch = async (_url, init) => {
    assert.equal(init.redirect, 'manual');
    modes.push(init.credentials);
    if (init.credentials === 'include') throw new TypeError('Failed to fetch');
    return new Response(book(), { status: 200 });
  };
  await fetchPdf('https://example.test/book.pdf');
  assert.deepEqual(modes, ['include', 'omit']);
  modes.length = 0;
  globalThis.fetch = async (_url, init) => { modes.push(init.credentials); throw new TypeError('Failed to fetch'); };
  await assert.rejects(fetchPdf('https://example.test/book.pdf'), (error) => error.code === 'fetch');
  assert.deepEqual(modes, ['include', 'omit']);
});

// --- Size limit on a body that doesn't say its length -------------------------------------------


const nodeFetch = globalThis.fetch; // the tests above replace fetch; these use a real server

// A server that answers without Content-Length. `body(res, state)` writes the answer; state.written
// counts what it has handed to the socket, and state.closed says the client went away.
async function chunkedServer(body) {
  const state = { written: 0, closed: false };
  const server = http.createServer((req, res) => {
    res.on('close', () => (state.closed = true));
    res.writeHead(200, { 'content-type': 'application/pdf' });
    body(res, state);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/doc.pdf`, state, close: () => { server.closeAllConnections(); server.close(); } };
}

// Writes 64 KB pieces for as long as the client reads them, without end.
const endless = (res, state) => {
  const piece = Buffer.alloc(64 * 1024, 0x20);
  const pump = () => {
    while (!state.closed) {
      state.written += piece.length;
      if (!res.write(piece)) return res.once('drain', pump);
    }
  };
  pump();
};

test('a body with no length is cut off at the limit, not read to the end first', { timeout: 20000 }, async () => {
  globalThis.fetch = nodeFetch;
  const server = await chunkedServer(endless);
  try {
    const limit = 1024 * 1024;
    await assert.rejects(fetchPdf(server.url, { maxBytes: limit }), (error) => error.code === 'too-large');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(server.state.closed, 'the download was stopped');
    // What the server got rid of: the limit, plus what the sockets buffer on the way.
    assert.ok(server.state.written < limit + 16 * 1024 * 1024, `${server.state.written} bytes written`);
  } finally {
    server.close();
  }
});

test('a body with no length under the limit is read whole; a cancel or a dropped connection part-way says which', { timeout: 20000 }, async () => {
  globalThis.fetch = nodeFetch;
  const pdf = book();
  const whole = await chunkedServer((res) => {
    res.write(pdf.subarray(0, 100));
    setTimeout(() => res.end(pdf.subarray(100)), 20);
  });
  try {
    const bytes = await fetchPdf(whole.url, { maxBytes: pdf.byteLength });
    assert.deepEqual(bytes, pdf);
    await assert.rejects(fetchPdf(whole.url, { maxBytes: pdf.byteLength - 1 }), (error) => error.code === 'too-large');
  } finally {
    whole.close();
  }

  const dropped = await chunkedServer((res) => {
    res.write(pdf.subarray(0, 100));
    setTimeout(() => res.destroy(), 20);
  });
  try {
    await assert.rejects(fetchPdf(dropped.url), (error) => error.code === 'fetch' && /part-way/.test(error.message));
  } finally {
    dropped.close();
  }

  const slow = await chunkedServer(endless);
  try {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    await assert.rejects(fetchPdf(slow.url, { signal: controller.signal }), (error) => error.code === 'cancelled');
  } finally {
    slow.close();
  }
});

test('a missing column line between prose pairs stays on its own side of a spanning heading', () => {
  const run = top => columns.flatMap(([left, right], i) => [
    item(left, 48, top - i * 30), item(right, 320, top - i * 30),
    ...(i === 0 ? [item('Left continuation.', 48, top - 15)] : []),
  ]);
  const expected = [columns[0][0], 'Left continuation.', columns[1][0], columns[2][0], ...columns.map(row => row[1])];
  assert.deepEqual(pageLines([...run(700), item('Next section', 48, 620, { size: 18 }), ...run(600)])
    .map(line => line.text), [...expected, 'Next section', ...expected]);
});

test('heading size and sparse spacing split blocks, wrapped punctuation and soft hyphens join', () => {
  assert.deepEqual(pageBlocks([
    item('Introduction.', 48, 700), item('Field notes', 48, 682, { size: 17 }),
    item('A soft exam\u00ad', 48, 664), item('ple (', 48, 650),
    item('with a note', 48, 636), item(').', 48, 622),
  ]), ['Introduction.', 'Field notes', 'A soft example (with a note).']);
  assert.deepEqual(pageBlocks([item('First.', 48, 700), item('Second.', 48, 640)]), ['First.', 'Second.']);
});

test('plain extraction skips recurring margins only on explicit opt-in and enough selected pages', async () => {
  const read = options => extractPdfText(makePdf([1, 2, 3].map(n => [
    [48, 760, 11, 'Journal ' + n], ...rowsOfText, [48, 460, 12, 'Journal 1'], [48, 35, 10, 'Publisher'],
  ])), options);
  for (const options of [undefined, { skipRepeatedHeaders: false }, { skipRepeatedHeaders: 'true' },
    { skipRepeatedHeaders: true, pages: '1-2' }]) {
    assert.equal((await read(options)).pages[0].blocks.at(-1), 'Publisher');
  }
  const result = await read({ skipRepeatedHeaders: true });
  for (const page of result.pages) {
    assert.deepEqual(page.blocks, [...[0, 1].map(side => columns.map(row => row[side]).join(' ')), 'Journal 1']);
    assert.ok(!page.layout);
  }
  assert.deepEqual(result.emptyPageNumbers, []);
  assert.ok(!result.sentences.some(s => s.text.includes('Publisher')));
});
