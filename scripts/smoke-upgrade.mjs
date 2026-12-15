// node scripts/smoke-upgrade.mjs dist <unpacked older release> [...]
// Read using the previous build, replace the unpacked package at
// the same path and reload it. Only loopback traffic and temporary data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, renameSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { launchWithExtension, openSettings, startServer, tabIdOf, until } from './smoke-kit.mjs';

const [, , current, ...previous] = process.argv;
if (!previous.length) throw new Error('Provide at least one unpacked legacy package.');
const article = { body: '<title>Upgrade article</title><main>' + Array.from({length: 50},
  (_, n) => '<p>Passage ' + n + ' follows the path from the village to the river through the woods.</p>').join('') + '</main>' };
const server = await startServer({ '/previous': article });
const url = server.origin + '/previous';
const queued = server.origin + '/later';
async function check(old) {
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
    const tab = await run.browser.newPage();
    await tab.goto(url);
    const tabId = await tabIdOf(page, url);
    const reply = await page.evaluate(tabId => chrome.runtime.sendMessage({type: 'start-reading', mode: 'toggle', tabId}), tabId);
    assert.ok(reply?.ok, JSON.stringify(reply));
    await until(() => server.speech.length, 'loopback playback');
  }
  try {
    install(old);
    run = await launchWithExtension(extension, { extension, userDataDir, allowInstall: true });
    const id = run.id;
    const before = await openSettings(run.browser, id, { engine: 'localServer',
      localServer: { baseUrl: server.origin + '/v1', voice: 'af_heart', model: 'kokoro' } });
    await before.evaluate(url => chrome.runtime.sendMessage({type: 'queue', action: 'add', url}), queued);
    server.speech.length = 0;
    await play(before);
    await until(() => before.evaluate(async () => (await chrome.storage.session.get('readerState')).readerState?.status === 'playing'), 'first reading');
    await before.evaluate(() => chrome.runtime.sendMessage({type: 'remote-control', action: 'seek-paragraph', paragraphIndex: 12}));
    await until(() => before.evaluate(async url => (await chrome.storage.local.get('positions')).positions?.[url]?.index >= 12, url), 'legacy position');
    await before.evaluate(() => chrome.runtime.sendMessage({type: 'remote-control', action: 'stop'}));
    const prior = await before.evaluate(async url => (await chrome.storage.local.get('positions')).positions?.[url], url);
    assert.ok(prior?.index >= 12, 'old release saved the stopped passage');
    console.log('Stopped at', prior.index);
    // Reinstall the unpacked package at the same path to trigger a real
    // extension reload. Changing the directory between launches can leave
    // Chrome using its cached worker.
    renameSync(extension, join(root, 'previous'));
    const version = install(current);
    assert.equal(await run.browser.installExtension(extension), id);
    const after = await openSettings(run.browser, id);
    assert.equal(await after.evaluate(() => chrome.runtime.getManifest().version), version);
    await until(() => after.evaluate(async () => (await chrome.storage.local.get('positions')).positions?.format === 'tellry-reading-v1'), 'encrypted position');
    const data = await after.evaluate(async () => chrome.storage.local.get(['rememberReading','settings','positions']));
    assert.equal(data.settings.engine, 'localServer');
    assert.notEqual(data.rememberReading, true);
    assert.ok(!JSON.stringify(data.positions).includes(url));
    const queue = await after.evaluate(() => chrome.runtime.sendMessage({type:'queue', action:'get'}));
    assert.ok(JSON.stringify(queue).includes(queued), 'queued URL survives upgrade');
    server.speech.length = 0;
    await play(after);
    assert.match(server.speech[0], /^Passage (1[2-9]|[2-4]\d)\b/);
    console.log('PASS: queued link, speech settings and encrypted resume after a direct upgrade');
  } finally {
    await run?.close();
    rmSync(root, { recursive: true, force: true });
  }
}
try { for (const source of previous) await check(source); }
finally { await server.close(); }
