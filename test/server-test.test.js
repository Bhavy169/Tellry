import { test } from 'node:test';
import assert from 'node:assert/strict';
import { originsFor, ENGINE_ORIGINS } from '../src/settings.js';
import { synthesize, testSpeech, TEST_SENTENCE } from '../src/engines.js';
import { loadLocalServerLists } from '../src/voice-lists.js';
import { canReadWith } from '../src/voice-targets.js';
import { hasEngineAccess } from '../src/engine-access.js';
import { createServer } from 'node:http';
import { startMockServer } from '../scripts/mock-speech-server.mjs';

// --- The access a server needs -------------------------------------------------------------------

const local = (baseUrl) => ({ engine: 'localServer', localServer: { baseUrl } });

test("a local server needs access to its address's host, on any port", () => {
  assert.deepEqual(originsFor(local('http://localhost:8880/v1')), ['http://localhost/*']);
  assert.deepEqual(originsFor(local('https://192.168.1.20:8880/v1')), ['https://192.168.1.20/*']);
  assert.deepEqual(originsFor(local('https://tts.example.ts.net/v1/')), ['https://tts.example.ts.net/*']);
  assert.deepEqual(originsFor(local('https://Mac-Studio.local:8000')), ['https://mac-studio.local/*'], 'host names are lower case');
});

test('an address that is not http:// or https:// asks for no access, rather than an empty list', () => {
  for (const address of ['', 'localhost:8880', 'not a url', 'ftp://host/v1', 'file:///C:/x']) {
    assert.equal(originsFor(local(address)), null, JSON.stringify(address));
  }
  assert.equal(originsFor({ engine: 'localServer' }), null);
});

test('other engines need their fixed access, or none', () => {
  assert.deepEqual(originsFor({ engine: 'openai' }), ENGINE_ORIGINS.openai);
  assert.deepEqual(originsFor({ engine: 'localServer', localServer: { baseUrl: 'http://x:1/v1' } }, 'gemini'), ENGINE_ORIGINS.gemini);
  assert.equal(originsFor({ engine: 'kokoro' }), null);
  assert.equal(originsFor(undefined), null);
});

// --- The Test button, against a stand-in server ----------------------------------------------------

const fields = (url, overrides = {}) => ({ baseUrl: url, apiKey: '', model: 'kokoro', voice: 'af_heart', ...overrides });

test('custom servers require credential-free HTTPS except on loopback, even with a key and host access', async (t) => {
  const network = t.mock.method(globalThis, 'fetch', async () => new Response('unexpected'));
  for (const address of [
    'http://192.168.1.20:8880/v1', 'http://10.0.0.1', 'http://0.0.0.0', 'http://server.local',
    'http://localhost.example', 'http://sub.localhost', 'http://127.0.0.1.example', 'http://127.example',
    'http://[::ffff:127.0.0.1]', 'http://[::]', 'http://[::2]', 'http://128.0.0.1',
    'http://localhost@remote.test', 'http://canary@localhost', 'https://:canary@server.test/v1',
    'ftp://localhost/v1', 'not a URL', '//localhost/v1', null,
  ]) {
    const server = fields(address, { apiKey: 'synthetic' });
    const settings = { engine: 'localServer', localServer: server };
    assert.equal(originsFor(settings), null, address);
    assert.equal(await hasEngineAccess(settings), false);
    assert.equal((await canReadWith(settings, { hasAccess: () => true, keyState: () => ({}) })).ok, false);
    const refusal = (error) => error.code === 'server-address' && !/canary|synthetic/.test(error.message);
    await assert.rejects(testSpeech(server), refusal, address);
    await assert.rejects(synthesize(settings, 'Private sample.'), refusal, address);
    assert.deepEqual(await loadLocalServerLists(server), { voices: [], models: [] });
  }
  assert.equal(network.mock.callCount(), 0);
});

test('every custom server request uses the parsed address, blocks redirects and omits cookies', async (t) => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({ url, init });
    return new Response('[]');
  });
  for (const base of ['https://tts.test:8443', 'http://localhost', 'http://127.0.0.1', 'http://127.255.255.255:8080', 'http://[::1]:8880']) {
    const server = fields(` ${base}/v1///?a=b#ignored `, { apiKey: 'synthetic' });
    const settings = { engine: 'localServer', localServer: server };
    assert.ok(originsFor(settings));
    sent.length = 0;
    await testSpeech(server);
    await synthesize(settings, 'Sample.');
    await loadLocalServerLists(server);
    assert.deepEqual(sent.map(({ url }) => url), ['models', 'audio/speech', 'audio/speech', 'audio/voices', 'models'].map((path) => `${base}/v1/${path}?a=b`));
    for (const { init } of sent) {
      assert.equal(init.redirect, 'error');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.headers.Authorization, 'Bearer synthetic');
    }
  }
});

test('a loopback 307 never receives a second request with the key or speech, even on the same origin', async (t) => {
  const paths = [];
  const mock = createServer((req, res) => {
    paths.push(req.url);
    req.resume();
    if (req.url === '/elsewhere') res.writeHead(200);
    else res.writeHead(307, { Location: '/elsewhere' });
    res.end('[]');
  });
  await new Promise((resolve, reject) => mock.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => mock.close());
  const server = fields(`http://127.0.0.1:${mock.address().port}/v1`, { apiKey: 'synthetic' });
  await assert.rejects(testSpeech(server), /redirect/);
  await assert.rejects(synthesize({ engine: 'localServer', localServer: server }, 'Sample.', { singleAttempt: true }), /redirect/);
  assert.deepEqual(await loadLocalServerLists(server), { voices: [], models: [] });
  assert.deepEqual(paths.sort(), ['/v1/audio/speech', '/v1/audio/voices', '/v1/models', '/v1/models']);
});

