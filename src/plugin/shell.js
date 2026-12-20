/**
 * Small shell command splitter for the Bash gate. It is a backstop, not a
 * shell. It splits a command line into simple commands, removes quoting,
 * recurses into `$(...)`, backticks, `sh -c`, `bash -c` and `eval`, skips
 * heredoc bodies, drops redirections, and strips wrappers such as `env`,
 * `command` and `sudo`. A word that holds an expansion the gate cannot
 * resolve (`$VAR`) is marked dynamic.
 *
 * parse(text) returns { commands: [{ argv, dyn, env, repeat, stdinDyn }], unreadable }.
 *
 * Stdin rule. A shell that reads commands from stdin (no script operand, `-s`, `-i`, or
 * `/dev/stdin` as the script) is fed by a pipe, a here-string, a here-doc, a `<` redirect or a
 * process substitution. When the text is a literal (here-string, quoted here-doc, `echo` or
 * `printf` of literals, or `cat` of one of those) it is parsed like `sh -c` text. Any other
 * source (a file, a variable, command output) sets `stdinDyn` on the command, and the rules
 * deny it. A group, loop or function body fed on stdin hands that source to the shells and
 * the `eval`-like commands inside it.
 *
 * `repeat` is true when the shell can run the command more than once from a
 * single check: inside a `for`, `while`, `until` or `select` loop, inside a
 * function body, under `watch`, `xargs`, `parallel` or `repeat`, or as the
 * command of `find -exec`. A single-use approval cannot cover such a command,
 * so the rules deny it (fail closed).
 */

const MAX_DEPTH = 6;
const COMPOUND_OPEN = new Set(['while', 'until', 'if', 'case', 'for', 'select']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'rbash', 'csh', 'tcsh', 'fish']);
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'time', 'case', 'esac']);
const LOOP_OPEN = new Set(['while', 'until']);
const LOOP_HEADER = new Set(['for', 'select']);
const PLAIN_WRAPPERS = new Set(['command', 'builtin', 'exec', 'nohup', 'setsid', 'sudo', 'doas', 'nice', 'ionice', 'stdbuf', 'timeout', 'env', 'xargs', 'watch', 'parallel', 'repeat']);
// Wrappers that run their command more than once.
const REPEAT_WRAPPERS = new Set(['xargs', 'watch', 'parallel', 'repeat']);
// Wrappers whose arguments may hold a whole command line as one string.
const STRING_RUNNERS = new Set(['tmux', 'script', 'screen', 'watch', 'xargs', 'parallel', 'ssh', 'su', 'flock']);
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);

// Open constructs at the current point of a parse: 'loop', 'fn' or 'grp'.
const repeating = (stack) => stack.some((k) => k !== 'grp');

// Effect of the leading keywords of a command that is not finished yet, so a
// substitution inside `while $(...)` already counts as inside the loop.
function pendingRepeat(st, words) {
  const stack = st.stack.slice();
  for (const w of words) {
    if (isAssign(w)) continue;
    if (LOOP_OPEN.has(w.s) || LOOP_HEADER.has(w.s)) stack.push('loop');
    else if (w.s === 'done' || w.s === '}') stack.pop();
    else if (w.s === '{') stack.push(st.fnPending ? 'fn' : 'grp');
    else if (!RESERVED.has(w.s)) break;
  }
  return repeating(stack);
}

export function basename(p) {
  const s = String(p);
  return s.slice(s.lastIndexOf('/') + 1);
}

// ------------------------------------------------------------- stdin sources
// A source is { kind: 'text', texts } (a literal), 'dyn' (not known), 'null' (/dev/null),
// 'covered' (text already parsed by an outer shell), 'pass' (`cat`) or 'heredoc' (body read
// after the command line).
const DYN = { kind: 'dyn' };
const NULLIN = { kind: 'null' };
const COVERED = { kind: 'covered' };
const textDesc = (...texts) => ({ kind: 'text', texts });

