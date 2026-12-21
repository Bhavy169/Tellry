import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { openZipFile } from '../src/book-zip.js';
import { openZip } from '../src/zip-reader.js';
import { directory } from './helpers/fake-directory.js';

const signal = () => new AbortController().signal;
const bytesOf = async (folder, name) => Buffer.from(await folder.items.get(name).file.arrayBuffer());

test('a ZIP keeps each chapter byte for byte, with Unicode names and checksums another library agrees with', async () => {
  const folder = directory();
  const chapters = [['01 - Première.mp3', Buffer.from('one')], ['02 - 川.mp3', Buffer.alloc(300_000, 7)], ['03 - Empty.mp3', Buffer.alloc(0)]];
  const zip = await openZipFile(folder, 'Book.zip', signal(), { date: new Date(2026, 11, 21, 13, 45, 30) });
  for (const [name, data] of chapters) await zip.append(name, new Blob([data]));
  assert.equal(folder.items.get('Book.zip').file.size, 0, 'nothing appears until the book is finished');
  assert.equal(await zip.finish(), 'Book.zip');

  const data = await bytesOf(folder, 'Book.zip');
  const archive = await openZip(data);
  for (const [name, expected] of chapters) assert.deepEqual(Buffer.from(await archive.readBytes(name)), expected);

  let at = 0;
  for (const [name, expected] of chapters) {
    assert.equal(data.readUInt32LE(at), 0x04034b50);
    assert.equal(data.readUInt16LE(at + 6) & 0x0800, 0x0800, 'the name is marked as UTF-8');
    assert.equal(data.readUInt32LE(at + 14), crc32(expected));
    const length = data.readUInt16LE(at + 26);
    assert.equal(data.toString('utf8', at + 30, at + 30 + length), name);
    at += 30 + length + expected.length;
  }
  assert.equal(data.readUInt16LE(12), (2026 - 1980) << 9 | 12 << 5 | 21);
  assert.equal(data.readUInt16LE(10), 13 << 11 | 45 << 5 | 15);
});

test('a book too large for one ZIP stops before writing past the limit, and cancelling leaves no file', async () => {
  const folder = directory();
  const small = await openZipFile(folder, 'Small.zip', signal(), { limit: 400 });
  await small.append('01.mp3', new Blob(['x'.repeat(100)]));
  await assert.rejects(small.append('02.mp3', new Blob(['x'.repeat(200)])), /too large for one ZIP/);
  await small.abort();
  assert.equal(folder.items.get('Small.zip').file.size, 0);

  const exact = 30 + 6 + 100 + 46 + 6 + 22;
  const fits = await openZipFile(folder, 'Fits.zip', signal(), { limit: exact });
  await fits.append('01.mp3', new Blob(['x'.repeat(100)]));
  await fits.finish();
  assert.equal(folder.items.get('Fits.zip').file.size, exact);

  const controller = new AbortController();
  const cancelled = await openZipFile(folder, 'Cancelled.zip', controller.signal);
  await cancelled.append('01.mp3', new Blob(['one']));
  controller.abort();
  await assert.rejects(cancelled.append('02.mp3', new Blob(['two'])), { name: 'AbortError' });
  await assert.rejects(cancelled.finish(), { name: 'AbortError' });
  assert.equal(folder.items.get('Cancelled.zip').file.size, 0);
});
