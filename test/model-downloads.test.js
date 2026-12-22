import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { applyPack, hasWebGpu, modelPacks, packForSettings, suggestPack } from '../src/model-downloads.js';
import { CACHE_NAME, LEGACY_CACHES, resolvePin } from '../src/model-integrity.js';
import { PHONON_REPO, PHONON_VOICES_REPO } from '../src/phonon.js';
import { KITTEN2_MODELS, kitten2Files, kitten2Languages, kitten2Pins } from '../src/kitten2.js';
import { DEFAULT_SETTINGS, KOKORO_VOICES, PHONON_VOICES, SUPERTONIC_VOICES } from '../src/settings.js';
import MODELS from '../src/models.json' with { type: 'json' };
import PINS from '../src/model-pins.json' with { type: 'json' };

const pins = { repos: { ...PINS.repos, ...kitten2Pins() } };
const paths = (pack) => pack.files.map((url) => resolvePin(pins, url).path);
const choose = (engine, options, gpu) => packForSettings({ engine, [engine]: options }, gpu);

test('catalogue covers the worker choices with unique IDs, exact sizes and pinned URLs', () => {
  const packs = modelPacks();
  assert.equal(new Set(packs.map((p) => p.id)).size, packs.length);
  for (const pack of packs) {
    assert.equal(pack.bytes, pack.files.reduce((n, url) => n + resolvePin(pins, url).entry.size, 0));
    assert.ok(pack.label);
  }
  const common = ['config.json', 'tokenizer.json', 'tokenizer_config.json'];
  for (const voice of Object.keys(KOKORO_VOICES)) {
    for (const gpu of [false, true]) {
      const pack = choose('kokoro', { voice, device: 'auto' }, gpu);
      assert.equal(pack, choose('kokoro', { voice, device: gpu ? 'webgpu' : 'wasm' }, !gpu));
      assert.deepEqual(paths(pack), [...common, gpu ? 'onnx/model.onnx' : 'onnx/model_quantized.onnx', `voices/${voice}.bin`]);
    }
  }
  for (const voice of Object.keys(PHONON_VOICES)) {
    const pack = choose('phonon', { voice, device: 'auto' }, true);
    for (const device of ['auto', 'wasm', 'webgpu']) assert.equal(pack, choose('phonon', { voice, device }), 'one model for every device');
    assert.deepEqual(paths(pack), ['model.q8.gguf', 'tokenizer.json', 'config.json', `voices/${voice}.safetensors`]);
  }
  for (const voice of Object.keys(SUPERTONIC_VOICES)) {
    const pack = choose('supertonic', { voice, device: 'wasm' });
    assert.equal(pack, choose('supertonic', { voice, device: 'webgpu', language: 'ko' }));
    assert.deepEqual(paths(pack), [...common, 'onnx/text_encoder.onnx', 'onnx/text_encoder.onnx_data',
      'onnx/latent_denoiser.onnx', 'onnx/latent_denoiser.onnx_data', 'onnx/voice_decoder.onnx',
      'onnx/voice_decoder.onnx_data', `voices/${voice}.bin`]);
  }
  for (const voice of Object.keys(MODELS.piper)) {
    assert.deepEqual(paths(choose('piper', { voice })).map((p) => p.split('/').at(-1)), [voice + '.onnx.json', voice + '.onnx']);
  }
  assert.deepEqual(paths(choose('kitten', DEFAULT_SETTINGS.kitten)), ['voices.npz', 'kitten_tts_nano_v0_8.onnx']);
  for (const [model, spec] of Object.entries(KITTEN2_MODELS)) {
    for (const language of kitten2Languages(model)) {
      for (const weights of Object.keys(spec.languages[language].models)) {
        const pack = choose('kitten', { model, language, weights });
        assert.deepEqual(paths(pack).sort(), Object.values(kitten2Files(model, language, weights)).map((f) => f.file).sort());
        assert.ok(pack.files.every((url) => resolvePin(pins, url).repo === spec.repo));
      }
    }
  }
  assert.equal(choose('kitten', { model: 'kitten-2-nano', language: 'ja' }), null);
  assert.equal(choose('kokoro', { voice: '../../other' }), null);
  assert.equal(choose('system', {}), null);
});

