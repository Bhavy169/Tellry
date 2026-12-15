import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openPage, browserProfile, wait, until } from './page-fixture.js';
import { OPEN_SECTION_KEY } from '../src/settings-sections.js';
import { PENDING_ENGINE_KEY } from '../src/settings.js';
import { accentCss, logoSvg } from '../src/accent-colours.js';

const starts = (page) => page.record.messages.filter((message) => message.type === 'start-reading');
const controls = (page) => page.record.messages.filter((message) => message.type === 'remote-control');

// --- Reading ---

test('latest dispatches a targeted command and chat settings are local to the exact host', async () => {
  const tab = { id: 7, url: 'https://chatgpt.com/c/test' };
  const page = await openPage('popup.html', { tab, settings: { engine: 'kokoro' } });
  await wait();
  assert.equal(page.$('#latest').hidden, false);
  assert.equal(page.$('#unread').hidden, true);
  page.$('#chat-options').click();
  const field = page.$('#chat-form').elements.auto;
  assert.equal(field.checked, false);
  field.click();
  page.$('#chat-form button[type=submit]').click();
  await wait();
  assert.ok(page.record.messages.some(m => m.type === 'arm-chat' && m.tabId === 7));
  page.$('#latest').click();
  await wait();
  assert.deepEqual(starts(page), [{ type: 'start-reading', tabId: 7, mode: 'latest' }]);
});

test('a remote HTTP server offers editing instead of requesting host access', async () => {
  const page = await openPage('popup.html', {
    settings: { engine: 'localServer', localServer: { baseUrl: 'http://192.168.1.20/v1' } },
    granted: [],
  });
  await wait();
  assert.match(page.$('#notice-text').textContent, /HTTPS/);
  page.$('#read').click();
  await wait();
  assert.equal(page.$('#notice-actions button').textContent, 'Edit server in Settings');
  assert.equal(starts(page).length, 0);
  assert.equal(page.access.requests.length, 0);
  await page.profile.local.set({ settings: { engine: 'kokoro' } });
  await until(() => page.$('#notice').hidden, 'server warning to clear');
});

test('message privacy follows the effective site voice and clears when the override is removed', async () => {
  const settings = { engine: 'kokoro', siteOverrides: [{
    host: 'mail.google.com', voice: { engine: 'openai', options: { voice: 'nova', model: 'gpt-4o-mini-tts' } },
  }] };
  const page = await openPage('popup.html', { settings, tab: { id: 7, url: 'https://mail.google.com/mail/u/0/#inbox' } });
  const note = page.$('#message-privacy');
  await until(() => !note.hidden);
  assert.match(note.textContent, /OpenAI receives/);
  assert.equal(page.$('#read').getAttribute('aria-describedby'), note.id);
  await page.profile.local.set({ settings: { ...settings, siteOverrides: [] } });
  await until(() => note.hidden);
  assert.equal(page.$('#read').hasAttribute('aria-describedby'), false);
  assert.equal(starts(page).length, 0);
});

test('message privacy covers chat and webmail, and ignores lookalike hosts', async () => {
  for (const [host, engine, expected] of [
    ['discord.com', 'openrouter', /OpenRouter and the model provider/],
    ['chatgpt.com', 'gemini', /Google Gemini/],
    ['mail.proton.me', 'system', /Online system voices/],
    ['outlook.office.com', 'localServer', /speech server/],
    ['discord.com.example.org', 'openai', null],
    ['claude.ai', 'kitten', null],
  ]) {
    const page = await openPage('popup.html', { settings: { engine }, tab: { id: 7, url: 'https://' + host + '/' } });
    await wait();
    const note = page.$('#message-privacy');
    assert.equal(note.hidden, !expected, host);
    if (expected) assert.match(note.textContent, expected);
  }
});

test('a cloud fallback is disclosed on a chat even with an in-browser main voice', async () => {
  const page = await openPage('popup.html', {
    settings: { engine: 'kokoro', fallbacks: [{ engine: 'openai', options: { voice: 'nova', model: 'gpt-4o-mini-tts' } }] },
    tab: { id: 7, url: 'https://gemini.google.com/app' },
  });
  await wait();
  assert.match(page.$('#message-privacy').textContent, /backup voice/);
});

test('message privacy covers system backups and the changeable default alongside the primary', async () => {
  for (const engine of ['kokoro', 'openrouter']) {
    const page = await openPage('popup.html', {
      settings: { engine, fallbacks: [{ engine: 'system', options: {} }], fallbackPrefs: { askPaid: false } },
      tab: { id: 7, url: 'https://chatgpt.com/c/fixture' },
    });
    await wait();
    const note = page.$('#message-privacy');
    assert.equal(note.hidden, false);
    assert.match(note.textContent, /asks before a backup voice.*even for free.*System backups can be online.*default can change/);
    if (engine === 'openrouter') assert.match(note.textContent, /OpenRouter and the model provider/);
  }
});

