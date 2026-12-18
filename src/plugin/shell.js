/**
 * Small shell command splitter for the Bash gate. It is a backstop, not a
 * shell. It splits a command line into simple commands, removes quoting,
 * recurses into `$(...)`, backticks, `sh -c`, `bash -c` and `eval`, skips
 * heredoc bodies, drops redirections, and strips wrappers such as `env`,
 * `command` and `sudo`. A word that holds an expansion the gate cannot
 * resolve (`$VAR`) is marked dynamic.
 *
 * parse(text) returns { commands: [{ argv, dyn, env, repeat }], unreadable }.
 *
 * `repeat` is true when the shell can run the command more than once from a
 * single check: inside a `for`, `while`, `until` or `select` loop, inside a
 * function body, under `watch`, `xargs`, `parallel` or `repeat`, or as the
 * command of `find -exec`. A single-use approval cannot cover such a command,
 * so the rules deny it (fail closed).
 */

const MAX_DEPTH = 6;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash']);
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

export function parse(text, depth = 0, out = { commands: [], unreadable: false }, inRepeat = false) {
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
  const st = { stack: [], fnPending: false };

  const startWord = () => (cur ??= { s: '', dyn: false });
  const endWord = () => {
    if (!cur) return;
    if (skipNext) skipNext = false;
    else words.push(cur);
    cur = null;
  };
  const endCmd = () => {
    endWord();
    if (words.length) finish(words, depth, out, inRepeat, st);
    words = [];
  };
  const matching = (start, open, close) => {
    // index of the closer that matches the opener just before `start`
    let d = 1;
    let j = start;
    while (j < n) {
      const ch = text[j];
      if (ch === '\\') j += 2;
      else if (ch === "'" && open === '(') {
        j = text.indexOf("'", j + 1);
        if (j < 0) return -1;
        j++;
      } else if (ch === '"' && open === '(') {
        j++;
        while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
        j++;
      } else {
        if (ch === open) d++;
        else if (ch === close && --d === 0) return j;
        j++;
      }
    }
    return -1;
  };
  const sub = (inner) => {
    parse(inner, depth + 1, out, inRepeat || pendingRepeat(st, words));
  };

  while (i < n) {
    const c = text[i];
    if (c === '\n') {
      endCmd();
      i++;
      if (heredocs.length) {
        for (const h of heredocs) {
          for (;;) {
            if (i >= n) break;
            let e = text.indexOf('\n', i);
            if (e < 0) e = n;
            const line = text.slice(i, e);
            i = Math.min(e + 1, n);
            if ((h.strip ? line.replace(/^\t+/, '') : line) === h.word) break;
          }
        }
        heredocs = [];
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
          const e = text.indexOf('`', i + 1);
          if (e < 0) {
            out.unreadable = true;
            i = n;
          } else {
            sub(text.slice(i + 1, e));
            w.dyn = true;
            w.s += '\u0000';
            i = e + 1;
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
          if (!arith) sub(text.slice(i + 2, e));
          w.dyn = true;
          w.s += '\u0000';
          i = e + 1;
        }
      } else if (nx === '{') {
        const e = matching(i + 2, '{', '}');
        w.dyn = true;
        w.s += '\u0000';
        i = e < 0 ? n : e + 1;
      } else if (nx === "'" ) {
        // $'...' ANSI-C quoting: take the body literally
        const e = text.indexOf("'", i + 2);
        w.s += text.slice(i + 2, e < 0 ? n : e);
        i = e < 0 ? n : e + 1;
      } else {
        w.dyn = true;
        w.s += '$';
        i++;
      }
      continue;
    }
    if (c === '`') {
      const w = startWord();
      const e = text.indexOf('`', i + 1);
      if (e < 0) {
        out.unreadable = true;
        i = n;
      } else {
        sub(text.slice(i + 1, e));
        w.dyn = true;
        w.s += '\u0000';
        i = e + 1;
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
      if (c === '(' && (cur || words.length) && /^\s*\)/.test(text.slice(i + 1))) st.fnPending = true;
      // `&>` and `>&` are redirections, handled with '>'
      if (c === '&' && text[i + 1] === '>') {
        endWord();
        skipNext = true;
        i += text[i + 2] === '>' ? 3 : 2;
        continue;
      }
      endCmd();
      i++;
      if ((c === '&' || c === '|') && text[i] === c) i++;
      continue;
    }
    if (c === '<' || c === '>') {
      if (cur && /^[0-9]+$/.test(cur.s)) cur = null;
      else endWord();
      if (c === '<' && text[i + 1] === '<' && text[i + 2] === '<') {
        i += 3;
        skipNext = true;
        continue;
      }
      if (c === '<' && text[i + 1] === '<') {
        i += 2;
        const strip = text[i] === '-';
        if (strip) i++;
        while (text[i] === ' ' || text[i] === '\t') i++;
        let word = '';
        while (i < n && !/[\s;&|()<>]/.test(text[i])) {
          if (text[i] === "'" || text[i] === '"' || text[i] === '\\') i++;
          else word += text[i++];
        }
        heredocs.push({ word, strip });
        continue;
      }
      if (c === '<' && text[i + 1] === '(') {
        i++; // process substitution: the ( below separates and its body parses as commands
        continue;
      }
      i++;
      if (text[i] === '>' || text[i] === '&' || text[i] === '|') i++;
      skipNext = true;
      continue;
    }
    startWord().s += c;
    i++;
  }
  endCmd();
  return out;
}

