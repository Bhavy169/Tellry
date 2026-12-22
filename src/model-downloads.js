// Only the files the local worker requests. Bundled phonemizers and dictionaries don't use
// Cache Storage. A pack describes a playable combination, independent of how its files arrived.
import MODEL_PINS from './model-pins.json' with { type: 'json' };
import MODELS from './models.json' with { type: 'json' };
import { DEFAULT_SETTINGS, KOKORO_VOICES, PHONON_VOICES, SUPERTONIC_VOICES, KITTEN_MODEL_NAMES, KITTEN_VOICES } from './settings.js';
import { KITTEN_REPO } from './kitten.js';
import { PHONON_FILES, PHONON_REPO, PHONON_VOICES_REPO, phononVoiceFile } from './phonon.js';
import { chooseKittenLanguage, chooseKittenModel, chooseKittenWeights, KITTEN2_MODELS, KITTEN_LEGACY_MODEL, kitten2Files, kitten2Languages, kitten2Pins } from './kitten2.js';
import { IN_BROWSER_ENGINES } from './on-device.js';
import {
  CACHE_NAME, LEGACY_CACHES, createVerifiedLoader, legacyUrl, pinnedUrl, readModelFile, resolvePin, withModelLock,
} from './model-integrity.js';

const pins = { repos: { ...MODEL_PINS.repos, ...kitten2Pins() } };
const packs = new Map();
const files = new Map(); // canonical URL -> pin
const sum = (items, value) => items.reduce((n, item) => n + value(item), 0);
const size = (url) => files.get(url).entry.size;

// `voices`: the paths kept in another repository, as Phonon's voices are.
function add(id, label, repo, paths, voices = { paths: [] }) {
  const urls = [...paths.map((path) => pinnedUrl(pins, repo, path)), ...voices.paths.map((path) => pinnedUrl(pins, voices.repo, path))];
  for (const url of urls) files.set(url, resolvePin(pins, url));
  packs.set(id, Object.freeze({
    id, label, engine: id.split(':')[0], bytes: sum(urls, size), files: Object.freeze(urls),
  }));
}

const tokenizer = ['config.json', 'tokenizer.json', 'tokenizer_config.json'];
for (const [voice, name] of Object.entries(KOKORO_VOICES)) {
  for (const device of ['wasm', 'webgpu']) {
    const gpu = device === 'webgpu';
    add(`kokoro:${device}:${voice}`, `Kokoro · ${name} · ${gpu ? 'WebGPU' : 'CPU'}`,
      'onnx-community/Kokoro-82M-v1.0-ONNX',
      [...tokenizer, gpu ? 'onnx/model.onnx' : 'onnx/model_quantized.onnx', `voices/${voice}.bin`]);
  }
}
for (const [voice, name] of Object.entries(PHONON_VOICES)) {
  add(`phonon:${voice}`, `Phonon · ${name}`, PHONON_REPO, PHONON_FILES, { repo: PHONON_VOICES_REPO, paths: [phononVoiceFile(voice)] });
}
const supertonic = ['text_encoder', 'latent_denoiser', 'voice_decoder']
  .flatMap((part) => [`onnx/${part}.onnx`, `onnx/${part}.onnx_data`]);
for (const [voice, name] of Object.entries(SUPERTONIC_VOICES)) {
  add(`supertonic:${voice}`, `Supertonic · ${name}`, 'onnx-community/Supertonic-TTS-2-ONNX',
    [...tokenizer, ...supertonic, `voices/${voice}.bin`]);
}
for (const [voice, name] of Object.entries(MODELS.piper)) {
  const parts = voice.split('-');
  const locale = parts[0];
  const path = `${locale.split('_')[0]}/${locale}/${parts.slice(1, -1).join('-')}/${parts.at(-1)}/${voice}.onnx`;
  add(`piper:${voice}`, `Piper · ${name}`, 'rhasspy/piper-voices', [`${path}.json`, path]);
}
add(`kitten:${KITTEN_LEGACY_MODEL}`, KITTEN_MODEL_NAMES[KITTEN_LEGACY_MODEL], KITTEN_REPO,
  ['voices.npz', 'kitten_tts_nano_v0_8.onnx']);
for (const [model, spec] of Object.entries(KITTEN2_MODELS)) {
  for (const language of kitten2Languages(model)) {
    for (const weights of Object.keys(spec.languages[language].models)) {
      const { vocab, lexicon, voices, model: onnx } = kitten2Files(model, language, weights);
      add(`kitten:${model}:${language}:${weights}`, `${spec.name} · ${language.toUpperCase()} · ${weights}`,
        spec.repo, [vocab, lexicon, voices, onnx].filter(Boolean).map((file) => file.file));
    }
  }
}