test('Read this page starts reading the active tab and closes the popup', async () => {
  const page = await openPage('popup.html', { settings: { engine: 'kokoro' } });
  await wait();
  assert.equal(page.$('#read').textContent.trim(), 'Read this page');
  assert.equal(page.$('#read-page').hidden, true);
  page.$('#read').click();
  await wait();
  assert.deepEqual(starts(page), [{ type: 'start-reading', tabId: 7, mode: 'toggle' }]);
  assert.equal(page.record.closed, 1);

  page.$('#pick').click();
  await wait();
  assert.equal(starts(page).at(-1).mode, 'pick');
});

test('with text selected, the main button reads just that and says how long it takes', async () => {
  const page = await openPage('popup.html', { selectionWords: 310, settings: { rate: 1 } });
  await wait();
  assert.equal(page.$('#read').textContent.trim(), 'Read selection');
  assert.equal(page.$('#selection-note').hidden, false);
  assert.equal(page.$('#selection-note').textContent.trim(), '310 words selected · about 2 minutes');
  assert.equal(page.$('#read-page').hidden, false);
  page.$('#read').click();
  await wait();
  assert.equal(starts(page).at(-1).mode, 'selection');
  page.$('#read-page').click();
  await wait();
  assert.equal(starts(page).at(-1).mode, 'toggle');
});

test('a page Chrome keeps extensions out of says so, and nothing starts', async () => {
  const page = await openPage('popup.html', { tab: { id: 3, url: 'chrome://settings/' } });
  await wait();
  page.$('#read').click();
  await wait();
  assert.equal(page.$('#notice').hidden, false);
  assert.match(page.$('#notice-text').textContent, /Chrome doesn't let extensions read this page/);
  assert.equal(starts(page).length, 0);
  assert.equal(page.record.closed, 0);
});

// --- The page in other forms ---

test('Open in reader view asks the service worker for the tab and closes; a problem is said in plain words', async () => {
  let answer = { ok: true };
  const page = await openPage('popup.html', { reply: (message) => (message.type === 'open-reader' ? answer : {}) });
  const button = page.$('#open-reader');
  assert.equal(button.textContent.trim(), 'Open in reader view', 'its label is in the page from the start');
  assert.equal(button.disabled, false, 'ready for an ordinary page');
  button.click();
  await wait();
  assert.deepEqual(page.record.messages.filter((m) => m.type === 'open-reader'), [{ type: 'open-reader', tabId: 7 }]);
  assert.equal(page.record.closed, 1);

  answer = { code: 'no-text' };
  button.click();
  await wait();
  assert.equal(page.$('#status').textContent, "Tellry didn't find any text to show on this page.");
  assert.equal(page.record.closed, 1, 'stays open to say so');
});

test("on a page Chrome keeps extensions out of, Open in reader view stays where it is, disabled", async () => {
  const page = await openPage('popup.html', { tab: { id: 3, url: 'chrome://settings/' } });
  assert.equal(page.$('#open-reader').disabled, true);
  assert.equal(page.$('#open-reader').hidden, false);
  assert.equal(page.$('#open-pdf').disabled, false, 'a PDF can be opened from anywhere');
});

test('Incognito keeps private documents out of the shared reader, queue and audio exports', async () => {
  const page = await openPage('popup.html', { tab: { id: 7, incognito: true, url: 'https://example.com/story' } });
  for (const id of ['open-reader', 'open-pdf', 'open-file', 'queue-add', 'save-audio']) {
    assert.equal(page.$('#' + id).disabled, true);
    assert.match(page.$('#' + id).title, /Incognito/);
  }
  const queue = { items: [{ id: 'q', status: 'queued', url: 'https://regular.example/story' }] };
  for (const listener of page.record.listeners) listener({ type: 'queue-changed', queue });
  await wait();
  assert.match(page.$('#queue-count').textContent, /Incognito/);
  assert.equal(page.$('#queue .queue-title'), null);
  assert.ok(!page.record.messages.some((msg) => msg.type === 'queue'));
  page.$('#read').click();
  await wait();
  assert.deepEqual(starts(page), [{ type: 'start-reading', tabId: 7, mode: 'toggle' }]);
});

test('Open a PDF opens the reader page with the PDF picker, beside the tab, and closes', async () => {
  const page = await openPage('popup.html', { tab: { id: 7, index: 3, url: 'https://example.com/story', windowId: 1, title: 'Story' } });
  const button = page.$('#open-pdf');
  assert.equal(button.textContent.trim(), 'Open a PDF…', 'its label is in the page from the start');
  button.click();
  await wait();
  assert.deepEqual(structuredClone(page.record.tabsCreated), [{ url: 'chrome-extension://narro/reader.html?pdf', index: 4 }]);
  assert.equal(page.record.closed, 1);
});

test('on a PDF, the main button says Read this PDF and asks for the tab as usual', async () => {
  const page = await openPage('popup.html', { pdf: true, tab: { id: 9, index: 2, url: 'https://example.com/report.pdf', windowId: 1, title: 'report.pdf' } });
  await wait();
  assert.equal(page.$('#read').textContent.trim(), 'Read this PDF');
  page.$('#read').click();
  await wait();
  assert.deepEqual(starts(page), [{ type: 'start-reading', tabId: 9, mode: 'toggle' }]);
});

test("a PDF on this computer Tellry can't look at is still named by its address", async () => {
  const page = await openPage('popup.html', { scriptError: 'Cannot access contents of url', tab: { id: 4, url: 'file:///C:/Papers/notes.pdf', windowId: 1 } });
  await wait();
  assert.equal(page.$('#read').textContent.trim(), 'Read this PDF');
  assert.equal(page.$('#open-reader').disabled, false, 'the service worker sends it to reader view, to be chosen');
});

// --- Recoveries ---

test('a cloud voice with no key says so on opening, with the way to add one', async () => {
  const profile = await browserProfile({ settings: { engine: 'openai' } });
  const page = await openPage('popup.html', { profile });
  await wait(60);
  assert.equal(page.$('#notice').hidden, false);
  assert.equal(page.$('#notice-text').textContent, 'OpenAI needs an API key before it can read.');
  page.$('#read').click();
  await wait();
  assert.equal(starts(page).length, 0);

  const add = page.$('#notice-actions button');
  assert.equal(add.textContent, 'Add it in Settings');
  add.click();
  await wait();
  assert.equal((await profile.session.get(OPEN_SECTION_KEY))[OPEN_SECTION_KEY], 'voices');
  assert.equal(page.record.opened, 1);
  assert.equal(page.record.closed, 1);
});

test('locked keys: the popup offers to unlock instead of starting, then reads', async () => {
  const page = await openPage('popup.html', { settings: { engine: 'openai' }, keys: { openai: 'sk-1' }, passphrase: 'correct horse' });
  await wait(60);
  const banner = page.$('#unlock');
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Your API keys are locked\./);
  assert.match(banner.textContent, /OpenAI needs its key to read\./);

  page.$('#read').click();
  await wait();
  assert.equal(starts(page).length, 0);
  assert.equal(page.$('#status').textContent, 'Unlock your API keys to read with this voice.');
  const field = banner.querySelector('input[type=password]');
  assert.equal(page.document.activeElement, field);

  field.value = 'correct horse';
  page.submit(banner.querySelector('form'));
  // The real key derivation takes a moment, longer with other tests running.
  await until(() => page.$('#status').textContent === 'Keys unlocked.', 'the popup to announce the unlock');
  assert.equal(page.document.activeElement, page.$('#read'));
  assert.equal(banner.querySelector('form').hidden, true);
  page.$('#read').click();
  await wait();
  assert.equal(starts(page).length, 1);

  // "Forgot your passphrase?" goes to API keys.
  const again = await openPage('popup.html', { settings: { engine: 'openai' }, keys: { openai: 'sk-1' }, passphrase: 'correct horse' });
  await wait(60);
  again.$('#unlock .link').click();
  await wait();
  assert.equal((await again.profile.session.get(OPEN_SECTION_KEY))[OPEN_SECTION_KEY], 'keys');
});