function isAssign(w) {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.s);
}

function finish(words, depth, out, inRepeat, st) {
  const env = {};
  let k = 0;
  for (;;) {
    while (k < words.length && isAssign(words[k])) {
      const eq = words[k].s.indexOf('=');
      env[words[k].s.slice(0, eq)] = { value: words[k].s.slice(eq + 1), dyn: words[k].dyn };
      k++;
    }
    while (k < words.length && RESERVED.has(words[k].s)) {
      const w = words[k].s;
      if (LOOP_OPEN.has(w)) st.stack.push('loop');
      else if (w === 'done' || w === '}') st.stack.pop();
      else if (w === '{') {
        st.stack.push(st.fnPending ? 'fn' : 'grp');
        st.fnPending = false;
      }
      k++;
    }
    if (k < words.length && isAssign(words[k])) continue;
    break;
  }
  words = words.slice(k);
  if (!words.length) return;
  // `for x in ...` and `select x in ...`: the header is not a command
  if (LOOP_HEADER.has(words[0].s)) {
    st.stack.push('loop');
    return;
  }
  // `function name { ...`: the body starts at the brace
  if (words[0].s === 'function') {
    const b = words.findIndex((w) => w.s === '{');
    if (b >= 0) {
      st.stack.push('fn');
      words = words.slice(b + 1);
    } else st.fnPending = true;
    if (!words.length || b < 0) return;
  }
  let repeat = inRepeat || repeating(st.stack);
  // unwrap wrapper commands
  for (let guard = 0; guard < 8 && words.length; guard++) {
    const name = basename(words[0].s);
    if (!PLAIN_WRAPPERS.has(name)) break;
    if (REPEAT_WRAPPERS.has(name)) repeat = true;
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
      return;
    }
  }
  if (!words.length) return;
  const cmd = { argv: words.map((w) => w.s), dyn: words.map((w) => w.dyn), env, repeat };
  out.commands.push(cmd);
  const name = basename(cmd.argv[0]);
  if (SHELLS.has(name)) {
    const ci = cmd.argv.findIndex((a, idx) => idx > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
    if (ci > 0 && cmd.argv[ci + 1] !== undefined) parse(cmd.argv[ci + 1], depth + 1, out, repeat);
  } else if (name === 'eval') {
    parse(cmd.argv.slice(1).join(' '), depth + 1, out, repeat);
  } else if (name === 'find' && depth <= MAX_DEPTH) {
    // `find -exec CMD ... ;` runs CMD once per match
    for (let x = 1; x < words.length; x++) {
      if (!FIND_EXEC.has(words[x].s)) continue;
      let e = x + 1;
      while (e < words.length && words[e].s !== ';' && words[e].s !== '+') e++;
      if (e > x + 1) finish(words.slice(x + 1, e), depth + 1, out, true, { stack: [], fnPending: false });
      x = e;
    }
  }
  if (STRING_RUNNERS.has(name) || name === 'npx' || name === 'pnpm' || name === 'bunx' || name === 'yarn') {
    const rest = cmd.argv.slice(1);
    const inner = repeat || REPEAT_WRAPPERS.has(name);
    if (rest.length) {
      parse(rest.join(' '), depth + 1, out, inner);
      for (const a of rest) if (/\s/.test(a)) parse(a, depth + 1, out, inner);
    }
  }
}
