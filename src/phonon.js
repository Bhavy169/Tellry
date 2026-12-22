// Phonon 31M English (Gradium), which speaks through its own engine rather than ONNX Runtime: the
// phonon-tts package, shipped in phonon/ beside the voice worker (see build.mjs). Kept free of the
// voice worker so it can be tested on its own.

export const PHONON_REPO = 'gradium/phonon-31m-en';
/** Every language's voices; Tellry offers the English ones (PHONON_VOICES in settings.js). */
export const PHONON_VOICES_REPO = 'gradium/phonon-voices';

/** The model's files. The same 8-bit weights run on the graphics card and on the CPU. */
export const PHONON_FILES = ['model.q8.gguf', 'tokenizer.json', 'config.json'];

export const phononVoiceFile = (voice) => `voices/${voice}.safetensors`;

// What's heard for text with nothing to say in it, such as a lone dash or an emoji: a tenth of a second.
const nothingSaid = (sampleRate) => ({ samples: new Float32Array(sampleRate / 10), sampleRate });

/**
 * Starts the model and resolves to `generate(text, { voice })`, which has a `dispose()`.
 *
 * `PhononTTS`: the package's API. `files`: the bytes of PHONON_FILES, in that order. `device`: the
 * Device setting. `gpu`: whether the graphics card may be used (graphics.js `wanted`). `workerUrl`:
 * the package's own worker, which ends with the worker that starts it. `voiceBytes(voice)`: a voice's
 * file, asked for once.
 *
 * An error has `graphicsFailed` when the graphics card is the cause. On Auto the package itself uses
 * the CPU if the card won't start, or is only one that Chrome imitates in software.
 */
export async function startPhonon({ PhononTTS, files, device, gpu, workerUrl, voiceBytes }) {
  const insists = gpu && device === 'webgpu';
  // The package reads its files from URLs. Its own downloads and cache aren't used.
  const urls = files.map((bytes) => URL.createObjectURL(new Blob([bytes])));
  const [q8, tokenizer, config] = urls;
  let tts;
  try {
    tts = await PhononTTS.load({
      lang: 'en',
      model: { weights: { q8 }, tokenizer, config },
      device: insists ? 'webgpu' : gpu ? 'auto' : 'cpu',
      cache: false,
      workerUrl,
    });
  } catch (error) {
    throw Object.assign(error, { graphicsFailed: insists });
  } finally {
    urls.forEach((url) => URL.revokeObjectURL(url));
  }
  const onGraphics = tts.device === 'webgpu';
  const added = new Set();

  async function generate(text, { voice }) {
    if (/^[\p{P}\s]*$/u.test(text)) return nothingSaid(tts.sampleRate); // the model makes a breath of "…"
    const bytes = added.has(voice) ? null : await voiceBytes(voice);
    try {
      if (bytes) {
        await tts.addVoice(voice, bytes);
        added.add(voice);
      }
      const samples = await tts.synth(text, { voice });
      // A card that ran out of memory reports nothing to the package, which hands over silence.
      if (onGraphics && samples.length && samples.every((sample) => !sample)) throw new Error('the graphics card gave no sound.');
      return { samples, sampleRate: tts.sampleRate };
    } catch (error) {
      // The package's words for text that its own clean-up leaves empty.
      if (/^nothing to synthesize/.test(error.message)) return nothingSaid(tts.sampleRate);
      throw Object.assign(error, { graphicsFailed: onGraphics });
    }
  }
  generate.dispose = async () => tts.dispose();
  return generate;
}
