// Numbered chapters in one ZIP, for browsers that can't give Tellry a folder. The MP3s are already
// compressed, so entries are stored as they are. Each chapter is written before its temporary file
// is released, and only the index stays in memory. Without the ZIP64 fields, a file ends at 4 GB.
import { crc32 } from './zip-reader.js';

export const ZIP_LIMIT = 0xffffffff;
const VERSION = 20;
const UTF8_NAMES = 0x0800;

function header(length, fields) {
  const view = new DataView(new ArrayBuffer(length));
  let at = 0;
  for (const [bytes, value] of fields) {
    if (bytes === 4) view.setUint32(at, value, true);
    else view.setUint16(at, value, true);
    at += bytes;
  }
  return view.buffer;
}

function dosTime(date) {
  return {
    time: date.getHours() << 11 | date.getMinutes() << 5 | date.getSeconds() >> 1,
    day: Math.max(0, date.getFullYear() - 1980) << 9 | (date.getMonth() + 1) << 5 | date.getDate(),
  };
}

async function checksum(blob, signal) {
  let crc = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return crc;
    signal.throwIfAborted();
    crc = crc32(value, crc);
  }
}

/** Opens `name` in `folder` for chapters: append(name, blob) for each, then finish(), or abort(). */
export async function openZipFile(folder, name, signal, { limit = ZIP_LIMIT, date = new Date() } = {}) {
  const handle = await folder.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  const { time, day } = dosTime(date);
  const index = [];
  let position = 0, indexSize = 0;
  async function write(...parts) {
    signal.throwIfAborted();
    const blob = new Blob(parts);
    await writer.write(blob);
    position += blob.size;
  }
  return {
    abort: () => writer.abort().catch(() => {}),
    async append(entry, blob) {
      const label = new TextEncoder().encode(entry);
      const crc = await checksum(blob, signal);
      if (position + 30 + label.length + blob.size + indexSize + 46 + label.length + 22 > limit || index.length >= 0xffff) {
        throw new Error('This audiobook is too large for one ZIP file. Choose One M4B audiobook instead.');
      }
      const shared = [[2, VERSION], [2, UTF8_NAMES], [2, 0], [2, time], [2, day], [4, crc], [4, blob.size], [4, blob.size], [2, label.length], [2, 0]];
      const offset = position;
      await write(header(30, [[4, 0x04034b50], ...shared]), label, blob);
      index.push(new Blob([header(46, [[4, 0x02014b50], [2, VERSION], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), label]));
      indexSize += 46 + label.length;
    },
    async finish() {
      const offset = position;
      await write(...index, header(22, [[4, 0x06054b50], [2, 0], [2, 0], [2, index.length], [2, index.length], [4, indexSize], [4, offset], [2, 0]]));
      signal.throwIfAborted();
      await writer.close();
      if ((await handle.getFile()).size !== position) throw new Error('Could not verify the saved ZIP file.');
      return name;
    },
  };
}