test('an in-browser voice reads with the keys locked: nothing to unlock', async () => {
  const page = await openPage('popup.html', { settings: { engine: 'kokoro' }, keys: { openai: 'sk-1' }, passphrase: 'correct horse' });
  await wait(60);
  assert.equal(page.$('#unlock').hidden, true);
  page.$('#read').click();
  await wait();
  assert.equal(starts(page).length, 1);
});

test('access refused: Allow access asks again, then reading starts', async () => {
  const page = await openPage('popup.html', { settings: { engine: 'openai' }, keys: { openai: 'sk-1' }, granted: [], grant: false });
  await wait(60);
  assert.equal(page.$('#notice-text').textContent, 'Tellry needs access to OpenAI to use this voice.', 'said on opening');
  page.$('#read').click();
  await wait();
  assert.deepEqual(page.access.requests, [['https://api.openai.com/*']]);
  assert.equal(starts(page).length, 0);
  assert.equal(page.$('#notice-text').textContent, 'Tellry needs access to OpenAI to use this voice.');
  // Reading isn't choosing an engine: nothing is left for the service worker to apply.
  assert.equal((await page.profile.session.get(PENDING_ENGINE_KEY))[PENDING_ENGINE_KEY], undefined, 'no engine choice left');

  page.access.grant = true;
  const allow = page.$('#notice-actions button');
  assert.equal(allow.textContent, 'Allow access');
  allow.click();
  await wait();
  assert.equal(page.$('#notice').hidden, true);
  assert.equal(starts(page).length, 1);
});

// --- Now reading, and jumping to a paragraph ---

