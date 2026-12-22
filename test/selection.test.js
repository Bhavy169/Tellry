import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { buildSentences, sentencesIn } from '../src/text.js';

// --- Cutting the page's sentences to a selection -------------------------------------------------

function page(html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { pretendToBeVisual: true });
  globalThis.Node = dom.window.Node;
  globalThis.NodeFilter = dom.window.NodeFilter;
  return dom.window.document;
}

// A Range from the `from`th character of `startText`'s text node to the `to`th of `endText`'s.
function select(doc, startText, from, endText, to) {
  const find = (text) => {
    const walker = doc.createTreeWalker(doc.body, 4 /* SHOW_TEXT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.data.includes(text)) return node;
    throw new Error(`no text node with ${text}`);
  };
  const a = find(startText);
  const b = find(endText);
  const range = doc.createRange();
  range.setStart(a, a.data.indexOf(startText) + from);
  range.setEnd(b, b.data.indexOf(endText) + to);
  return range;
}

test('a selection keeps the sentences it covers, cut where it starts and ends mid-sentence', () => {
  const doc = page('<p>Boats left early. Gulls stayed behind. Wind rose by noon. Rain came later.</p>');
  const sentences = buildSentences(doc.body, { skipIncompleteLast: false });
  // From "stayed behind." to "Wind rose".
  const picked = sentencesIn(sentences, select(doc, 'Gulls', 6, 'Wind rose', 9));
  assert.deepEqual(picked.map((s) => s.text), ['stayed behind.', 'Wind rose']);
  assert.equal(picked[0].range.toString(), 'stayed behind.', 'the highlight covers the selected part');
});

test('whole sentences inside the selection are kept as they are, and none outside it', () => {
  const doc = page('<p>Boats left early. Gulls stayed behind.</p><p>Wind rose by noon. Rain came later.</p>');
  const sentences = buildSentences(doc.body, { skipIncompleteLast: false });
  const picked = sentencesIn(sentences, select(doc, 'Gulls', 0, 'noon.', 5));
  assert.deepEqual(picked.map((s) => s.text), ['Gulls stayed behind.', 'Wind rose by noon.']);
  assert.equal(picked[0], sentences[1], 'a whole sentence is the same object');
  assert.deepEqual(picked.map((s) => s.blockIndex), [0, 1], 'paragraphs stay separate');
});

test('a selection ending where a sentence starts, or covering only spaces, adds nothing', () => {
  const doc = page('<p>Boats left early. Gulls stayed behind.</p>');
  const sentences = buildSentences(doc.body, { skipIncompleteLast: false });
  assert.deepEqual(sentencesIn(sentences, select(doc, 'Boats', 0, 'Gulls', 0)).map((s) => s.text), ['Boats left early.']);
  assert.deepEqual(sentencesIn(sentences, select(doc, ' Gulls', 0, ' Gulls', 1)), []);
});

// --- In the page: reading just the selection -------------------------------------------------------

const bundle = (await build({ entryPoints: ['src/content.js'], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'chrome116' })).outputFiles[0].text;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Waits until `check()` holds, for up to five seconds: fixed waits fail when the machine is busy.
async function until(check, what) {
  for (const end = Date.now() + 5000; !check();) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await wait(10);
  }
}

// An article with a sidebar. Tellry's page reading picks the article; a selection can be anywhere.
const PAGE = `
    <main><p>The article starts here and goes on for a good while. It has a second sentence too. And a third one, to be sure.</p></main>
    <aside><p>Sidebar tip one. Sidebar tip two. Sidebar tip three without a stop</p></aside>`;

function fixture(body = PAGE, settings = { engine: 'gemini' }, timer = null) {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>${body}
  </body></html>`, { url: 'https://example.com/post', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const listeners = new Set();
  const messages = [];
  const stored = [];
  window.structuredClone = structuredClone;
  window.CSS = { highlights: new Map() };
  window.Highlight = class { constructor(...ranges) { this.ranges = ranges; } };
  window.Range.prototype.getBoundingClientRect = () => ({ top: 10, bottom: 30, left: 10, right: 200, width: 190, height: 20 });
  window.Range.prototype.getClientRects = () => [window.Range.prototype.getBoundingClientRect()];
  const attachShadow = window.Element.prototype.attachShadow;
  window.Element.prototype.attachShadow = function (options) { return attachShadow.call(this, { ...options, mode: 'open' }); };
  window.chrome = {
    runtime: {
      id: 'narro', getURL: path => 'chrome-extension://narro/' + path,
      onMessage: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) },
      sendMessage: async (message) => {
        messages.push(message);
        if (message.type === 'sleep-timer-status') return { ok: true, timer };
        return message.type === 'cached' ? { index: -1 } : { ok: true };
      },
    },
    storage: { local: { get: async () => ({ settings }), set: async (value) => { stored.push(value); } }, onChanged: { addListener() {} } },
  };
  window.eval(bundle);
  const message = (value, sender = {}) => {
    let reply;
    for (const listener of listeners) listener(value, sender, data => { reply = data; });
    return reply;
  };
  const speaks = () => messages.filter((m) => m.type === 'speak');
  const shadow = () => window.document.getElementById('ai-reader-host')?.shadowRoot;
  const info = () => shadow()?.querySelector('.info .text')?.textContent;
  // Plays a clip to its end.
  const play = (speak) => {
    message({ type: 'tts-event', event: 'started', seq: speak.seq });
    message({ type: 'tts-event', event: 'ended', seq: speak.seq });
  };
  return { dom, window, message, messages, speaks, info, play, stored, shadow };
}

const TABLE = `<table>
  <tr><th>Ignore Build</th><th>Released</th><th>Changes</th></tr>
  <tr><td><a href="#">153</a></td><td hidden>Private</td><td>Monday noon</td><td>53</td></tr>
  <tr><td>247</td><td>Tuesday morning</td><td>64 outside</td></tr>
</table>`;

async function selectTable(t, settings, timer) {
  const context = fixture(TABLE, settings, timer);
  t.after(() => {
    context.message({ type: 'control', action: 'stop' });
    context.window.close();
  });
  const { document, getSelection } = context.window;
  getSelection().addRange(select(document, 'Build', 0, '64 outside', 2));
  context.message({ type: 'control', action: 'selection' });
  await until(() => context.speaks().length === 1, 'the selected table');
  return context;
}

test('local speech groups selected cells by row, prefetches exactly what plays and still highlights each cell', async t => {
  const { window, speaks, message, shadow } = await selectTable(t, { engine: 'kitten' });
  const header = speaks()[0];
  assert.equal(header.text, 'Build; Released; Changes');
  assert.equal(header.tablePlayback, true);
  assert.deepEqual([...header.prefetch], ['153; Monday noon; 53', '247; Tuesday morning; 64']);
  const highlighted = () => window.CSS.highlights.get('ai-reader-sentence').ranges[0].toString();
  assert.equal(highlighted(), 'Build');
  message({ type: 'tts-event', event: 'started', seq: header.seq });
  for (const [time, cell] of [[4, 'Released'], [9, 'Changes']]) {
    message({ type: 'tts-event', event: 'progress', seq: header.seq, time, duration: 10 });
    assert.equal(highlighted(), cell);
  }
  assert.equal(shadow().querySelector('.para').textContent, '¶ 3 / 9');
  message({ type: 'tts-event', event: 'ended', seq: header.seq });
  assert.equal(speaks().length, 1, 'keep the break after the row');
  await until(() => speaks().length === 2, 'the first data row');
  assert.equal(speaks()[1].text, header.prefetch[0]);
  assert.equal(highlighted(), '153');
  message({ type: 'control', action: 'next' });
  await until(() => speaks().length === 3, 'a jump within the row');
  assert.equal(speaks()[2].text, 'Monday noon; 53');
  assert.equal(speaks()[2].startAt, 0);
  assert.equal(highlighted(), 'Monday noon');
  assert.deepEqual([...speaks()[2].prefetch], [header.prefetch[1]]);
});

test('custom sentence and paragraph pauses split playback and prefetch alike, with no stale advance after stop', async t => {
  const { window, speaks, message, play } = fixture(
    '<p>First sentence. Second sentence. Third sentence. Fourth sentence.</p><p>Another paragraph.</p>',
    { engine: 'piper', sentencePauseMs: 750, paragraphPauseMs: 1500 },
  );
  t.after(() => window.close());
  window.getSelection().addRange(select(window.document, 'First', 0, 'Another paragraph.', 18));
  message({ type: 'control', action: 'selection' });
  await until(() => speaks().length === 1, 'first sentence');
  assert.deepEqual([...speaks()[0].prefetch], ['Second sentence.', 'Third sentence.', 'Fourth sentence.', 'Another paragraph.']);
  const timers = [];
  const original = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => {
    if (ms === 750 || ms === 1500) return timers.push({ fn, ms });
    return original(fn, ms, ...args);
  };
  for (let i = 0; i < 4; i++) {
    play(speaks()[i]);
    assert.equal(speaks().length, i + 1);
    const timer = timers.shift();
    assert.equal(timer.ms, i === 3 ? 1500 : 750);
    if (i === 3) message({ type: 'control', action: 'stop' });
    timer.fn();
    if (i < 3) {
      await until(() => speaks().length === i + 2, 'after the sentence break');
      assert.equal(speaks()[i + 1].text, speaks()[0].prefetch[i]);
    }
  }
  await wait(10);
  assert.equal(speaks().length, 4);
});

test('table row pauses are independent of paragraph and sentence breaks, even across the table header', async t => {
  const { window, speaks, play } = await selectTable(t, {
    engine: 'kitten', sentencePauseMs: 500, paragraphPauseMs: 100, rowPauseMs: 2000,
  });
  assert.equal(speaks()[0].text, 'Build; Released; Changes');
  let advance;
  const original = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => {
    if (ms === 2000) { advance = fn; return 1; }
    return original(fn, ms, ...args);
  };
  play(speaks()[0]);
  assert.equal(typeof advance, 'function');
  assert.equal(speaks().length, 1);
  advance();
  await until(() => speaks().length === 2, 'next grouped row');
  assert.equal(speaks()[1].text, '153; Monday noon; 53');
});

test('a long selection offers ready-to-speak rows well ahead and a side-panel jump uses the same text', async t => {
  const rows = Array.from({ length: 140 }, (_, i) => `<tr><td>Row ${i}</td><td>Value ${i}</td></tr>`);
  const ctx = fixture('<table>' + rows.join('') + '</table>', { engine: 'kokoro', rate: 2 });
  const { window, message, speaks, messages, shadow } = ctx;
  t.after(() => {
    message({ type: 'control', action: 'stop' });
    window.close();
  });
  const range = window.document.createRange();
  range.selectNodeContents(window.document.querySelector('table'));
  window.getSelection().addRange(range);
  message({ type: 'control', action: 'selection' });
  await until(() => speaks().length === 1, 'the first row');
  const [first] = speaks();
  assert.equal(first.prefetch.length, 139);
  assert.equal(first.prefetch[104], 'Row 105; Value 105');
  message({ type: 'tts-event', event: 'buffer', seq: first.seq, total: 139, ready: 40, seconds: 150, targetSeconds: 300 });
  assert.equal(shadow().querySelector('.buffer').getAttribute('aria-valuenow'), '0.50');
  assert.equal(shadow().querySelector('.buffer-time').textContent, '1:15 ready');
  const { readingId } = messages.find(m => m.type === 'reader-transcript');
  const progress = () => message({ type: 'listening', action: 'progress', readingId }, { url: 'chrome-extension://narro/sidepanel.html' });
  assert.equal(progress().buffered, 75);
  assert.ok(progress().remaining > 75, 'prepared audio plus the unprepared tail cannot be shorter than the buffer');
  message({ type: 'listening', action: 'jump', index: 210, readingId }, { url: 'chrome-extension://narro/sidepanel.html' });
  await until(() => speaks().length === 2, 'the requested row');
  assert.equal(progress().buffered, undefined, 'an old position is never shown as ready after a jump');
  assert.equal(shadow().querySelector('.buffer-time').textContent, '');
  assert.equal(speaks()[1].text, first.prefetch[104]);
  assert.deepEqual([...speaks()[1].prefetch], [...first.prefetch.slice(105)]);
});

test('table grouping stays local and respects a paragraph sleep timer', async t => {
  for (const engine of ['kokoro', 'phonon', 'supertonic', 'piper']) {
    const ctx = await selectTable(t, { engine });
    assert.equal(ctx.speaks()[0].text, 'Build; Released; Changes', engine);
  }
  for (const engine of ['system', 'gemini', 'localServer']) {
    const ctx = await selectTable(t, { engine });
    assert.equal(ctx.speaks()[0].text, 'Build', engine);
    assert.equal(ctx.speaks()[0].tablePlayback, undefined);
    assert.equal(ctx.speaks()[0].prefetch[0], 'Released');
  }
  const timed = await selectTable(t, { engine: 'kokoro' }, { mode: 'paragraph' });
  assert.equal(timed.speaks()[0].text, 'Build');
  assert.equal(timed.speaks()[0].prefetch.length, 0);
  timed.play(timed.speaks()[0]);
  assert.ok(timed.messages.some(m => m.type === 'sleep-timer-clear'));
  assert.equal(timed.messages.findLast(m => m.type === 'reader-state').status, 'paused');
});

test('a heading can start while the first local row generates, and languages stay independent', async t => {
  const heading = fixture('<h2>Schedule</h2>' + TABLE, { engine: 'kokoro' });
  t.after(() => heading.window.close());
  const { document, getSelection } = heading.window;
  getSelection().addRange(select(document, 'Schedule', 0, 'Changes', 7));
  heading.message({ type: 'control', action: 'selection' });
  await until(() => heading.speaks().length === 1, 'the heading');
  const [first] = heading.speaks();
  assert.equal(first.text, 'Schedule');
  assert.deepEqual([...first.prefetch], ['Ignore Build; Released; Changes']);
  assert.equal(first.tablePlayback, true);

  const multi = await selectTable(t, { engine: 'kitten', switchLanguages: true });
  const [cell] = multi.speaks();
  assert.equal(cell.text, 'Build');
  assert.equal(cell.localChat.lang, 'en');
  assert.equal(cell.prefetch.length, 0);
});

test('reading the selection reads just that, even outside the article, then stops without moving the saved position', async () => {
  const context = fixture();
  try {
    const { document, getSelection } = context.window;
    getSelection().addRange(select(document, 'Sidebar tip two', 8, 'without a stop', 14));
    context.message({ type: 'control', action: 'selection' });
    await until(() => context.speaks().length === 1, 'the first clip');

    const first = context.speaks().at(-1);
    assert.equal(first.text, 'tip two.', 'cut to where the selection starts');
    assert.deepEqual(Array.from(first.prefetch), ['Sidebar tip three without a stop'], 'the last sentence is kept without a full stop');
    context.play(first);
    await until(() => context.speaks().length === 2, 'the second clip');
    const second = context.speaks().at(-1);
    assert.equal(second.text, 'Sidebar tip three without a stop');
    context.play(second);

    await until(() => context.info() === 'Finished', '"Finished"');
    assert.equal(context.speaks().length, 2, 'nothing after the selection is read');
    assert.ok(!context.stored.some((value) => 'positions' in value), 'the page\'s saved position is left alone');
    assert.ok(!context.messages.some(m => m.type === 'write-position'));
    getSelection().removeAllRanges();
    context.shadow().querySelector('.play').click();
    await until(() => context.speaks().length === 3, 'deliberate replay in the floating player');
    assert.equal(context.speaks()[2].text, first.text);
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});

for (const action of ['retry', 'start', 'navigate']) {
  test(`a failed selection stays bounded on retry and separate from page reading (${action})`, async (t) => {
    const context = fixture();
    t.after(() => context.window.close());
    const { document, getSelection, history } = context.window;
    getSelection().addRange(select(document, 'Sidebar tip two', 8, 'without a stop', 14));
    context.message({ type: 'control', action: 'selection' });
    await until(() => context.speaks().length === 1, 'selected text');
    getSelection().removeAllRanges();
    context.play(context.speaks()[0]);
    await until(() => context.speaks().length === 2, 'second selected sentence');
    context.message({ type: 'tts-event', event: 'error', seq: context.speaks()[1].seq, code: 'playback', message: 'Failed' });
    const retry = context.shadow().querySelector('.actions [data-action="retry"]');
    assert.ok(retry);
    const before = context.messages.length;
    if (action === 'navigate') {
      history.pushState(null, '', '/other');
      await context.message({ type: 'reading-sentences' }); // expires replay even without a Navigation API
      retry.click();
      await wait(20);
      assert.equal(context.speaks().length, 2);
      return;
    }
    if (action === 'start') context.message({ type: 'control', action: 'start' });
    else retry.click();
    await until(() => context.speaks().length === 3, 'next request');
    const last = context.speaks()[2];
    if (action === 'start') {
      assert.match(last.text, /^The article/);
      return;
    }
    assert.deepEqual([last.text, ...last.prefetch], ['Sidebar tip three without a stop']);
    const sent = context.messages.slice(before);
    assert.ok(!JSON.stringify(sent).includes('The article'));
    assert.ok(!sent.some(m => m.type === 'write-position'));
    context.play(last);
    assert.ok(context.messages.some(m => m.type === 'reader-finished' && m.selection));
  });
}

test('with nothing selected, reading the selection says to select some text', async () => {
  const context = fixture();
  try {
    context.message({ type: 'control', action: 'selection' });
    // The status line names the problem; the card under it says what to do.
    await until(() => context.info() === 'Nothing to read here', 'the problem');
    assert.equal(context.shadow().querySelector('.card-body').textContent, 'Select some text on the page first.');
    assert.equal(context.shadow().querySelector('.card').hidden, false);
    assert.equal(context.shadow().querySelectorAll('.actions button').length, 0, 'nothing to retry');
    assert.equal(context.speaks().length, 0);
  } finally {
    context.dom.window.close();
  }
});

test('the position bar splits a selection into its own paragraphs, and a part jumps to its start', async () => {
  const context = fixture(`<section>
    <p>A forum post opens with a greeting. Then it asks a question.</p>
    <p>A second paragraph answers it. And it ends politely.</p>
    <p>A third paragraph is left out.</p></section>`);
  try {
    const { document, getSelection } = context.window;
    getSelection().addRange(select(document, 'Then it asks', 0, 'And it ends', 11));
    context.message({ type: 'control', action: 'selection' });
    await until(() => context.speaks().length === 1, 'the first clip');
    const parts = [...context.shadow().querySelectorAll('.pseg')];
    assert.deepEqual(parts.map((p) => p.getAttribute('aria-label')), ['Paragraph 1 of 2', 'Paragraph 2 of 2'], "the selection's paragraphs, not the page's numbering");
    assert.equal(context.shadow().querySelector('.para').textContent, '¶ 1 / 2');
    parts[1].dispatchEvent(new context.window.MouseEvent('click', { bubbles: true }));
    await until(() => context.speaks().length === 2, 'the jump');
    assert.equal(context.speaks().at(-1).text, 'A second paragraph answers it.', 'from the start of the second paragraph');
    assert.equal(context.shadow().querySelector('.para').textContent, '¶ 2 / 2');
  } finally {
    context.message({ type: 'control', action: 'stop' });
    context.dom.window.close();
  }
});
