/**
 * Bounds the time of a parse (AgDR-0005, addendum 5). The parser has super-linear worst cases
 * that depend on the structure of the text, not only on its size, so a cap on counts cannot bound
 * the time. A parse that runs on the main thread cannot be interrupted. So a text that is not
 * provably cheap is parsed first in a worker thread under a hard deadline. The main thread blocks
 * with `Atomics.wait`, which wakes when the worker finishes or when the deadline ends. On the
 * deadline the worker is terminated and the caller denies. When the worker finishes in time, it
 * has posted the tree, and the caller uses it.
 */
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';

// Texts that are small and hold few openers parse in the main thread. Measured worst case for
// these texts: 31 ms (steady state) and 99 ms (cold start).
export const FAST_MAX_LENGTH = 16384;
export const FAST_MAX_OPENERS = 16;
// The budget is 500 ms for a hook call. A call without a worker takes about 100 ms (p50) and 130 ms
// (p95). A worker costs about 50 ms to start. The text is parsed once, so the deadline is the
// budget minus that overhead and a margin: 200 ms.
export const WORKER_DEADLINE_MS = 200;

// In the bundle the worker runs the bundle itself (`index.cjs` imports `parse-worker.js` first). From
// source, the worker is `parse-worker.js`.
const workerUrl = import.meta.url.endsWith('.cjs') ? new URL(import.meta.url) : new URL('./parse-worker.js', import.meta.url);

// The last worker, kept so a test can check that it ends.
export const last = { worker: null };

/**
 * Parses `text` in a worker. Returns { tree } (own node types, with shared references kept), or
 * { error: { code, message } } for a parse failure, or { timeout: true }. The worker posts the tree
 * through a message port before it wakes the caller, and the caller reads it with
 * `receiveMessageOnPort`, so the text is parsed once.
 */
export function parseInWorker(text, ms = WORKER_DEADLINE_MS) {
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(workerUrl, { workerData: { ciGuardTimedParse: true, text, flag, port: port2 }, transferList: [port2] });
  last.worker = worker;
  worker.on('error', () => {}); // an error leaves the flag at 0: the wait times out, and the caller denies
  worker.unref();
  const wait = Atomics.wait(flag, 0, 0, ms);
  const msg = wait === 'timed-out' ? undefined : receiveMessageOnPort(port1);
  port1.close();
  worker.terminate().catch(() => {});
  return msg ? msg.message : { timeout: true };
}