function resolveDesc(d) {
  for (let g = 0; d && g < 16; g++) {
    if (d.kind === 'pass') d = d.from ?? DYN;
    else if (d.kind === 'heredoc') {
      // an unquoted body is expanded, so it is a literal only when it has no `$`, backtick or backslash
      if (d.body === null || (!d.quoted && /[$`\\]/.test(d.body))) return DYN;
      return textDesc(d.body);
    } else return d;
  }
  return d ? DYN : null;
}

const newState = (inherited) => ({ stack: [], fnPending: false, groups: [], inherited, own: null, deferred: [] });
const flush = (st) => {
  while (st.deferred.length) st.deferred.shift()();
};
// Run `fn(source)` once the stdin of a command is known. A command inside a group waits for
// the group to close, because `done < file` and `} | sh` set its stdin after the body.
function register(st, own, fn) {
  if (own) st.deferred.push(() => fn(resolveDesc(own)));
  else if (st.groups.length) st.groups[st.groups.length - 1].items.push(fn);
  else st.deferred.push(() => fn(resolveDesc(st.inherited)));
}
const openGroup = (st, kind, open) => st.groups.push({ kind, open, items: [] });
function closeGroup(st, g, closer) {
  const d = closer ?? g.open;
  if (d) {
    st.deferred.push(() => {
      const r = resolveDesc(d);
      for (const fn of g.items) fn(r);
    });
  } else if (st.groups.length) st.groups[st.groups.length - 1].items.push(...g.items);
  else {
    st.deferred.push(() => {
      const r = resolveDesc(st.inherited);
      for (const fn of g.items) fn(r);
    });
  }
}
// Remove the innermost group of `kind`. Groups opened inside it and never closed end with it.
function popGroup(st, kind) {
  for (let k = st.groups.length - 1; k >= 0; k--) {
    if (st.groups[k].kind !== kind) continue;
    const [g, ...inner] = st.groups.splice(k);
    for (const x of inner.reverse()) closeGroup(st, x, null);
    return g;
  }
  return null;
}
const ctxDesc = (st, own) => {
  if (own) return own;
  for (let k = st.groups.length - 1; k >= 0; k--) if (st.groups[k].open) return st.groups[k].open;
  return st.inherited;
};

// What `printf FORMAT ARGS` writes, or null. Only a format of literal text, `\n` and `%s` is
// read: every other escape or conversion is decoded differently by bash, dash and busybox
// (octal, `\x`, `\u`, `%b`, `%d`, `\"`). A backslash in an argument is not read either.
function printfText(fmt, args) {
  if (args.some((x) => x.includes('\\'))) return null;
  let res = '';
  let ai = 0;
  for (let round = 0; round < 64; round++) {
    let used = false;
    for (let i = 0; i < fmt.length; i++) {
      if (fmt[i] === '\\') {
        if (fmt[i + 1] !== 'n') return null;
        res += '\n';
        i++;
      } else if (fmt[i] === '%') {
        if (fmt[i + 1] !== 's') return null;
        i++;
        used = true;
        res += args[ai++] ?? '';
      } else res += fmt[i];
    }
    if (!used || ai >= args.length) break;
  }
  return res;
}
// The stdin source that a finished command gives to the next command of a pipeline. Only a
// literal `echo` or `printf`, and a `cat` of its own stdin, are known. Anything else is dyn.
function outputDesc(cmd, own) {
  if (!cmd) return DYN;
  const name = basename(cmd.argv[0]);
  const a = cmd.argv.slice(1);
  if (name === 'cat') {
    if (cmd.dyn.some(Boolean) || a.some((x) => x !== '-')) return DYN;
    return { kind: 'pass', from: own };
  }
  if (cmd.dyn.some(Boolean)) return DYN;
  if (name === 'echo') {
    // `echo -e`, and the `echo` of dash, decode backslashes, so a text with one is not read
    const rest = a.slice(a[0] === '-n' ? 1 : 0);
    if (rest.some((x) => x.includes('\\')) || (rest[0] && /^-[a-zA-Z]+$/.test(rest[0]))) return DYN;
    return textDesc(`${rest.join(' ')}\n`);
  }
  if (name === 'printf') {
    const j = a[0] === '--' ? 1 : 0;
    if (a[j] === undefined || a[j].startsWith('-')) return DYN;
    const t = printfText(a[j], a.slice(j + 1));
    return t === null ? DYN : textDesc(t);
  }
  return DYN;
}

// Option scan shared by the shells. `-c` takes the command from the first operand. Without
// `-c`, commands come from stdin when there is no operand, or with `-s` or `-i`. With both
// `-c` and `-s` the gate assumes stdin is read as well.
function shellArgs(argv) {
  let c = false;
  let s = false;
  let i = false;
  let k = 1;
  for (; k < argv.length; k++) {
    const a = argv[k];
    if (a === '--' || a === '-') {
      k++;
      break;
    }
    if (a.startsWith('--')) {
      if (a === '--rcfile' || a === '--init-file') k++;
      continue;
    }
    if (a[0] === '-' || a[0] === '+') {
      for (const ch of a.slice(1)) {
        if (ch === 'c') c = true;
        else if (ch === 's') s = true;
        else if (ch === 'i') i = true;
        else if (ch === 'o' || ch === 'O') k++; // takes the next word as its value
      }
      continue;
    }
    break;
  }
  const operand = k < argv.length ? k : -1;
  return { c, operand, reads: c ? s : s || i || operand < 0 };
}

// The backtick substitution that starts at `i`: { end, inner } or null when it has no closing
// backtick. Inside a backtick text a backslash before a backtick, a backslash or `$` is removed,
// so a nested substitution (an escaped backtick pair) is found.
function readBacktick(text, i) {
  let inner = '';
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === '`') return { end: j, inner };
    if (ch === '\\' && '`\\$'.includes(text[j + 1] ?? '')) inner += text[++j];
    else inner += ch;
  }
  return null;
}

// Run the substitutions `$(...)` and backticks of an unquoted here-doc body, an arithmetic
// body or a `${...}` body. `onBad` runs when one of them has no closer the scan can find.
function scanSubstitutions(body, onInner, onBad) {
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') i++;
    else if (body[i] === '`') {
      const b = readBacktick(body, i);
      if (!b) return onBad();
      onInner(b.inner);
      i = b.end;
    } else if (body[i] === '$' && body[i + 1] === '(') {
      const e = scanClose(body, i + 2, '(', ')', true);
      if (e < 0) return onBad();
      onInner(body.slice(i + 2, e));
      i = e;
    }
  }
}

// `$((...))` is arithmetic only when the body has balanced parens, so `$((cmd); cmd2)` and
// `$((a) | (b))` are command substitutions that hold a subshell.
function isArithmetic(inner) {
  if (inner[inner.length - 1] !== ')') return false;
  let d = 0;
  for (const ch of inner.slice(1, -1)) {
    if (ch === '(') d++;
    else if (ch === ')' && --d < 0) return false;
  }
  return d === 0;
}

// One logical line of a here-doc body that starts at `j`: { body, next }. An unquoted body joins
// a line that ends in a backslash with the next one before the delimiter check, so `EO\` + `F`
// is `EOF`. A quoted body does not. `<<-` strips the leading tabs. `raw` keeps the text as written,
// so a backslash in a body still makes it not a literal.
function heredocLine(text, j, quoted, strip) {
  const n = text.length;
  const from = j;
  let e = text.indexOf('\n', j);
  if (e < 0) e = n;
  let line = text.slice(j, e);
  j = Math.min(e + 1, n);
  while (!quoted && /(^|[^\\])(\\\\)*\\$/.test(line) && j < n) {
    e = text.indexOf('\n', j);
    if (e < 0) e = n;
    line = line.slice(0, -1) + text.slice(j, e);
    j = Math.min(e + 1, n);
  }
  const raw = text.slice(from, Math.max(from, j - 1 < n && text[j - 1] === '\n' ? j - 1 : j));
  return { body: strip ? line.replace(/^\t+/, '') : line, raw: strip ? raw.replace(/^\t+/, '') : raw, next: j };
}

// Index of the closer that matches an opener just before `start`, or -1. For `(` it skips
// quotes, escapes and backticks. With `caseAware` it also skips comments and the `)` that ends a
// `case` pattern. `case` and `esac` count only as words at the start of a command, outside
// quotes, escapes and comments. Each open `case` remembers the paren depth where it began, and
// a `)` ends a pattern only at that depth: a `)` that closes `$(...)`, `$((...))`, `(...)` or
// a pattern written `(x)` inside the case is an ordinary closer.
const CMD_WORDS = new Set(['then', 'do', 'else', 'elif', 'while', 'until', 'if', 'time']);
function scanClose(text, start, open, close, caseAware) {
  const n = text.length;
  const aware = caseAware && open === '(';
  let d = 1;
  let j = start;
  let cmdStart = true;
  const cases = []; // paren depth of each open case
  // Inside a case pattern list, `|` separates alternatives. 1 is the first word of a pattern,
  // where only `esac` is a keyword. 2 is later in the list, where no word is a keyword.
  let pat = 0;
  let awaitIn = false;
  const heredocs = []; // delimiters read on this line, whose bodies start on the next line
  while (j < n) {
    const ch = text[j];
    if (aware && ch === '\n' && heredocs.length) {
      // the body of a here-doc holds no command, so its quotes and parens count for nothing
      j++;
      for (const h of heredocs) {
        for (;;) {
          if (j >= n) return -1;
          const { body, next } = heredocLine(text, j, h.quoted, h.strip);
          j = next;
          if (body === h.word) break;
          // bash 5.2 also ends the here-doc at `EOF)` and runs the rest of the line. Unreadable.
          if (h.word !== '' && body.startsWith(h.word) && body.includes(')')) return -1;
        }
      }
      heredocs.length = 0;
      cmdStart = true;
    } else if (aware && ch === '<' && text[j + 1] === '<' && text[j + 2] !== '<' && text[j - 1] !== '<') {
      j += 2;
      const strip = text[j] === '-';
      if (strip) j++;
      while (text[j] === ' ' || text[j] === '\t') j++;
      let word = '';
      let quoted = false;
      while (j < n && !/[\s;&|()<>]/.test(text[j])) {
        if (text[j] !== "'" && text[j] !== '"' && text[j] !== '\\') word += text[j];
        else quoted = true;
        j++;
      }
      heredocs.push({ word, strip, quoted });
      cmdStart = false;
    } else if (ch === '\\') {
      j += 2;
      cmdStart = false;
    } else if (ch === "'" && (open === '(' || open === '{')) {
      j = text.indexOf("'", j + 1);
      if (j < 0) return -1;
      j++;
      cmdStart = false;
    } else if (ch === '"' && (open === '(' || open === '{')) {
      j++;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      j++;
      cmdStart = false;
    } else if (aware && ch === '`') {
      j = text.indexOf('`', j + 1);
      if (j < 0) return -1;
      j++;
      cmdStart = false;
    } else if (aware && ch === '#' && (j === start || /[\s;&|()]/.test(text[j - 1]))) {
      const e = text.indexOf('\n', j);
      j = e < 0 ? n : e;
    } else if (aware && /[A-Za-z]/.test(ch) && (j === start || /[\s;&|(){]/.test(text[j - 1]))) {
      const w = /^[A-Za-z]+/.exec(text.slice(j, j + 16))[0];
      if (pat === 1 && w === 'esac') {
        cases.pop();
        pat = 0;
      } else if (pat > 0) pat = 2;
      else if (cmdStart && w === 'case') {
        cases.push(d);
        awaitIn = true;
      } else if (cmdStart && w === 'esac' && cases.length) cases.pop();
      else if (awaitIn && w === 'in' && cases[cases.length - 1] === d) {
        awaitIn = false;
        pat = 1;
      }
      cmdStart = pat === 0 && CMD_WORDS.has(w);
      j += w.length;
    } else {
      if (ch === open) {
        d++;
        cmdStart = true;
      } else if (ch === close) {
        if (aware && pat > 0) pat = 0;
        if (aware && cases.length && cases[cases.length - 1] === d) cmdStart = true; // pattern end
        else {
          if (--d === 0) return j;
          cmdStart = true;
        }
      } else if (ch === '|' && pat > 0) cmdStart = false;
      else if (ch === ';' || ch === '&' || ch === '|' || ch === '\n' || ch === '{' || ch === '!') {
        cmdStart = true;
        // `;;`, `;&` and `;;&` end a case clause, and the next pattern list starts
        if (aware && cases.length && (ch === ';' || ch === '&') && text[j - 1] === ';') pat = 1;
        else if (ch === '\n' && pat > 0) cmdStart = false;
      } else if (ch !== ' ' && ch !== '\t') cmdStart = false;
      j++;
    }
  }
  return -1;
}

export function parse(text, depth = 0, out = { commands: [], unreadable: false }, inRepeat = false, inherited = null) {
  if (depth > MAX_DEPTH) {
    out.unreadable = true;
    return out;
  }
  const n = text.length;
  let i = 0;
  let words = [];
  let cur = null;
  let skipNext = false;
  let heredocs = [];
  const st = newState(inherited);
  let pipeDesc = null;
  let pendingStdin = null;
  let closing = null;

  const startWord = () => (cur ??= { s: '', dyn: false });
  const endWord = () => {
    if (!cur) return;
    if (skipNext) {
      const mode = skipNext;
      skipNext = false;
      if (mode === 'here') pendingStdin = cur.dyn ? DYN : textDesc(`${cur.s}\n`);
      else if (mode === 'in') pendingStdin = !cur.dyn && cur.s === '/dev/null' ? NULLIN : DYN;
      else if (mode === 'indup') pendingStdin = DYN;
    } else words.push(cur);
    cur = null;
  };
  // Finishes the pending simple command. Returns the stdin source that its output gives to the
  // next command of a pipeline.
  const endCmd = () => {
    endWord();
    if (closing) {
      closeGroup(st, closing, pendingStdin);
      closing = null;
    }
    st.own = pendingStdin ?? pipeDesc;
    const cmd = words.length ? finish(words, depth, out, inRepeat, st) : null;
    const produced = outputDesc(cmd, st.own);
    words = [];
    pendingStdin = null;
    if (!heredocs.length) flush(st);
    return produced;
  };
  // index of the closer that matches the opener just before `start`, or -1. The scan follows
  // `case` patterns. When it finds no closer, the text is unreadable: a fallback to the first
  // matching `)` can close at the wrong place and hide a command (#27).
  const matching = (start, open, close) => scanClose(text, start, open, close, true);
  const bad = () => {
    out.unreadable = true;
  };
  const sub = (inner) => {
    parse(inner, depth + 1, out, inRepeat || pendingRepeat(st, words), ctxDesc(st, pendingStdin ?? pipeDesc));
  };

  while (i < n) {
    const c = text[i];
    if (c === '\n') {
      // a line that ends in `|` continues the pipeline
      const carry = pipeDesc && !words.length && !cur;
      endCmd();
      if (!carry) pipeDesc = null;
      i++;
      if (heredocs.length) {
        for (const h of heredocs) {
          const lines = [];
          for (;;) {
            if (i >= n) break;
            const { body, raw, next } = heredocLine(text, i, h.quoted, h.strip);
            i = next;
            if (body === h.word) break;
            lines.push(raw);
          }
          h.desc.body = lines.length ? `${lines.join('\n')}\n` : '';
          // an unquoted body is expanded, so a substitution in it runs
          if (!h.desc.quoted) scanSubstitutions(h.desc.body, (inner) => sub(inner), bad);
        }
        heredocs = [];
        flush(st);
      }
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord();
      i++;
      continue;
    }
    if (c === '\\') {
      if (text[i + 1] === '\n') {
        i += 2;
        continue;
      }
      startWord().s += text[i + 1] ?? '';
      i += 2;
      continue;
    }
    if (c === "'") {
      const e = text.indexOf("'", i + 1);
      const w = startWord();
      if (e < 0) {
        out.unreadable = true;
        w.s += text.slice(i + 1);
        i = n;
      } else {
        w.s += text.slice(i + 1, e);
        i = e + 1;
      }
      continue;
    }
    if (c === '"') {
      const w = startWord();
      i++;
      while (i < n && text[i] !== '"') {
        const d = text[i];
        if (d === '\\' && i + 1 < n) {
          const nx = text[i + 1];
          if ('\\"$`\n'.includes(nx)) {
            if (nx !== '\n') w.s += nx;
          } else w.s += d + nx;
          i += 2;
        } else if (d === '$' && text[i + 1] === '(') {
          const e = matching(i + 2, '(', ')');
          if (e < 0) {
            out.unreadable = true;
            i = n;
          } else {
            sub(text.slice(i + 2, e));
            w.dyn = true;
            w.s += '\u0000';
            i = e + 1;
          }
        } else if (d === '`') {
          const b = readBacktick(text, i);
          if (!b) {
            out.unreadable = true;
            i = n;
          } else {
            sub(b.inner);
            w.dyn = true;
            w.s += '\u0000';
            i = b.end + 1;
          }
        } else if (d === '$' && /[A-Za-z_{@*#?!0-9]/.test(text[i + 1] ?? '')) {
          w.dyn = true;
          w.s += d;
          i++;
        } else {
          w.s += d;
          i++;
        }
      }
      if (i >= n) out.unreadable = true; // no closing quote
      i++;
      continue;
    }
    if (c === '$') {
      const w = startWord();
      const nx = text[i + 1];
      if (nx === '(') {
        const arith = text[i + 2] === '(';
        const e = matching(i + 2, '(', ')');
        if (e < 0) {
          out.unreadable = true;
          i = n;
        } else {
          const inner = text.slice(i + 2, e);
          if (!arith || !isArithmetic(inner) || /[A-Za-z0-9_]\s+[A-Za-z_]/.test(inner)) sub(inner);
          if (arith) scanSubstitutions(inner, sub, bad);
          w.dyn = true;
          w.s += '\u0000';
          i = e + 1;
        }
      } else if (nx === '{') {
        const e = matching(i + 2, '{', '}');
        w.dyn = true;
        w.s += '\u0000';
        if (e < 0) bad();
        else scanSubstitutions(text.slice(i + 2, e), sub, bad);
        i = e < 0 ? n : e + 1;
      } else if (nx === "'" ) {
        // $'...' ANSI-C quoting: take the body literally
        let e = i + 2;
        while (e < n && text[e] !== "'") e += text[e] === '\\' ? 2 : 1;
        if (e >= n) bad();
        w.s += text.slice(i + 2, Math.min(e, n));
        i = Math.min(e + 1, n);
      } else {
        w.dyn = true;
        w.s += '$';
        i++;
      }
      continue;
    }
    if (c === '`') {
      const w = startWord();
      const b = readBacktick(text, i);
      if (!b) {
        out.unreadable = true;
        i = n;
      } else {
        sub(b.inner);
        w.dyn = true;
        w.s += '\u0000';
        i = b.end + 1;
      }
      continue;
    }
    if (c === '#' && !cur) {
      const e = text.indexOf('\n', i);
      i = e < 0 ? n : e;
      continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      // `name()` opens a function definition; its body can run many times
      const fnParens = c === '(' && (cur || words.length) && /^\s*\)/.test(text.slice(i + 1));
      if (fnParens) st.fnPending = true;
      // `&>` and `>&` are redirections, handled with '>'
      if (c === '&' && text[i + 1] === '>') {
        endWord();
        skipNext = 'out';
        i += text[i + 2] === '>' ? 3 : 2;
        continue;
      }
      const carried = pendingStdin ?? pipeDesc;
      const produced = endCmd();
      i++;
      let pipe = false;
      if ((c === '&' || c === '|') && text[i] === c) i++;
      else if (c === '|') {
        pipe = true;
        if (text[i] === '&') i++; // `|&`
      }
      pipeDesc = pipe ? produced : null;
      if (c === '(') {
        // The body of a function is run by its caller, so it reads a stdin the gate cannot see.
        openGroup(st, 'paren', fnParens || st.fnPending ? DYN : carried);
        if (!fnParens) st.fnPending = false;
      } else if (c === ')') closing = popGroup(st, 'paren');
      continue;
    }
    if (c === '<' || c === '>') {
      // only a redirect of fd 0 (`<`, `0<`) sets the stdin of the command
      let fd = '';
      if (cur && /^[0-9]+$/.test(cur.s)) {
        fd = cur.s;
        cur = null;
      } else endWord();
      const onStdin = c === '<' && (fd === '' || fd === '0');
      // an input descriptor other than 0 can be read as a script (`sh /dev/fd/3 3<<< text`)
      if (c === '<' && !onStdin) out.fdInput = true;
      if (c === '<' && text[i + 1] === '<' && text[i + 2] === '<') {
        i += 3;
        skipNext = onStdin ? 'here' : 'out';
        continue;
      }
      if (c === '<' && text[i + 1] === '<') {
        i += 2;
        const strip = text[i] === '-';
        if (strip) i++;
        while (text[i] === ' ' || text[i] === '\t') i++;
        let word = '';
        let quoted = false;
        while (i < n && !/[\s;&|()<>]/.test(text[i])) {
          if (text[i] === "'" || text[i] === '"' || text[i] === '\\') {
            quoted = true;
            i++;
          } else word += text[i++];
        }
        const desc = { kind: 'heredoc', body: null, quoted };
        heredocs.push({ word, strip, desc, quoted });
        if (onStdin) pendingStdin = desc;
        continue;
      }
      if (c === '<' && text[i + 1] === '(') {
        // process substitution: its body parses as commands, and its output is a file name
        out.fdInput = true;
        const e = matching(i + 2, '(', ')');
        if (e < 0) {
          out.unreadable = true;
          i = n;
          continue;
        }
        const inner = text.slice(i + 2, e);
        sub(inner);
        const only = parse(inner, depth + 1);
        const desc = only.commands.length === 1 && !only.unreadable ? outputDesc(only.commands[0], null) : DYN;
        if (skipNext === 'in') {
          skipNext = false;
          pendingStdin = desc;
        } else {
          const w = startWord();
          w.dyn = true;
          w.s += '/dev/fd/ps';
          w.ps = desc;
        }
        i = e + 1;
        continue;
      }
      if (c === '>' && text[i + 1] === '(') {
        // `>(cmd)` reads what the outer command writes, which the gate cannot see
        const e = matching(i + 2, '(', ')');
        if (e < 0) {
          out.unreadable = true;
          i = n;
          continue;
        }
        parse(text.slice(i + 2, e), depth + 1, out, inRepeat || pendingRepeat(st, words), DYN);
        const w = startWord();
        w.dyn = true;
        w.s += '/dev/fd/ps';
        i = e + 1;
        continue;
      }
      const dup = c === '<' && text[i + 1] === '&';
      if (c === '<' && text[i + 1] === '>') out.fdInput = true;
      i++;
      if (text[i] === '>' || text[i] === '&' || text[i] === '|') i++;
      skipNext = onStdin ? (dup ? 'indup' : 'in') : 'out';
      continue;
    }
    startWord().s += c;
    i++;
  }
  endCmd();
  for (const h of heredocs) h.desc.body ??= '';
  while (st.groups.length) closeGroup(st, st.groups.pop(), null);
  flush(st);
  if (depth === 0 && (out.unknownStdin || out.fdInput)) {
    for (const c of out.commands) {
      if (c.operandUnproven) c.stdinDyn ??= 'shell';
      else if (!out.unknownStdin) continue;
      else if (c.readsStdin) c.stdinDyn ??= 'shell';
      else if (c.isSink) c.stdinDyn ??= 'sink';
    }
  }
  return out;
}

function isAssign(w) {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.s);
}

function finish(words, depth, out, inRepeat, st) {
  const env = {};
  // `coproc [NAME] command` runs the command with a pipe from the parent, which the gate does
  // not see, so the command gets an unknown stdin.
  {
    let c0 = 0;
    while (c0 < words.length && isAssign(words[c0])) c0++;
    if (words[c0]?.s === 'coproc') {
      // every form (`coproc sh`, `coproc (sh)`, `coproc X while ...`) runs a body with a pipe
      // from the parent, so no shell in the command line has a known stdin
      out.unknownStdin = true;
      words = words.filter((_, idx) => idx !== c0);
      if (words[c0 + 1] && (words[c0 + 1].s === '{' || COMPOUND_OPEN.has(words[c0 + 1].s))) words = words.filter((_, idx) => idx !== c0);
      st.own = DYN;
    }
  }
  let k = 0;
  for (;;) {
    while (k < words.length && isAssign(words[k])) {
      const eq = words[k].s.indexOf('=');
      env[words[k].s.slice(0, eq)] = { value: words[k].s.slice(eq + 1), dyn: words[k].dyn };
      k++;
    }
    while (k < words.length && RESERVED.has(words[k].s)) {
      const w = words[k].s;
      if (LOOP_OPEN.has(w)) {
        st.stack.push('loop');
        openGroup(st, 'loop', st.own);
      } else if (w === 'done' || w === '}') {
        st.stack.pop();
        const g = popGroup(st, w === 'done' ? 'loop' : 'brace');
        if (g) closeGroup(st, g, st.own);
      } else if (w === '{') {
        st.stack.push(st.fnPending ? 'fn' : 'grp');
        openGroup(st, 'brace', st.fnPending ? DYN : st.own);
        st.fnPending = false;
      } else if (w === 'if' || w === 'case') openGroup(st, w, st.own);
      else if (w === 'fi' || w === 'esac') {
        const g = popGroup(st, w === 'fi' ? 'if' : 'case');
        if (g) closeGroup(st, g, st.own);
      }
      k++;
    }
    if (k < words.length && isAssign(words[k])) continue;
    break;
  }
  words = words.slice(k);
  if (!words.length) return null;
  // `for x in ...` and `select x in ...`: the header is not a command
  if (LOOP_HEADER.has(words[0].s)) {
    st.stack.push('loop');
    openGroup(st, 'loop', st.own);
    return null;
  }
  // `function name { ...`: the body starts at the brace
  if (words[0].s === 'function') {
    const b = words.findIndex((w) => w.s === '{');
    if (b >= 0) {
      st.stack.push('fn');
      openGroup(st, 'brace', DYN);
      words = words.slice(b + 1);
    } else st.fnPending = true;
    if (!words.length || b < 0) return null;
  }
  let repeat = inRepeat || repeating(st.stack);
  // xargs and parallel run their command with stdin from /dev/null
  let noStdin = false;
  let sawExec = false;
  // unwrap wrapper commands
  for (let guard = 0; guard < 8 && words.length; guard++) {
    const name = basename(words[0].s);
    if (!PLAIN_WRAPPERS.has(name)) break;
    if (REPEAT_WRAPPERS.has(name)) repeat = true;
    if (name === 'xargs' || name === 'parallel') noStdin = true;
    if (name === 'exec') sawExec = true;
    let j = 1;
    if (name === 'env') {
      while (j < words.length && (words[j].s.startsWith('-') || isAssign(words[j]))) {
        if (isAssign(words[j])) {
          const eq = words[j].s.indexOf('=');
          env[words[j].s.slice(0, eq)] = { value: words[j].s.slice(eq + 1), dyn: words[j].dyn };
        } else if (/^-[uC]$/.test(words[j].s) || words[j].s === '--chdir') j++;
        j++;
      }
    } else if (name === 'timeout') {
      while (j < words.length && words[j].s.startsWith('-')) j += /^-[sk]$/.test(words[j].s) ? 2 : 1;
      j++; // duration
    } else if (name === 'nice' || name === 'ionice') {
      while (j < words.length && words[j].s.startsWith('-')) j += /^-[nc]$/.test(words[j].s) ? 2 : 1;
    } else if (name === 'sudo' || name === 'doas') {
      while (j < words.length && words[j].s.startsWith('-')) j += /^-[ughpCTRD]$/.test(words[j].s) ? 2 : 1;
    } else if (name === 'repeat') {
      j++; // count
    } else if (name === 'xargs' || name === 'watch' || name === 'parallel' || name === 'stdbuf' || name === 'setsid') {
      while (j < words.length && words[j].s.startsWith('-')) j += /^-[nILPdEsajJ]$/.test(words[j].s) ? 2 : 1;
    } else {
      while (j < words.length && words[j].s.startsWith('-') && name !== 'command' && name !== 'builtin') j++;
      if (name === 'command' || name === 'builtin') while (j < words.length && /^-[pvV]$/.test(words[j].s)) j++;
    }
    words = words.slice(j);
    if (name === 'watch' && words.length) {
      // watch runs its arguments, joined with spaces, through `sh -c`, so one quoted
      // argument can hold a whole command line
      parse(words.map((w) => w.s).join(' '), depth + 1, out, true);
      return null;
    }
  }
  // `exec <<< text` with no command changes the stdin of this shell for every later command, in
  // any scope. An input redirect other than /dev/null makes every stdin-reading shell in the
  // command line unknown. The gate accepts the over-deny, including after a subshell.
  if (!words.length && sawExec && st.own && st.own !== NULLIN) out.unknownStdin = true;
  // `busybox sh` is a shell
  if (words.length > 1 && basename(words[0].s) === 'busybox' && SHELLS.has(basename(words[1].s))) words = words.slice(1);
  if (!words.length) return null;
  const cmd = { argv: words.map((w) => w.s), dyn: words.map((w) => w.dyn), env, repeat };
  out.commands.push(cmd);
  const name = basename(cmd.argv[0]);
  const own = noStdin ? NULLIN : st.own;
  const live = (d) => d && d.kind !== 'null' && d.kind !== 'covered';
  const sinkCheck = () => {
    cmd.isSink = true;
    register(st, own, (d) => live(d) && (cmd.stdinDyn ??= 'sink'));
  };
  if (SHELLS.has(name)) {
    const sh = shellArgs(cmd.argv);
    if (sh.c && sh.operand >= 0) {
      register(st, own, (d) => parse(cmd.argv[sh.operand], depth + 1, out, repeat, live(d) ? d : null));
      if (words[sh.operand].dyn) sinkCheck();
    }
    if (sh.reads) {
      cmd.readsStdin = true;
      register(st, own, (d) => feedShell(cmd, d, depth, out));
    }
    // the script operand can name stdin, or a process substitution
    if (!sh.c && sh.operand >= 0) scriptSource(cmd, sh.operand, words[sh.operand], own, st, depth, out);
  } else if (name === 'eval') {
    register(st, own, (d) => parse(cmd.argv.slice(1).join(' '), depth + 1, out, repeat, live(d) ? d : null));
    if (cmd.dyn.some(Boolean)) sinkCheck();
  } else if (name === 'source' || name === '.') {
    const sx = cmd.argv[1] === '--' ? 2 : 1;
    if (cmd.argv.length > sx) scriptSource(cmd, sx, words[sx], own, st, depth, out);
    if (cmd.dyn.slice(1).some(Boolean)) sinkCheck();
  } else if (name === 'find' && depth <= MAX_DEPTH) {
    // `find -exec CMD ... ;` runs CMD once per match
    for (let x = 1; x < words.length; x++) {
      if (!FIND_EXEC.has(words[x].s)) continue;
      let e = x + 1;
      while (e < words.length && words[e].s !== ';' && words[e].s !== '+') e++;
      if (e > x + 1) {
        const fst = newState(null);
        fst.own = NULLIN;
        finish(words.slice(x + 1, e), depth + 1, out, true, fst);
        flush(fst);
      }
      x = e;
    }
  }
  // a command named by an expansion runs text the gate cannot read
  if (cmd.dyn[0]) sinkCheck();
  if (STRING_RUNNERS.has(name) || name === 'npx' || name === 'pnpm' || name === 'bunx' || name === 'yarn') {
    const rest = cmd.argv.slice(1);
    const inner = repeat || REPEAT_WRAPPERS.has(name);
    if (rest.length) {
      parse(rest.join(' '), depth + 1, out, inner);
      for (const a of rest) if (/\s/.test(a)) parse(a, depth + 1, out, inner);
    }
  }
  return cmd;
}

// A shell that reads its commands from stdin. A literal is parsed like `sh -c` text. The shell
// reads the text once, so a shell inside that text reads nothing new ('covered').
function feedShell(cmd, d, depth, out) {
  if (!d || d.kind === 'null' || d.kind === 'covered') return;
  if (d.kind === 'text' && depth < MAX_DEPTH) {
    for (const t of d.texts) parse(t, depth + 1, out, cmd.repeat, COVERED);
  } else cmd.stdinDyn ??= 'shell';
}

// The script operand of a shell, `source` or `.`. A process substitution is a literal or an
// unknown source. Any other operand is a file, as for any command, unless the shell can reach a
// descriptor through it: `sh /dev/stdin`, `sh dev/stdin` with the working directory at `/`,
// `sh ~/../../dev/fd/0`. So an operand that is not provably a file (an absolute path with no
// expansion and no `..`, outside /dev, /proc and /sys) is read as stdin text when the shell has
// a live stdin, and it is unknown when the command line opens another input descriptor
// (`3<`, `<(...)`, `exec <`, `coproc`). With no stdin and no such descriptor it is a file.
function scriptSource(cmd, idx, word, own, st, depth, out) {
  if (word.ps) {
    register(st, null, () => feedShell(cmd, resolveDesc(word.ps), depth, out));
    return;
  }
  if (provenFile(word)) return;
  cmd.operandUnproven = true;
  register(st, own, (d) => feedShell(cmd, d, depth, out));
}
function provenFile(word) {
  if (word.dyn || !word.s.startsWith('/')) return false;
  const segs = word.s.split('/').filter((x) => x !== '' && x !== '.');
  if (segs.includes('..') || segs.some((x) => x.startsWith('~'))) return false;
  return !['dev', 'proc', 'sys'].includes(segs[0]);
}