test('now reading: status, play/pause, stop, and the paragraph bar', async () => {
  const readerState = { tabId: 12, status: 'playing', title: 'Rivers', paragraphIndex: 2, paragraphCount: 6, sentenceIndex: 4, sentenceCount: 30 };
  const page = await openPage('popup.html', { readerState });
  await wait();
  const now = page.$('#now');
  assert.equal(now.hidden, false);
  assert.equal(now.querySelector('.now-status').textContent, 'Reading · sentence 5 of 30');
  assert.equal(now.querySelector('.now-title').textContent, 'Rivers');
  assert.equal(now.querySelector('.now-toggle').getAttribute('aria-label'), 'Pause reading');
  assert.equal(page.$('#reading-hint').hidden, false);
  assert.equal(page.$('#read-actions').hidden, false, 'another tab is reading: this one can still start');

  const parts = [...now.querySelectorAll('.pseg')];
  assert.equal(parts.length, 6);
  assert.deepEqual(parts.map((part) => part.getAttribute('aria-label')), [1, 2, 3, 4, 5, 6].map((n) => `Paragraph ${n} of 6`));
  assert.equal(parts[2].getAttribute('aria-current'), 'true');
  assert.deepEqual(parts.map((part) => part.classList.contains('done')), [true, true, false, false, false, false]);
  assert.deepEqual(parts.map((part) => part.tabIndex), [-1, -1, 0, -1, -1, -1], 'one tab stop, on the paragraph being read');
  assert.equal(now.querySelector('.pbar').getAttribute('role'), 'group');

  parts[2].focus();
  page.press('ArrowRight');
  page.press('ArrowRight');
  assert.equal(page.document.activeElement, parts[4]);
  assert.equal(controls(page).length, 0, 'moving along the bar doesn\'t jump');
  page.press('Home');
  assert.equal(page.document.activeElement, parts[0]);
  page.press('End');
  page.document.activeElement.click();
  await wait();
  assert.deepEqual(controls(page), [{ type: 'remote-control', action: 'seek-paragraph', paragraphIndex: 5 }]);

  now.querySelector('.now-toggle').click();
  now.querySelector('.now-stop').click();
  await wait();
  assert.deepEqual(controls(page).slice(1).map((message) => message.action), ['toggle', 'stop']);

  // It follows the reading tab as it goes on, from any tab.
  await page.profile.session.set({ readerState: { ...readerState, status: 'paused', paragraphIndex: 3 } });
  await wait();
  assert.equal(now.querySelector('.now-status').textContent, 'Paused · sentence 5 of 30');
  assert.equal(now.querySelector('.now-toggle').getAttribute('aria-label'), 'Resume reading');
  assert.equal(parts[3].getAttribute('aria-current'), 'true');
  await page.profile.session.remove('readerState');
  await wait();
  assert.equal(now.hidden, true);
  assert.equal(page.$('#reading-hint').hidden, true);
});

test('without paragraph positions there is no bar to jump with', async () => {
  const page = await openPage('popup.html', { readerState: { tabId: 12, status: 'playing', title: 'Rivers' } });
  await wait();
  assert.equal(page.$('#now .seek').hidden, true);
  assert.equal(page.$('#now .now-status').textContent, 'Reading');
  const bad = await openPage('popup.html', { readerState: { tabId: 12, status: 'playing', title: 'Rivers', paragraphIndex: 9, paragraphCount: 4 } });
  await wait();
  assert.equal(bad.$('#now .seek').hidden, true, 'an index past the end is ignored');
});

test('while this tab is the one reading, Now reading is its control', async () => {
  const page = await openPage('popup.html', { readerState: { tabId: 7, status: 'playing', title: 'This page' } });
  await wait();
  assert.equal(page.$('#read-actions').hidden, true);
});

// --- Voice and speed ---

test('the voice line names the voice, its engine and its cost; a local server\'s cost is unknown', async () => {
  const kokoro = await openPage('popup.html', { settings: { engine: 'kokoro', kokoro: { voice: 'af_heart' } } });
  await wait();
  assert.equal(kokoro.$('#voice-name').textContent, 'Heart');
  assert.equal(kokoro.$('#voice-detail').textContent, 'Kokoro · US English · female · free, offline');

  const server = await openPage('popup.html', { settings: { engine: 'localServer', localServer: { baseUrl: 'http://localhost:8880/v1', voice: 'af_bella' } } });
  await wait();
  assert.equal(server.$('#voice-name').textContent, 'af_bella');
  assert.match(server.$('#voice-detail').textContent, /cost unknown$/);
  assert.doesNotMatch(server.$('#voice-detail').textContent, /free/);
  assert.equal(server.$('#foot-hint').textContent, 'Servers are added in Settings');
});

