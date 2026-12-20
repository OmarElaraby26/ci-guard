// Worker side of the timed parse (see timed-parse.js). The plugin bundle starts a worker on its
// own file, so the bundle imports this module first: in a worker it parses the text, posts the
// result, wakes the caller and ends the thread before the entrypoint runs. On the main thread it
// does nothing.
import { isMainThread, workerData } from 'node:worker_threads';
import { readSyntaxCore } from './syntax.js';

if (!isMainThread && workerData?.ciGuardTimedParse) {
  let result;
  try {
    result = { tree: readSyntaxCore(workerData.text, { text: Infinity, openers: Infinity }) };
  } catch (e) {
    result = { error: { code: e.code ?? 'unhandled', message: e.message } };
  }
  workerData.port.postMessage(result);
  Atomics.store(workerData.flag, 0, 1);
  Atomics.notify(workerData.flag, 0);
  process.exit(0);
}
