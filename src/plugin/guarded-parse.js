/**
 * The parse that the Bash gate calls (AgDR-0005, addendum 6). One parse budget per hook call:
 *   - a light text (at most 16 KiB and 16 openers) is parsed in the thread. Its nested texts are
 *     parts of it, so they are light too.
 *   - a heavy text goes to ONE worker that parses it and every nested text under one deadline.
 *   - a text over a cap is denied at once, by the cheap pre-filter in `readSyntax`.
 * A worker that cannot start, does not answer or crashes denies (`fail: 'worker'`). A parse past
 * the deadline denies (`fail: 'timeout'`).
 */
import { parse } from './shell.js';
import { isHeavy, MAX_TEXT_LENGTH, MAX_OPENERS, countOpeners } from './syntax.js';
import { parseInWorker } from './timed-parse.js';

export function parseGuarded(text, options = {}) {
  const overCap = text.length > MAX_TEXT_LENGTH || countOpeners(text) > MAX_OPENERS;
  if (overCap || !isHeavy(text)) return parse(text);
  const r = parseInWorker(text, options);
  if (r.value) return r.value;
  return {
    commands: [],
    unreadable: true,
    fail: r.timeout ? 'timeout' : 'worker',
    failDetail: r.timeout ? 'the parse ran past its deadline' : `${r.failure}: ${r.detail}`,
  };
}
