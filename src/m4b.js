// A non-fragmented MP4 audiobook. Each chapter is one audio chunk, written
// before releasing its temporary file. Only the index stays until finalisation.
const utf8 = value => new TextEncoder().encode(value);
const bytes = (...values) => Uint8Array.of(...values);
const u16 = n => bytes(n >>> 8, n);
const u32 = n => bytes(n >>> 24, n >>> 16, n >>> 8, n);
const u64 = n => new Blob([u32(Math.floor(n / 2 ** 32)), u32(n)]);
const zeros = n => new Uint8Array(n);
function box(type, ...parts) {
  const body = new Blob(parts);
  if (body.size + 8 > 0xffffffff) throw new Error('MP4 box too large.');
  return new Blob([u32(body.size + 8), Uint8Array.from(type, c => c.charCodeAt(0)), body]);
}
const full = (type, ...parts) => box(type, u32(0), ...parts);
const table = (type, rows) => full(type, u32(rows.length), ...rows);
const matrix = new Blob([u32(65536), zeros(12), u32(65536), zeros(12), u32(0x40000000)]);
const handler = type => full('hdlr', u32(0), type, zeros(13));
const reference = new Blob([zeros(6), u16(1)]);
const intro = box('ftyp', 'M4B ', u32(0), 'M4B isommp42');
const descriptor = (type, data) => new Blob([bytes(type, data.size ?? data.byteLength), data]);

function audioDescription(aac, rate) {
  // MPEG-4 AAC-LC, or MPEG-2 Layer III for systems without an AAC encoder.
  const bitrate = aac ? 96000 : 64000;
  const config = descriptor(4, new Blob([
    bytes(aac ? 0x40 : 0x69, 0x15, 0, 0x20, 0), u32(bitrate), u32(bitrate),
    ...(aac ? [descriptor(5, bytes(0x11, 0x88))] : []),
  ]));
  const es = descriptor(3, new Blob([u16(1), bytes(0), config, descriptor(6, bytes(2))]));
  return box('mp4a', reference, zeros(8), u16(1), u16(16), zeros(4), u32(rate * 65536), full('esds', es));
}

function track(id, rate, duration, samples) {
  const audio = id === 1;
  const tkhd = box('tkhd', u32(0x01000000 + (audio ? 3 : 0)), zeros(16), u32(id), zeros(4),
    u64(duration), zeros(12), u16(audio ? 256 : 0), zeros(2), matrix, zeros(8));
  const mdhd = box('mdhd', u32(0x01000000), zeros(16), u32(rate), u64(duration), u16(0x55c4), zeros(2));
  const info = audio ? full('smhd', zeros(4)) : full('nmhd');
  const data = box('dinf', full('dref', u32(1), box('url ', u32(1))));
  return box('trak', tkhd, ...(audio ? [box('tref', box('chap', u32(2)))] : []),
    box('mdia', mdhd, handler(audio ? 'soun' : 'text'), box('minf', info, data, samples)));
}

function movie(metadata, chapters, rate, step, duration, textOffset) {
  const { aac, title, author, cover } = metadata;
  const count = duration / step;
  const mvhd = box('mvhd', u32(0x01000000), zeros(16), u32(rate), u64(duration),
    u32(65536), u16(256), zeros(10), matrix, zeros(24), u32(3));
  const audio = box('stbl', table('stsd', [audioDescription(aac, rate)]),
    full('stts', u32(1), u32(count), u32(step)),
    table('stsc', chapters.map((c, i) => new Blob([u32(i + 1), u32(c.count), u32(1)]))),
    full('stsz', u32(aac ? 0 : 192), u32(count), ...(aac ? chapters.map(c => c.sizes) : [])),
    table('co64', chapters.map(c => u64(c.offset))));
  // QuickTime chapter track. One timed text sample per chapter, including
  // books with more than 255 chapters or long multibyte titles.
  const text = box('stbl', table('stsd', [box('text', reference, zeros(30), bytes(255,255,255,255,255,255))]),
    table('stts', chapters.map(c => new Blob([u32(1), u32(c.count * step)]))),
    full('stsc', u32(1), u32(1), u32(chapters.length), u32(1)),
    full('stsz', u32(0), u32(chapters.length), ...chapters.map(c => u32(c.label.length + 2))),
    table('co64', [u64(textOffset)]));
  const tag = (key, value, kind = 1) => box(key, box('data', u32(kind), u32(0), value));
  const tags = box('ilst', tag('©nam', title), tag('©alb', title), tag('©gen', 'Audiobook'),
    ...(author ? [tag('©ART', author), tag('aART', author)] : []),
    ...(cover ? [tag('covr', cover, cover.type === 'image/png' ? 14 : 13)] : []));
  // Also include Nero chapters for players that only understand chpl.
  const nero = chapters.length <= 255 && chapters.every(c => c.label.length <= 255)
    ? [box('chpl', u32(0x01000000), u32(0), bytes(chapters.length),
      ...chapters.map(c => new Blob([u64(Math.round(c.start / rate * 1e7)), bytes(c.label.length), c.label])))] : [];
  return box('moov', mvhd, track(1, rate, duration, audio), track(2, rate, duration, text),
    box('udta', full('meta', handler('mdir'), tags), ...nero));
}

