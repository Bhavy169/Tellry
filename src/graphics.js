// The graphics card (WebGPU) as Kokoro and Supertonic use it, seen from the voice worker. Phonon only asks
// whether to try the card, because its own engine starts it (see phonon.js). Chrome can offer a card that
// then won't start, as when its memory is full, and one that works can stop, as when its driver restarts.
// Kept free of the browser so it can be tested on its own.

/**
 * The smallest model there is, one number copied from "x" to "y": opening it starts ONNX Runtime's
 * WebGPU backend, so a card that won't start shows before a voice's model is downloaded.
 */
export const STARTER_MODEL = Uint8Array.of(
  0x08, 8, // ir_version 8
  0x42, 2, 0x10, 13, // opset 13
  0x3a, 47, // graph
  0x0a, 16, 0x0a, 1, 0x78, 0x12, 1, 0x79, 0x22, 8, ...new TextEncoder().encode('Identity'), // node: x → Identity → y
  0x12, 1, 0x67, // name "g"
  0x5a, 11, 0x0a, 1, 0x78, 0x12, 6, 0x0a, 4, 0x08, 1, 0x12, 0, // input "x", a float
  0x62, 11, 0x0a, 1, 0x79, 0x12, 6, 0x0a, 4, 0x08, 1, 0x12, 0, // output "y", a float
);

/**
 * `gpu` is navigator.gpu; `start()` starts the backend and resolves to its GPUDevice. A worker gets one
 * start: ONNX Runtime doesn't try again after a failure, so local-host.js moves on to a new worker.
 */
export function createGraphics({ gpu, start, settleMs = 100 }) {
  let starting = null;
  let problem = null;
  const stopped = (message) => { problem ??= new Error(message); };

  async function begin() {
    const device = await start();
    device.lost.then(({ message }) => stopped(`the graphics card stopped. ${message}`.trim()));
    // ONNX Runtime ignores these, and would give noise or silence for speech.
    device.addEventListener('uncapturederror', ({ error }) => {
      if (error?.constructor?.name === 'GPUOutOfMemoryError') stopped(`the graphics card ran out of memory. ${error.message}`.trim());
    });
  }

  return {
    /** Whether the Device setting means the graphics card here. `avoid`: Auto keeps to the CPU. */
    async wanted(device, avoid = false) {
      if (device === 'webgpu') return true;
      if (device !== 'auto' || avoid || !gpu) return false;
      try { return !!(await gpu.requestAdapter()); } catch { return false; }
    },
    /** Starts the card, or throws why it can't be used. */
    async start() {
      starting ??= begin().catch((error) => { problem ??= error; });
      await starting;
      this.check();
    },
    /** Throws if the card has stopped, or never started. */
    check() {
      if (problem) throw problem;
    },
    /** After a failure: whether the card is the cause. Word of a lost card can follow the failure. */
    async failed() {
      if (!problem) await new Promise((resolve) => { setTimeout(resolve, settleMs); });
      return !!problem;
    },
  };
}
