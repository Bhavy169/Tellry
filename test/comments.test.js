import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { automaticText, commentsOn } from '../src/reading-scope.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';

const ON = { skipComments: true };
const OFF = { skipComments: false };
const LESSON = Array.from({ length: 6 }, (_, i) => `<p>Lesson paragraph ${i + 1} explains one more part of how a loop repeats its steps.</p>`).join('');
const REPLIES = Array.from({ length: 12 }, (_, i) => `<li class="comment-item"><p>Reader ${i + 1} asks why the loop in the example stops one step before the end.</p></li>`).join('');

function open(t, body, url = 'https://reading.test/post') {
  const { window } = new JSDOM(`<!doctype html><body>${body}</body>`, { url });
  t.after(() => window.close());
  const read = (settings) => automaticText(window.document, window.location, null, settings);
  return {
    document: window.document, read,
    text: (settings) => read(settings).blocks.map((b) => b.text).join('\n'),
    comments: (settings) => commentsOn(window.document, window.location, settings),
  };
}

const SECTIONS = {
  'a lesson with hashed class names': `<div class="PageComments_commentsContainer__F7lCM" id="page-comments"><ul>${REPLIES}</ul></div>`,
  'a WordPress theme': `<div id="comments" class="comments-area"><h2 class="comments-title">12 thoughts</h2><ol class="comment-list">${REPLIES}</ol></div>`,
  'the WordPress comments block': `<div class="wp-block-comments"><ol class="wp-block-comment-template">${REPLIES}</ol></div>`,
  'a labelled section': `<section aria-label="12 Comments"><ul>${REPLIES}</ul></section>`,
  'WordPress comments with no list named around them': REPLIES.replace(/li class="comment-item"/g, 'article class="comment even thread-even depth-1"').replace(/<\/li>/g, '</article>'),
};
for (const [name, section] of Object.entries(SECTIONS)) {
  test(`Skip comments leaves out ${name}, and only that`, (t) => {
    const page = open(t, `<main><h1>Loops</h1>${LESSON}${section}<p>Next: arrays, which hold a list of values.</p></main>`);
    const whole = page.text(OFF);
    const kept = page.text(ON);
    assert.match(whole, /Reader 1 asks/);
    assert.match(whole, /Reader 12 asks/);
    assert.doesNotMatch(kept, /Reader \d+ asks|12 thoughts/);
    for (const line of ['Loops', 'Lesson paragraph 1', 'Lesson paragraph 6', 'Next: arrays']) assert.ok(kept.includes(line), line);
    assert.equal(page.read(ON).commentsSkipped, true);
    assert.equal(page.read(OFF).commentsSkipped, undefined);
    const skipped = page.comments(ON);
    assert.equal(skipped.skipped, true);
    assert.ok(skipped.characters > 800, String(skipped.characters));
    assert.deepEqual(page.comments(OFF), { ...skipped, skipped: false });
  });
}

test('Skip comments is on until it is turned off', () => assert.equal(DEFAULT_SETTINGS.skipComments, true));

// The same text with the setting on and off, and no choice to offer in Save as audio.
function same(page) {
  assert.equal(page.text(ON), page.text(OFF));
  assert.ok(page.text(ON).trim());
  assert.equal(page.comments(ON), null);
  assert.equal(page.comments(OFF), null);
}

test('a chapter about comments in a manual is read', (t) => {
  const page = open(t, `<main><h1>Syntax</h1>${LESSON}<section id="comments"><h2>Comments</h2><p>A comment starts with a hash.</p>
    <pre class="highlight"><code><span class="token comment"># Say hello</span></code></pre></section></main>`);
  same(page);
  assert.match(page.text(ON), /A comment starts with a hash/);
});