async function packets(file, aac) {
  const invalid = () => new Error('Incomplete or unsupported chapter audio.');
  if (!aac) {
    // Tellry's 64 kbps, 24 kHz mono encoder emits fixed 192-byte frames.
    const h = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (file.size % 192 || h[0] !== 255 || h[1] !== 0xf3 || (h[2] & 0xfe) !== 0x84) throw invalid();
    return { audio: file, count: file.size / 192 };
  }
  const count = new DataView(await file.slice(-4).arrayBuffer()).getUint32(0);
  const end = file.size - 4 - count * 4;
  if (!count || end < count || count > 0xffffffff / 1024) throw invalid();
  // Copy the small index before the temporary chapter file is released.
  const sizes = new DataView(await file.slice(end, -4).arrayBuffer());
  let total = 0;
  for (let i = 0; i < count; i++) {
    const length = sizes.getUint32(i * 4);
    if (!length) throw invalid();
    total += length;
  }
  if (total !== end) throw invalid();
  return { audio: file.slice(0, end), count, sizes };
}

export function bookName(title, extension = '.m4b') {
  const safe = Array.from(title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim()).slice(0, 60).join('').trim();
  return (safe && !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe) ? safe : 'Audiobook') + extension;
}

export async function openBookFile(folder, metadata, signal) {
  const name = bookName(metadata.title);
  const handle = await folder.getFileHandle(name, { create: true });
  const writer = await handle.createWritable({ mode: 'exclusive' });
  const abort = () => writer.abort().catch(() => {});
  const rate = metadata.aac ? 48000 : 24000;
  const step = metadata.aac ? 1024 : 576;
  let position = 0, duration = 0;
  const chapters = [];
  async function write(blob) {
    signal.throwIfAborted();
    await writer.write(blob);
    position += blob.size;
  }
  try {
    if ((await handle.getFile()).size) throw new Error(name + ' already exists.');
    await write(intro);
  } catch (error) { await abort(); throw error; }
  return {
    abort,
    async append(title, file) {
      const { audio, count, sizes } = await packets(file, metadata.aac);
      chapters.push({ label: utf8(title), count, sizes, offset: position + 8, start: duration });
      duration += count * step;
      await write(box('mdat', audio));
    },
    async finish() {
      const offset = position + 8;
      await write(box('mdat', ...chapters.map(c => new Blob([u16(c.label.length), c.label]))));
      const index = movie(metadata, chapters, rate, step, duration, offset);
      await write(index);
      // A book may take hours. An external writer can change the destination
      // despite the browser's exclusive stream. Check again before swapping.
      const current = await folder.getFileHandle(name);
      if ((handle.isSameEntry && !await handle.isSameEntry(current)) || (await current.getFile()).size) {
        throw new Error(name + ' changed during export. Choose another name or folder.');
      }
      signal.throwIfAborted();
      await writer.close();
      const file = await handle.getFile();
      if (file.size !== position || await file.slice(-index.size + 4, -index.size + 8).text() !== 'moov') {
        throw new Error('Could not verify the saved M4B.');
      }
      return name;
    },
  };
}
