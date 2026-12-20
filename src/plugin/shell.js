/**
 * Shell command reader for the Bash gate. It is a backstop, not a shell. It walks the syntax
 * tree that `syntax.js` builds (AgDR-0005) and lists the simple commands that the line can run.
 * It recurses into `$(...)`, backticks, `<(...)`, `sh -c`, `bash -c` and `eval`, drops
 * redirections, and strips wrappers such as `env`, `command` and `sudo`. A word that holds an
 * expansion the gate cannot resolve (`$VAR`) is marked dynamic. It does no tokenising: quotes,
 * substitutions, here-docs and `case` come from the parser.
 *
 * parse(text) returns { commands: [{ argv, dyn, env, repeat, stdinDyn }], unreadable, fail }.
 * `unreadable` is true when the parser reports an error, the text is over a limit, or the tree
 * holds something the walker does not handle. `fail` names the cause: 'parse-error', 'too-long',
 * 'unhandled', 'deadline' or 'depth'.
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
import { readSyntax, SyntaxFail, isHeavy } from './syntax.js';

const MAX_DEPTH = 6;
// The walk gives up and denies after this time. A hook timeout does not block (AgDR-0005).
const WALK_DEADLINE_MS = 2000;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'mksh', 'rbash', 'csh', 'tcsh', 'fish']);
const PLAIN_WRAPPERS = new Set(['command', 'builtin', 'exec', 'nohup', 'setsid', 'sudo', 'doas', 'nice', 'ionice', 'stdbuf', 'timeout', 'env', 'xargs', 'watch', 'parallel', 'repeat', 'time']);
// Wrappers that run their command more than once.
const REPEAT_WRAPPERS = new Set(['xargs', 'watch', 'parallel', 'repeat']);
// Wrappers whose arguments may hold a whole command line as one string.
const STRING_RUNNERS = new Set(['tmux', 'script', 'screen', 'watch', 'xargs', 'parallel', 'ssh', 'su', 'flock']);
const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir']);

export function basename(p) {
  const s = String(p);
  return s.slice(s.lastIndexOf('/') + 1);
}

// ------------------------------------------------------------- stdin sources
// A source is { kind: 'text', texts } (a literal), 'dyn' (not known), 'null' (/dev/null),
// 'covered' (text already parsed by an outer shell), 'pass' (`cat`) or 'heredoc' (a here-doc).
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

// A word that holds only expansions: its text is unknown, so it can be any command line.
const NUL = String.fromCharCode(0);
const MARKERS = new RegExp(`[$${NUL}]`, 'g'); // the characters that stand for an expansion in a word
const HAS_MARKER = new RegExp(`[$${NUL}]`);
const pureDyn = (w) => w.dyn && w.s.replace(MARKERS, '') === '' && w.s !== '';
const isAssign = (w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.s);
const live = (d) => d && d.kind !== 'null' && d.kind !== 'covered';

// ------------------------------------------------------------- entry
export function parse(text, depth = 0, out = { commands: [], unreadable: false }, inRepeat = false, inherited = null) {
  if (depth > MAX_DEPTH) {
    out.unreadable = true;
    out.fail ??= 'depth';
    return out;
  }
  // One worker per hook call parses a heavy top-level text and every nested text under one deadline
  // (`guarded-parse.js`). Outside the worker a nested text that is heavy is denied: it is derived
  // from a light text, so it only grows through `printf` or `echo` output.
  if (depth > 0 && !out.heavyOk && isHeavy(text)) {
    out.unreadable = true;
    out.fail ??= 'too-long';
    out.failDetail ??= 'a nested text is too heavy to parse in the thread';
    return out;
  }
  let tree;
  try {
    tree = readSyntax(text);
  } catch (e) {
    if (!(e instanceof SyntaxFail)) throw e;
    out.unreadable = true;
    out.fail ??= e.code;
    out.failDetail ??= e.message;
    return out;
  }
  out.deadline ??= Date.now() + WALK_DEADLINE_MS;
  try {
    walkSeq(tree, { depth, out, repeat: inRepeat, stdin: inherited });
  } catch (e) {
    if (!(e instanceof SyntaxFail)) throw e;
    out.unreadable = true;
    out.fail ??= e.code;
    out.failDetail ??= e.message;
    return out;
  }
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

// ------------------------------------------------------------- tree walk
// `c` is the context of a node: { depth, out, repeat, stdin }. `stdin` is the source of the
// enclosing group, or the text that an outer shell passed in. `pipeIn` is the source that the
// stage before a `|` gives to a node.
function walkSeq(s, c) {
  for (const it of s.items) walkNode(it, c, null);
}

// Walks a node and returns the stdin source that its output gives to the next pipeline stage.
function walkNode(n, c, pipeIn) {
  if (Date.now() > c.out.deadline) throw new SyntaxFail('deadline', 'the walk took too long');
  switch (n.t) {
    case 'seq':
      walkSeq(n, c);
      return DYN;
    case 'pipe': {
      let carry = null;
      n.stages.forEach((stage, i) => {
        carry = walkNode(stage, c, i === 0 ? null : carry);
      });
      return DYN;
    }
    case 'cmd':
      return walkSimple(n, c, pipeIn);
    case 'coproc': {
      // the body runs with a pipe from the parent, which the gate does not see
      c.out.unknownStdin = true;
      walkNode(n.body, { ...c, stdin: DYN }, DYN);
      return DYN;
    }
    case 'fn':
      // the body is run by its caller: it reads a stdin the gate cannot see, and it can run often
      walkNode(n.body, { ...c, repeat: true, stdin: DYN }, null);
      return DYN;
    default:
      walkCompound(n, c, pipeIn);
      return DYN;
  }
}

function walkCompound(n, c, pipeIn) {
  const own = redirects(n.redirs ?? [], c, pipeIn);
  const inner = { ...c, stdin: own ?? c.stdin };
  switch (n.t) {
    case 'group':
      walkSeq(n.body, inner);
      break;
    case 'if':
      for (const b of n.blocks) walkSeq(b, inner);
      break;
    case 'loop': {
      const loop = { ...inner, repeat: true };
      for (const w of n.head) walkWordSubs(w, loop);
      if (n.cond) walkSeq(n.cond, loop);
      walkSeq(n.body, loop);
      break;
    }
    case 'case':
      walkWordSubs(n.word, inner);
      for (const it of n.items) {
        for (const p of it.pats) walkWordSubs(p, inner);
        walkSeq(it.body, inner);
      }
      break;
    case 'exprs':
      for (const w of n.words) walkWordSubs(w, inner);
      break;
    default:
      throw new SyntaxFail('unhandled', `walker node ${n.t}`);
  }
}

// The nested scripts of a word. A nested script counts as one more level of depth.
function walkWordSubs(w, c) {
  for (const sub of w.subs) walkSub(sub, c);
}
function walkSub(sub, c) {
  if (c.depth + 1 > MAX_DEPTH) {
    c.out.unreadable = true;
    c.out.fail ??= 'depth';
    return;
  }
  if (sub.kind === 'in') c.out.fdInput = true;
  const before = c.out.commands.length;
  const inner = { ...c, depth: c.depth + 1, stdin: sub.kind === 'out' ? DYN : c.stdin };
  walkSeq(sub.seq, inner);
  if (sub.kind === 'in') {
    // the output of `<(cmd)` is a file name. A single literal command makes its text known.
    const added = c.out.commands.length - before;
    sub.desc = added === 1 && !c.out.unreadable ? outputDesc(c.out.commands[before], null) : DYN;
  }
}

// Reads the redirects of a node. Returns the stdin source that they set, or the pipe source,
// or null. Only a redirect of descriptor 0 sets the stdin. An input descriptor other than 0 can
// be read as a script (`sh /dev/fd/3 3<<< text`).
function redirects(redirs, c, pipeIn) {
  let pending = null;
  for (const r of redirs) {
    const onStdin = r.fd === null || r.fd === 0;
    const input = r.op !== 'out';
    if (input && !onStdin) c.out.fdInput = true;
    if (r.op === 'rw') c.out.fdInput = true;
    const eff = pending ?? pipeIn ?? c.stdin;
    if (r.target) walkWordSubs(r.target, { ...c, stdin: eff });
    if (r.doc) for (const sub of r.doc.subs) walkSub(sub, { ...c, stdin: eff });
    if (!onStdin) continue;
    if (r.op === 'in' || r.op === 'rw') {
      if (r.target.ps) pending = r.target.ps.desc ?? DYN;
      else pending = !r.target.dyn && r.target.s === '/dev/null' ? NULLIN : DYN;
    } else if (r.op === 'here') pending = r.target.dyn ? DYN : textDesc(`${r.target.s}\n`);
    else if (r.op === 'heredoc') pending = { kind: 'heredoc', body: r.doc.body, quoted: r.doc.quoted };
    else if (r.op === 'indup') pending = DYN;
  }
  return pending ?? pipeIn;
}

function walkSimple(n, c, pipeIn) {
  const own = redirects(n.redirs, c, pipeIn);
  const eff = own ?? c.stdin;
  const env = {};
  for (const a of n.assigns) {
    walkWordSubs(a.word, { ...c, stdin: eff });
    env[a.name] = { value: a.word.value, dyn: a.word.dyn };
  }
  for (const w of n.words) walkWordSubs(w, { ...c, stdin: eff });
  const cmd = finishCmd(n.words, env, c, own);
  return outputDesc(cmd, own);
}

function finishCmd(words, env, c, own) {
  const { depth, out } = c;
  let repeat = c.repeat;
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
      // an expansion in those words is code for that `sh -c` (busybox ash expands it again), so the
      // text is unknown: a marker command carries the deny
      if (words.some((w) => w.dyn)) out.commands.push({ argv: ['watch'], dyn: [false], env, repeat: true, dynText: true });
      return null;
    }
  }
  // `exec <<< text` with no command changes the stdin of this shell for every later command, in
  // any scope. An input redirect other than /dev/null makes every stdin-reading shell in the
  // command line unknown. The gate accepts the over-deny, including after a subshell.
  if (!words.length && sawExec && own && own !== NULLIN) out.unknownStdin = true;
  // `busybox sh` is a shell
  if (words.length > 1 && basename(words[0].s) === 'busybox' && SHELLS.has(basename(words[1].s))) words = words.slice(1);
  if (!words.length) return null;
  const cmd = { argv: words.map((w) => w.s), dyn: words.map((w) => w.dyn), env, repeat };
  out.commands.push(cmd);
  // A command name built by an expansion can be empty (the next word is then the command), can
  // hold a whole command line, or can spell a guarded name or a wrapper (`/usr/bin/$X`, `${P}h`,
  // `./$X`). When the part after the last `/` holds an expansion, the program is unknown: the name
  // is denied (`E-dynname`). When that part is literal text (`$HOME/bin/tool`, `$D/gh`), the
  // program is known, and the name is read with the expansions empty, so the rules and the
  // wrapper list see it.
  if (words[0].dyn) {
    const base = words[0].s.slice(words[0].s.lastIndexOf('/') + 1);
    if (words[0].brace || pureDyn(words[0]) || HAS_MARKER.test(base)) {
      cmd.dynName = true;
    } else {
      cmd.argv[0] = words[0].s.replace(MARKERS, '');
      cmd.dyn[0] = false;
    }
  }
  const name = basename(cmd.argv[0]);
  const source = noStdin ? NULLIN : own;
  const now = () => resolveDesc(source ?? c.stdin);
  const sinkCheck = () => {
    cmd.isSink = true;
    if (live(now())) cmd.stdinDyn ??= 'sink';
  };
  if (SHELLS.has(name)) {
    const sh = shellArgs(cmd.argv);
    if (sh.c && sh.operand >= 0) {
      const d = now();
      parse(cmd.argv[sh.operand], depth + 1, out, repeat, live(d) ? d : null);
      if (words[sh.operand].dyn) sinkCheck();
      if (pureDyn(words[sh.operand])) cmd.dynText = true;
    }
    if (sh.reads) {
      cmd.readsStdin = true;
      feedShell(cmd, now(), depth, out);
    }
    // the script operand can name stdin, or a process substitution
    if (!sh.c && sh.operand >= 0) scriptSource(cmd, words[sh.operand], source, c);
  } else if (name === 'eval') {
    const d = now();
    parse(cmd.argv.slice(1).join(' '), depth + 1, out, repeat, live(d) ? d : null);
    if (cmd.dyn.some(Boolean)) sinkCheck();
    // `eval` re-parses the expanded text, so an expansion in it is code the gate cannot read
    if (words.slice(1).some((w) => w.dyn)) cmd.dynText = true;
  } else if (name === 'trap') {
    // `trap 'cmd' SIGNAL` runs the text later, in this shell
    const tx = cmd.argv[1] === '--' ? 2 : 1;
    if (cmd.argv[tx] !== undefined && !cmd.argv[tx].startsWith('-')) {
      const d = now();
      parse(cmd.argv[tx], depth + 1, out, true, live(d) ? d : null);
      if (cmd.dyn[tx]) sinkCheck();
      if (pureDyn(words[tx])) cmd.dynText = true;
    }
  } else if (name === 'source' || name === '.') {
    const sx = cmd.argv[1] === '--' ? 2 : 1;
    if (cmd.argv.length > sx) scriptSource(cmd, words[sx], source, c);
    if (cmd.dyn.slice(1).some(Boolean)) sinkCheck();
  } else if (name === 'find' && depth <= MAX_DEPTH) {
    // `find -exec CMD ... ;` runs CMD once per match
    for (let x = 1; x < words.length; x++) {
      if (!FIND_EXEC.has(words[x].s)) continue;
      let e = x + 1;
      while (e < words.length && words[e].s !== ';' && words[e].s !== '+') e++;
      if (e > x + 1) finishCmd(words.slice(x + 1, e), {}, { ...c, depth: depth + 1, repeat: true, stdin: null }, NULLIN);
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
function scriptSource(cmd, word, source, c) {
  if (word.ps) {
    feedShell(cmd, resolveDesc(word.ps.desc ?? DYN), c.depth, c.out);
    return;
  }
  if (provenFile(word)) return;
  cmd.operandUnproven = true;
  feedShell(cmd, resolveDesc(source ?? c.stdin), c.depth, c.out);
}
function provenFile(word) {
  if (word.dyn || !word.s.startsWith('/')) return false;
  const segs = word.s.split('/').filter((x) => x !== '' && x !== '.');
  if (segs.includes('..') || segs.some((x) => x.startsWith('~'))) return false;
  return !['dev', 'proc', 'sys'].includes(segs[0]);
}
