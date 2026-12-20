// Recovery copies only. The first encoding receives the original floats.
// Store 32 samples per block at the smallest width that holds the signed
// prediction errors. A raw PCM fallback bounds the size even for noise.
const BLOCK = 32;

export function packClip(samples) {
  let low = -1, high = 32767 / 32768;
  for (let i = 0; i < samples.length; i++) {
    low = Math.min(low, samples[i]);
    high = Math.max(high, samples[i]);
  }
  // Preserve PCM16 exactly, including -32768. Fit any resampler overshoot.
  const step = Math.max(low / -32768, high / 32767);
  if (!Number.isFinite(step)) throw Error('Invalid audio samples.');
  const gain = 1 / step;
  const count = samples.length;
  const packed = new Uint8Array(count * 2 + Math.ceil(count / BLOCK));
  const words = new DataView(packed.buffer);
  const block = new Uint16Array(BLOCK);
  let pos = 0, previous = 0, slope = 0;
  for (let i = 0; i < count; i += BLOCK) {
    const length = Math.min(BLOCK, count - i);
    let mask = 0;
    for (let j = 0; j < length; j++) {
      // Round ties upward and keep zero integral through the predictor.
      const value = Math.floor(samples[i + j] * gain + 0.5) | 0;
      const delta = value - previous;
      const error = ((delta - slope) << 16) >> 16;
      previous = value;
      slope = delta;
      // Zigzag puts small errors of either sign in the low bits.
      block[j] = (error << 1) ^ (error >> 15);
      mask |= block[j];
    }
    const width = 32 - Math.clz32(mask);
    packed[pos++] = width;
    if (!width) continue;
    // Each full block occupies exactly "width" 32-bit words. Keep the
    // overflow of the last code for the next word, in the original bit order.
    let bits = 0, used = 0;
    for (let j = 0; j < length; j++) {
      const code = block[j];
      bits |= code << used;
      used += width;
      if (used >= 32) {
        words.setUint32(pos, bits, true);
        pos += 4;
        used -= 32;
        bits = code >>> (width - used);
      }
    }
    for (; used > 0; used -= 8) {
      packed[pos++] = bits;
      bits >>>= 8;
    }
  }
  if (pos < count * 2) return { data: packed.subarray(0, pos), step, count };
  const data = new Int16Array(count);
  for (let i = 0; i < count; i++) data[i] = Math.floor(samples[i] * gain + 0.5);
  return { data, step, count };
}

// The format, count, step and payload have already been authenticated.
export function unpackClip(data, { step, count }) {
  const result = new Float32Array(count);
  if (data.byteLength === count * 2) {
    const raw = new Int16Array(data);
    for (let i = 0; i < count; i++) result[i] = raw[i] * step;
    return result;
  }
  const packed = new Uint8Array(data);
  let pos = 0, value = 0, slope = 0;
  for (let i = 0; i < count; i += BLOCK) {
    const width = packed[pos++];
    const length = Math.min(BLOCK, count - i);
    if (width == null || width > 16 || pos + Math.ceil(length * width / 8) > packed.length) throw Error('Invalid saved clip.');
    let bits = 0, used = 0;
    for (let j = 0; j < length; j++) {
      while (used < width) {
        bits |= packed[pos++] << used;
        used += 8;
      }
      const code = bits & ((1 << width) - 1);
      bits >>>= width;
      used -= width;
      slope = ((slope + ((code >>> 1) ^ -(code & 1))) << 16) >> 16;
      value = ((value + slope) << 16) >> 16;
      result[i + j] = value * step;
    }
  }
  if (pos !== packed.length) throw Error('Unexpected saved clip data.');
  return result;
}