test('the voice chooser changes the voice at once and saves only that', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', kokoro: { voice: 'af_heart' }, rate: 1.3 } });
  const page = await openPage('popup.html', { profile });
  await wait();
  page.$('#voice').click();
  await wait();
  const dialog = page.$('#voice-dialog');
  assert.equal(dialog.hasAttribute('open'), true);
  // The 1.8 picker: the engine in use's voices, searchable, each with a Preview button.
  assert.deepEqual([...dialog.querySelectorAll('.vp-group')].map((group) => group.textContent), ['Kokoro']);
  assert.ok(dialog.querySelector('.vp-search input[type=search]'));
  const voiceOf = (radio) => JSON.parse(radio.value).options.voice; // a radio's value is its voice's key
  const radios = [...dialog.querySelectorAll('.vp-list input[type=radio]')];
  assert.equal(radios.length, 25, 'every Kokoro voice');
  assert.equal(radios.every((radio) => radio.closest('.vp-voice').querySelector('.vp-preview')), true, 'a Preview button on each');
  assert.equal(page.document.activeElement, radios.find((radio) => voiceOf(radio) === 'af_heart'), 'the keyboard starts on the voice in use');
  assert.equal(dialog.querySelector('.dialog-model').hidden, true, 'Kokoro has no model to choose');

  const other = radios.find((radio) => voiceOf(radio) !== 'af_heart');
  other.dispatchEvent(new page.window.Event('pointerdown', { bubbles: true }));
  other.click();
  await wait(60);
  const saved = (await profile.local.get('settings')).settings;
  assert.equal(saved.kokoro.voice, voiceOf(other));
  assert.equal(saved.rate, 1.3, 'the rest as it was');
  assert.equal(page.$('#voice-name').textContent, other.parentElement.querySelector('.vp-name').textContent);

  dialog.querySelector('.dialog-done').click();
  await wait();
  assert.equal(dialog.hasAttribute('open'), false);
  assert.equal(page.document.activeElement, page.$('#voice'), 'the focus goes back');
});

test('a voice reached with the arrow keys is saved after a moment, or when the chooser closes', async () => {
  const profile = await browserProfile({ settings: { engine: 'kitten' } });
  const page = await openPage('popup.html', { profile });
  await wait();
  page.$('#voice').click();
  await wait();
  const dialog = page.$('#voice-dialog');
  const radios = [...dialog.querySelectorAll('.vp-list input[type=radio]')];
  const next = radios.find((radio) => !radio.checked);
  const voice = JSON.parse(next.value).options.voice;
  next.checked = true;
  next.dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await wait(60);
  assert.notEqual((await profile.local.get('settings')).settings.kitten?.voice, voice, 'not yet');
  dialog.querySelector('.dialog-close').click();
  await wait(60);
  assert.equal((await profile.local.get('settings')).settings.kitten.voice, voice);
});

test('OpenAI\'s chooser offers its models; a model without the voice moves to the default voice', async () => {
  const profile = await browserProfile({ settings: { engine: 'openai', openai: { model: 'gpt-4o-mini-tts', voice: 'nova' } }, keys: { openai: 'sk-1' } });
  const page = await openPage('popup.html', { profile });
  await wait();
  page.$('#voice').click();
  await wait();
  const dialog = page.$('#voice-dialog');
  const model = dialog.querySelector('.dialog-model select');
  assert.equal(dialog.querySelector('.dialog-model').hidden, false);
  assert.ok([...model.options].some((option) => option.value === 'gpt-realtime-2.1-mini'));
  model.value = 'gpt-realtime-2.1-mini';
  model.dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await wait(60);
  const saved = (await profile.local.get('settings')).settings;
  assert.equal(saved.openai.model, 'gpt-realtime-2.1-mini');
  assert.equal(saved.openai.voice, 'marin', 'nova isn\'t a realtime voice');
});

test('Kitten\'s chooser offers its models, then a Kitten TTS 2 model\'s languages and weights; Japanese with the Mini only', async () => {
  const profile = await browserProfile({ settings: { engine: 'kitten', kitten: { voice: 'Bruno' } } });
  const page = await openPage('popup.html', { profile });
  await wait();
  page.$('#voice').click();
  await wait();
  const dialog = page.$('#voice-dialog');
  const field = (name) => dialog.querySelector(`.dialog-${name}`);
  const values = (name) => [...field(name).querySelector('select').options].map((option) => option.value);
  const choose = async (name, value) => {
    const select = field(name).querySelector('select');
    select.value = value;
    select.dispatchEvent(new page.window.Event('change', { bubbles: true }));
    await wait(60);
  };
  const voices = () => [...dialog.querySelectorAll('.vp-list input[type=radio]')].map((radio) => JSON.parse(radio.value).options.voice);
  const saved = async () => (await profile.local.get('settings')).settings.kitten;

  assert.equal(field('model').hidden, false);
  assert.equal(field('model').querySelector('select').value, 'nano-0.8', '1.7\'s settings: Nano 0.8');
  assert.deepEqual(values('model'), ['nano-0.8', 'kitten-2-nano', 'kitten-2-mini']);
  assert.equal(field('language').hidden, true);
  assert.equal(field('weights').hidden, true);
  assert.deepEqual(await saved(), { voice: 'Bruno' }, 'nothing saved by opening it');

  await choose('model', 'kitten-2-nano');
  assert.equal(field('language').hidden, false);
  assert.equal(values('language').includes('ja'), false);
  await choose('model', 'kitten-2-mini');
  assert.equal(values('language').includes('ja'), true);
  await choose('language', 'ja');
  assert.deepEqual(voices(), ['yuki', 'sakura', 'haruka', 'aoi', 'haruto']);
  assert.equal(field('weights').hidden, false);
  await choose('weights', 'int4');
  const kitten = await saved();
  assert.deepEqual([kitten.model, kitten.language, kitten.weights, kitten.voice], ['kitten-2-mini', 'ja', 'int4', 'yuki']);
  assert.equal(page.$('#voice-name').textContent, 'Yuki');
  assert.equal(page.$('#voice-detail').textContent.startsWith('Kitten TTS 2 Mini · Japanese'), true);

  await choose('model', 'nano-0.8');
  assert.equal((await saved()).voice, 'Bruno', 'Nano 0.8 gets its voice back');
  assert.equal(field('language').hidden, true);
  dialog.querySelector('.dialog-done').click();
  await wait();
});

