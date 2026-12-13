// Node 24 in CI lacks the native byte conversion used by modern PDF.js.
// Keep this test helper out of the extension, where Chrome provides it.
Uint8Array.prototype.toHex ??= function () {
  return Buffer.from(this).toString('hex');
};
