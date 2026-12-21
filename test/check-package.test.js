import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { checkOcrCores, copyOcrCores, verifyEmbeddedCore } from '../scripts/ocr-cores.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkDependencies, checkHtml, checkManifest, checkPackage, checkScript } from '../scripts/check-package.mjs';

const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'));

test('detects remote JS, worker and WASM loads outside known CDNs', () => {
  for (const source of [
    'import "https://example.org/module"',
    'import(/* webpackIgnore: true */ "https:" + "//example.org/module")',
    'new Worker(new URL("//example.org/worker"))',
    'importScripts("https://example.org/code")',
    'script.src = "https://example.org/code"',
    'const url = "https://example.org/engine.mjs?v=2"',
    'const options = {workerPath: "https://example.org/worker"}',
    'fetch("https://example.org/engine.wasm")',
    'WebAssembly.instantiateStreaming(fetch("https://example.org/runtime"))',
    'const fallback = "https://cdn.jsdelivr.net/npm/library/"',
  ]) assert.throws(() => checkScript('worker.js', source), /remotely hosted/, source);
});

test('local loaders, ordinary links, remote models, API calls and comments remain allowed', () => {
  checkScript('worker.js', `
    // example: import("https://example.org/code.js")
    const homepage = "https://github.com/naptha/tesseract.js";
    const docs = "https://huggingface.co/docs/transformers.js/guides";
    fetch("https://huggingface.co/example/model.onnx");
    fetch("https://api.openai.com/v1/audio/speech");
    import(chrome.runtime.getURL("reader.js"));
    new Worker(chrome.runtime.getURL("local-worker.js"));
    WebAssembly.instantiateStreaming(fetch("/ort/engine.wasm"));
  `);
  checkHtml('popup.html', '<a href="https://example.org/docs">Help</a><script src="popup.js"></script>');
  checkHtml('popup.html', '<script type="application/json">{"key":"value"}</script>');
});

test('dynamic execution rejects new uses even alongside a known vendor shim', () => {
  const shim = 'new Function("return this")()';
  checkScript('ocr/worker.min.js', shim);
  assert.throws(() => checkScript('popup.js', shim), /dynamic code/);
  for (const code of ['eval(body)', 'new Function(text)', 'fetch(url).then(r => r.text()).then(eval)', 'setTimeout("doWork()", 0)']) {
    assert.throws(() => checkScript('ocr/worker.min.js', shim + ';' + code), /dynamic code/);
  }
});

test('HTML scripts must be packaged, including module preloads', () => {
  for (const html of [
    '<script src=//example.org/code></script>', '<SCRIPT SRC="https&#58;//example.org/x"></SCRIPT>',
    '<script>eval(body)</script>', '<link rel="modulepreload" href="https://example.org/load">',
    '<base href="https://example.org/"><script src="local.js"></script>',
  ]) assert.throws(() => checkHtml('popup.html', html), /script/);
});

test('permission expansion and CSP changes require review, narrower grants remain allowed', () => {
  checkManifest(manifest);
  checkManifest({ ...manifest, optional_host_permissions: [] });
  for (const change of [
    { permissions: ['tabs'] }, { host_permissions: ['https://*/*'] }, { optional_host_permissions: ['<all_urls>'] },
    { optional_permissions: ['history'] }, { content_scripts: [{ matches: ['<all_urls>'] }] },
    { content_security_policy: { ...manifest.content_security_policy, extension_pages: "script-src *" } },
  ]) assert.throws(() => checkManifest({ ...manifest, ...change }), /Review/);
});

test('the shipped extension stays cross-origin isolated, so downloaded voices can use several threads', () => {
  for (const change of [
    { cross_origin_embedder_policy: undefined }, { cross_origin_opener_policy: undefined },
    { cross_origin_embedder_policy: { value: 'unsafe-none' } }, { cross_origin_opener_policy: { value: 'unsafe-none' } },
  ]) assert.throws(() => checkManifest({ ...manifest, ...change }), /cross-origin isolated/);
});