test('choosing each pack selects its exact files and preserves both local restrictions', () => {
  for (const pack of modelPacks()) {
    const settings = { ...structuredClone(DEFAULT_SETTINGS), engine: pack.engine, onDeviceOnly: true, strictOffline: true };
    applyPack(settings, pack.id);
    assert.equal(packForSettings(settings, false), pack);
    assert.equal(packForSettings(settings, true), pack);
    assert.ok(settings.strictOffline && settings.onDeviceOnly);
  }
});

test('a downloaded voice that can use either device leaves the CPU to a computer without a graphics card', () => {
  for (const engine of ['phonon', 'supertonic']) {
    const id = `${engine}:${DEFAULT_SETTINGS[engine].voice}`;
    for (const [device, webGpu, expected] of [['webgpu', false, 'auto'], ['webgpu', true, 'webgpu'], ['wasm', true, 'wasm'], ['auto', false, 'auto']]) {
      const settings = structuredClone(DEFAULT_SETTINGS);
      settings[engine].device = device;
      applyPack(settings, id, webGpu);
      assert.equal(settings[engine].device, expected, `${engine} ${device}`);
    }
  }
});

test('offer only compatible ready alternatives when needed, without changing the main voice', () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  const other = 'piper:' + settings.piper.voice;
  const ready = new Set(['kokoro:webgpu:af_heart', other]);
  assert.equal(suggestPack(settings, ready, false, false), null);
  assert.equal(suggestPack(settings, ready, false, true).id, other);
  settings.onDeviceOnly = true;
  assert.equal(suggestPack(settings, ready, false, false).id, other);
  assert.equal(suggestPack(settings, ready, true, true), null);
  assert.equal(settings.engine, 'kokoro');
});

// Give a separate module instance tiny pins at the real catalogue paths. Restore the JSON
// immediately. No production overrides for URLs, file names, or expected checksums are needed.
const repo = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const original = PINS.repos[repo];
const small = [repo, PHONON_REPO, PHONON_VOICES_REPO];
const body = (url) => new TextEncoder().encode(resolvePin(pins, url).path);
async function fixtureModule() {
  const real = { ...PINS.repos };
  try {
    for (const name of small) {
      const files = {};
      for (const path of Object.keys(real[name].files)) {
        files[path] = { size: path.length, sha256: createHash('sha256').update(path).digest('hex') };
      }
      PINS.repos[name] = { ...real[name], files };
    }
    return await import('../src/model-downloads.js?tiny');
  } finally {
    Object.assign(PINS.repos, real);
  }
}
const tiny = await fixtureModule();
const cpu = tiny.packForSettings(DEFAULT_SETTINGS, false);
const gpu = tiny.packForSettings(DEFAULT_SETTINGS, true);
const other = tiny.packForSettings({ engine: 'kokoro', kokoro: { device: 'wasm', voice: 'af_bella' } });
const row = (snapshot, pack) => snapshot.packs.find((p) => p.id === pack.id);

function fixture() {
  const stores = new Map();
  const calls = [];
  const caches = {
    has: async (name) => stores.has(name),
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const map = stores.get(name);
      return {
        keys: async () => [...map.keys()].map((url) => ({ url })),
        match: async (url) => map.has(url) ? new Response(map.get(url)) : undefined,
        delete: async (url) => map.delete(url),
        put: async (url, response) => map.set(url, new Uint8Array(await response.arrayBuffer())),
      };
    },
  };
  const fetch = async (url) => {
    calls.push(url);
    return new Response(body(url));
  };
  return { stores, calls, caches, fetch, ...tiny.createModelDownloads({ caches, fetch }) };
}

test('explicit downloads still work under strict offline using only catalogued URLs', async (t) => {
  const old = { location: globalThis.location, chrome: globalThis.chrome };
  t.after(() => Object.assign(globalThis, old));
  globalThis.location = new URL('chrome-extension://test/options.html');
  globalThis.chrome = { storage: { local: { get: async () => ({ settings: { strictOffline: true } }) } } };
  const f = fixture();
  await f.download(cpu.id);
  assert.deepEqual(f.calls, cpu.files);
});

