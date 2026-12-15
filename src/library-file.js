// Portable Library backups use a fresh key per file, independent of both the
// API key vault and Chrome's device key. Only the sanitized JSON is encrypted.
import { MAX_BACKUP_BYTES, makeLibraryBackup, parseLibraryBackup } from './library-backup.js';
import { encode, decode } from './reading-crypto.js';

const FORMAT = 'tellry-library-encrypted';
const VERSION = 1;
const ITERATIONS = 600_000;
export const MAX_LIBRARY_FILE = 3 * 1024 * 1024;
const utf8 = new TextEncoder();
const aad = utf8.encode(FORMAT + ':1:PBKDF2-SHA256:600000:AES-256-GCM');

async function fileKey(password, salt, use) {
  const material = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, [use]);
}

export async function encryptLibrary(items, password) {
  if (typeof password !== 'string' || password.trim().length < 12) throw new Error('Use at least 12 characters for the password.');
  const plain = utf8.encode(makeLibraryBackup(items));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await fileKey(password, salt, 'encrypt');
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plain);
  return JSON.stringify({ format: FORMAT, version: VERSION, salt: encode(salt), iv: encode(iv),
    ciphertext: encode(new Uint8Array(encrypted)) });
}

export function readLibraryFile(text) {
  if (utf8.encode(text).length > MAX_LIBRARY_FILE) throw new Error('This library backup is too large.');
  let file;
  try { file = JSON.parse(text); }
  catch { throw new Error('The library backup is not valid JSON.'); }
  if (file?.format !== FORMAT) return { items: parseLibraryBackup(text) };
  if (file.version !== VERSION) throw new Error('Unsupported encrypted library backup version.');
  let salt, iv, ciphertext;
  try {
    const field = name => {
      if (typeof file[name] !== 'string') throw new Error();
      const value = decode(file[name]);
      if (encode(value) !== file[name]) throw new Error();
      return value;
    };
    salt = field('salt');
    iv = field('iv');
    ciphertext = field('ciphertext');
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length <= 16 ||
        ciphertext.length > MAX_BACKUP_BYTES + 16) throw new Error();
  } catch { throw new Error('This encrypted library backup is damaged.'); }
  return { async unlock(password) {
    const key = await fileKey(password, salt, 'decrypt');
    let plain;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, ciphertext);
    } catch { throw new Error('Check the password and try again. The backup may also be damaged.'); }
    return parseLibraryBackup(new TextDecoder('utf-8', { fatal: true }).decode(plain));
  } };
}
