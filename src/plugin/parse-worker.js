// Worker side of the guarded parse (see timed-parse.js). The plugin bundle starts a worker on its
// own file, so the bundle imports this module first: in a worker it reports that it is ready,
// parses the text and every nested text (`parse`), posts the result, wakes the caller and ends the
// thread before the entrypoint runs. On the main thread it does nothing.
import { isMainThread, workerData } from 'node:worker_threads';
import { parse } from './shell.js';

if (!isMainThread && workerData?.ciGuardTimedParse) {
  const { flag, port, text } = workerData;
  Atomics.store(flag, 1, 1); // ready: the parse deadline starts now
  Atomics.notify(flag, 1);
  let message;
  try {
    message = { value: parse(text, 0, { commands: [], unreadable: false, heavyOk: true }) };
  } catch (e) {
    message = { crash: `${e.code ?? 'error'}: ${e.message}` };
  }
  port.postMessage(message);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
  process.exit(0);
}
