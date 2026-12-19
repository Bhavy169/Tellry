// node scripts/smoke-upgrade.mjs dist <unpacked older release> [...]
// Read using the previous build, replace the unpacked package at
// the same path and reload it. Only loopback traffic and temporary data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, renameSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { launchWithExtension, openSettings, startServer, tabIdOf, until } from './smoke-kit.mjs';
import { startMockServer } from './mock-speech-server.mjs';
import { book, interruptedClip, keepDocument, reopenDocument, interruptBook, finishBook } from './smoke-upgrade-book.mjs';

const [, , current, ...previous] = process.argv;
if (!previous.length) throw new Error('Provide at least one unpacked legacy package.');
const article = { body: '<title>Upgrade article</title><main>' + Array.from({length: 50},
  (_, n) => '<p>Passage ' + n + ' follows the path from the village to the river through the woods.</p>').join('') + '</main>' };
const server = await startServer({ '/previous': article, '/book': book });
const bookUrl = server.origin + '/book';
const url = server.origin + '/previous';
const queued = server.origin + '/later';
async function check(old) {
  let holdRequest = true;
  const voice = await startMockServer({ seconds: 2, hold: input => holdRequest && input === interruptedClip });
  const spoken = () => voice.requests.filter(request => request.input).map(request => request.input);
  const root = mkdtempSync(join(tmpdir(), 'tl-upgrade-'));
  const extension = join(root, 'extension');
  const userDataDir = join(root, 'profile');
  let run;
  function install(source) {
    cpSync(source, extension, { recursive: true });
    const path = join(extension, 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.host_permissions = ['http://127.0.0.1/*'];
    writeFileSync(path, JSON.stringify(manifest));
    console.log('Installed', manifest.version);
    return manifest.version;
  }
  async function play(page) {
    const start = spoken().length;
    const tab = await run.browser.newPage();
    await tab.goto(url);
    const tabId = await tabIdOf(page, url);
    const reply = await page.evaluate(tabId => chrome.runtime.sendMessage({type: 'start-reading', mode: 'toggle', tabId}), tabId);
    assert.ok(reply?.ok, JSON.stringify(reply));
    await until(() => spoken().length > start, 'loopback playback');
    await until(() => page.evaluate(async () => (await chrome.storage.session.get('readerState')).readerState?.status === 'playing'), 'playing');
    return spoken()[start];
  }
  try {
    const from = install(old);
    const [major, minor] = from.split('.').map(Number);
    const atLeast = (a, b) => major > a || (major === a && minor >= b);
    const books = atLeast(4, 4);
    const position = page => page.evaluate(async key => {
      const { positions } = await chrome.storage.local.get('positions');
      if (positions?.format === 'tellry-reading-v1') return chrome.runtime.sendMessage({ type: 'read-position', key });
      return positions?.[key];
    }, url);
    run = await launchWithExtension(extension, { extension, userDataDir, allowInstall: true });
    console.log(run.version);
    const id = run.id;
    const serverFields = { baseUrl: voice.url, model: 'kokoro', voices: 'af_sky, am_adam', voice: 'af_sky' };
    const profiles = [
      { id: 'desk', name: 'Desk', ...serverFields, voice: 'am_adam' },
      { id: 'books', name: 'Books', ...serverFields },
    ];
    const before = await openSettings(run.browser, id, {
      engine: 'localServer', localServer: { ...serverFields, apiKey: '' },
      localServerProfiles: profiles, activeLocalProfile: 'books',
    });
    assert.equal(await before.evaluate(() => chrome.runtime.getManifest().version), from);
    if (books) await keepDocument(run);
    if (atLeast(3, 6)) await before.evaluate(() => chrome.storage.local.set({ rememberReading: true }));
    await before.evaluate(url => chrome.runtime.sendMessage({type: 'queue', action: 'add', url}), queued);
    await play(before);
    await before.evaluate(() => chrome.runtime.sendMessage({type: 'remote-control', action: 'seek-paragraph', paragraphIndex: 12}));
    await until(async () => (await position(before))?.index >= 12, 'saved position');
    await before.evaluate(() => chrome.runtime.sendMessage({type: 'remote-control', action: 'stop'}));
    const prior = await position(before);
    assert.ok(prior?.index >= 12, 'old release saved the stopped passage');
    console.log('Stopped at', prior.index);
    const first = books && await interruptBook(before, bookUrl, spoken);
    if (books) {
      await run.close();
      run = null;
      holdRequest = false;
    }
    // Reinstall the unpacked package at the same path to trigger a real
    // extension reload. Changing the directory between launches can leave
    // Chrome using its cached worker.
    renameSync(extension, join(root, 'previous'));
    const version = install(current);
    if (books) run = await launchWithExtension(extension, { extension, userDataDir, allowInstall: true });
    assert.equal(run.id, id);
    assert.equal(await run.browser.installExtension(extension), id);
    const after = await openSettings(run.browser, id);
    assert.equal(await after.evaluate(() => chrome.runtime.getManifest().version), version);
    await until(() => after.evaluate(async () => (await chrome.storage.local.get('positions')).positions?.format === 'tellry-reading-v1'), 'encrypted position');
    const data = await after.evaluate(async () => chrome.storage.local.get(['rememberReading','settings','positions']));
    assert.equal(data.settings.engine, 'localServer');
    assert.equal(data.settings.localServer.voice, 'af_sky');
    assert.equal(data.settings.localServer.model, 'kokoro');
    assert.equal(data.settings.localServer.baseUrl, voice.url);
    assert.equal(data.settings.activeLocalProfile, 'books');
    assert.deepEqual(data.settings.localServerProfiles, profiles);
    assert.equal(data.rememberReading === true, atLeast(3, 6));
    assert.ok(!JSON.stringify(data.positions).includes(url));
    assert.equal((await position(after))?.index, prior.index);
    const queue = await after.evaluate(() => chrome.runtime.sendMessage({type:'queue', action:'get'}));
    assert.ok(JSON.stringify(queue).includes(queued), 'queued URL survives upgrade');
    if (books) await finishBook(after, bookUrl, spoken, first, atLeast(4, 6));
    assert.ok((await play(after)).startsWith('Passage ' + prior.index + ' '), 'resume at the exact stopped passage');
    console.log('PASS: queued link, speech settings and encrypted resume after a direct upgrade');
    await after.evaluate(() => chrome.runtime.sendMessage({type: 'remote-control', action: 'stop'}));
    if (books) await reopenDocument(run, spoken);
    assert.ok(voice.requests.filter(r => r.input).every(r => r.voice === 'af_sky'));
  } finally {
    await Promise.all([run?.close(), voice.close()]);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
try { for (const source of previous) await check(source); }
finally { await server.close(); }