test('comments in highlighted code are read with the code', (t) => {
  const page = open(t, `<main><h1>Code</h1>${LESSON}<pre><code><span class="token comment"># Count to ten</span>\n<span class="comment">// and stop</span></code></pre></main>`);
  const code = page.text({ ...ON, readCodeBlocks: true });
  assert.match(code, /# Count to ten/);
  assert.match(code, /\/\/ and stop/);
});

test('a page that is there for its comments is read in full', (t) => {
  const page = open(t, `<main><h1>Have you seen this?</h1><p>A link to talk about.</p><div id="comments" class="comments">${REPLIES}</div></main>`);
  same(page);
  assert.match(page.text(ON), /Reader 12 asks/);
});

test('a thread whose first post is among the comments is read in full, whatever is beside it', (t) => {
  const thread = `<div class="content-left comment-list"><div class="comment first"><div class="comment-container">${LESSON}</div></div><ul>${REPLIES}</ul></div>`;
  const aside = `<div class="details"><p>${'Labels, dates and people. '.repeat(20)}</p></div>`;
  for (const body of [`<h1>It stops too soon</h1>${thread}${aside}`, `<h1>It stops too soon</h1><div class="row">${thread}${aside}</div><p>${'About this tracker. '.repeat(30)}</p>`]) {
    const page = open(t, `<main>${body}</main>`);
    same(page);
    assert.match(page.text(ON), /Lesson paragraph 1[^]*Reader 12 asks/);
  }
});

test('a wrapper named for comments that also holds the article is read', (t) => {
  for (const inside of [`<h1>Loops</h1>${LESSON}`, `<div itemprop="articleBody">${LESSON}</div>`, `<main>${LESSON}</main>`]) {
    // With enough text beside it that leaving the wrapper out would pass for an article.
    const page = open(t, `<div role="main"><div class="comments-wrapper">${inside}<ul>${REPLIES}</ul></div><p>${'About this site. '.repeat(30)}</p></div>`);
    same(page);
    assert.match(page.text(ON), /Lesson paragraph 6/);
  }
});

test('comments longer than the article are not read in its place', (t) => {
  const page = open(t, `<div class="story"><h1>Loops</h1>${LESSON}${LESSON}</div><div id="comments" class="comments"><div class="all">${REPLIES}${REPLIES}${REPLIES}</div></div>`);
  assert.match(page.text(OFF), /Reader 1 asks/);
  assert.doesNotMatch(page.text(ON), /Reader \d+ asks/);
  assert.match(page.text(ON), /Lesson paragraph 6/);
  // Save as audio says how much was left out, though the two readings are of different places.
  assert.deepEqual(page.comments(ON), { characters: page.text(OFF).replace(/\n/g, '').length, skipped: true });
});

test('leaving out comments never makes another part of the page the article', (t) => {
  // The comments aren't in the article, so there is nothing to leave out. The links after them hold
  // more text than the article does.
  const links = Array.from({ length: 12 }, (_, i) => `<p>Another story, number ${i + 1}, that this page has nothing to do with at all.</p>`).join('');
  const page = open(t, `<main><h1>Loops</h1>${LESSON}</main><div id="comments" class="comments">${REPLIES}${REPLIES}</div><div class="more">${links}</div>`);
  same(page);
  assert.doesNotMatch(page.text(ON), /Another story|Reader/);
  // Comments picked as the article, and no other article to find: read as before.
  const only = open(t, `<div class="bar"><p>${'Site news. '.repeat(20)}</p></div><div class="bar"><p>${'Site rules. '.repeat(20)}</p></div>
    <div id="comments" class="comments"><div>${REPLIES}${REPLIES}</div></div>`);
  same(only);
  assert.match(only.text(ON), /Reader 12 asks/);
});

test('discussion sites are read in full, however long the post', (t) => {
  const body = `<main><h1>Ask</h1>${LESSON}<div class="comments" id="comments">${REPLIES}</div></main>`;
  for (const url of ['https://lobste.rs/s/abc/ask', 'https://tildes.net/~tech/1/ask', 'https://it.slashdot.org/story/1', 'https://ask.metafilter.com/1/ask',
    'https://stackoverflow.com/questions/1/ask', 'https://news.ycombinator.com/item?id=1', 'https://www.reddit.com/r/test/comments/1/ask', 'https://github.com/a/b/issues/1']) {
    const page = open(t, body, url);
    assert.equal(page.text(ON), page.text(OFF), url);
    assert.equal(page.comments(ON), null, url);
  }
  same(open(t, `<div id="app" class="lemmy-site">${body}</div>`, 'https://lemmy.test/post/1'));
  const bug = open(t, body, 'https://bugs.test/show_bug.cgi?id=1');
  bug.document.body.className = 'bugs-test bz_bug bz_status_NEW';
  same(bug);
  const mbin = open(t, body, 'https://mbin.test/m/tech/t/1');
  mbin.document.body.setAttribute('data-controller', 'mbin notifications');
  same(mbin);
  // A name that only looks like one of them.
  assert.doesNotMatch(open(t, body, 'https://notlobste.rs/').text(ON), /Reader/);
});
