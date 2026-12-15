import assert from 'node:assert/strict';
import { until } from './smoke-kit.mjs';

// The player is in a closed shadow root. Approve only the expected loopback
// recipient, after checking that it has received no speech while waiting.
export async function approveMockBackup(cdp, server, before) {
  const endpoint = new URL(server.url);
  assert.equal(endpoint.hostname, '127.0.0.1');
  const find = node => {
    if (node.nodeName === 'BUTTON' && node.attributes?.includes('fallback-use')) return node;
    for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) {
      const button = find(child);
      if (button) return button;
    }
  };
  const button = await until(async () => {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    return find(root);
  }, 'the backup privacy question');
  const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: button.backendNodeId });
  const { result } = await cdp.send('Runtime.callFunctionOn', {
    objectId: object.objectId, functionDeclaration: 'function () { return this.closest(".card").textContent; }',
  });
  assert.ok(result.value.includes(`to ${endpoint.host}.`));
  assert.match(result.value, /message or document text/);
  before();
  await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function () { this.click(); }' });
}