test('speed: the slider, its buttons and the presets save the speed', async () => {
  const profile = await browserProfile({ settings: { rate: 1 } });
  const page = await openPage('popup.html', { profile });
  await wait();
  assert.equal(page.$('#rate-out').textContent, '1.0×');
  assert.equal(page.$('[data-preset="1"]').getAttribute('aria-pressed'), 'true');
  page.$('[data-preset="1.5"]').click();
  await wait(60);
  assert.equal((await profile.local.get('settings')).settings.rate, 1.5);
  assert.equal(page.$('[data-preset="1.5"]').getAttribute('aria-pressed'), 'true');
  page.$('#faster').click();
  page.$('#faster').click();
  await wait(250);
  assert.equal((await profile.local.get('settings')).settings.rate, 1.7);
  assert.equal(page.$('#rate').getAttribute('aria-valuetext'), '1.7 times');
  for (let i = 0; i < 30; i += 1) page.$('#slower').click();
  await wait(250);
  assert.equal((await profile.local.get('settings')).settings.rate, 0.5, 'never below 0.5×');
});

test('saved servers: the popup switches between them and asks for the new address', async () => {
  const profile = await browserProfile({
    settings: {
      engine: 'localServer',
      localServer: { baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
      activeLocalProfile: 'a',
      localServerProfiles: [
        { id: 'a', name: 'Desktop', baseUrl: 'http://localhost:8880/v1', model: 'kokoro', voices: '', voice: 'af_heart' },
        { id: 'b', name: 'Laptop', baseUrl: 'https://192.168.1.20:5005/v1', model: 'orpheus', voices: '', voice: 'tara' },
      ],
    },
    granted: ['http://localhost/*'], // Chrome's match patterns leave out the port
  });
  const page = await openPage('popup.html', { profile });
  await wait(60);
  assert.equal(page.$('#server-field').hidden, false);
  assert.deepEqual([...page.$('#server').options].map((option) => option.text), ['Desktop', 'Laptop']);
  page.$('#server').value = 'b';
  page.$('#server').dispatchEvent(new page.window.Event('change', { bubbles: true }));
  await wait(60);
  const saved = (await profile.local.get('settings')).settings;
  assert.equal(saved.activeLocalProfile, 'b');
  assert.equal(saved.localServer.baseUrl, 'https://192.168.1.20:5005/v1');
  assert.deepEqual(page.access.requests.at(-1), ['https://192.168.1.20/*']);
  assert.equal(page.$('#voice-name').textContent, 'tara');

  const one = await openPage('popup.html', { settings: { engine: 'localServer' } });
  await wait();
  assert.equal(one.$('#server-field').hidden, true, 'no list with one server');
});

const siteServers = () => {
  const alpha = { id: 'a', name: 'Alpha', baseUrl: 'https://alpha.test/v1', model: 'a-model', voice: 'a-main', voices: '' };
  const beta = { id: 'b', name: 'Beta', baseUrl: 'https://beta.test/v1', model: 'b-model', voice: 'b-main', voices: '', cost: 'paid' };
  const voice = { engine: 'localServer', profile: 'b', options: { model: 'site-model', voice: 'b-pinned' } };
  return {
    engine: 'localServer', activeLocalProfile: 'a', localServerProfiles: [alpha, beta],
    localServer: { baseUrl: alpha.baseUrl, model: alpha.model, voice: alpha.voice, voices: '' },
    siteOverrides: [{ host: 'example.com', rate: 1.4, voice }],
  };
};
const serverKeys = { 'profile:a': 'key-a', 'profile:b': 'key-b' };
const serverLists = async (url) => ({
  ok: true, json: async () => ({ voices: [url.startsWith('https://alpha.test/') ? 'a-only' : 'b-only'] }),
});
const listedVoices = (page) => page.$$('#voice-dialog .vp-name').map((el) => el.textContent);
const serverRequests = (page) => page.record.requests.filter((r) => r.url.endsWith('/audio/voices'));

test('a pinned server supplies the field, permission, key, voices and preview, and switching only changes the site', async () => {
  const settings = siteServers();
  const page = await openPage('popup.html', {
    settings, keys: serverKeys, granted: ['https://beta.test/*'], fetch: serverLists, reply: () => ({ ok: true }),
  });
  assert.equal(page.$('#server').value, 'b');
  assert.equal(page.$('#voice-name').textContent, 'b-pinned');
  page.$('#voice').click();
  await until(() => page.$('#voice-dialog .vp-note').hidden, 'Beta lookup');
  assert.deepEqual(serverRequests(page), [{ url: 'https://beta.test/v1/audio/voices', auth: 'Bearer key-b' }]);
  assert.deepEqual(page.access.requests, []);
  assert.deepEqual(listedVoices(page), ['b-pinned', 'b-only']);
  assert.equal(page.$('#voice-dialog input:checked').closest('.vp-voice').querySelector('.vp-name').textContent, 'b-pinned');
  page.$$('#voice-dialog .vp-preview').at(-1).click();
  const preview = page.record.messages.find((m) => m.type === 'preview');
  assert.deepEqual(preview.target, { engine: 'localServer', profile: 'b', options: { model: 'site-model', voice: 'b-only' } });
  assert.deepEqual(preview.serverTerms, { endpoint: 'https://beta.test/v1', tier: 'paid' });
  assert.ok(!JSON.stringify(preview).includes('key-b'));
  page.$('#voice-dialog .dialog-done').click();

  const switchTo = async (id, name) => {
    page.$('#server').value = id;
    page.$('#server').dispatchEvent(new page.window.Event('change', { bubbles: true }));
    await until(() => page.$('#voice-name').textContent === name && serverRequests(page).at(-1)?.auth === 'Bearer key-' + id, 'switch to ' + name);
    const saved = await page.stored();
    assert.equal(saved.activeLocalProfile, 'a');
    assert.equal(saved.localServer.baseUrl, settings.localServer.baseUrl);
    assert.equal(saved.localServer.voice, 'a-main');
    assert.deepEqual(saved.localServerProfiles, settings.localServerProfiles);
    assert.deepEqual(saved.siteOverrides, [{ host: 'example.com', rate: 1.4, voice: {
      engine: 'localServer', profile: id, options: { model: id + '-model', voice: name },
    } }]);
    assert.equal(page.$('#server').value, id);
  };
  await switchTo('a', 'a-main');
  assert.deepEqual(page.access.requests, [['https://alpha.test/*']]);
  page.$('#voice').click();
  await until(() => listedVoices(page).includes('a-only'), 'Alpha list');
  assert.deepEqual(listedVoices(page), ['a-main', 'a-only']);
  page.$('#voice-dialog .dialog-done').click();
  await switchTo('b', 'b-main');
});

test('a pinned server without host access never borrows the global permission or fetches a list', async () => {
  const page = await openPage('popup.html', { settings: siteServers(), keys: serverKeys, granted: ['https://alpha.test/*'], fetch: serverLists });
  page.$('#voice').click();
  await until(() => page.$('#voice-dialog .vp-note').hidden, 'permission check');
  assert.deepEqual(serverRequests(page), []);
  assert.deepEqual(listedVoices(page), ['b-pinned']);
  assert.deepEqual(page.access.requests, []);
  page.$('#voice-dialog .dialog-done').click();
});

test('an open chooser drops previous lists and late responses when a profile changes or moves', async () => {
  const settings = siteServers();
  let finishAlpha;
  const page = await openPage('popup.html', {
    settings, keys: serverKeys,
    fetch: async (url) => {
      if (url.endsWith('/audio/voices') && url.includes('alpha.test')) {
        // Ignore abort deliberately, so a stale response reaches the caller.
        return new Promise((resolve) => { finishAlpha = () => resolve(serverLists(url)); });
      }
      if (url.includes('/moved/')) return { ok: true, json: async () => ({ voices: ['moved-only'] }) };
      return serverLists(url);
    },
  });
  page.$('#voice').click();
  await until(() => listedVoices(page).includes('b-only'), 'first Beta list');
  const betaRadio = page.$$('#voice-dialog .vp-list input').at(-1);
  betaRadio.click(); // a pending keyboard change must not be saved for the next profile
  await page.profile.local.set({ settings: { ...settings, siteOverrides: [] } });
  await until(() => finishAlpha, 'Alpha lookup');
  assert.deepEqual(listedVoices(page), ['a-main'], 'Beta list cleared before Alpha replies');
  await page.profile.local.set({ settings });
  await until(() => serverRequests(page).length === 3 && listedVoices(page).includes('b-only'), 'return to Beta');
  finishAlpha();
  await wait();
  assert.deepEqual(listedVoices(page), ['b-pinned', 'b-only']);
  const moved = structuredClone(settings);
  moved.localServerProfiles[1].baseUrl = 'https://beta.test/moved';
  await page.profile.keyStore.writeSettingsAndKeys(() => ({ settings: moved, set: { 'profile:b': 'key-moved' } }));
  await until(() => listedVoices(page).includes('moved-only'), 'same profile at a new endpoint');
  assert.deepEqual(listedVoices(page), ['b-pinned', 'moved-only']);
  assert.deepEqual(serverRequests(page).map((r) => r.auth), ['Bearer key-b', 'Bearer key-a', 'Bearer key-b', 'Bearer key-moved']);
  page.$('#voice-dialog .dialog-done').click();
  await wait();
  assert.deepEqual((await page.stored()).siteOverrides, settings.siteOverrides);
  assert.equal(page.profile.saves.some((s) => s.localServer?.voice === 'b-only'), false);
});

test('changes made elsewhere show in the popup at once', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', kokoro: { voice: 'af_heart' }, rate: 1 } });
  const page = await openPage('popup.html', { profile });
  await wait();
  const settings = (await profile.local.get('settings')).settings;
  await profile.local.set({ settings: { ...settings, engine: 'piper', rate: 2 } });
  await wait(60);
  assert.match(page.$('#voice-detail').textContent, /^Piper/);
  assert.equal(page.$('#rate-out').textContent, '2.0×');
});