export const modelPacks = () => [...packs.values()];

export function packForSettings(settings, webGpu = false) {
  const engine = settings?.engine;
  if (!IN_BROWSER_ENGINES.has(engine)) return null;
  const { device, voice, model, language = 'en', weights = 'int8' } = settings[engine] ?? DEFAULT_SETTINGS[engine];
  if (engine === 'kokoro') {
    const gpu = device === 'webgpu' || (device === 'auto' && webGpu);
    return packs.get(`kokoro:${gpu ? 'webgpu' : 'wasm'}:${voice}`) ?? null;
  }
  if (engine === 'kitten') {
    if (model === undefined || model === KITTEN_LEGACY_MODEL) return packs.get(`kitten:${KITTEN_LEGACY_MODEL}`);
    return packs.get(`kitten:${model}:${language}:${weights}`) ?? null;
  }
  return packs.get(`${engine}:${voice}`) ?? null;
}

// Called inside the engine choice transaction with fresh settings.
export function applyPack(settings, id, webGpu = false) {
  const { engine } = requirePack(id);
  const [, key, variant, weights] = id.split(':');
  if (engine === 'kitten') {
    const next = chooseKittenModel(settings.kitten, key, KITTEN_VOICES);
    settings.kitten = variant ? chooseKittenWeights(chooseKittenLanguage(next, variant), weights) : next;
  } else if (engine === 'kokoro') {
    Object.assign(settings.kokoro, { device: key, voice: variant });
  } else {
    settings[engine].voice = key;
    if (!webGpu && settings[engine].device === 'webgpu') settings[engine].device = 'auto';
  }
}

// A fast hint only. The canonical cache contains files written after verification.
// Legacy main URLs need a full check, and playback always verifies the bytes again.
export async function readyPackIds(caches = globalThis.caches) {
  if (!await caches?.has(CACHE_NAME)) return new Set();
  const cache = await caches.open(CACHE_NAME);
  const keys = new Set((await cache.keys()).map(({ url }) => url));
  return new Set(modelPacks().filter((pack) => pack.files.every((url) => keys.has(url))).map((pack) => pack.id));
}

export function readyVoice(settings, ready, webGpu) {
  const pack = packForSettings(settings, webGpu);
  return !!pack && ready.has(pack.id) && (webGpu || settings[pack.engine]?.device !== 'webgpu');
}

export function suggestPack(settings, ready, webGpu, offline) {
  if (!(offline || settings.onDeviceOnly || settings.strictOffline) || readyVoice(settings, ready, webGpu)) return null;
  if (!offline && !settings.onDeviceOnly && !packForSettings(settings, webGpu)) return null;
  const available = modelPacks().filter((p) => ready.has(p.id) && (webGpu || !p.id.startsWith('kokoro:webgpu:')));
  const current = packForSettings(settings, webGpu);
  const sameVariant = (p) => {
    if (p.engine !== settings.engine) return false;
    if (p.engine === 'kokoro') return p.id.endsWith(':' + settings.kokoro?.voice);
    if (p.engine === 'kitten') return p.id.split(':')[2] === settings.kitten?.language;
    if (p.engine === 'piper') return p.id.split('-')[0] === current?.id.split('-')[0];
    return true;
  };
  return available.find(sameVariant) ?? available.find((p) => p.engine === settings.engine) ?? available[0] ?? null;
}

/**
 * Whether Auto runs Kokoro, Phonon and Supertonic on the graphics card here, as the voice worker finds when it
 * starts it (graphics.js): Chrome can offer a card that then won't start.
 */
