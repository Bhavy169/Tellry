import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phononVoiceFile, startPhonon } from '../src/phonon.js';
import { phononFiles } from '../scripts/copy-phonon.mjs';
import { DEFAULT_SETTINGS, PHONON_VOICES } from '../src/settings.js';

const bytes = (text) => new TextEncoder().encode(text).buffer;
const speech = Float32Array.of(0, 0.25, -0.5);

// The package, as Tellry uses it: what it was asked for, and an engine on `device` that says `samples`.
function fakePackage({ device = 'cpu', samples = speech, fails = {} } = {}) {
  const seen = { voices: [], said: [], urls: [], disposed: 0 };
  const PhononTTS = {
    async load(options) {
      seen.options = options;
      const { weights, tokenizer, config } = options.model;
      seen.urls = [weights.q8, tokenizer, config];
      seen.files = await Promise.all(seen.urls.map(async (url) => (await fetch(url)).text()));
      if (fails.load) throw new Error(fails.load);
      return {
        device, sampleRate: 24000,
        async addVoice(name) {
          if (fails.voice) throw new Error(fails.voice);
          seen.voices.push(name);
        },
        async synth(text, { voice }) {
          if (fails.synth) throw new Error(fails.synth);
          seen.said.push([text, voice]);
          return samples;
        },
        dispose() { seen.disposed += 1; },
      };
    },
  };
  return { PhononTTS, seen };
}
const start = (PhononTTS, options = {}) => startPhonon({
  PhononTTS, files: ['weights', 'tokenizer', 'config'].map(bytes), device: 'auto', gpu: false,
  workerUrl: new URL('chrome-extension://test/phonon/worker.js'), voiceBytes: async (voice) => bytes(voice), ...options,
});

test('the package gets Tellry\'s checked files, and never downloads or keeps its own', async () => {
  const { PhononTTS, seen } = fakePackage();
  await start(PhononTTS);
  assert.deepEqual(seen.files, ['weights', 'tokenizer', 'config']);
  assert.equal(seen.options.cache, false);
  assert.equal(seen.options.lang, 'en');
  assert.equal(seen.options.workerUrl.href, 'chrome-extension://test/phonon/worker.js');
  for (const url of seen.urls) {
    assert.match(url, /^blob:/);
    await assert.rejects(fetch(url), 'let go once the model has loaded');
  }
});

test('the Device setting: the card when it may be used, and the CPU when not', async () => {
  for (const [device, gpu, expected] of [
    ['auto', true, 'auto'], ['auto', false, 'cpu'], ['webgpu', true, 'webgpu'], ['wasm', false, 'cpu'],
  ]) {
    const { PhononTTS, seen } = fakePackage();
    await start(PhononTTS, { device, gpu });
    assert.equal(seen.options.device, expected, `${device}, ${gpu ? 'with' : 'without'} a card`);
  }
});

test('a voice\'s file is asked for once, and again only if it couldn\'t be added', async () => {
  const asked = [];
  const fails = {};
  const { PhononTTS, seen } = fakePackage({ fails });
  const generate = await start(PhononTTS, { voiceBytes: async (voice) => { asked.push(voice); return bytes(voice); } });
  assert.deepEqual(await generate('One.', { voice: 'a' }), { samples: speech, sampleRate: 24000 });
  await generate('Two.', { voice: 'a' });
  await generate('Three.', { voice: 'b' });
  assert.deepEqual(asked, ['a', 'b']);
  assert.deepEqual(seen.voices, ['a', 'b']);
  assert.deepEqual(seen.said, [['One.', 'a'], ['Two.', 'a'], ['Three.', 'b']]);
  fails.voice = 'bad voice';
  await assert.rejects(generate('Four.', { voice: 'c' }), /bad voice/);
  delete fails.voice;
  await generate('Four.', { voice: 'c' });
  assert.deepEqual(asked, ['a', 'b', 'c', 'c']);
  await generate.dispose();
  assert.equal(seen.disposed, 1);
});

