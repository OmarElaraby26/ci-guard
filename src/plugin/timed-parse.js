/**
 * Runs one parse in a worker thread under a hard deadline (AgDR-0005, addenda 5 and 6). The parser
 * has super-linear worst cases that depend on the structure of the text, so a cap on counts cannot
 * bound the time. A parse on the main thread cannot be interrupted. So the main thread blocks with
 * `Atomics.wait`, which wakes when the worker reports or when a bound ends.
 *
 * Two bounds, because they answer different questions:
 *   - the start-up bound (generous) covers the worker start. When it ends, the worker is unusable
 *     (a thread limit, a resource error, heavy contention): the caller denies. It is not a verdict
 *     on the text.
 *   - the parse deadline starts when the worker reports that it is ready, and grows with the start-up
 *     time (a contention probe, see EXPECTED_START_MS). When it ends, the text
 *     is too costly: the worker is terminated and the caller denies.
 * Every failure to start, run or answer is a denial, never an allow (fail closed).
 *
 * The worker does the whole analysis of the hook call, so the nested texts of `sh -c` and `eval`
 * share the one deadline.
 */
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';

// The hook budget is 500 ms. Idle machine: the call costs about 100 ms without a worker, a worker
// takes about 50 ms to be ready, so the parse deadline is 200 ms (worst call about 370 ms).
export const PARSE_DEADLINE_MS = 200;
// Contention probe. A worker is ready in about 50 ms on an idle machine. When it takes longer, the
// machine is loaded and the parse is slower by about the same factor, so the parse deadline grows
// with the start-up time: factor = start-up time / EXPECTED_START_MS, at least 1, and the deadline
// never passes MAX_PARSE_MS. On an idle machine the deadline is PARSE_DEADLINE_MS.
export const EXPECTED_START_MS = 100;
export const MAX_PARSE_MS = 1000;
// A worker that is not ready after this time is unusable. The bound is generous so that heavy
// contention does not turn into a verdict on the text.
export const START_BOUND_MS = 1500;

// In the bundle the worker runs the bundle itself (`index.cjs` imports `parse-worker.js` first). From
// source, the worker is `parse-worker.js`.
const workerUrl = import.meta.url.endsWith('.cjs') ? new URL(import.meta.url) : new URL('./parse-worker.js', import.meta.url);

export const defaultFactory = (url, options) => new Worker(url, options);
// The last worker, kept so a test can check that it ends.
export const last = { worker: null };

/**
 * Returns { value } (the result of `parse` in the worker), { timeout: true } (the parse deadline
 * ended), or { failure, detail } (the worker could not start, did not answer, or crashed).
 * `options.factory`, `startMs` and `parseMs` are for tests.
 */
export function parseInWorker(text, options = {}) {
  const { factory = defaultFactory, startMs = START_BOUND_MS, parseMs = PARSE_DEADLINE_MS } = options;
  let worker = null;
  let port1 = null;
  const t0 = process.hrtime.bigint();
  try {
    // flag[0]: the worker has answered. flag[1]: the worker is ready.
    const flag = new Int32Array(new SharedArrayBuffer(8));
    const channel = new MessageChannel();
    port1 = channel.port1;
    worker = factory(workerUrl, { workerData: { ciGuardTimedParse: true, text, flag, port: channel.port2 }, transferList: [channel.port2] });
    last.worker = worker;
    worker.on?.('error', () => {}); // an error event cannot run while this thread waits: the start-up bound ends instead
    worker.unref?.();
    if (Atomics.wait(flag, 1, 0, startMs) === 'timed-out') return { failure: 'start', detail: `the worker was not ready within ${startMs} ms` };
    const readyMs = Number(process.hrtime.bigint() - t0) / 1e6;
    const deadline = Math.min(parseMs * Math.max(1, readyMs / EXPECTED_START_MS), Math.max(parseMs, MAX_PARSE_MS));
    if (Atomics.wait(flag, 0, 0, deadline) === 'timed-out') return { timeout: true };
    const msg = receiveMessageOnPort(port1);
    if (!msg || !msg.message) return { failure: 'message', detail: 'the worker sent no result' };
    if (msg.message.crash) return { failure: 'crash', detail: msg.message.crash };
    return { value: msg.message.value };
  } catch (e) {
    return { failure: 'spawn', detail: `${e.code ?? 'error'}: ${e.message}` };
  } finally {
    try {
      port1?.close();
    } catch {
      // closed already
    }
    try {
      Promise.resolve(worker?.terminate?.()).catch(() => {});
    } catch {
      // the worker is gone already
    }
  }
}