export async function hasWebGpu() {
  if (!globalThis.navigator?.gpu) return false;
  let timer;
  const starts = async () => {
    const device = await (await navigator.gpu.requestAdapter())?.requestDevice();
    device?.destroy();
    return !!device;
  };
  try {
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, 1000, false); });
    return await Promise.race([starts(), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function requirePack(id) {
  const pack = packs.get(id);
  if (!pack) throw new Error('Unknown model pack');
  return pack;
}

// Report the first chunk promptly, then at most every 64 ms. File boundaries are reported
// separately after verification (and, for downloads, storage), including for cache hits.
function chunkProgress(offset, total, report) {
  let next = 0;
  return (event) => {
    const now = performance.now();
    if (event.loaded >= event.total || (event.loaded > 0 && now < next)) return;
    next = now + 64;
    report({ loaded: offset() + event.loaded, total });
  };
}

// Index keys first, without opening absent caches or keeping Response bodies alive.
// Only exact keys that playback can use count. Two physical copies occupy space twice.
async function inventory(caches, signal, onProgress, scope = files) {
  const records = [];
  for (const name of [CACHE_NAME, ...LEGACY_CACHES]) {
    signal?.throwIfAborted();
    if (!(await caches.has(name))) continue;
    const cache = await caches.open(name);
    const keys = new Set((await cache.keys()).map((request) => request.url));
    for (const [url, pin] of scope) {
      for (const key of name === CACHE_NAME ? [url] : [url, legacyUrl(pin)]) {
        if (keys.has(key)) records.push({ cache, key, url });
      }
    }
  }
  const total = sum(records, ({ url }) => size(url));
  let loaded = 0;
  onProgress({ loaded, total });
  const valid = new Set();
  const progress = chunkProgress(() => loaded, total, onProgress);
  for (const record of records) {
    signal?.throwIfAborted();
    const { cache, key, url } = record;
    const response = await cache.match(key);
    if (!response) throw new Error('Model cache changed during inspection');
    const result = await readModelFile(response, files.get(url).entry, {
      signal, countExcess: true, onChunk: (n) => progress({ loaded: n, total: size(url) }),
    });
    record.bytes = result.loaded;
    if (result.bytes) valid.add(url);
    loaded += size(url);
    onProgress({ loaded, total });
  }
  signal?.throwIfAborted();
  const ready = modelPacks().filter((pack) => pack.files.every((url) => valid.has(url)));
  return { records, ready, valid };
}

// Protect the union of every other complete pack, including combinations made ready by
// shared files. A group removal can free files that no individual pack owns exclusively.
function removable({ records, ready }, selected) {
  const targets = new Set(selected.flatMap((pack) => pack.files));
  for (const pack of ready) {
    if (!selected.includes(pack)) for (const url of pack.files) targets.delete(url);
  }
  return records.filter(({ url }) => targets.has(url));
}

const byteCount = (records) => sum(records, (record) => record.bytes);

export function createModelDownloads({ caches = globalThis.caches, fetch = globalThis.fetch?.bind(globalThis) } = {}) {
  async function inspect({ signal, onProgress = () => {} } = {}) {
    return withModelLock('exclusive', signal, async () => {
      const snapshot = await inventory(caches, signal, onProgress);
      return {
        bytes: byteCount(snapshot.records),
        packs: modelPacks().map((pack) => {
          const copies = snapshot.records.filter(({ url }) => pack.files.includes(url));
          return {
            id: pack.id, bytes: byteCount(copies), ready: snapshot.ready.includes(pack),
            missingBytes: sum(pack.files.filter((url) => !snapshot.valid.has(url)), size),
            corrupt: copies.some(({ url }) => !snapshot.valid.has(url)),
            removableBytes: byteCount(removable(snapshot, [pack])),
          };
        }),
      };
    });
  }

  async function download(id, { signal, onProgress = () => {} } = {}) {
    const pack = requirePack(id);
    return withModelLock('shared', signal, async () => {
      const total = pack.bytes;
      let loaded = 0;
      const load = createVerifiedLoader({
        pins, caches, fetch, signal,
        allowDownload: () => true, // explicit action in the extension settings page only
        onCacheError(error) { throw error; },
        onProgress: chunkProgress(() => loaded, total, onProgress),
      });
      onProgress({ loaded, total });
      for (const url of pack.files) {
        signal?.throwIfAborted();
        await load(url);
        signal?.throwIfAborted();
        loaded += size(url);
        onProgress({ loaded, total });
      }
    });
  }

  async function remove(id) {
    const selected = (Array.isArray(id) ? id : [id]).map(requirePack);
    return withModelLock('exclusive', null, async () => {
      // Only the repositories these packs come from. Unrelated models need no rehash.
      const repos = new Set(selected.flatMap((pack) => pack.files.map((url) => files.get(url).repo)));
      const scope = [...files].filter(([, pin]) => repos.has(pin.repo));
      const snapshot = await inventory(caches, null, () => {}, scope);
      for (const { cache, key } of removable(snapshot, selected)) {
        if (!(await cache.delete(key))) throw new Error('Could not remove cached model file');
      }
    });
  }

  return { inspect, download, remove };
}