test('a failure is put down to the graphics card only when the model runs on it', async () => {
  const failure = async (promise) => promise.then(() => assert.fail('expected a failure'), (error) => error);
  // Starting: on Auto the package has already tried the CPU, so the card isn't the only thing wrong.
  for (const [device, gpu, blamed] of [['webgpu', true, true], ['auto', true, false], ['wasm', false, false]]) {
    const { PhononTTS, seen } = fakePackage({ fails: { load: 'no start' } });
    const error = await failure(start(PhononTTS, { device, gpu }));
    assert.equal(error.message, 'no start');
    assert.equal(!!error.graphicsFailed, blamed, device);
    await assert.rejects(fetch(seen.urls[0]), 'its files are let go');
  }
  for (const [device, blamed] of [['webgpu', true], ['cpu', false]]) {
    const lost = await start(fakePackage({ device, fails: { synth: 'device lost' } }).PhononTTS, { gpu: true });
    assert.equal((await failure(lost('Hello.', { voice: 'a' }))).graphicsFailed, blamed, device);
  }
  // A download that fails, or is refused, says nothing about the card.
  const offline = await start(fakePackage({ device: 'webgpu' }).PhononTTS, { gpu: true, voiceBytes: async () => { throw new Error('offline'); } });
  assert.equal((await failure(offline('Hello.', { voice: 'a' }))).graphicsFailed, undefined);
});

test('silence from the graphics card is a failure, but text with nothing to say is not', async () => {
  const silence = new Float32Array(1920);
  const say = async (options) => (await start(fakePackage(options).PhononTTS, { gpu: true }))('Hello.', { voice: 'a' });
  await assert.rejects(say({ device: 'webgpu', samples: silence }), (error) => error.graphicsFailed && /no sound/.test(error.message));
  await assert.rejects(say({ device: 'webgpu', samples: new Float32Array(1920).fill(NaN) }), /no sound/);
  assert.equal((await say({ device: 'webgpu', samples: new Float32Array(0) })).samples.length, 0);
  assert.equal((await say({ device: 'cpu', samples: silence })).samples.length, 1920);
});

test('text with nothing to say in it is a moment of silence, not an error', async () => {
  const { PhononTTS, seen } = fakePackage({ device: 'webgpu' });
  const generate = await start(PhononTTS, { gpu: true });
  for (const text of ['', ' ', '—', '…', '“ ”', '***']) {
    const { samples, sampleRate } = await generate(text, { voice: 'a' });
    assert.equal(samples.length, sampleRate / 10, JSON.stringify(text));
  }
  assert.deepEqual(seen.said, []);
  // An emoji is left to the package, which says so when nothing remains.
  const emoji = await start(fakePackage({ device: 'webgpu', fails: { synth: 'nothing to synthesize: the text is empty' } }).PhononTTS, { gpu: true });
  assert.equal((await emoji('🙂', { voice: 'a' })).samples.length, 2400);
});

test('voices: the default is one of them, and each has a name with its accent and gender, or is a character', () => {
  assert.ok(Object.hasOwn(PHONON_VOICES, DEFAULT_SETTINGS.phonon.voice));
  const names = Object.values(PHONON_VOICES);
  assert.equal(new Set(names).size, names.length);
  for (const [voice, name] of Object.entries(PHONON_VOICES)) {
    assert.match(voice, /^[\w-]{16}$/);
    assert.match(name, /^\S.* \((?:(?:US|UK) [FM]|character)\)$/);
    assert.equal(phononVoiceFile(voice), `voices/${voice}.safetensors`);
  }
});

test('the package Tellry ships has its worker, both WebAssembly builds and its licences, and no spare builds', () => {
  const files = phononFiles('node_modules/phonon-tts');
  for (const file of ['worker.js', 'gpu/engine.js', 'wasm/phonon_tts_bg.wasm', 'wasm-threads/phonon_tts_bg.wasm', 'LICENSE-MIT', 'LICENSE-APACHE', 'THIRD_PARTY_LICENSES.md']) {
    assert.ok(files.includes(file), file);
  }
  assert.ok(files.some((file) => file.endsWith('/workerHelpers.js')), 'the threads\' own worker');
  assert.equal(files.some((file) => /simd_bg|\.d\.ts$|index\.js$/.test(file)), false);
});
