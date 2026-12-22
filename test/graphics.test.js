import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGraphics, STARTER_MODEL } from '../src/graphics.js';

// A graphics card the test can lose or fill up.
function card() {
  const device = new EventTarget();
  device.lost = new Promise((resolve) => { device.lose = (message = '') => resolve({ message }); });
  device.report = (error) => device.dispatchEvent(Object.assign(new Event('uncapturederror'), { error }));
  return device;
}
class GPUOutOfMemoryError extends Error {}
class GPUValidationError extends Error {}
const gpu = { requestAdapter: async () => ({}) };
const tick = () => new Promise((resolve) => { setImmediate(resolve); });

test('the starter model is one ONNX Runtime opens and runs', async () => {
  const ort = await import('onnxruntime-web');
  const session = await ort.InferenceSession.create(STARTER_MODEL, { executionProviders: ['wasm'] });
  const { y } = await session.run({ x: new ort.Tensor('float32', [7], []) });
  assert.deepEqual([...y.data], [7]);
  await session.release();
});

test('the Device setting: Auto wants a card only when one is offered and none has failed', async () => {
  const wants = (offered, ...args) => createGraphics({ gpu: offered, start: async () => card() }).wanted(...args);
  assert.equal(await wants(gpu, 'auto'), true);
  assert.equal(await wants(gpu, 'auto', true), false, 'told to avoid it');
  assert.equal(await wants(undefined, 'auto'), false);
  assert.equal(await wants({ requestAdapter: async () => null }, 'auto'), false);
  assert.equal(await wants({ requestAdapter: async () => { throw new Error('no'); } }, 'auto'), false);
  assert.equal(await wants(gpu, 'wasm'), false);
  assert.equal(await wants(undefined, 'webgpu'), true, 'chosen outright, so what goes wrong is reported');
  assert.equal(await wants(gpu, 'webgpu', true), true);
});

test('the card is started once, and one that works is no cause of a failure', async () => {
  let starts = 0;
  const graphics = createGraphics({ gpu, start: async () => { starts += 1; return card(); }, settleMs: 0 });
  await graphics.start();
  await graphics.start();
  assert.equal(starts, 1);
  graphics.check();
  assert.equal(await graphics.failed(), false);
});

test("a card that won't start gives its reason every time, without another try", async () => {
  let starts = 0;
  const reason = new Error('no available backend found. ERR: [webgpu] OperationError: E_OUTOFMEMORY');
  const graphics = createGraphics({ gpu, start: async () => { starts += 1; throw reason; } });
  await assert.rejects(graphics.start(), reason);
  await assert.rejects(graphics.start(), reason);
  assert.equal(starts, 1);
  assert.throws(() => graphics.check(), reason);
  assert.equal(await graphics.failed(), true);
});

test('a card that stops, or runs out of memory, is the cause of what fails after', async () => {
  const lost = card();
  const stopped = createGraphics({ gpu, start: async () => lost, settleMs: 20 });
  await stopped.start();
  // The failure can come first, and word of the lost card just after.
  const failed = stopped.failed();
  lost.lose('Driver reset.');
  assert.equal(await failed, true);
  assert.throws(() => stopped.check(), /the graphics card stopped\. Driver reset\./);

  const full = card();
  const crowded = createGraphics({ gpu, start: async () => full, settleMs: 0 });
  await crowded.start();
  full.report(new GPUValidationError('a warning'));
  await tick();
  crowded.check();
  full.report(new GPUOutOfMemoryError('Buffer'));
  assert.throws(() => crowded.check(), /ran out of memory\. Buffer/);
});
