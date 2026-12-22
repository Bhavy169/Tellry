// Static regression checks on the files we actually ship. Run on an existing build with
// node scripts/check-package.mjs [dist]. The build also supplies esbuild's dependency graph.
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { transformSync } from 'esbuild';
import { JSDOM } from 'jsdom';
import { checkOcrCores } from './ocr-cores.mjs';
import { OCR_LANGUAGES } from '../src/ocr-language.js';

// Review changes to packages that supply executable code, including copied workers and WASM.
// Other lockfile entries (tests, native Node backends, etc.) don't enter the browser package.
const reviewed = new Map([
  ['@breezystack/lamejs', '1.2.7'],
  ['@echogarden/espeak-ng-emscripten', '0.3.5'],
  ['@huggingface/transformers', '3.8.1'],
  ['kokoro-js', '1.2.1'],
  ['onnxruntime-common', '1.21.0'],
  ['onnxruntime-web', '1.22.0-dev.20250409-89f8206ba4'],
  ['pdfjs-dist', '6.5.438'],
  ['phonon-tts', '0.10.0'],
  ['regenerator-runtime', '0.13.11'],
  ['tesseract.js', '7.0.0'],
  ['tesseract.js-core', '7.0.0'],
]);

export function checkDependencies(inputs, packages) {
  for (const input of inputs) {
    const file = input.replaceAll('\\', '/');
    const match = file.match(/^(.*\bnode_modules\/)((?:@[^/]+\/)?[^/]+)\//);
    if (!match) continue;
    const [, prefix, name] = match;
    if (!reviewed.has(name) || prefix !== 'node_modules/') {
      throw new Error(`Unreviewed bundled dependency: ${file}`);
    }
    if (/\/pdfjs-dist\/legacy\/|\/kokoro-js\/dist\/kokoro\.web\.js$/.test(file)) {
      throw new Error(`Unexpected legacy PDF or duplicate eSpeak dependency: ${file}`);
    }
  }
  for (const [name, version] of reviewed) {
    const entry = packages[`node_modules/${name}`];
    const tarball = `${name.split('/').at(-1)}-${version}.tgz`;
    if (entry?.version !== version || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity) ||
        entry.resolved !== `https://registry.npmjs.org/${name}/-/${tarball}`) {
      throw new Error(`Review the locked source, integrity and version of ${name} (expected ${version}).`);
    }
  }
}

const permissions = ['storage', 'alarms', 'activeTab', 'scripting', 'offscreen', 'tts', 'contextMenus', 'sidePanel'];
const optionalHosts = [
  'https://api.openai.com/*', 'https://api.elevenlabs.io/*', 'https://generativelanguage.googleapis.com/*',
  'https://openrouter.ai/*', 'http://localhost/*', 'http://127.0.0.1/*', 'http://*/*', 'https://*/*',
];

export function checkManifest(manifest) {
  if (manifest.manifest_version !== 3) throw new Error('Expected an MV3 manifest.');
  for (const [key, allowed] of Object.entries({
    permissions, optional_host_permissions: optionalHosts, optional_permissions: [], host_permissions: [],
    content_scripts: [], web_accessible_resources: [],
  })) {
    if (!(key in manifest)) continue;
    if (!Array.isArray(manifest[key]) || manifest[key].some(value => !allowed.includes(value))) {
      throw new Error(`Review manifest ${key} before broadening access.`);
    }
  }
  if ('externally_connectable' in manifest) throw new Error('Review manifest externally_connectable.');
  const policy = manifest.content_security_policy;
  const directives = value => value?.split(';').map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean).sort().join('; ');
  if (directives(policy?.extension_pages) !== "object-src 'self'; script-src 'self' 'wasm-unsafe-eval'" ||
      directives(policy?.sandbox) !== "connect-src https://api.github.com; default-src 'none'; sandbox allow-scripts; script-src 'self'") {
    throw new Error('Review the extension and sandbox content security policies.');
  }
  // Isolated pages can share memory between threads. Without both, ONNX Runtime silently runs the
  // downloaded voices on one CPU thread, which can be slower than the speech they make.
  if (manifest.cross_origin_embedder_policy?.value !== 'require-corp' || manifest.cross_origin_opener_policy?.value !== 'same-origin') {
    throw new Error('Keep the extension cross-origin isolated: downloaded voices need it to use several CPU threads.');
  }
}

