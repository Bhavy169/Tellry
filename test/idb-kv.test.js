import test from 'node:test';
import assert from 'node:assert/strict';
import { idbValue } from '../src/idb-kv.js';

test('an abnormal close or a close racing a transaction reopens the device store', async () => {
  const connections = [];
  let writes = 0;
  const idb = {
    open() {
      const db = {
        closed: false,
        close() { this.closed = true; },
        transaction() {
          if (this.closed) throw new DOMException('closed', 'InvalidStateError');
          const tx = {
            objectStore: () => ({
              get: () => ({ result: 'value' }),
              put: () => { writes++; return {}; },
            }),
          };
          queueMicrotask(() => writes ? tx.onabort() : tx.oncomplete());
          return tx;
        },
      };
      connections.push(db);
      const request = { result: db };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  const store = idbValue('key', { idb });
  assert.equal(await store.get(), 'value');
  connections[0].onclose();
  assert.equal(await store.get(), 'value');
  assert.equal(connections.length, 2);
  connections[1].close();
  assert.equal(await store.get(), 'value');
  assert.equal(connections.length, 3);
  connections[1].onclose(); // delayed notification for the superseded handle
  assert.equal(await store.get(), 'value');
  assert.equal(connections.length, 3);
  await assert.rejects(store.set('new'), /aborted/);
  assert.equal(writes, 1);
});

test('late success of a blocked IndexedDB open closes the obsolete handle', async () => {
  let request;
  const idb = { open() { return request = {}; } };
  const store = idbValue('key', { idb });
  const read = store.get();
  request.onblocked();
  await assert.rejects(read, /older version/);
  let closed = false;
  request.result = { close() { closed = true; } };
  request.onsuccess();
  assert.equal(closed, true);
});