test('Auto counts on the graphics card only when it starts, and lets it go again', async (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => Object.defineProperty(globalThis, 'navigator', old));
  const offering = (gpu) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { gpu } });
  let destroyed = 0;
  offering({ requestAdapter: async () => ({ requestDevice: async () => ({ destroy() { destroyed += 1; } }) }) });
  assert.equal(await hasWebGpu(), true);
  assert.equal(destroyed, 1);
  offering({ requestAdapter: async () => ({ requestDevice: async () => { throw new Error('E_OUTOFMEMORY'); } }) });
  assert.equal(await hasWebGpu(), false, 'offered, but it will not start');
  offering({ requestAdapter: async () => null });
  assert.equal(await hasWebGpu(), false);
  offering(undefined);
  assert.equal(await hasWebGpu(), false);
});

test('fast presence reads only keys and the verified size estimate counts shared files once', async () => {
  const f = fixture();
  await f.download(cpu.id);
  const snapshot = await f.inspect();
  assert.equal(row(snapshot, other).missingBytes, body(other.files.at(-1)).length);
  const cache = await f.caches.open(CACHE_NAME);
  const ready = await tiny.readyPackIds({ has: f.caches.has, open: async () => ({ keys: cache.keys }) });
  assert.ok(ready.has(cpu.id));
  assert.ok(!ready.has(gpu.id) && !ready.has(other.id));
});

test('inspect is read-only and offline, repair replaces only corrupt files and progress includes reused bytes', async () => {
  const f = fixture();
  assert.equal((await f.inspect()).bytes, 0);
  assert.equal(f.stores.size, 0);
  await assert.rejects(f.download('https://example.org'));
  await assert.rejects(f.remove([cpu.id, 'invalid']));
  assert.deepEqual(f.calls, []);
  await f.download(cpu.id);
  assert.deepEqual(f.calls, cpu.files);
  const map = f.stores.get(CACHE_NAME);
  const [a, b] = cpu.files;
  map.set(a, new Uint8Array(body(a).length));
  map.set(b, new Uint8Array(body(b).length + 5));
  const before = await f.inspect();
  assert.equal(before.bytes, cpu.bytes + 5);
  assert.equal(row(before, cpu).ready, false);
  assert.equal(row(before, cpu).corrupt, true);
  assert.equal(map.size, cpu.files.length);
  assert.deepEqual(f.calls, cpu.files);
  const progress = [];
  await f.download(cpu.id, { onProgress: (event) => progress.push(event) });
  assert.deepEqual(f.calls.slice(cpu.files.length), [a, b]);
  assert.ok(progress.every(({ loaded, total }, i) => total === cpu.bytes && loaded >= (progress[i - 1]?.loaded ?? 0)));
  assert.equal(progress.at(-1).loaded, cpu.bytes);
  const after = await f.inspect({ onProgress: (event) => progress.push(event) });
  assert.deepEqual(progress.at(-1), { loaded: cpu.bytes, total: cpu.bytes });
  assert.equal(after.bytes, cpu.bytes);
  assert.equal(row(after, cpu).ready, true);
  assert.equal(row(after, gpu).ready, false);
  await f.download(cpu.id);
  assert.equal(f.calls.length, cpu.files.length + 2);
});

test('legacy main and pinned keys are verified, migrated and removed without touching unrelated data', async () => {
  const f = fixture();
  const legacy = new Map(cpu.files.map((url) => [url.replace(original.revision, 'main'), body(url)]));
  f.stores.set(LEGACY_CACHES[0], legacy);
  assert.equal(row(await f.inspect(), cpu).ready, true);
  assert.equal(f.stores.size, 1);
  await f.download(cpu.id);
  assert.equal(legacy.size, 0);
  assert.deepEqual(f.calls, []);
  legacy.set(cpu.files[0], body(cpu.files[0]));
  legacy.set(cpu.files[1].replace(original.revision, 'main'), body(cpu.files[1]));
  legacy.set('unrelated', new Uint8Array(50));
  assert.equal((await f.inspect()).bytes, cpu.bytes + body(cpu.files[0]).length + body(cpu.files[1]).length);
  await f.remove(cpu.id);
  assert.deepEqual([...legacy.keys()], ['unrelated']);
  assert.equal((await f.inspect()).bytes, 0);
});