// Look for executable URLs and loading operations, not arbitrary https: strings. Model files,
// API requests, repository links and documentation are legitimate parts of the extension.
const cdn = /(?:https?:)?\/\/(?:cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)\//i;
const remoteLoader = /(?:\b(?:importScripts|import|(?:Shared)?Worker|addModule|serviceWorker\.register)\s*\(\s*(?:new URL\(\s*)?|\b(?:import|from)\s*|\b(?:workerPath|workerSrc|corePath|wasmPaths|script\.src)\s*[:=]\s*)["'`]\s*(?:https?:)?\/\//i;
const remoteCode = /["'`](?:https?:)?\/\/[^/ "'`\s]+\/[^"'`\s]*\.(?:[cm]?js|wasm)(?:[?#"'`]|$)/i;
// A repository name can itself end in .js (e.g. Tesseract's package metadata).
const repositoryLink = /["'`]https:\/\/github\.com\/[\w.-]+\/[\w.-]+\.js["'`]/g;
const remoteWasm = /\bWebAssembly\.(?:compile|instantiate)(?:Streaming)?\(\s*(?:await\s+)?fetch\(["'`](?:https?:)?\/\//i;

export function checkScript(file, source) {
  // Parse without executing. This drops comments and normalises escapes and literal concatenation.
  const { code } = transformSync(source, { sourcefile: file, legalComments: 'none', minifyWhitespace: true });
  if (cdn.test(code) || remoteLoader.test(code) || remoteCode.test(code.replace(repositoryLink, '')) || remoteWasm.test(code)) {
    throw new Error(`${file}: possible remotely hosted executable code.`);
  }
  // Two fixed compatibility shims in the reviewed runtime packages. Neither accepts network data.
  let checked = code;
  if (['ocr/worker.min.js', 'local-worker.js', 'ort/ort-wasm-simd-threaded.jsep.mjs'].includes(file)) {
    checked = checked.replace('Function("return this")()', '');
  }
  if (['offscreen.js', 'ocr/worker.min.js'].includes(file)) {
    checked = checked.replace('Function("r","regeneratorRuntime = r")', '');
  }
  if (/\b(?:eval|Function)\s*\(|\.then\((?:eval|Function)\)|\b(?:setTimeout|setInterval)\(\s*["'`]/.test(checked)) {
    throw new Error(`${file}: review dynamic code execution.`);
  }
}

export function checkHtml(file, source) {
  const document = JSDOM.fragment(source);
  if (document.querySelector('base[href]')) throw new Error(`${file}: unexpected script base URL.`);
  for (const node of document.querySelectorAll('script, link[rel~="modulepreload"]')) {
    const url = node.getAttribute(node.localName === 'script' ? 'src' : 'href');
    if (node.localName === 'script' && !url && /^application\/(?:ld\+)?json$/i.test(node.type)) continue;
    if (!url?.trim() || new URL(url, 'https://extension.invalid/').origin !== 'https://extension.invalid') {
      throw new Error(`${file}: expected a packaged script.`);
    }
  }
}

export function checkPackage(dir, inputs = []) {
  checkOcrCores(`${dir}/ocr`);
  for (const code of Object.keys(OCR_LANGUAGES)) {
    const file = `${code}.traineddata.gz`;
    const model = readFileSync(`node_modules/@tesseract.js-data/${code}/4.0.0_best_int/${file}`);
    if (!model.equals(readFileSync(`${dir}/ocr/${file}`))) throw new Error(`Modified OCR model: ${file}`);
  }
  const bundled = new Set(inputs);
  checkManifest(JSON.parse(readFileSync(`${dir}/manifest.json`, 'utf8')));
  const files = readdirSync(dir, { recursive: true }).map(f => f.replaceAll('\\', '/'));
  const errors = [];
  for (const file of files.filter(f => /\.(?:[cm]?js|html|wasm)$/i.test(f))) {
    const source = readFileSync(`${dir}/${file}`, file.endsWith('.wasm') ? 'latin1' : 'utf8');
    if (!file.startsWith('espeak/') && /espeak-ng-data|emscripten_bind_eSpeakNGWorker/.test(source)) {
      errors.push(`${file}: unexpected additional eSpeak build.`);
    }
    if (file.endsWith('.wasm')) continue;
    if (/\bIE_PROTO\b|parentWindow\.Object|\bActiveXObject\b/.test(source)) {
      errors.push(`${file}: unexpected legacy browser code.`);
    }
    try {
      if (file.endsWith('.html')) checkHtml(file, source);
      else {
        checkScript(file, source);
        if (['content.js', 'welcome.js'].includes(file) && /\b(?:createSecretStore|indexedDbDeviceKeys)\b/.test(source)) {
          errors.push(`${file}: unexpected API key vault implementation.`);
        }
        // esbuild retains source boundaries in unminified bundles. The PDF entry only imports
        // its dependency. Copied vendor assets under ort/, espeak/, ocr/ and pdf/wasm/ are separate.
        const marker = file === 'pdf/pdf.worker.mjs' ? 'node_modules/pdfjs-dist/build/pdf.worker.mjs'
          : file.includes('/') ? null : `src/${file}`;
        if (marker) {
          if (!source.includes(`// ${marker}\n`)) errors.push(`${file}: expected an unminified bundle.`);
          // A standalone scan can recover these inputs even without the build's full metafile.
          for (const [, path] of source.matchAll(/^[ \t]*\/\/ (node_modules\/[^\r\n]+)/gm)) bundled.add(path);
        }
      }
    } catch (error) {
      errors.push(error.message);
    }
  }
  checkDependencies(bundled, JSON.parse(readFileSync('package-lock.json', 'utf8')).packages);
  if (errors.length) throw new Error(errors.join('\n'));
  console.log(`Checked ${dir} for executable code risks, dependency drift, permissions and bundle readability.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) checkPackage(process.argv[2] || 'dist');