test('a working server: reached, then speaks the test sentence once with the model and voice', async () => {
  const mock = await startMockServer();
  try {
    const stages = [];
    const audio = await testSpeech(fields(`${mock.url}/`), { onStage: (stage) => stages.push(stage) });
    assert.ok(audio.size > 44, 'a WAV with sound');
    assert.deepEqual(stages, ['reaching', 'speaking']);
    assert.deepEqual(mock.requests.map((r) => `${r.method} ${r.path}`), ['GET /v1/models', 'POST /v1/audio/speech']);
    assert.ok(TEST_SENTENCE.length > 10);
  } finally {
    await mock.close();
  }
});

test("a wrong voice or model shows the server's own message, after one attempt", async () => {
  const mock = await startMockServer();
  try {
    await assert.rejects(testSpeech(fields(mock.url, { voice: 'af_nobody' })), { message: "Local server 400: Voice 'af_nobody' not found" });
    await assert.rejects(testSpeech(fields(mock.url, { model: 'tts-9' })), { message: "Local server 400: Model 'tts-9' not found" });
    assert.equal(mock.requests.filter((r) => r.path === '/v1/audio/speech').length, 2, 'no retries');
  } finally {
    await mock.close();
  }
});

test('a server that needs a key gets it, and says so without one', async () => {
  const mock = await startMockServer({ key: 'local-secret' });
  try {
    await assert.rejects(testSpeech(fields(mock.url)), { message: 'Local server 401: Invalid API key' });
    assert.ok((await testSpeech(fields(mock.url, { apiKey: 'local-secret' }))).size > 44);
    assert.ok(mock.requests.slice(-2).every((r) => r.auth === 'Bearer local-secret'));
  } finally {
    await mock.close();
  }
});

test('a server without /models still counts as reached', async () => {
  const mock = await startMockServer();
  try {
    // Under /missing the mock answers 404 for /models too: that's an answer, so the test goes on to
    // ask for speech, and reports what the server said to that.
    const stages = [];
    await assert.rejects(testSpeech(fields(`${mock.url}/missing`), { onStage: (stage) => stages.push(stage) }), /^Error: Local server 404: Not Found$/);
    assert.deepEqual(stages, ['reaching', 'speaking']);
  } finally {
    await mock.close();
  }
});

test("an address where nothing answers says it couldn't reach it", async () => {
  const mock = await startMockServer();
  const { url } = mock;
  await mock.close(); // nothing listens there now
  await assert.rejects(testSpeech(fields(url)), /^Error: Local server: couldn't reach 127\.0\.0\.1:\d+ \(/);
});

test('an address without http:// or https:// is refused before anything is sent', async () => {
  await assert.rejects(testSpeech(fields('localhost:8880/v1')), /enter an address starting with http:\/\/ or https:\/\//);
});

test('Cancel stops a slow sample at once', async () => {
  const mock = await startMockServer({ delay: 5000 });
  try {
    const controller = new AbortController();
    const started = Date.now();
    const pending = testSpeech(fields(mock.url), {
      signal: controller.signal,
      onStage: (stage) => stage === 'speaking' && setTimeout(() => controller.abort(), 100),
    });
    await assert.rejects(pending, (error) => error.cancelled === true && /cancelled/.test(error.message));
    assert.ok(Date.now() - started < 3000, 'without waiting for the server');
  } finally {
    await mock.close();
  }
});

test('a sample that takes longer than allowed times out, without a retry', async () => {
  const mock = await startMockServer({ delay: 2000 });
  try {
    await assert.rejects(testSpeech(fields(mock.url), { timeouts: { response: 300, idle: 300 } }), /no response for 0 seconds/);
    assert.equal(mock.requests.filter((r) => r.path === '/v1/audio/speech').length, 1);
  } finally {
    await mock.close();
  }
});

test("a blend written the other way is turned down as 'voice-blend'; written the server's way, it speaks", async () => {
  const localai = await startMockServer({ blends: 'comma' });
  try {
    await assert.rejects(testSpeech(fields(localai.url, { voice: 'af_heart+af_sky' })), (error) => error.status === 500 && error.code === 'voice-blend');
    assert.ok((await testSpeech(fields(localai.url, { voice: 'af_heart+af_sky', blend: 'comma' }))).size > 44);
    assert.ok((await testSpeech(fields(localai.url, { voice: 'af_heart,af_sky' }))).size > 44, 'written with commas in the first place');
    await assert.rejects(testSpeech(fields(localai.url, { voice: 'af_nobody' })), (error) => error.status === 500 && error.code === undefined);
    const sent = localai.requests.filter((r) => r.path === '/v1/audio/speech').map((r) => r.voice);
    assert.deepEqual(sent, ['af_heart+af_sky', 'af_heart,af_sky', 'af_heart,af_sky', 'af_nobody'], 'one attempt each');
  } finally {
    await localai.close();
  }
  const fastapi = await startMockServer();
  try {
    await assert.rejects(testSpeech(fields(fastapi.url, { voice: 'af_heart,af_sky' })), (error) => error.status === 400 && error.code === 'voice-blend');
    assert.ok((await testSpeech(fields(fastapi.url, { voice: 'af_heart(2)+af_sky', blend: 'plus' }))).size > 44);
    assert.ok((await testSpeech(fields(fastapi.url, { voice: 'af_heart,af_heart,af_sky', blend: 'plus' }))).size > 44);
    const sent = fastapi.requests.filter((r) => r.path === '/v1/audio/speech').map((r) => r.voice);
    assert.deepEqual(sent, ['af_heart,af_sky', 'af_heart(2)+af_sky', 'af_heart(2)+af_sky(1)']);
  } finally {
    await fastapi.close();
  }
});
