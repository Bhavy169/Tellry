import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { chatSite } from '../src/chat.js';
import { chatPreferences, chatSettings } from '../src/chat-prefs.js';
import { chatScope, followReplies } from '../src/smart-chat.js';

const page = (t, body, host = 'chatgpt.com') => {
  const dom = new JSDOM('<main>' + body + '</main>', { url: 'https://' + host + '/chat/1', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  const site = chatSite(dom.window.location);
  const read = (prefs, mode) => chatScope(doc, site, chatPreferences(host, prefs), mode);
  const text = prefs => read(prefs).blocks.map(b => b.text).join(' ');
  return { doc, site, read, text };
};

const question = '<div data-message-author-role="user"><div class="whitespace-pre-wrap">Question.</div></div>';
const answer = '<div data-message-author-role="assistant" data-message-id="2"><div class="markdown">Answer.<sup>Citation.</sup>' +
  '<pre><code>Code.</code></pre><span class="thinking">Reasoning.</span></div><div class="markdown">Last part.</div></div>';

test('chat filters are independent, keep multi-block turns together and never broaden a filtered latest', t => {
  const { read, text, doc } = page(t, question + answer);
  assert.equal(text({}), 'Question. Answer. Last part.');
  assert.equal(text({ skipOwn: true }), 'Answer. Last part.');
  for (const [option, token] of [['skipCode', 'Code.'], ['skipCitations', 'Citation.'], ['skipReasoning', 'Reasoning.']]) {
    const content = text({ [option]: false });
    assert.ok(content.includes(token), content);
    assert.equal(content.match(/Code\.|Citation\.|Reasoning\./g).length, 1);
  }
  assert.equal(read({}, 'latest').blocks.length, 2);
  doc.querySelector('main').insertAdjacentHTML('beforeend', question);
  assert.match(read({ skipOwn: true }, 'latest').error, /finished/);
});

test('Discord speaker choice follows grouped rows and never enables automatic speech', t => {
  const { text } = page(t, '<ol><li data-author-name="Alex"><div id="message-content-1">First.</div></li>' +
    '<li id="chat-messages-2"><div id="message-content-2">More.</div></li>' +
    '<li data-author-name="Robin"><div id="message-content-3">Reply.</div></li></ol>', 'discord.com');
  assert.equal(text({ skipOwn: true, discordName: 'Alex' }), 'Reply.');
  assert.equal(chatPreferences('discord.com', { auto: true }).auto, false);
  assert.equal(chatPreferences('chatgpt.com.example', { auto: true }).auto, false);
});

test('paired voices are allowlisted, local and never alter the saved settings', () => {
  const settings = { engine: 'gemini', fallbacks: [{ engine: 'openai' }], kokoro: { voice: 'af_bella' } };
  const prefs = chatPreferences('claude.ai', { mine: 'unknown', reply: '__proto__' });
  assert.equal(prefs.reply, 'af_heart');
  const reading = chatSettings(settings, prefs.mine);
  assert.equal(reading.engine, 'kokoro');
  assert.equal(reading.kokoro.voice, 'am_michael');
  assert.equal(reading.fallbacks.length, 0);
  assert.equal(settings.engine, 'gemini');
  assert.equal(settings.kokoro.voice, 'af_bella');
});

test('auto never reads the existing answer, a switched thread, or an answer in a hidden tab', async t => {
  const { doc, site } = page(t, question + answer);
  const seen = [];
  const wait = () => new Promise(resolve => setTimeout(resolve, 230));
  const stop = followReplies(doc, site, chatPreferences('chatgpt.com'), item => seen.push(item.text), 10);
  t.after(stop);
  doc.querySelector('main').append('unrelated');
  await wait();
  doc.defaultView.history.pushState({}, '', '/chat/2');
  doc.querySelector('main').innerHTML = question + answer.replace('Answer.', 'Historical.');
  await wait();
  Object.defineProperty(doc, 'hidden', { value: true, configurable: true });
  doc.dispatchEvent(new doc.defaultView.Event('visibilitychange'));
  doc.querySelector('main').insertAdjacentHTML('beforeend', question + answer.replace('Answer.', 'Hidden.'));
  await wait();
  Object.defineProperty(doc, 'hidden', { value: false });
  doc.dispatchEvent(new doc.defaultView.Event('visibilitychange'));
  doc.querySelector('main').insertAdjacentHTML('beforeend', question + answer.replace('Answer.', 'New.'));
  await wait();
  assert.deepEqual(seen, ['New.\nLast part.']);
});

test('a regenerated answer replaces the pending draft, and stopping cancels an interrupted regeneration', async t => {
  const { doc, site } = page(t, question + answer);
  const seen = [];
  const wait = () => new Promise(resolve => setTimeout(resolve, 250));
  const stop = followReplies(doc, site, chatPreferences('chatgpt.com'), item => seen.push(item.text), 15);
  t.after(stop);
  const reply = doc.querySelector('.markdown');
  reply.setAttribute('data-is-streaming', 'true');
  reply.textContent = 'Unfinished reply';
  await wait();
  assert.deepEqual(seen, []);
  reply.textContent = 'Replacement.';
  reply.removeAttribute('data-is-streaming');
  await wait();
  assert.deepEqual(seen, ['Replacement.\nLast part.']);
  reply.classList.add('streaming');
  reply.textContent = 'Interrupted';
  await wait();
  stop();
  reply.classList.remove('streaming');
  await wait();
  assert.deepEqual(seen, ['Replacement.\nLast part.']);
});
