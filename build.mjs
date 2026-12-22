import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { checkPackage } from './scripts/check-package.mjs';
import { copyOcrCores } from './scripts/ocr-cores.mjs';
import { OCR_LANGUAGES } from './src/ocr-language.js';
import { trimEspeak } from './scripts/trim-espeak.mjs';
import { copyPhonon } from './scripts/copy-phonon.mjs';
import { buildJapaneseDictionary } from './scripts/build-japanese-dictionary.mjs';

const watch = process.argv.includes('--watch');
const out = 'dist';

rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/ort`, { recursive: true });
mkdirSync(`${out}/ocr`, { recursive: true });

// The libraries fall back to loading their code from a CDN when no path is set. Tellry always sets
// local paths, but the Chrome Web Store rejects any remotely hosted code URL in the package, so the
// fallbacks are rewritten to the copies shipped in the extension.
// Paths are matched with either separator: esbuild gives plugins backslash paths on Windows.
const LOCAL_FALLBACKS = [
  // transformers.js: ONNX Runtime's wasm files
  [/node_modules[\\/]@huggingface[\\/]transformers[\\/]/, /`https:\/\/cdn\.jsdelivr\.net\/npm\/@huggingface\/transformers@\$\{[^}]+\}\/dist\/`/g, "'/ort/'"],
  // tesseract.js: its worker script
  [/node_modules[\\/]tesseract\.js[\\/]/, /`https:\/\/cdn\.jsdelivr\.net\/npm\/tesseract\.js@v\$\{[^}]+\}\/dist\/worker\.min\.js`/g, "'/ocr/worker.min.js'"],
];
const localFallbacks = {
  name: 'local-fallbacks',
  setup(build) {
    build.onLoad({ filter: /node_modules[\\/](@huggingface[\\/]transformers|tesseract\.js)[\\/].*\.js$/ }, (args) => {
      let contents = readFileSync(args.path, 'utf8');
      for (const [file, url, local] of LOCAL_FALLBACKS) if (file.test(args.path)) contents = contents.replace(url, local);
      // The rewritten worker URL no longer needs the package version. Keep Tesseract's
      // development scripts, including its localhost test script URL, out of the extension.
      if (/[\\/]tesseract\.js[\\/]src[\\/]worker[\\/]browser[\\/]defaultOptions\.js$/.test(args.path)) {
        contents = contents.replace("const version = require('../../../package.json').version;", '');
      }
      return { contents, loader: 'js' };
    });
  },
};

// English phonemes come from Tellry's one eSpeak NG (src/espeak-phonemizer.js), so the `phonemizer`
// package, which compiles in an eSpeak NG of unrecorded revision, is replaced wherever it's imported
// (kokoro-js imports it). kokoro-js rewrites eSpeak's US "Kokoro", kəkˈoːɹoʊ, as kˈoʊkəɹoʊ; since
// eSpeak NG merged the vowels of "hoarse" and "horse" it reads kəkˈɔːɹoʊ, so both are rewritten.
const ESPEAK_ALIAS = { phonemizer: './src/espeak-phonemizer.js' };
const KOKORO_NAME = ['.replace(/kəkˈoːɹoʊ/g,', '.replace(/kəkˈ[oɔ]ːɹoʊ/g,'];
const kokoroName = {
  name: 'kokoro-name',
  setup(build) {
    build.onLoad({ filter: /node_modules[\\/]kokoro-js[\\/]dist[\\/]kokoro\.js$/ }, (args) => {
      const contents = readFileSync(args.path, 'utf8');
      if (contents.split(KOKORO_NAME[0]).length !== 2) throw new Error(`kokoro-js: expected ${KOKORO_NAME[0]} once in ${args.path}`);
      return { contents: contents.replace(KOKORO_NAME[0], () => KOKORO_NAME[1]), loader: 'js' };
    });
  },
};

// The OCR worker's fallbacks: tesseract.js-core and the language data.
const ocrWorker = readFileSync('node_modules/tesseract.js/dist/worker.min.js', 'utf8')
  .replace(/"https:\/\/cdn\.jsdelivr\.net\/npm\/[^"]*"\.concat\((?:[^()]|\([^()]*\))*\)/g, '"/ocr"');
writeFileSync(`${out}/ocr/worker.min.js`, ocrWorker);
for (const code of Object.keys(OCR_LANGUAGES)) {
  const file = `${code}.traineddata.gz`;
  cpSync(`node_modules/@tesseract.js-data/${code}/4.0.0_best_int/${file}`, `${out}/ocr/${file}`);
}
copyOcrCores(`${out}/ocr`);
cpSync('node_modules/tesseract.js/LICENSE.md', `${out}/ocr/TESSERACT-LICENSE.md`);
cpSync('node_modules/tesseract.js-core/LICENSE', `${out}/ocr/CORE-LICENSE`);

cpSync('manifest.json', `${out}/manifest.json`);
for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) cpSync(f, `${out}/${f}`);
cpSync('icons', `${out}/icons`, { recursive: true });
cpSync('src/fonts', `${out}/fonts`, { recursive: true });
for (const f of ['offscreen.html', 'update-frame.html', 'options.html', 'options.css', 'reading-display.css', 'popup.html', 'popup.css', 'sidepanel.html', 'sidepanel.css', 'welcome.html', 'welcome.css', 'ui.css', 'voice-picker.css', 'reader.html', 'reader.css', 'queue.css', 'export.css']) cpSync(`src/${f}`, `${out}/${f}`);
// The reader view's typefaces, regular and bold, with their licences: Atkinson Hyperlegible (Latin
// and Latin Extended) and OpenDyslexic (Latin).
const FONTS = [
  ['node_modules/@fontsource/atkinson-hyperlegible', 'atkinson', ['latin-400-normal', 'latin-700-normal', 'latin-ext-400-normal', 'latin-ext-700-normal'], 'atkinson-hyperlegible'],
  ['node_modules/@fontsource/opendyslexic', 'opendyslexic', ['latin-400-normal', 'latin-700-normal'], 'opendyslexic'],
];
for (const [from, to, faces, name] of FONTS) {
  mkdirSync(`${out}/fonts/${to}`, { recursive: true });
  for (const face of faces) cpSync(`${from}/files/${name}-${face}.woff2`, `${out}/fonts/${to}/${name}-${face}.woff2`);
  cpSync(`${from}/LICENSE`, `${out}/fonts/${to}/OFL.txt`);
}
// Read by the settings page at runtime, so dist/models.json can be edited without rebuilding.
cpSync('src/models.json', `${out}/models.json`);
// eSpeak NG (GPL-3.0, Echogarden's build, compiled to JavaScript): the local worker imports
// espeak-ng.js when a voice needs a language other than English, and it reads espeak-ng.data (the
// voices and dictionaries) from beside itself. Shipped as its own files, with its license, and with
// only the dictionaries of the languages Tellry speaks (scripts/trim-espeak.mjs).
trimEspeak('node_modules/@echogarden/espeak-ng-emscripten', `${out}/espeak`);
cpSync('node_modules/@echogarden/espeak-ng-emscripten/COPYING', `${out}/espeak/COPYING`);
// Kitten TTS 2's Japanese reads UniDic and misaki's word list, shipped in japanese/ with their
// licences: built from pinned PyPI packages, downloaded once into node_modules/.cache/narro-japanese
// (or $NARRO_JAPANESE_SOURCES), and checked against their pins (scripts/build-japanese-dictionary.mjs).
await buildJapaneseDictionary(`${out}/japanese`);
// ONNX Runtime loads these at runtime; MV3 forbids fetching code from a CDN, so ship them.
for (const f of ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm']) {
  cpSync(`node_modules/@huggingface/transformers/dist/${f}`, `${out}/ort/${f}`);
}
// Phonon runs on its own engine (phonon-tts, MIT or Apache-2.0): the worker, the WebGPU engine and both
// WebAssembly builds, one of them for several CPU threads, copied as published. The two further builds
// are for browsers without relaxed SIMD, which every Chrome that runs Tellry has.
copyPhonon('node_modules/phonon-tts', `${out}/phonon`);

// PDF.js (modern build): the character maps, standard font data, and pure-JS
// JPEG 2000 / JBIG2 image decoders (for offline OCR of scanned PDFs when useWasm is false). The
// library is shared by pdf-extract.js and pdf-ocr.js, and its worker goes into pdf/pdf.worker.mjs
// (all below), loaded only when a PDF is read.
mkdirSync(`${out}/pdf/wasm`, { recursive: true });
cpSync('node_modules/pdfjs-dist/cmaps', `${out}/pdf/cmaps`, { recursive: true });
cpSync('node_modules/pdfjs-dist/standard_fonts', `${out}/pdf/standard_fonts`, { recursive: true });
for (const f of [
  'openjpeg_nowasm_fallback.js',
  'jbig2_nowasm_fallback.js',
  'LICENSE_OPENJPEG',
  'LICENSE_PDFJS_OPENJPEG',
  'LICENSE_JBIG2',
  'LICENSE_PDFJS_JBIG2',
]) {
  cpSync(`node_modules/pdfjs-dist/wasm/${f}`, `${out}/pdf/wasm/${f}`);
}
cpSync('src/LGPL-3.0.txt', `${out}/LAMEJS-LGPL-3.0.txt`);
cpSync('node_modules/@breezystack/lamejs/LICENSE', `${out}/LAMEJS-NOTICE.txt`);
cpSync('node_modules/pdfjs-dist/LICENSE', `${out}/pdf/PDFJS-LICENSE`);

const { minimum_chrome_version } = JSON.parse(readFileSync('manifest.json', 'utf8'));
const common = { bundle: true, minify: false, target: `chrome${minimum_chrome_version}`, logLevel: 'info', legalComments: 'none', alias: ESPEAK_ALIAS, metafile: !watch, plugins: [localFallbacks, kokoroName] };
const contexts = await Promise.all([
  // Content scripts can't be modules.
  esbuild.context({ ...common, entryPoints: ['src/content.js'], outfile: `${out}/content.js`, format: 'iife' }),
  // The sandboxed page that asks GitHub for the latest release has an opaque origin, from which a
  // module script would be a cross-origin load: a classic script it is.
  esbuild.context({ ...common, entryPoints: ['src/update-frame.js'], outdir: out, format: 'iife' }),
  esbuild.context({ ...common, entryPoints: ['src/background.js', 'src/options.js', 'src/popup.js', 'src/reader.js', 'src/sidepanel.js', 'src/welcome.js'], outdir: out, format: 'esm' }),
  esbuild.context({ ...common, entryPoints: ['src/offscreen.js'], outdir: out, format: 'esm' }),
  // Keep the PDF code readable in the actual store ZIP, including the worker.
  esbuild.context({
    ...common, entryPoints: ['src/pdf-extract.js', 'src/pdf-ocr.js'], outdir: out, format: 'esm',
    splitting: true, chunkNames: 'pdf/shared-[hash]',
    // Keep the sibling entry import intact so both entries retain their source boundaries
    // for the package scanner. Only their common dependencies go into the shared module.
    plugins: [...common.plugins, {
      name: 'pdf-sibling',
      setup(build) {
        build.onResolve({ filter: /^\.\/pdf-extract\.js$/ }, ({ path }) => ({ path, external: true }));
      },
    }],
  }),
  esbuild.context({ ...common, entryPoints: ['src/pdf-worker.js'], outfile: `${out}/pdf/pdf.worker.mjs`, format: 'esm' }),
  // The MP3 encoder for exports holds lamejs (LGPL-3.0): kept in a file of its own, unminified.
  esbuild.context({ ...common, entryPoints: ['src/export-worker.js'], outdir: out, format: 'esm', legalComments: 'inline' }),
  // The in-browser voices (Kokoro, Phonon, Supertonic, Piper, Kitten + transformers.js) only load when used.
  esbuild.context({ ...common, entryPoints: ['src/local-worker.js'], outdir: out, format: 'esm' }),
]);

if (watch) {
  await Promise.all(contexts.map((c) => c.watch()));
} else {
  const results = await Promise.all(contexts.map((c) => c.rebuild()));
  await Promise.all(contexts.map((c) => c.dispose()));
  const inputs = results.flatMap(({ metafile }) => Object.values(metafile.outputs)
    .flatMap(output => Object.keys(output.inputs)));
  checkPackage(out, new Set(inputs));
}