test('All settings opens the settings page', async () => {
  const page = await openPage('popup.html');
  await wait();
  assert.equal(page.$('#settings').getAttribute('aria-label'), 'All settings');
  page.$('#settings').click();
  await wait();
  assert.equal(page.record.opened, 1);
  assert.equal(page.record.closed, 1);
});

// --- Theme colour ---

test('the popup opens in the saved theme colour, logo included, and green adds nothing', async () => {
  const green = await openPage('popup.html', { settings: { engine: 'kokoro' } });
  await wait();
  assert.equal(green.$('#tellry-accent'), null);
  assert.equal(green.$('.wordmark img.logo').getAttribute('src'), 'icons/tellry.svg');

  const profile = await browserProfile({ settings: { engine: 'kokoro', display: { accent: 'blue' } } });
  const page = await openPage('popup.html', { profile });
  await wait();
  assert.equal(page.$('#tellry-accent').textContent, accentCss('blue'));
  assert.equal(page.$('.wordmark img.logo').getAttribute('src'), `data:image/svg+xml,${encodeURIComponent(logoSvg('blue'))}`);
  // Changed in the settings while the popup is open.
  await profile.keyStore.writeSettings((s) => ({ ...s, display: { ...s.display, accent: 'pink' } }));
  await wait(60);
  assert.equal(page.$('#tellry-accent').textContent, accentCss('pink'));
});