test('checks actual bundle inputs and copied runtimes without rejecting installed test dependencies', () => {
  checkDependencies(['node_modules\\pdfjs-dist\\build\\pdf.mjs', 'src/content.js'], packages);
  for (const input of [
    'node_modules/pdfjs-dist/legacy/build/pdf.mjs', 'node_modules/phonemizer/index.js',
    'node_modules/kokoro-js/dist/kokoro.web.js', 'node_modules/jsdom/lib/api.js',
    'node_modules/kokoro-js/node_modules/@huggingface/transformers/dist/transformers.web.js',
  ]) assert.throws(() => checkDependencies([input], packages), /dependency/);
  const core = 'node_modules/tesseract.js-core';
  for (const change of [{ version: '8.0.0' }, { integrity: '' }, { resolved: 'file:local.tgz' }]) {
    assert.throws(() => checkDependencies([], { ...packages, [core]: { ...packages[core], ...change } }), /locked source/);
  }
});

test('scans built files for lost source boundaries, legacy code and extra eSpeak copies', t => {
  const dir = mkdtempSync(join(tmpdir(), 'tellry-package-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  mkdirSync(join(dir, 'ocr'));
  copyOcrCores(join(dir, 'ocr'));
  for (const code of ['eng', 'fra', 'deu', 'spa', 'ita', 'por', 'nld', 'jpn']) {
    const file = `${code}.traineddata.gz`;
    const model = readFileSync(`node_modules/@tesseract.js-data/${code}/4.0.0_best_int/${file}`);
    writeFileSync(join(dir, 'ocr', file), model);
  }
  const write = code => writeFileSync(join(dir, 'local-worker.js'), code);
  write('// src/local-worker.js\nlet voice = "en";');
  checkPackage(dir);
  const french = join(dir, 'ocr', 'fra.traineddata.gz');
  const original = readFileSync(french);
  writeFileSync(french, 'wrong model');
  assert.throws(() => checkPackage(dir), /Modified OCR model/);
  writeFileSync(french, original);
  for (const file of ['content.js', 'welcome.js']) {
    writeFileSync(join(dir, file), `// src/${file}\nfunction createSecretStore() {}`);
    assert.throws(() => checkPackage(dir), /unexpected API key vault/);
    rmSync(join(dir, file));
  }
  write('let a="en";');
  assert.throws(() => checkPackage(dir), /unminified/);
  write('// src/local-worker.js\nnew ActiveXObject("test");');
  assert.throws(() => checkPackage(dir), /legacy browser/);
  write('// src/local-worker.js\nconst path = "espeak-ng-data";');
  assert.throws(() => checkPackage(dir), /additional eSpeak/);
});

test('all three offline OCR loaders start without sidecars and reject dependency or package drift', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tellry-ocr-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyOcrCores(dir);
  checkOcrCores(dir);
  const require = createRequire(import.meta.url);
  for (const variant of ['lstm', 'simd-lstm', 'relaxedsimd-lstm']) {
    const file = `tesseract-core-${variant}.wasm`;
    const loader = join(dir, file + '.js');
    const core = await require(loader)({ locateFile: () => assert.fail('external OCR asset requested') });
    assert.equal(typeof core.TessBaseAPI, 'function');
    const source = readFileSync(loader, 'utf8');
    const binary = readFileSync(join('node_modules/tesseract.js-core', file));
    verifyEmbeddedCore(file, source, binary);
    binary[binary.length - 1] ^= 1;
    assert.throws(() => verifyEmbeddedCore(file, source, binary), /embedded WASM/);
    writeFileSync(join(dir, file), binary);
    assert.throws(() => checkOcrCores(dir), /duplicate OCR/);
    rmSync(join(dir, file));
    writeFileSync(loader, source.replace('AGFzb', 'AGFza'));
    assert.throws(() => checkOcrCores(dir), /embedded WASM/);
    writeFileSync(loader, source + '\n// modified');
    assert.throws(() => checkOcrCores(dir), /Modified OCR loader/);
    rmSync(loader);
    assert.throws(() => checkOcrCores(dir), /ENOENT/);
    writeFileSync(loader, source);
  }
});