test('removal preserves other ready voices, including implicit device combinations', async () => {
  const f = fixture();
  await f.download(cpu.id);
  await f.download(other.id);
  const before = await f.inspect();
  assert.equal(before.bytes, cpu.bytes + body(other.files.at(-1)).length);
  assert.equal(row(before, cpu).removableBytes, body(cpu.files.at(-1)).length);
  await f.remove(cpu.id);
  assert.equal(row(await f.inspect(), other).ready, true);
  await f.download(gpu.id);
  const both = await f.inspect();
  assert.equal(row(both, cpu).ready, true);
  assert.equal(row(both, cpu).removableBytes, 0);
  await f.remove([cpu.id, gpu.id]);
  const after = await f.inspect();
  assert.equal(row(after, cpu).ready, false);
  assert.equal(row(after, other).ready, true);
  await f.remove(after.packs.filter((p) => p.ready).map((p) => p.id));
  assert.equal((await f.inspect()).bytes, 0);
});

test('a voice kept in another repository than its model is removed by itself, and the model with the last one', async () => {
  const f = fixture();
  const [first, second] = tiny.modelPacks().filter((pack) => pack.engine === 'phonon');
  const voice = (pack) => body(pack.files.at(-1)).length;
  await f.download(first.id);
  await f.download(second.id);
  assert.equal(f.calls.length, first.files.length + 1, 'the model once');
  assert.equal((await f.inspect()).bytes, first.bytes + voice(second));
  await f.remove(first.id);
  assert.equal((await f.inspect()).bytes, second.bytes);
  await f.remove(second.id);
  assert.equal((await f.inspect()).bytes, 0);
});

test('cancellation during a stream keeps finished files for retry and aborts inspection too', async () => {
  const f = fixture();
  const controller = new AbortController();
  let cancelled = false;
  const manager = tiny.createModelDownloads({ caches: f.caches, fetch: async (url, { signal }) => {
    assert.equal(signal, controller.signal);
    if (url === cpu.files[0]) return f.fetch(url);
    return new Response(new ReadableStream({
      start(c) { c.enqueue(body(url).slice(0, 1)); },
      cancel() { cancelled = true; },
    }));
  } });
  await assert.rejects(manager.download(cpu.id, {
    signal: controller.signal,
    onProgress({ loaded }) { if (loaded > body(cpu.files[0]).length) controller.abort(); },
  }), { name: 'AbortError' });
  assert.ok(cancelled);
  await assert.rejects(f.inspect({ signal: controller.signal }), { name: 'AbortError' });
  assert.equal((await f.inspect()).bytes, body(cpu.files[0]).length);
  await f.download(cpu.id);
  assert.deepEqual(f.calls, cpu.files);
});

test('bad downloads and rejected storage writes cannot report success', async () => {
  const f = fixture();
  const invalid = tiny.createModelDownloads({ caches: f.caches, fetch: async (url) => new Response(body(url).fill(0)) });
  await assert.rejects(invalid.download(cpu.id), { code: 'model-integrity' });
  const open = f.caches.open;
  f.caches.open = async (name) => ({ ...await open(name), put: async () => { throw new Error('quota'); } });
  await assert.rejects(f.download(cpu.id), /quota/);
  assert.equal((await f.inspect()).bytes, 0);
});

test('concurrent managers share verified files under Web Locks', { skip: !globalThis.navigator?.locks }, async () => {
  const f = fixture();
  const second = tiny.createModelDownloads({ caches: f.caches, fetch: f.fetch });
  await Promise.all([f.download(cpu.id), second.download(other.id)]);
  assert.deepEqual(f.calls.sort(), [...new Set([...cpu.files, ...other.files])].sort());
  const snapshot = await second.inspect();
  assert.ok(row(snapshot, cpu).ready && row(snapshot, other).ready);
});

test('a failed legacy migration keeps the old verified copy for offline use', async () => {
  const f = fixture();
  const legacy = new Map(cpu.files.map((url) => [url, body(url)]));
  f.stores.set(LEGACY_CACHES[1], legacy);
  const open = f.caches.open;
  f.caches.open = async (name) => ({ ...await open(name), put: async () => { throw new Error('full'); } });
  await assert.rejects(f.download(cpu.id), /full/);
  assert.equal(legacy.size, cpu.files.length);
  assert.ok(row(await f.inspect(), cpu).ready);
  assert.deepEqual(f.calls, []);
});
