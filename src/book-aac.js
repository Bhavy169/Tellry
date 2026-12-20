// Encode the same 24 kHz checkpoint samples as MP3 exports. Windows' AAC-LC
// encoder accepts 48 kHz. Keep each access unit's size for the MP4 sample table.
const config = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 96000 };

let probe;
export function supportsBookAAC() {
  return probe ??= (async () => {
    let encoder;
    try {
      if (!(await AudioEncoder.isConfigSupported(config)).supported) return false;
      encoder = bookAAC();
      await encoder.encode(new Float32Array(6000));
      await encoder.flush();
      return true;
    } catch { return false; }
    finally { encoder?.dispose(); }
  })();
}

export function bookAAC() {
  let frames = 0, failure, chunks = [];
  const sizes = [];
  const encoder = new AudioEncoder({
    error(error) { failure = error; },
    output(chunk, metadata) {
      const asc = metadata?.decoderConfig?.description;
      if (asc) {
        const bytes = new Uint8Array(asc);
        if (bytes[0] !== 0x11 || bytes[1] !== 0x88) failure = new Error('Unexpected AAC channel or sample rate.');
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      sizes.push(data.length);
      chunks.push(data);
    },
  });
  encoder.configure(config);
  const drain = () => {
    if (failure) throw failure;
    const bytes = new Uint8Array(chunks.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of chunks) { bytes.set(part, at); at += part.length; }
    chunks = [];
    return bytes;
  };
  return {
    async encode(pcm) {
      const data = new Float32Array(pcm.length * 2);
      for (let i = 0; i < pcm.length - 1; i++) {
        data[2 * i] = pcm[i];
        data[2 * i + 1] = (pcm[i] + pcm[i + 1]) / 2;
      }
      data[data.length - 2] = data[data.length - 1] = pcm[pcm.length - 1];
      // The upsampled buffer belongs only to this packet. Hand it to WebCodecs.
      const numberOfFrames = data.length;
      const input = new AudioData({ format: 'f32', sampleRate: config.sampleRate, numberOfChannels: 1,
        numberOfFrames, data, transfer: [data.buffer], timestamp: Math.round(frames * 1e6 / config.sampleRate) });
      try { encoder.encode(input); } finally { input.close(); }
      frames += numberOfFrames;
      while (!failure && encoder.encodeQueueSize > 2) await new Promise(resolve => setTimeout(resolve, 5));
      return drain();
    },
    async flush() {
      await encoder.flush();
      if (!sizes.length) throw new Error('No AAC packets returned.');
      // Temporary file only. The muxer moves this big-endian table to stsz.
      const table = new DataView(new ArrayBuffer(4 * (sizes.length + 1)));
      sizes.forEach((size, i) => table.setUint32(4 * i, size));
      table.setUint32(4 * sizes.length, sizes.length);
      chunks.push(new Uint8Array(table.buffer));
      return drain();
    },
    dispose() { if (encoder.state !== 'closed') encoder.close(); },
  };
}
