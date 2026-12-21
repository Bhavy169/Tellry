// The in-browser voices' worker, seen from the page that uses it (engines.js). A loaded model holds
// hundreds of megabytes, so once the worker has had nothing to do for a while it's ended, which frees
// the model; the next request starts a new worker, which loads it again. Kept free of the browser so
// it can be tested on its own.

import { modelDownloadAllowed } from './on-device.js';
import { DEFAULT_MODEL_IDLE_MINUTES, modelIdleMinutes } from './model-idle.js';

/**
 * Milliseconds of idleness before the worker is ended, from the setting in minutes: 0 keeps it for
 * as long as the page lives. Use the same limits as the settings page.
 */
export function idleDelay(minutes) {
  const value = modelIdleMinutes(minutes);
  return value === 0 ? null : Math.round(value * 60_000);
}

export const cancelledError = () => Object.assign(new Error('cancelled'), { cancelled: true });

/**
 * `createWorker()` makes a worker that answers each { id, ... } with { type: 'result', id, ... } and
 * understands { type: 'cancel', id }; it may also send { type: 'status' }.
 *
 * The idle countdown starts when every request sent to the worker has been answered, and stops when
 * a new one is made. A cancelled request settles at once for its caller, but counts as work until the
 * worker answers it: a queued one is answered at once, a running one when it finishes.
 *
 * An answer with `graphicsFailed` means the graphics card wouldn't start, or stopped, which that worker
 * can't recover from. Its unanswered requests go to a new worker, where the card is tried once more.
 * If it fails there too, a voice whose Device is Auto uses the CPU (`avoidGraphics`) until the worker
 * is next ended for being idle.
 */
export function createLocalHost({ createWorker, setTimer = setTimeout, clearTimer = clearTimeout, onReclaim = () => {}, onCacheError = () => {}, allowDownload = modelDownloadAllowed }) {
  let worker = null;
  let nextId = 0;
  let idleMs = idleDelay(DEFAULT_MODEL_IDLE_MINUTES);
  let timer = null;
  let graphicsFailures = 0; // since a worker was last ended for being idle
  const callers = new Map(); // id -> { message, retries, resolve, reject, onStatus, settle }: requests whose caller still waits
  const outstanding = new Set(); // ids sent to the current worker and not yet answered

  function stopTimer() {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  function armTimer() {
    stopTimer();
    if (!worker || outstanding.size || idleMs === null) return;
    timer = setTimer(reclaim, idleMs);
  }

  function reclaim() {
    timer = null;
    if (!worker || outstanding.size) return; // work arrived after all
    worker.terminate();
    worker = null;
    graphicsFailures = 0;
    onReclaim();
  }

  function fail(error) {
    for (const caller of [...callers.values()]) caller.settle(() => caller.reject(error));
  }

  function send(id, caller) {
    try {
      const w = worker || start();
      outstanding.add(id);
      w.postMessage({ ...caller.message, id, ...(graphicsFailures > 1 && { avoidGraphics: true }) });
    } catch (error) {
      outstanding.delete(id);
      caller.settle(() => caller.reject(error));
      armTimer();
    }
  }

  // Moves what's unanswered to a new worker, in the order it was asked for.
  function replaceWorker() {
    stopTimer();
    worker.terminate();
    worker = null;
    outstanding.clear();
    graphicsFailures += 1;
    for (const [id, caller] of [...callers]) {
      caller.retries += 1;
      send(id, caller);
    }
  }

  function start() {
    const w = createWorker();
    // Messages from a worker that has been replaced are ignored.
    w.onmessage = ({ data }) => {
      if (w !== worker) return;
      if (data.type === 'model-download-check') {
        Promise.resolve().then(allowDownload).catch(() => false).then((allowed) => {
          data.port.postMessage(w === worker && callers.size > 0 && allowed === true);
          data.port.close();
        });
        return;
      }
      if (data.type === 'cache-error') return onCacheError();
      if (data.type === 'status') {
        for (const caller of callers.values()) caller.onStatus?.(data.status);
        return;
      }
      outstanding.delete(data.id);
      const caller = callers.get(data.id);
      // The card, a fresh start of it, then (for Auto) the CPU.
      if (data.graphicsFailed && !(caller?.retries >= (caller?.message.options?.device === 'auto' ? 2 : 1))) return replaceWorker();
      if (caller) caller.settle(() => (data.cancelled ? caller.reject(cancelledError()) : caller.resolve(data)));
      armTimer();
    };
    w.onerror = (event) => {
      if (w !== worker) return;
      worker = null;
      outstanding.clear();
      stopTimer();
      w.terminate();
      fail(new Error(`Local voice worker failed: ${event?.message || 'unknown error'}`));
    };
    worker = w;
    return w;
  }

  /**
   * Sends `message` to the worker, starting one if none is running. Resolves with the worker's
   * answer. `signal` cancels it; `idleMinutes` (the setting) sets the idle time from now on.
   */
  function request(message, { onStatus, signal, idleMinutes } = {}) {
    if (idleMinutes !== undefined) idleMs = idleDelay(idleMinutes);
    if (signal?.aborted) return Promise.reject(cancelledError());
    stopTimer();
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const onAbort = () => cancel(id);
      const caller = {
        message, retries: 0, resolve, reject, onStatus,
        settle(how) {
          if (callers.get(id) !== caller) return;
          callers.delete(id);
          signal?.removeEventListener('abort', onAbort);
          how();
        },
      };
      callers.set(id, caller);
      signal?.addEventListener('abort', onAbort, { once: true });
      send(id, caller);
    });
  }

  function cancel(id) {
    const caller = callers.get(id);
    if (!caller) return;
    caller.settle(() => caller.reject(cancelledError()));
    if (worker && outstanding.has(id)) worker.postMessage({ type: 'cancel', id });
  }

  /** Cancels every request still waiting, as when reading stops. */
  function cancelAll() {
    for (const id of [...callers.keys()]) cancel(id);
  }

  return {
    request,
    cancelAll,
    /** For tests: whether a worker is running, and how much work it has. */
    get state() {
      return { running: !!worker, outstanding: outstanding.size, waiting: callers.size, idleTimer: timer !== null };
    },
  };
}

/**
 * The worker's side: runs requests one at a time with `run(data)`, which answers them itself. A
 * request cancelled while it waits its turn is answered { cancelled: true } with `post` when its
 * turn comes, without running; one cancelled while it runs finishes.
 */
export function workerQueue(run, post) {
  let queue = Promise.resolve();
  const queued = new Set();
  const cancelled = new Set();
  const urgent = [], normal = [];
  return ({ data }) => {
    if (data.type === 'cancel') {
      if (queued.has(data.id)) cancelled.add(data.id);
      return;
    }
    queued.add(data.id);
    (data.urgent ? urgent : normal).push(data);
    queue = queue.then(async () => {
      // Choose at dispatch, never interrupt an inference. Preserve order
      // within each group, including when a queued request was cancelled.
      const next = urgent.shift() ?? normal.shift();
      queued.delete(next.id);
      if (cancelled.delete(next.id)) post({ type: 'result', id: next.id, cancelled: true });
      else await run(next);
    }).catch(() => {}); // `run` answers its own errors; the queue carries on regardless
  };
}