test('popup per-site override bar saves and resets custom settings for the active host', async () => {
  const profile = await browserProfile({ settings: { engine: 'kokoro', rate: 1.3 } });
  const page = await openPage('popup.html', { profile, tab: { id: 7, url: 'https://en.wikipedia.org/wiki/Audio', windowId: 1, title: 'Audio' } });
  await wait();
  assert.equal(page.$('#site-bar').hidden, false);
  assert.equal(page.$('#site-label').textContent, 'This site: en.wikipedia.org');
  assert.equal(page.$('#site-save').hidden, false);
  assert.equal(page.$('#site-reset').hidden, true);

  page.$('#site-save').click();
  await wait();
  const afterSave = (await profile.local.get('settings')).settings;
  assert.equal(afterSave.siteOverrides.length, 1);
  assert.equal(afterSave.siteOverrides[0].host, 'en.wikipedia.org');
  assert.equal(afterSave.siteOverrides[0].rate, 1.3);
  assert.equal(page.$('#site-label').textContent, 'Custom for en.wikipedia.org');
  assert.equal(page.$('#site-reset').hidden, false);

  page.$('#site-reset').click();
  await wait();
  const afterReset = (await profile.local.get('settings')).settings;
  assert.equal(afterReset.siteOverrides.length, 0);
  assert.equal(page.$('#site-save').hidden, false);
});

test('popup sleep timer controls send set, extend, and clear messages and show live status', async () => {
  let active = null;
  const page = await openPage('popup.html', {
    reply: (msg) => {
      if (msg.type === 'sleep-timer-set') {
        active = msg.mode === 'minutes' ? { mode: 'minutes', minutes: msg.minutes, endsAt: Date.now() + msg.minutes * 60_000, fadeOut: true } : { mode: msg.mode };
        return { ok: true, timer: active };
      }
      if (msg.type === 'sleep-timer-extend') {
        active = { mode: 'minutes', minutes: 20, endsAt: Date.now() + 20 * 60_000, fadeOut: true };
        return { ok: true, timer: active };
      }
      if (msg.type === 'sleep-timer-clear') {
        active = null;
        return { ok: true, timer: null };
      }
      return {};
    },
  });
  await wait();
  assert.equal(page.$('#sleep-presets').hidden, false);
  assert.equal(page.$('#sleep-active').hidden, true);

  page.$('[data-sleep-min="15"]').click();
  await wait();
  assert.equal(page.$('#sleep-presets').hidden, true);
  assert.equal(page.$('#sleep-active').hidden, false);
  assert.match(page.$('#sleep-status').textContent, /^Sleep: 1[45]:\d\d$/);

  page.$('#sleep-extend').click();
  await wait();
  assert.match(page.$('#sleep-status').textContent, /^Sleep: (19|20):\d\d$/);

  page.$('#sleep-cancel').click();
  await wait();
  assert.equal(page.$('#sleep-presets').hidden, false);
  assert.equal(page.$('#sleep-status').textContent, 'Sleep timer');
});
