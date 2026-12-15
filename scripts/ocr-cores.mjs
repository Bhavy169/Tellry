import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const cores = ['lstm', 'simd-lstm', 'relaxedsimd-lstm'].map(variant => `tesseract-core-${variant}.wasm`);

// Tesseract 7 embeds the complete module in a single base64 decoder call.
// Fail closed on format changes, including noncanonical input Buffer.from would ignore.
export function verifyEmbeddedCore(file, source, binary) {
  const matches = [...source.matchAll(/\?\?=\w+\("(AGFzb[^"]*)"\)/g)];
  const encoded = matches[0]?.[1];
  if (matches.length !== 1 || encoded !== binary.toString('base64') || !Buffer.from(encoded, 'base64').equals(binary)) {
    throw new Error(`${file}.js: expected one embedded WASM matching ${file}`);
  }
}

export function copyOcrCores(dir) {
  for (const file of cores) {
    const path = join('node_modules/tesseract.js-core', file);
    const source = readFileSync(path + '.js', 'utf8');
    verifyEmbeddedCore(file, source, readFileSync(path));
    writeFileSync(join(dir, file + '.js'), source);
  }
}

export function checkOcrCores(dir) {
  for (const file of cores) {
    if (existsSync(join(dir, file))) throw new Error(`Unexpected duplicate OCR sidecar: ${file}`);
    const source = readFileSync(join(dir, file + '.js'), 'utf8');
    const path = join('node_modules/tesseract.js-core', file);
    verifyEmbeddedCore(file, source, readFileSync(path));
    if (source !== readFileSync(path + '.js', 'utf8')) throw new Error(`Modified OCR loader: ${file}.js`);
  }
}
