// Copies the parts of the phonon-tts package that run Phonon in the browser. Its page-side API is
// bundled into local-worker.js; these are the files that API starts, which load each other by name.
import { cpSync, mkdirSync, readdirSync } from 'node:fs';

/** The package's files Tellry ships, as paths inside it. */
export function phononFiles(from) {
  const inFolder = (folder) => readdirSync(`${from}/${folder}`, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:js|wasm)$/.test(entry.name) && !entry.name.endsWith('_simd_bg.wasm'))
    .map((entry) => `${entry.parentPath}/${entry.name}`.replaceAll('\\', '/').slice(from.length + 1));
  return [
    'worker.js', 'device.js', 'fetch.js', 'simd.js', 'threads.js',
    ...inFolder('gpu'), ...inFolder('wasm'), ...inFolder('wasm-threads'),
    'LICENSE-MIT', 'LICENSE-APACHE', 'THIRD_PARTY_LICENSES.md',
  ];
}

export function copyPhonon(from, to) {
  mkdirSync(to, { recursive: true });
  for (const file of phononFiles(from)) cpSync(`${from}/${file}`, `${to}/${file}`);
}
