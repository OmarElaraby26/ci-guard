var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/plugin/main.js
var main_exports = {};
__export(main_exports, {
  realDeps: () => realDeps,
  repoFromRemoteUrl: () => repoFromRemoteUrl,
  run: () => run
});
module.exports = __toCommonJS(main_exports);
var import_node_child_process = require("node:child_process");
var import_node_fs3 = require("node:fs");
var import_node_path3 = require("node:path");

// src/plugin/shell.js
var MAX_DEPTH = 6;
var COMPOUND_OPEN = /* @__PURE__ */ new Set(["while", "until", "if", "case", "for", "select"]);
var SHELLS = /* @__PURE__ */ new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "mksh", "rbash", "csh", "tcsh", "fish"]);
var RESERVED = /* @__PURE__ */ new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}", "time", "case", "esac"]);
var LOOP_OPEN = /* @__PURE__ */ new Set(["while", "until"]);
var LOOP_HEADER = /* @__PURE__ */ new Set(["for", "select"]);
var PLAIN_WRAPPERS = /* @__PURE__ */ new Set(["command", "builtin", "exec", "nohup", "setsid", "sudo", "doas", "nice", "ionice", "stdbuf", "timeout", "env", "xargs", "watch", "parallel", "repeat"]);
var REPEAT_WRAPPERS = /* @__PURE__ */ new Set(["xargs", "watch", "parallel", "repeat"]);
var STRING_RUNNERS = /* @__PURE__ */ new Set(["tmux", "script", "screen", "watch", "xargs", "parallel", "ssh", "su", "flock"]);
var FIND_EXEC = /* @__PURE__ */ new Set(["-exec", "-execdir", "-ok", "-okdir"]);
var repeating = (stack) => stack.some((k) => k !== "grp");
function pendingRepeat(st, words) {
  const stack = st.stack.slice();
  for (const w of words) {
    if (isAssign(w)) continue;
    if (LOOP_OPEN.has(w.s) || LOOP_HEADER.has(w.s)) stack.push("loop");
    else if (w.s === "done" || w.s === "}") stack.pop();
    else if (w.s === "{") stack.push(st.fnPending ? "fn" : "grp");
    else if (!RESERVED.has(w.s)) break;
  }
  return repeating(stack);
}
function basename(p) {
  const s = String(p);
  return s.slice(s.lastIndexOf("/") + 1);
}
var DYN = { kind: "dyn" };
var NULLIN = { kind: "null" };
var COVERED = { kind: "covered" };
var textDesc = (...texts) => ({ kind: "text", texts });
function resolveDesc(d) {
  for (let g = 0; d && g < 16; g++) {
    if (d.kind === "pass") d = d.from ?? DYN;
    else if (d.kind === "heredoc") {
      if (d.body === null || !d.quoted && /[$`\\]/.test(d.body)) return DYN;
      return textDesc(d.body);
    } else return d;
  }
  return d ? DYN : null;
}
var newState = (inherited) => ({ stack: [], fnPending: false, groups: [], inherited, own: null, deferred: [] });
var flush = (st) => {
  while (st.deferred.length) st.deferred.shift()();
};
function register(st, own, fn) {
  if (own) st.deferred.push(() => fn(resolveDesc(own)));
  else if (st.groups.length) st.groups[st.groups.length - 1].items.push(fn);
  else st.deferred.push(() => fn(resolveDesc(st.inherited)));
}
var openGroup = (st, kind, open) => st.groups.push({ kind, open, items: [] });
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
function popGroup(st, kind) {
  for (let k = st.groups.length - 1; k >= 0; k--) {
    if (st.groups[k].kind !== kind) continue;
    const [g, ...inner] = st.groups.splice(k);
    for (const x of inner.reverse()) closeGroup(st, x, null);
    return g;
  }
  return null;
}
var ctxDesc = (st, own) => {
  if (own) return own;
  for (let k = st.groups.length - 1; k >= 0; k--) if (st.groups[k].open) return st.groups[k].open;
  return st.inherited;
};
function printfText(fmt, args) {
  if (args.some((x) => x.includes("\\"))) return null;
  let res = "";
  let ai = 0;
  for (let round = 0; round < 64; round++) {
    let used = false;
    for (let i = 0; i < fmt.length; i++) {
      if (fmt[i] === "\\") {
        if (fmt[i + 1] !== "n") return null;
        res += "\n";
        i++;
      } else if (fmt[i] === "%") {
        if (fmt[i + 1] !== "s") return null;
        i++;
        used = true;
        res += args[ai++] ?? "";
      } else res += fmt[i];
    }
    if (!used || ai >= args.length) break;
  }
  return res;
}
function outputDesc(cmd, own) {
  if (!cmd) return DYN;
  const name = basename(cmd.argv[0]);
  const a = cmd.argv.slice(1);
  if (name === "cat") {
    if (cmd.dyn.some(Boolean) || a.some((x) => x !== "-")) return DYN;
    return { kind: "pass", from: own };
  }
  if (cmd.dyn.some(Boolean)) return DYN;
  if (name === "echo") {
    const rest = a.slice(a[0] === "-n" ? 1 : 0);
    if (rest.some((x) => x.includes("\\")) || rest[0] && /^-[a-zA-Z]+$/.test(rest[0])) return DYN;
    return textDesc(`${rest.join(" ")}
`);
  }
  if (name === "printf") {
    const j = a[0] === "--" ? 1 : 0;
    if (a[j] === void 0 || a[j].startsWith("-")) return DYN;
    const t = printfText(a[j], a.slice(j + 1));
    return t === null ? DYN : textDesc(t);
  }
  return DYN;
}
function shellArgs(argv) {
  let c = false;
  let s = false;
  let i = false;
  let k = 1;
  for (; k < argv.length; k++) {
    const a = argv[k];
    if (a === "--" || a === "-") {
      k++;
      break;
    }
    if (a.startsWith("--")) {
      if (a === "--rcfile" || a === "--init-file") k++;
      continue;
    }
    if (a[0] === "-" || a[0] === "+") {
      for (const ch of a.slice(1)) {
        if (ch === "c") c = true;
        else if (ch === "s") s = true;
        else if (ch === "i") i = true;
        else if (ch === "o" || ch === "O") k++;
      }
      continue;
    }
    break;
  }
  const operand = k < argv.length ? k : -1;
  return { c, operand, reads: c ? s : s || i || operand < 0 };
}
function readBacktick(text, i) {
  let inner = "";
  for (let j = i + 1; j < text.length; j++) {
    const ch = text[j];
    if (ch === "`") return { end: j, inner };
    if (ch === "\\" && "`\\$".includes(text[j + 1] ?? "")) inner += text[++j];
    else inner += ch;
  }
  return null;
}
function scanSubstitutions(body, onInner, onBad) {
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\") i++;
    else if (body[i] === "`") {
      const b = readBacktick(body, i);
      if (!b) return onBad();
      onInner(b.inner);
      i = b.end;
    } else if (body[i] === "$" && body[i + 1] === "(") {
      const e = scanClose(body, i + 2, "(", ")", true);
      if (e < 0) return onBad();
      onInner(body.slice(i + 2, e));
      i = e;
    }
  }
}
function isArithmetic(inner) {
  if (inner[inner.length - 1] !== ")") return false;
  let d = 0;
  for (const ch of inner.slice(1, -1)) {
    if (ch === "(") d++;
    else if (ch === ")" && --d < 0) return false;
  }
  return d === 0;
}
function heredocLine(text, j, quoted, strip) {
  const n = text.length;
  const from = j;
  let e = text.indexOf("\n", j);
  if (e < 0) e = n;
  let line = text.slice(j, e);
  j = Math.min(e + 1, n);
  while (!quoted && /(^|[^\\])(\\\\)*\\$/.test(line) && j < n) {
    e = text.indexOf("\n", j);
    if (e < 0) e = n;
    line = line.slice(0, -1) + text.slice(j, e);
    j = Math.min(e + 1, n);
  }
  const raw = text.slice(from, Math.max(from, j - 1 < n && text[j - 1] === "\n" ? j - 1 : j));
  return { body: strip ? line.replace(/^\t+/, "") : line, raw: strip ? raw.replace(/^\t+/, "") : raw, next: j };
}
var CMD_WORDS = /* @__PURE__ */ new Set(["then", "do", "else", "elif", "while", "until", "if", "time"]);
function scanClose(text, start, open, close, caseAware) {
  const n = text.length;
  const aware = caseAware && open === "(";
  let d = 1;
  let j = start;
  let cmdStart = true;
  const cases = [];
  let pat = 0;
  let awaitIn = false;
  const heredocs = [];
  while (j < n) {
    const ch = text[j];
    if (aware && ch === "\n" && heredocs.length) {
      j++;
      for (const h of heredocs) {
        for (; ; ) {
          if (j >= n) return -1;
          const { body, next } = heredocLine(text, j, h.quoted, h.strip);
          j = next;
          if (body === h.word) break;
          if (h.word !== "" && body.startsWith(h.word) && body.includes(")")) return -1;
        }
      }
      heredocs.length = 0;
      cmdStart = true;
    } else if (aware && ch === "<" && text[j + 1] === "<" && text[j + 2] !== "<" && text[j - 1] !== "<") {
      j += 2;
      const strip = text[j] === "-";
      if (strip) j++;
      while (text[j] === " " || text[j] === "	") j++;
      let word = "";
      let quoted = false;
      while (j < n && !/[\s;&|()<>]/.test(text[j])) {
        if (text[j] !== "'" && text[j] !== '"' && text[j] !== "\\") word += text[j];
        else quoted = true;
        j++;
      }
      heredocs.push({ word, strip, quoted });
      cmdStart = false;
    } else if (ch === "\\") {
      j += 2;
      cmdStart = false;
    } else if (ch === "'" && (open === "(" || open === "{")) {
      j = text.indexOf("'", j + 1);
      if (j < 0) return -1;
      j++;
      cmdStart = false;
    } else if (ch === '"' && (open === "(" || open === "{")) {
      j++;
      while (j < n && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      j++;
      cmdStart = false;
    } else if (aware && ch === "`") {
      j = text.indexOf("`", j + 1);
      if (j < 0) return -1;
      j++;
      cmdStart = false;
    } else if (aware && ch === "#" && (j === start || /[\s;&|()]/.test(text[j - 1]))) {
      const e = text.indexOf("\n", j);
      j = e < 0 ? n : e;
    } else if (aware && /[A-Za-z]/.test(ch) && (j === start || /[\s;&|(){]/.test(text[j - 1]))) {
      const w = /^[A-Za-z]+/.exec(text.slice(j, j + 16))[0];
      if (pat === 1 && w === "esac") {
        cases.pop();
        pat = 0;
      } else if (pat > 0) pat = 2;
      else if (cmdStart && w === "case") {
        cases.push(d);
        awaitIn = true;
      } else if (cmdStart && w === "esac" && cases.length) cases.pop();
      else if (awaitIn && w === "in" && cases[cases.length - 1] === d) {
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
        if (aware && cases.length && cases[cases.length - 1] === d) cmdStart = true;
        else {
          if (--d === 0) return j;
          cmdStart = true;
        }
      } else if (ch === "|" && pat > 0) cmdStart = false;
      else if (ch === ";" || ch === "&" || ch === "|" || ch === "\n" || ch === "{" || ch === "!") {
        cmdStart = true;
        if (aware && cases.length && (ch === ";" || ch === "&") && text[j - 1] === ";") pat = 1;
        else if (ch === "\n" && pat > 0) cmdStart = false;
      } else if (ch !== " " && ch !== "	") cmdStart = false;
      j++;
    }
  }
  return -1;
}
function parse(text, depth = 0, out = { commands: [], unreadable: false }, inRepeat = false, inherited = null) {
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
  const startWord = () => cur ??= { s: "", dyn: false };
  const endWord = () => {
    if (!cur) return;
    if (skipNext) {
      const mode = skipNext;
      skipNext = false;
      if (mode === "here") pendingStdin = cur.dyn ? DYN : textDesc(`${cur.s}
`);
      else if (mode === "in") pendingStdin = !cur.dyn && cur.s === "/dev/null" ? NULLIN : DYN;
      else if (mode === "indup") pendingStdin = DYN;
    } else words.push(cur);
    cur = null;
  };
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
  const matching = (start, open, close) => scanClose(text, start, open, close, true);
  const bad = () => {
    out.unreadable = true;
  };
  const sub = (inner) => {
    parse(inner, depth + 1, out, inRepeat || pendingRepeat(st, words), ctxDesc(st, pendingStdin ?? pipeDesc));
  };
  while (i < n) {
    const c = text[i];
    if (c === "\n") {
      const carry = pipeDesc && !words.length && !cur;
      endCmd();
      if (!carry) pipeDesc = null;
      i++;
      if (heredocs.length) {
        for (const h of heredocs) {
          const lines = [];
          for (; ; ) {
            if (i >= n) break;
            const { body, raw, next } = heredocLine(text, i, h.quoted, h.strip);
            i = next;
            if (body === h.word) break;
            lines.push(raw);
          }
          h.desc.body = lines.length ? `${lines.join("\n")}
` : "";
          if (!h.desc.quoted) scanSubstitutions(h.desc.body, (inner) => sub(inner), bad);
        }
        heredocs = [];
        flush(st);
      }
      continue;
    }
    if (c === " " || c === "	" || c === "\r") {
      endWord();
      i++;
      continue;
    }
    if (c === "\\") {
      if (text[i + 1] === "\n") {
        i += 2;
        continue;
      }
      startWord().s += text[i + 1] ?? "";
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
        if (d === "\\" && i + 1 < n) {
          const nx = text[i + 1];
          if ('\\"$`\n'.includes(nx)) {
            if (nx !== "\n") w.s += nx;
          } else w.s += d + nx;
          i += 2;
        } else if (d === "$" && text[i + 1] === "(") {
          const e = matching(i + 2, "(", ")");
          if (e < 0) {
            out.unreadable = true;
            i = n;
          } else {
            sub(text.slice(i + 2, e));
            w.dyn = true;
            w.s += "\0";
            i = e + 1;
          }
        } else if (d === "`") {
          const b = readBacktick(text, i);
          if (!b) {
            out.unreadable = true;
            i = n;
          } else {
            sub(b.inner);
            w.dyn = true;
            w.s += "\0";
            i = b.end + 1;
          }
        } else if (d === "$" && /[A-Za-z_{@*#?!0-9]/.test(text[i + 1] ?? "")) {
          w.dyn = true;
          w.s += d;
          i++;
        } else {
          w.s += d;
          i++;
        }
      }
      if (i >= n) out.unreadable = true;
      i++;
      continue;
    }
    if (c === "$") {
      const w = startWord();
      const nx = text[i + 1];
      if (nx === "(") {
        const arith = text[i + 2] === "(";
        const e = matching(i + 2, "(", ")");
        if (e < 0) {
          out.unreadable = true;
          i = n;
        } else {
          const inner = text.slice(i + 2, e);
          if (!arith || !isArithmetic(inner) || /[A-Za-z0-9_]\s+[A-Za-z_]/.test(inner)) sub(inner);
          if (arith) scanSubstitutions(inner, sub, bad);
          w.dyn = true;
          w.s += "\0";
          i = e + 1;
        }
      } else if (nx === "{") {
        const e = matching(i + 2, "{", "}");
        w.dyn = true;
        w.s += "\0";
        if (e < 0) bad();
        else scanSubstitutions(text.slice(i + 2, e), sub, bad);
        i = e < 0 ? n : e + 1;
      } else if (nx === "'") {
        let e = i + 2;
        while (e < n && text[e] !== "'") e += text[e] === "\\" ? 2 : 1;
        if (e >= n) bad();
        w.s += text.slice(i + 2, Math.min(e, n));
        i = Math.min(e + 1, n);
      } else {
        w.dyn = true;
        w.s += "$";
        i++;
      }
      continue;
    }
    if (c === "`") {
      const w = startWord();
      const b = readBacktick(text, i);
      if (!b) {
        out.unreadable = true;
        i = n;
      } else {
        sub(b.inner);
        w.dyn = true;
        w.s += "\0";
        i = b.end + 1;
      }
      continue;
    }
    if (c === "#" && !cur) {
      const e = text.indexOf("\n", i);
      i = e < 0 ? n : e;
      continue;
    }
    if (c === ";" || c === "&" || c === "|" || c === "(" || c === ")") {
      const fnParens = c === "(" && (cur || words.length) && /^\s*\)/.test(text.slice(i + 1));
      if (fnParens) st.fnPending = true;
      if (c === "&" && text[i + 1] === ">") {
        endWord();
        skipNext = "out";
        i += text[i + 2] === ">" ? 3 : 2;
        continue;
      }
      const carried = pendingStdin ?? pipeDesc;
      const produced = endCmd();
      i++;
      let pipe = false;
      if ((c === "&" || c === "|") && text[i] === c) i++;
      else if (c === "|") {
        pipe = true;
        if (text[i] === "&") i++;
      }
      pipeDesc = pipe ? produced : null;
      if (c === "(") {
        openGroup(st, "paren", fnParens || st.fnPending ? DYN : carried);
        if (!fnParens) st.fnPending = false;
      } else if (c === ")") closing = popGroup(st, "paren");
      continue;
    }
    if (c === "<" || c === ">") {
      let fd = "";
      if (cur && /^[0-9]+$/.test(cur.s)) {
        fd = cur.s;
        cur = null;
      } else endWord();
      const onStdin = c === "<" && (fd === "" || fd === "0");
      if (c === "<" && !onStdin) out.fdInput = true;
      if (c === "<" && text[i + 1] === "<" && text[i + 2] === "<") {
        i += 3;
        skipNext = onStdin ? "here" : "out";
        continue;
      }
      if (c === "<" && text[i + 1] === "<") {
        i += 2;
        const strip = text[i] === "-";
        if (strip) i++;
        while (text[i] === " " || text[i] === "	") i++;
        let word = "";
        let quoted = false;
        while (i < n && !/[\s;&|()<>]/.test(text[i])) {
          if (text[i] === "'" || text[i] === '"' || text[i] === "\\") {
            quoted = true;
            i++;
          } else word += text[i++];
        }
        const desc = { kind: "heredoc", body: null, quoted };
        heredocs.push({ word, strip, desc, quoted });
        if (onStdin) pendingStdin = desc;
        continue;
      }
      if (c === "<" && text[i + 1] === "(") {
        out.fdInput = true;
        const e = matching(i + 2, "(", ")");
        if (e < 0) {
          out.unreadable = true;
          i = n;
          continue;
        }
        const inner = text.slice(i + 2, e);
        sub(inner);
        const only = parse(inner, depth + 1);
        const desc = only.commands.length === 1 && !only.unreadable ? outputDesc(only.commands[0], null) : DYN;
        if (skipNext === "in") {
          skipNext = false;
          pendingStdin = desc;
        } else {
          const w = startWord();
          w.dyn = true;
          w.s += "/dev/fd/ps";
          w.ps = desc;
        }
        i = e + 1;
        continue;
      }
      if (c === ">" && text[i + 1] === "(") {
        const e = matching(i + 2, "(", ")");
        if (e < 0) {
          out.unreadable = true;
          i = n;
          continue;
        }
        parse(text.slice(i + 2, e), depth + 1, out, inRepeat || pendingRepeat(st, words), DYN);
        const w = startWord();
        w.dyn = true;
        w.s += "/dev/fd/ps";
        i = e + 1;
        continue;
      }
      const dup = c === "<" && text[i + 1] === "&";
      if (c === "<" && text[i + 1] === ">") out.fdInput = true;
      i++;
      if (text[i] === ">" || text[i] === "&" || text[i] === "|") i++;
      skipNext = onStdin ? dup ? "indup" : "in" : "out";
      continue;
    }
    startWord().s += c;
    i++;
  }
  endCmd();
  for (const h of heredocs) h.desc.body ??= "";
  while (st.groups.length) closeGroup(st, st.groups.pop(), null);
  flush(st);
  if (depth === 0 && (out.unknownStdin || out.fdInput)) {
    for (const c of out.commands) {
      if (c.operandUnproven) c.stdinDyn ??= "shell";
      else if (!out.unknownStdin) continue;
      else if (c.readsStdin) c.stdinDyn ??= "shell";
      else if (c.isSink) c.stdinDyn ??= "sink";
    }
  }
  return out;
}
function isAssign(w) {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.s);
}
function finish(words, depth, out, inRepeat, st) {
  const env = {};
  {
    let c0 = 0;
    while (c0 < words.length && isAssign(words[c0])) c0++;
    if (words[c0]?.s === "coproc") {
      out.unknownStdin = true;
      words = words.filter((_, idx) => idx !== c0);
      if (words[c0 + 1] && (words[c0 + 1].s === "{" || COMPOUND_OPEN.has(words[c0 + 1].s))) words = words.filter((_, idx) => idx !== c0);
      st.own = DYN;
    }
  }
  let k = 0;
  for (; ; ) {
    while (k < words.length && isAssign(words[k])) {
      const eq = words[k].s.indexOf("=");
      env[words[k].s.slice(0, eq)] = { value: words[k].s.slice(eq + 1), dyn: words[k].dyn };
      k++;
    }
    while (k < words.length && RESERVED.has(words[k].s)) {
      const w = words[k].s;
      if (LOOP_OPEN.has(w)) {
        st.stack.push("loop");
        openGroup(st, "loop", st.own);
      } else if (w === "done" || w === "}") {
        st.stack.pop();
        const g = popGroup(st, w === "done" ? "loop" : "brace");
        if (g) closeGroup(st, g, st.own);
      } else if (w === "{") {
        st.stack.push(st.fnPending ? "fn" : "grp");
        openGroup(st, "brace", st.fnPending ? DYN : st.own);
        st.fnPending = false;
      } else if (w === "if" || w === "case") openGroup(st, w, st.own);
      else if (w === "fi" || w === "esac") {
        const g = popGroup(st, w === "fi" ? "if" : "case");
        if (g) closeGroup(st, g, st.own);
      }
      k++;
    }
    if (k < words.length && isAssign(words[k])) continue;
    break;
  }
  words = words.slice(k);
  if (!words.length) return null;
  if (LOOP_HEADER.has(words[0].s)) {
    st.stack.push("loop");
    openGroup(st, "loop", st.own);
    return null;
  }
  if (words[0].s === "function") {
    const b = words.findIndex((w) => w.s === "{");
    if (b >= 0) {
      st.stack.push("fn");
      openGroup(st, "brace", DYN);
      words = words.slice(b + 1);
    } else st.fnPending = true;
    if (!words.length || b < 0) return null;
  }
  let repeat = inRepeat || repeating(st.stack);
  let noStdin = false;
  let sawExec = false;
  for (let guard = 0; guard < 8 && words.length; guard++) {
    const name2 = basename(words[0].s);
    if (!PLAIN_WRAPPERS.has(name2)) break;
    if (REPEAT_WRAPPERS.has(name2)) repeat = true;
    if (name2 === "xargs" || name2 === "parallel") noStdin = true;
    if (name2 === "exec") sawExec = true;
    let j = 1;
    if (name2 === "env") {
      while (j < words.length && (words[j].s.startsWith("-") || isAssign(words[j]))) {
        if (isAssign(words[j])) {
          const eq = words[j].s.indexOf("=");
          env[words[j].s.slice(0, eq)] = { value: words[j].s.slice(eq + 1), dyn: words[j].dyn };
        } else if (/^-[uC]$/.test(words[j].s) || words[j].s === "--chdir") j++;
        j++;
      }
    } else if (name2 === "timeout") {
      while (j < words.length && words[j].s.startsWith("-")) j += /^-[sk]$/.test(words[j].s) ? 2 : 1;
      j++;
    } else if (name2 === "nice" || name2 === "ionice") {
      while (j < words.length && words[j].s.startsWith("-")) j += /^-[nc]$/.test(words[j].s) ? 2 : 1;
    } else if (name2 === "sudo" || name2 === "doas") {
      while (j < words.length && words[j].s.startsWith("-")) j += /^-[ughpCTRD]$/.test(words[j].s) ? 2 : 1;
    } else if (name2 === "repeat") {
      j++;
    } else if (name2 === "xargs" || name2 === "watch" || name2 === "parallel" || name2 === "stdbuf" || name2 === "setsid") {
      while (j < words.length && words[j].s.startsWith("-")) j += /^-[nILPdEsajJ]$/.test(words[j].s) ? 2 : 1;
    } else {
      while (j < words.length && words[j].s.startsWith("-") && name2 !== "command" && name2 !== "builtin") j++;
      if (name2 === "command" || name2 === "builtin") while (j < words.length && /^-[pvV]$/.test(words[j].s)) j++;
    }
    words = words.slice(j);
    if (name2 === "watch" && words.length) {
      parse(words.map((w) => w.s).join(" "), depth + 1, out, true);
      return null;
    }
  }
  if (!words.length && sawExec && st.own && st.own !== NULLIN) out.unknownStdin = true;
  if (words.length > 1 && basename(words[0].s) === "busybox" && SHELLS.has(basename(words[1].s))) words = words.slice(1);
  if (!words.length) return null;
  const cmd = { argv: words.map((w) => w.s), dyn: words.map((w) => w.dyn), env, repeat };
  out.commands.push(cmd);
  const name = basename(cmd.argv[0]);
  const own = noStdin ? NULLIN : st.own;
  const live = (d) => d && d.kind !== "null" && d.kind !== "covered";
  const sinkCheck = () => {
    cmd.isSink = true;
    register(st, own, (d) => live(d) && (cmd.stdinDyn ??= "sink"));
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
    if (!sh.c && sh.operand >= 0) scriptSource(cmd, sh.operand, words[sh.operand], own, st, depth, out);
  } else if (name === "eval") {
    register(st, own, (d) => parse(cmd.argv.slice(1).join(" "), depth + 1, out, repeat, live(d) ? d : null));
    if (cmd.dyn.some(Boolean)) sinkCheck();
  } else if (name === "source" || name === ".") {
    const sx = cmd.argv[1] === "--" ? 2 : 1;
    if (cmd.argv.length > sx) scriptSource(cmd, sx, words[sx], own, st, depth, out);
    if (cmd.dyn.slice(1).some(Boolean)) sinkCheck();
  } else if (name === "find" && depth <= MAX_DEPTH) {
    for (let x = 1; x < words.length; x++) {
      if (!FIND_EXEC.has(words[x].s)) continue;
      let e = x + 1;
      while (e < words.length && words[e].s !== ";" && words[e].s !== "+") e++;
      if (e > x + 1) {
        const fst = newState(null);
        fst.own = NULLIN;
        finish(words.slice(x + 1, e), depth + 1, out, true, fst);
        flush(fst);
      }
      x = e;
    }
  }
  if (cmd.dyn[0]) sinkCheck();
  if (STRING_RUNNERS.has(name) || name === "npx" || name === "pnpm" || name === "bunx" || name === "yarn") {
    const rest = cmd.argv.slice(1);
    const inner = repeat || REPEAT_WRAPPERS.has(name);
    if (rest.length) {
      parse(rest.join(" "), depth + 1, out, inner);
      for (const a of rest) if (/\s/.test(a)) parse(a, depth + 1, out, inner);
    }
  }
  return cmd;
}
function feedShell(cmd, d, depth, out) {
  if (!d || d.kind === "null" || d.kind === "covered") return;
  if (d.kind === "text" && depth < MAX_DEPTH) {
    for (const t of d.texts) parse(t, depth + 1, out, cmd.repeat, COVERED);
  } else cmd.stdinDyn ??= "shell";
}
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
  if (word.dyn || !word.s.startsWith("/")) return false;
  const segs = word.s.split("/").filter((x) => x !== "" && x !== ".");
  if (segs.includes("..") || segs.some((x) => x.startsWith("~"))) return false;
  return !["dev", "proc", "sys"].includes(segs[0]);
}

// src/plugin/args.js
function splitArgs(args, dyn, valueFlags) {
  const pos = [];
  const flags = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const d = dyn[i] ?? false;
    if (a === "--") {
      for (let j = i + 1; j < args.length; j++) pos.push({ v: args[j], dyn: dyn[j] ?? false });
      break;
    }
    if (a.startsWith("--") && a.length > 2) {
      const eq = a.indexOf("=");
      if (eq > 0) flags.push({ name: a.slice(0, eq), value: a.slice(eq + 1), dyn: d });
      else if (valueFlags.has(a)) {
        flags.push({ name: a, value: args[i + 1] ?? "", dyn: dyn[i + 1] ?? false });
        i++;
      } else flags.push({ name: a, value: null, dyn: d });
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      let handled = false;
      for (let k = 1; k < a.length; k++) {
        const f = `-${a[k]}`;
        if (valueFlags.has(f)) {
          const rest = a.slice(k + 1).replace(/^=/, "");
          if (rest) flags.push({ name: f, value: rest, dyn: d });
          else {
            flags.push({ name: f, value: args[i + 1] ?? "", dyn: dyn[i + 1] ?? false });
            i++;
          }
          handled = true;
          break;
        }
        flags.push({ name: f, value: null, dyn: d });
      }
      if (handled) continue;
      continue;
    }
    pos.push({ v: a, dyn: d });
  }
  return { pos, flags };
}
function flagValue(flags, ...names) {
  for (let i = flags.length - 1; i >= 0; i--) if (names.includes(flags[i].name)) return flags[i];
  return null;
}
function hasFlag(flags, ...names) {
  return flags.some((f) => names.includes(f.name));
}

// src/plugin/graphql.js
function lex(src) {
  const toks = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (/[\s,]/.test(c) || c === "\uFEFF") i++;
    else if (c === "#") {
      while (i < n && src[i] !== "\n") i++;
    } else if (c === '"') {
      if (src.startsWith('"""', i)) {
        const e = src.indexOf('"""', i + 3);
        if (e < 0) return null;
        toks.push({ t: "str", v: src.slice(i + 3, e) });
        i = e + 3;
      } else {
        let j = i + 1;
        let v = "";
        while (j < n && src[j] !== '"') {
          if (src[j] === "\\") {
            v += src[j + 1] ?? "";
            j += 2;
          } else v += src[j++];
        }
        if (j >= n) return null;
        toks.push({ t: "str", v });
        i = j + 1;
      }
    } else if (src.startsWith("...", i)) {
      toks.push({ t: "p", v: "..." });
      i += 3;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      toks.push({ t: "name", v: src.slice(i, j) });
      i = j;
    } else if (c === "$" || c === "-" || /[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_.+-]/.test(src[j])) j++;
      toks.push({ t: c === "$" ? "var" : "num", v: src.slice(i + (c === "$" ? 1 : 0), j) });
      i = j;
    } else if ("{}()[]:=!@|&".includes(c)) {
      toks.push({ t: "p", v: c });
      i++;
    } else return null;
  }
  return toks;
}
function scan(src) {
  const toks = lex(src);
  if (!toks) return { ok: false, operations: [] };
  const ops = [];
  let i = 0;
  const skipBalanced = (open, close) => {
    const start = i;
    let d = 0;
    for (; i < toks.length; i++) {
      if (toks[i].t === "p" && toks[i].v === open) d++;
      else if (toks[i].t === "p" && toks[i].v === close && --d === 0) {
        i++;
        return toks.slice(start + 1, i - 1);
      }
    }
    return null;
  };
  while (i < toks.length) {
    const tk = toks[i];
    let kind;
    if (tk.t === "p" && tk.v === "{") kind = "query";
    else if (tk.t === "name" && ["query", "mutation", "subscription"].includes(tk.v)) {
      kind = tk.v;
      i++;
      if (toks[i]?.t === "name") i++;
      if (toks[i]?.v === "(") {
        if (!skipBalanced("(", ")")) return { ok: false, operations: [] };
      }
      while (toks[i]?.v === "@") {
        i += 2;
        if (toks[i]?.v === "(") {
          if (!skipBalanced("(", ")")) return { ok: false, operations: [] };
        }
      }
    } else if (tk.t === "name" && tk.v === "fragment") {
      while (i < toks.length && toks[i].v !== "{") i++;
      if (!skipBalanced("{", "}")) return { ok: false, operations: [] };
      continue;
    } else return { ok: false, operations: [] };
    const body = skipBalanced("{", "}");
    if (!body) return { ok: false, operations: [] };
    const op = { kind, fields: [] };
    ops.push(op);
    if (kind === "query") continue;
    let k = 0;
    while (k < body.length) {
      const b = body[k];
      if (b.t === "p" && b.v === "...") return { ok: false, operations: ops };
      if (b.t !== "name") return { ok: false, operations: ops };
      let name = b.v;
      k++;
      if (body[k]?.v === ":") {
        name = body[k + 1]?.v;
        k += 2;
      }
      const field = { name, args: [] };
      if (body[k]?.v === "(") {
        let d = 0;
        const s = k;
        for (; k < body.length; k++) {
          if (body[k].t === "p" && body[k].v === "(") d++;
          else if (body[k].t === "p" && body[k].v === ")" && --d === 0) {
            k++;
            break;
          }
        }
        field.args = body.slice(s + 1, k - 1);
      }
      while (body[k]?.v === "@") {
        k += 2;
        if (body[k]?.v === "(") {
          let d = 0;
          for (; k < body.length; k++) {
            if (body[k].t === "p" && body[k].v === "(") d++;
            else if (body[k].t === "p" && body[k].v === ")" && --d === 0) {
              k++;
              break;
            }
          }
        }
      }
      if (body[k]?.v === "{") {
        let d = 0;
        for (; k < body.length; k++) {
          if (body[k].t === "p" && body[k].v === "{") d++;
          else if (body[k].t === "p" && body[k].v === "}" && --d === 0) {
            k++;
            break;
          }
        }
      }
      op.fields.push(field);
    }
  }
  return { ok: true, operations: ops };
}
function argValue(args, key) {
  for (let i = 0; i < args.length - 2; i++) {
    if (args[i].t === "name" && args[i].v === key && args[i + 1].v === ":") return args[i + 2];
  }
  return null;
}

// src/plugin/rules.js
var REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
var PR_CREATE_VALUE = /* @__PURE__ */ new Set(["-t", "--title", "-b", "--body", "-F", "--body-file", "-B", "--base", "-H", "--head", "-a", "--assignee", "-l", "--label", "-m", "--milestone", "-p", "--project", "-r", "--reviewer", "-T", "--template", "-R", "--repo"]);
var API_VALUE = /* @__PURE__ */ new Set(["-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "-q", "--jq", "-t", "--template", "--input", "--cache", "--hostname", "-p", "--preview"]);
var RERUN_VALUE = /* @__PURE__ */ new Set(["-j", "--job", "-R", "--repo"]);
var REPO_VALUE = /* @__PURE__ */ new Set(["-R", "--repo"]);
var deny = (code, reason) => ({ code, reason });
var GH_ALIASES = { pr: { new: "create", ls: "list" }, run: { ls: "list" } };
var canonicalVerb = (group, verb) => GH_ALIASES[group]?.[verb] ?? verb;
var HELP_VALUE_FLAGS = {
  "pr create": PR_CREATE_VALUE,
  "pr ready": REPO_VALUE,
  "pr update-branch": REPO_VALUE,
  "run rerun": RERUN_VALUE
};
async function analyze(commands, ctx) {
  const out = { denies: [], needs: [] };
  let cwd = ctx.cwd;
  let pushes = false;
  for (const cmd of commands) {
    const name = basename(cmd.argv[0]);
    if (name === "cd" && cmd.argv[1] && !cmd.dyn[1]) {
      cwd = cmd.argv[1].startsWith("/") ? cmd.argv[1] : `${cwd.replace(/\/$/, "")}/${cmd.argv[1]}`;
      continue;
    }
    if (cmd.stdinDyn) {
      out.denies.push(
        deny(
          "E-stdin",
          cmd.stdinDyn === "shell" ? "ci-guard: a shell that reads commands from stdin runs text the gate cannot read (stdin from a file, a variable, command output or a descriptor). Pass the command as `sh -c '...'` text, or as a literal here-string, here-doc, echo or printf, so the gate can check it." : "ci-guard: this command runs text that comes from stdin or an expansion inside a group fed on stdin, and the gate cannot read it. Pass the command as literal text so the gate can check it."
        )
      );
    }
    if (name === "git" && isGitPush(cmd.argv)) pushes = true;
    const c = { ...ctx, cwd };
    const needsBefore = out.needs.length;
    try {
      if (name === "gh") await ghCommand(cmd, c, out);
      else if (name === "curl" || name === "wget") curlCommand(cmd, out);
      else claudeAndInjection(cmd, name, out);
    } catch (e) {
      out.denies.push(deny("ERR", `ci-guard could not evaluate this command (${e.message}). Failing closed.`));
    }
    if (cmd.repeat && out.needs.length > needsBefore) {
      const gated = out.needs.splice(needsBefore);
      for (const n of gated) {
        out.denies.push(
          deny("E-repeat", `ci-guard: \`${n.action}\` needs a single-use approval and may not run in a loop, a function, or under watch, xargs, parallel, repeat or find -exec. Run it once, as its own command.`)
        );
      }
    }
  }
  if (pushes && out.needs.some((n) => n.action === "ready" || n.action === "update")) {
    out.needs = out.needs.filter((n) => n.action !== "ready" && n.action !== "update");
    out.denies.push(
      deny("E-push-ready", "ci-guard: a `git push` and a ready or branch update in one command can apply the approval to a head the owner did not approve. Run the push first, then run the ready or update as a separate command.")
    );
  }
  return out;
}
function isGitPush(argv) {
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"].includes(a)) i++;
    else if (!a.startsWith("-")) return a === "push";
  }
  return false;
}
var CLAUDE_DENY_FLAGS = /* @__PURE__ */ new Set(["-p", "--print", "-r", "--resume", "-c", "--continue", "--session-id"]);
var CLAUDE_OK_SUBCOMMANDS = /* @__PURE__ */ new Set(["plugin", "plugins", "mcp", "doctor", "update", "upgrade", "install", "config", "agents", "auth", "setup-token"]);
function claudeAndInjection(cmd, name, out) {
  const rest = cmd.argv.slice(1);
  const isNpx = ["npx", "pnpm", "bunx", "yarn"].includes(name) && rest.some((a2) => /(^|\/)@anthropic-ai\/claude-code(@|$)/.test(a2));
  if (isNpx) {
    out.denies.push(deny("C-claude", "ci-guard: running a nested Claude Code session from Bash is denied."));
    return;
  }
  if (name === "claude" || name === "claude-code") {
    const { pos, flags } = splitArgs(rest, cmd.dyn.slice(1), /* @__PURE__ */ new Set(["--model", "--plugin-dir", "--setting-sources", "--permission-mode", "--output-format", "--append-system-prompt"]));
    const first = pos[0]?.v;
    const bad = flags.some((f) => CLAUDE_DENY_FLAGS.has(f.name) || f.name.startsWith("--resume=") || f.name.startsWith("--session-id=") || f.name.startsWith("--print=")) || first === "attach" || first !== void 0 && !CLAUDE_OK_SUBCOMMANDS.has(first);
    if (bad) {
      out.denies.push(
        deny(first === "attach" ? "C-attach" : "C-claude", "ci-guard: starting, resuming or attaching to a Claude Code session from Bash is denied.")
      );
    }
    return;
  }
  const a = rest;
  const sub = firstPositional(name, a);
  if (name === "tmux" && ["send-keys", "send", "paste-buffer", "pasteb"].includes(sub)) out.denies.push(inject(name));
  else if (name === "screen" && a.includes("-X") && a.includes("stuff")) out.denies.push(inject(name));
  else if (name === "screen" && a.some((x) => /^-[A-Za-z]*X[A-Za-z]*$/.test(x)) && a.includes("stuff")) out.denies.push(inject(name));
  else if ((name === "kitty" || name === "kitten") && a.includes("@") && a.includes("send-text")) out.denies.push(inject(name));
  else if (name === "wezterm" && a.includes("cli") && a.includes("send-text")) out.denies.push(inject(name));
  else if (name === "xdotool" || name === "ydotool") out.denies.push(inject(name));
}
function firstPositional(name, args) {
  if (name !== "tmux") return args.find((x) => !x.startsWith("-"));
  for (let i = 0; i < args.length; i++) {
    if (["-L", "-S", "-f", "-c", "-T"].includes(args[i])) i++;
    else if (!args[i].startsWith("-")) return args[i];
  }
  return void 0;
}
var inject = (name) => deny("C-inject", `ci-guard: ${name} keystroke injection is denied. A typed approval must come from a person.`);
function curlCommand(cmd, out) {
  const text = cmd.argv.join(" ");
  if (!/(^|[/@\s])api\.github\.com/.test(text) && !/uploads\.github\.com/.test(text)) return;
  const a = cmd.argv.slice(1);
  const method = (() => {
    for (let i = 0; i < a.length; i++) {
      if (["-X", "--request", "--method"].includes(a[i])) return (a[i + 1] ?? "").toUpperCase();
      const m = /^(?:--request=|--method=|-X)(.+)$/.exec(a[i]);
      if (m) return m[1].toUpperCase();
    }
    return null;
  })();
  const body = a.some((x) => /^(-d|--data|--data-[a-z]+|-F|--form|--form-string|-T|--upload-file|--json|--post-data|--post-file|--body-data|--body-file)(=|$)/.test(x) || /^-d./.test(x));
  const isGraphql = /\/graphql(\?|$|\s)/.test(text);
  if (method && !["GET", "HEAD"].includes(method) || body || isGraphql) {
    out.denies.push(deny("D-curl", "ci-guard: GitHub API writes through curl or wget are denied. Use `gh api` for a call on the allow list."));
  }
}
async function ghCommand(cmd, ctx, out) {
  const args = cmd.argv.slice(1);
  const dyn = cmd.dyn.slice(1);
  const head = splitArgs(args, dyn, /* @__PURE__ */ new Set([...REPO_VALUE, "--hostname"]));
  const group = head.pos[0]?.v;
  const verb = canonicalVerb(group, head.pos[1]?.v);
  const valueFlags = HELP_VALUE_FLAGS[`${group} ${verb}`] ?? (group === "api" ? API_VALUE : null);
  if (valueFlags && showsHelp(args, dyn, group === "api" ? 1 : 2, valueFlags)) return;
  if (group === "alias" && ["set", "import", "delete"].includes(verb)) {
    out.denies.push(deny("D-alias", "ci-guard: `gh alias` changes are denied, because an alias can hide a guarded command."));
    return;
  }
  if (group === "pr" && verb === "create") return prCreate(args, dyn, cmd, ctx, out);
  if (group === "pr" && verb === "ready") return prReady(args, dyn, cmd, ctx, out);
  if (group === "pr" && verb === "update-branch") return prUpdateBranch(args, dyn, cmd, ctx, out);
  if (group === "run" && verb === "rerun") return runRerun(args, dyn, cmd, ctx, out);
  if (group === "api") return ghApiCall(args, dyn, cmd, ctx, out);
}
function showsHelp(args, dyn, skip, valueFlags) {
  const before = /* @__PURE__ */ new Set([...valueFlags, "--hostname"]);
  let seen = 0;
  const rest = [];
  const restDyn = [];
  for (let i = 0; i < args.length; i++) {
    if (seen < skip) {
      if (!args[i].startsWith("-")) seen++;
      else if (before.has(args[i])) i++;
      continue;
    }
    rest.push(args[i]);
    restDyn.push(dyn[i]);
  }
  const { flags } = splitArgs(rest, restDyn, valueFlags);
  return flags.some((f) => !f.dyn && f.value === null && (f.name === "--help" || f.name === "-h"));
}
function repoFrom(flags, cmd, ctx) {
  const f = flagValue(flags, "-R", "--repo");
  if (f) return f.dyn ? null : f.value;
  const e = cmd.env.GH_REPO;
  if (e) return e.dyn ? null : e.value;
  if (ctx.env.GH_REPO) return ctx.env.GH_REPO;
  return ctx.repoFromCwd(ctx.cwd);
}
function prCreate(args, dyn, cmd, ctx, out) {
  const { flags } = splitArgs(args.slice(2), dyn.slice(2), PR_CREATE_VALUE);
  const draft = flags.some((f) => {
    if (f.dyn) return false;
    if (f.name === "--draft") return f.value === null || f.value === "true";
    if (f.name === "-d") return f.value === null || f.value === "true";
    return false;
  });
  if (!draft) out.denies.push(deny("E1", "ci-guard: a pull request must open as a draft. Add --draft."));
}
async function resolvePr(pos, flags, cmd, ctx, out, code, what) {
  let repo = repoFrom(flags, cmd, ctx);
  let spec = pos[0];
  if (spec?.dyn) {
    out.denies.push(deny(code, `ci-guard: cannot read the PR argument of \`${what}\`. Give a PR number.`));
    return null;
  }
  const url = spec && /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(spec.v);
  if (url) {
    repo = url[1];
    spec = { v: url[2] };
  }
  if (!repo || !REPO_RE.test(repo)) {
    out.denies.push(deny(code, `ci-guard: cannot tell which repository \`${what}\` targets. Pass -R owner/repo.`));
    return null;
  }
  const pr = await ctx.prNumber(repo, spec?.v, ctx.cwd);
  if (!pr) {
    out.denies.push(deny(code, `ci-guard: cannot resolve the PR for \`${what}\`. Give a PR number.`));
    return null;
  }
  return { repo, pr: String(pr) };
}
async function prReady(args, dyn, cmd, ctx, out) {
  const { pos, flags } = splitArgs(args.slice(2), dyn.slice(2), REPO_VALUE);
  if (hasFlag(flags, "--undo")) return;
  const t = await resolvePr(pos, flags, cmd, ctx, out, "E2", "gh pr ready");
  if (t) out.needs.push({ action: "ready", repo: t.repo, pr: t.pr });
}
async function updateBranchNeed(repo, pr, ctx, out) {
  let info;
  try {
    info = await ctx.api(`repos/${repo}/pulls/${pr}`);
  } catch {
    info = null;
  }
  if (!info || typeof info.draft !== "boolean") {
    out.denies.push(deny("E5-update", `ci-guard: cannot read whether ${repo} PR #${pr} is a draft, so the branch update is denied. Failing closed.`));
    return;
  }
  if (!info.draft) out.needs.push({ action: "update", repo, pr: String(pr) });
}
async function prUpdateBranch(args, dyn, cmd, ctx, out) {
  const { pos, flags } = splitArgs(args.slice(2), dyn.slice(2), REPO_VALUE);
  const t = await resolvePr(pos, flags, cmd, ctx, out, "E5-update", "gh pr update-branch");
  if (t) await updateBranchNeed(t.repo, t.pr, ctx, out);
}
async function runRerun(args, dyn, cmd, ctx, out) {
  const { pos, flags } = splitArgs(args.slice(2), dyn.slice(2), RERUN_VALUE);
  const repo = repoFrom(flags, cmd, ctx);
  if (!repo || !REPO_RE.test(repo)) {
    out.denies.push(deny("E4", "ci-guard: cannot tell which repository `gh run rerun` targets. Pass -R owner/repo."));
    return;
  }
  const job = flagValue(flags, "-j", "--job");
  let runId = null;
  if (job && !job.dyn && /^\d+$/.test(job.value)) {
    const j = await ctx.api(`repos/${repo}/actions/jobs/${job.value}`);
    runId = j?.run_id ? String(j.run_id) : null;
  } else if (!job && pos[0] && !pos[0].dyn && /^\d+$/.test(pos[0].v)) runId = pos[0].v;
  if (!runId) {
    out.denies.push(deny("E4", "ci-guard: name the run to re-run: `gh run rerun <run-id>`. The approval is bound to that run."));
    return;
  }
  out.needs.push({ action: "rerun", repo, runId });
}
async function readField(f, ctx) {
  if (f.dyn) return null;
  if ((f.kind === "F" || f.kind === "input") && f.value.startsWith("@")) {
    if (f.value === "@-") return null;
    return ctx.readFile(f.value.slice(1), ctx.cwd);
  }
  return f.value;
}
function collectFields(flags) {
  const fields = [];
  for (const f of flags) {
    if (["-f", "--raw-field", "-F", "--field"].includes(f.name) && f.value !== null) {
      const eq = f.value.indexOf("=");
      if (eq < 0) continue;
      fields.push({ key: f.value.slice(0, eq), value: f.value.slice(eq + 1), dyn: f.dyn, kind: f.name === "-F" || f.name === "--field" ? "F" : "f" });
    }
  }
  return fields;
}
async function ghApiCall(args, dyn, cmd, ctx, out) {
  const { pos, flags } = splitArgs(args.slice(1), dyn.slice(1), API_VALUE);
  const endpointTok = pos[0];
  const methodFlag = flagValue(flags, "-X", "--method");
  const fields = collectFields(flags);
  const input = flagValue(flags, "--input");
  const hasBody = fields.length > 0 || !!input;
  let method = methodFlag ? methodFlag.value.toUpperCase() : hasBody ? "POST" : "GET";
  if (methodFlag?.dyn) method = "?";
  if (!endpointTok || endpointTok.dyn) {
    if (method === "GET") return;
    out.denies.push(deny("D-api", "ci-guard: cannot read the endpoint of this `gh api` write call. Failing closed."));
    return;
  }
  let path = endpointTok.v.replace(/^https:\/\/api\.github\.com\//, "").replace(/^\/+/, "").replace(/\?.*$/, "");
  const isGraphql = path === "graphql";
  if (method === "GET" && !isGraphql) return;
  if (method === "GET" && isGraphql && !hasBody) return;
  if (method === "HEAD") return;
  if (path.includes("{owner}") || path.includes("{repo}")) {
    const r = repoFrom(flags, cmd, ctx);
    if (!r || !REPO_RE.test(r)) {
      out.denies.push(deny("D-api", "ci-guard: cannot resolve {owner}/{repo} in this `gh api` call. Failing closed."));
      return;
    }
    const [o, n] = r.split("/");
    path = path.replaceAll("{owner}", o).replaceAll("{repo}", n);
  }
  if (isGraphql) return graphqlCall(fields, input, ctx, out);
  const body = await restBody(fields, input, ctx);
  const m = /^repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path);
  const repo = m?.[1];
  const rest = m?.[2] ?? "";
  const allowDeny = (why) => out.denies.push(deny("D-api", `ci-guard: ${method} ${path} is not on the allow list (${why}). Only listed GitHub writes are allowed through \`gh api\`.`));
  if (!repo) return allowDeny("not a repository endpoint");
  if (method === "POST" && rest === "pulls") {
    if (body === null || !(body.draft === true || body.draft === "true")) {
      out.denies.push(deny("E1", "ci-guard: a pull request must open as a draft. Send `-F draft=true`."));
    }
    return;
  }
  if (method === "PATCH" && /^(pulls|issues)\/\d+$/.test(rest)) {
    const keys = await bodyKeys(fields, input, ctx);
    if (keys && keys.length > 0 && keys.every((k) => k === "title" || k === "body")) return;
    return allowDeny("only title and body may change, and the request body must be readable");
  }
  if (body === null) return allowDeny("the request body cannot be read");
  let g;
  if (method === "POST" && (g = /^actions\/runs\/(\d+)\/(rerun|rerun-failed-jobs)$/.exec(rest))) {
    out.needs.push({ action: "rerun", repo, runId: g[1] });
    return;
  }
  if (method === "POST" && (g = /^actions\/jobs\/(\d+)\/rerun$/.exec(rest))) {
    const j = await ctx.api(`repos/${repo}/actions/jobs/${g[1]}`);
    if (!j?.run_id) {
      out.denies.push(deny("E4", "ci-guard: cannot resolve the run of this job re-run. Failing closed."));
      return;
    }
    out.needs.push({ action: "rerun", repo, runId: String(j.run_id) });
    return;
  }
  if (method === "POST" && /^issues\/\d+\/labels$/.test(rest)) return;
  if (method === "DELETE" && /^issues\/\d+\/labels\/[^/]+$/.test(rest)) return;
  if (method === "PUT" && (g = /^pulls\/(\d+)\/update-branch$/.exec(rest))) {
    await updateBranchNeed(repo, g[1], ctx, out);
    return;
  }
  if (method === "POST" && /^(issues|pulls)\/\d+\/comments$/.test(rest)) return;
  if (method === "POST" && /^pulls\/\d+\/comments\/\d+\/replies$/.test(rest)) return;
  if (method === "POST" && /^actions\/runs\/\d+\/(force-)?cancel$/.test(rest)) return;
  allowDeny("slice 1 allow list");
}
async function bodyKeys(fields, input, ctx) {
  if (input) {
    const b = await restBody([], input, ctx);
    return b ? Object.keys(b) : null;
  }
  for (const f of fields) if (f.dyn) return null;
  return fields.map((f) => f.key);
}
async function restBody(fields, input, ctx) {
  if (input) {
    if (input.dyn || input.value === "-") return null;
    const text = await ctx.readFile(input.value, ctx.cwd);
    if (text == null) return null;
    try {
      const j = JSON.parse(text);
      return j && typeof j === "object" ? j : null;
    } catch {
      return null;
    }
  }
  const body = {};
  for (const f of fields) {
    const v = await readField(f, ctx);
    if (v === null) return null;
    body[f.key] = f.kind === "F" && v === "true" ? true : f.kind === "F" && v === "false" ? false : v;
  }
  return body;
}
var GQL_ALLOW = /* @__PURE__ */ new Set(["addComment", "addPullRequestReviewComment", "convertPullRequestToDraft"]);
async function graphqlCall(fields, input, ctx, out) {
  const bad = (reason) => out.denies.push(deny("D-graphql", `ci-guard: ${reason}`));
  let query;
  let vars = {};
  if (input) {
    if (input.dyn || input.value === "-") return bad("cannot read the GraphQL body (stdin or variable). Failing closed.");
    const text = await ctx.readFile(input.value, ctx.cwd);
    try {
      const j = JSON.parse(text ?? "");
      query = j.query;
      vars = j.variables ?? {};
    } catch {
      return bad("cannot parse the GraphQL body file. Failing closed.");
    }
  } else {
    for (const f of fields) {
      const v = await readField(f, ctx);
      if (v === null) return bad("a GraphQL field is built from a variable or stdin. Failing closed.");
      if (f.key === "query") query = v;
      else vars[f.key] = f.kind === "F" && v === "true" ? true : v;
    }
  }
  if (typeof query !== "string") return bad("no readable GraphQL query. Failing closed.");
  const doc = scan(query);
  if (!doc.ok) return bad("cannot read this GraphQL document. Failing closed.");
  for (const op of doc.operations) {
    if (op.kind === "subscription") bad("GraphQL subscriptions are denied.");
    if (op.kind !== "mutation") continue;
    for (const field of op.fields) {
      const name = field.name;
      if (name === "createPullRequest") {
        const input0 = argValue(field.args, "input");
        const idx = field.args.indexOf(input0);
        const toks = input0 && input0.v === "{" ? field.args.slice(idx) : [];
        const dr = argValue(toks, "isDraft");
        const ok = dr && (dr.t === "name" && dr.v === "true" || dr.t === "var" && (vars[dr.v] === true || vars[dr.v] === "true"));
        if (!ok) out.denies.push(deny("E1", "ci-guard: a pull request must open as a draft. Send `isDraft: true` in the mutation input."));
      } else if (name === "markPullRequestReadyForReview") {
        const input0 = argValue(field.args, "input");
        const idx = field.args.indexOf(input0);
        const toks = input0 && input0.v === "{" ? field.args.slice(idx) : field.args;
        const idTok = argValue(toks, "pullRequestId");
        let id = null;
        if (idTok?.t === "str") id = idTok.v;
        else if (idTok?.t === "var" && typeof vars[idTok.v] === "string") id = vars[idTok.v];
        const info = id ? await ctx.nodeInfo(id) : null;
        if (!info) out.denies.push(deny("E2", "ci-guard: cannot resolve the pull request of this markPullRequestReadyForReview call. Failing closed."));
        else out.needs.push({ action: "ready", repo: info.repo, pr: String(info.number) });
      } else if (!GQL_ALLOW.has(name)) {
        out.denies.push(deny("D-graphql", `ci-guard: the GraphQL mutation ${name} is not on the slice 1 allow list.`));
      }
    }
  }
}

// src/plugin/approvals.js
var import_node_fs = require("node:fs");
var import_node_crypto = require("node:crypto");
var import_node_path = require("node:path");
var ACTIONS = /* @__PURE__ */ new Set(["ready", "rerun", "update"]);
var DEFAULT_TTL_SECONDS = 3600;
var STR = (v) => typeof v === "string" && v.length > 0;
function approvalsDir(dataDir) {
  return (0, import_node_path.join)(dataDir, "approvals");
}
function writeRecord(dataDir, rec, { now = Date.now(), ttl = DEFAULT_TTL_SECONDS } = {}) {
  const nonce = (0, import_node_crypto.randomBytes)(16).toString("hex");
  const full = {
    version: 1,
    ...rec,
    ts: new Date(now).toISOString(),
    expires_at: new Date(now + ttl * 1e3).toISOString(),
    nonce,
    used: false
  };
  const dir = approvalsDir(dataDir);
  (0, import_node_fs.mkdirSync)(dir, { recursive: true, mode: 448 });
  (0, import_node_fs.writeFileSync)((0, import_node_path.join)(dir, `${nonce}.json`), JSON.stringify(full), { mode: 384, flag: "wx" });
  log(dataDir, { event: "grant", nonce, action: full.action, repo: full.repo, target: full.target, head_sha: full.head_sha, prompt_id: rec.prompt_id, prompt: rec.prompt });
  return full;
}
function log(dataDir, entry) {
  try {
    (0, import_node_fs.mkdirSync)(dataDir, { recursive: true, mode: 448 });
    (0, import_node_fs.appendFileSync)((0, import_node_path.join)(dataDir, "approvals.log"), `${JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), ...entry })}
`, { mode: 384 });
  } catch {
  }
}
function validateShape(rec, fileNonce) {
  if (!rec || typeof rec !== "object" || Array.isArray(rec)) return "not an object";
  if (rec.version !== 1) return "unknown version";
  if (!ACTIONS.has(rec.action)) return "unknown action";
  if (!STR(rec.repo) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rec.repo)) return "bad repo";
  if (!STR(rec.target) || !/^[1-9]\d{0,18}$/.test(rec.target)) return "bad target";
  if (!/^[0-9a-f]{40}$/.test(rec.head_sha ?? "")) return "bad head sha";
  if (!STR(rec.session_id)) return "no session id";
  if (!Number.isInteger(rec.cc_pid) || rec.cc_pid <= 1) return "bad cc_pid";
  if (!/^\d+$/.test(rec.cc_start ?? "")) return "bad cc_start";
  if (!/^[0-9a-f]{32}$/.test(rec.nonce ?? "") || rec.nonce !== fileNonce) return "bad nonce";
  if (rec.used !== false) return "already used";
  if (Number.isNaN(Date.parse(rec.expires_at))) return "bad expiry";
  return null;
}
function claim(dataDir, needs, { sessionId, pair, now = Date.now(), uid = process.getuid?.() }) {
  const dir = approvalsDir(dataDir);
  let names;
  try {
    names = (0, import_node_fs.readdirSync)(dir).filter((n) => /^[0-9a-f]{32}\.json$/.test(n));
  } catch {
    names = [];
  }
  const records = [];
  for (const n of names) {
    const file = (0, import_node_path.join)(dir, n);
    try {
      const st = (0, import_node_fs.lstatSync)(file);
      if (!st.isFile() || uid !== void 0 && st.uid !== uid) continue;
      const rec = JSON.parse((0, import_node_fs.readFileSync)(file, "utf8"));
      if (validateShape(rec, n.slice(0, -5))) continue;
      records.push({ file, rec });
    } catch {
    }
  }
  const chosen = [];
  for (const need of needs) {
    const target = need.action === "rerun" ? need.runId : need.pr;
    const live = need.live;
    const hit = records.find(
      ({ file, rec }) => !chosen.some((c) => c.file === file) && rec.action === need.action && rec.repo.toLowerCase() === need.repo.toLowerCase() && rec.target === target && rec.head_sha === live && rec.session_id === sessionId && rec.cc_pid === pair.pid && rec.cc_start === pair.start && Date.parse(rec.expires_at) > now
    );
    if (!hit) return { ok: false, missing: need };
    chosen.push(hit);
  }
  const claimed = [];
  for (const c of chosen) {
    try {
      (0, import_node_fs.renameSync)(c.file, `${c.file}.used`);
      claimed.push(c.rec);
    } catch {
      return { ok: false, missing: needs[0], raced: true };
    }
  }
  for (const rec of claimed) log(dataDir, { event: "use", nonce: rec.nonce, action: rec.action, repo: rec.repo, target: rec.target, head_sha: rec.head_sha });
  return { ok: true, used: claimed };
}

// src/plugin/procbind.js
var import_node_fs2 = require("node:fs");
var import_node_path2 = require("node:path");
function readProcLinux(pid, procRoot = "/proc") {
  try {
    const stat = (0, import_node_fs2.readFileSync)(`${procRoot}/${pid}/stat`, "utf8");
    const rp = stat.lastIndexOf(")");
    const f = stat.slice(rp + 2).split(" ");
    const ppid = Number(f[1]);
    const start = f[19];
    const argv = (0, import_node_fs2.readFileSync)(`${procRoot}/${pid}/cmdline`, "utf8").split("\0");
    if (argv[argv.length - 1] === "") argv.pop();
    if (!Number.isInteger(ppid) || !/^\d+$/.test(start ?? "")) return null;
    return { pid: Number(pid), ppid, start, argv };
  } catch {
    return null;
  }
}
function spawnerPair({ selfPid = process.pid, env = process.env, read = readProcLinux } = {}) {
  const fail = (error) => ({ ok: false, error });
  const self = read(selfPid);
  if (!self) return fail("the process table is not readable on this platform");
  const runShPid = Number(env.CI_GUARD_RUNSH_PID);
  if (!Number.isInteger(runShPid) || self.ppid !== runShPid) return fail("the hook was not started by run.sh");
  const runsh = read(runShPid);
  if (!runsh) return fail("run.sh is not readable");
  const script = runsh.argv.findIndex((a) => a.endsWith("/hooks/run.sh"));
  if (script < 0 || script !== runsh.argv.length - 2) return fail("run.sh has an unexpected command line");
  const mode = runsh.argv[runsh.argv.length - 1];
  const wrapper = read(runsh.ppid);
  if (!wrapper) return fail("the hook wrapper is not readable");
  if (wrapper.argv.length !== 3 || wrapper.argv[1] !== "-c" || wrapper.argv[2] !== `\${CLAUDE_PLUGIN_ROOT}/hooks/run.sh ${mode}`) {
    return fail("the spawn chain does not have the proved shape (sh -c wrapper)");
  }
  if ((0, import_node_path2.basename)(wrapper.argv[0]).length === 0) return fail("the wrapper has no command name");
  if (wrapper.ppid <= 1) return fail("the hook wrapper has no parent");
  const spawner = read(wrapper.ppid);
  if (!spawner) return fail("the spawner of the hook is not readable");
  return { ok: true, pid: spawner.pid, start: spawner.start };
}

// src/plugin/hooks.js
var APPROVE_NAME = "ci-guard:approve";
var preDeny = (reason) => ({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason }
});
function typeHint(need) {
  return `/ci-guard:approve ${need.action} ${need.repo} ${need.action === "rerun" ? need.runId : need.pr}`;
}
var OWNER_RE = /^(?!-)(?!.*--)(?!.*-$)[A-Za-z0-9-]{1,39}$/;
var NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
function parseRepo(text) {
  const m = /^([^/]+)\/([^/]+)$/.exec(text);
  if (!m || !OWNER_RE.test(m[1]) || !NAME_RE.test(m[2]) || m[2] === "." || m[2] === "..") return null;
  return `${m[1]}/${m[2]}`;
}
var UNREADABLE_CODE = "E-unreadable";
var UNREADABLE_REASON = `ci-guard ${UNREADABLE_CODE}: the gate cannot read this shell command (an unclosed quote, \`$(\`, \`\${\` or backtick, a here-doc delimiter with a space, a \`case\` it cannot follow, or nesting deeper than 6), so it cannot tell whether it runs a guarded command. Denied, not allowed. Split it into simpler commands, or write the script to a file and run the file.`;
async function bashGate(payload, deps) {
  const command = payload?.tool_input?.command;
  if (typeof command !== "string") return null;
  const dataDir = deps.dataDir;
  if (dataDir && command.includes(dataDir)) {
    return preDeny("ci-guard: Bash access to the plugin data folder is denied. Approvals come only from the typed command.");
  }
  const parsed = parse(command);
  if (parsed.unreadable) return preDeny(UNREADABLE_REASON);
  const ctx = deps.context(payload);
  const { denies, needs } = await analyze(parsed.commands, ctx);
  if (denies.length) return preDeny(denies.map((d) => d.reason).join(" "));
  if (!needs.length) return null;
  if (!dataDir) return preDeny("ci-guard: CLAUDE_PLUGIN_DATA is not set, so no approval can be checked. Failing closed.");
  const pair = deps.pair();
  if (!pair.ok) return preDeny(`ci-guard: cannot read this session's process identity (${pair.error}). Failing closed, so no approval counts.`);
  for (const need of needs) {
    try {
      need.live = need.action === "rerun" ? (await deps.api(`repos/${need.repo}/actions/runs/${need.runId}`))?.head_sha : (await deps.api(`repos/${need.repo}/pulls/${need.pr}`))?.head?.sha;
    } catch (e) {
      return preDeny(`ci-guard: cannot read the live head of ${need.repo} (${e.message}). Failing closed.`);
    }
    if (!need.live) return preDeny(`ci-guard: cannot read the live head of ${need.repo}. Failing closed.`);
  }
  const res = claim(dataDir, needs, { sessionId: payload.session_id, pair, now: deps.now?.() });
  if (res.ok) return null;
  const m = res.missing;
  return preDeny(
    `ci-guard: ${{ ready: "marking a PR ready for review", update: "updating the branch of a ready PR (it starts a full run)", rerun: "re-running a workflow run" }[m.action]} needs your approval for this exact target (${m.repo} ${m.action === "rerun" ? `run ${m.runId}` : `PR #${m.pr}`}, head ${String(m.live).slice(0, 7)}). Ask the person to type: ${typeHint(m)}`
  );
}
function normalizeSkill(name) {
  return String(name ?? "").trim().replace(/^\/+/, "").toLowerCase();
}
function skillGate(payload) {
  const n = normalizeSkill(payload?.tool_input?.skill);
  if (n === APPROVE_NAME || n === "approve") {
    return preDeny("ci-guard: /ci-guard:approve runs only when a person types it. The model cannot call it.");
  }
  return null;
}
function editGate(payload, deps) {
  const p = payload?.tool_input?.file_path ?? payload?.tool_input?.notebook_path;
  if (typeof p !== "string") return null;
  for (const dir of [deps.dataDir, deps.pluginRoot]) {
    if (dir && (p === dir || p.startsWith(`${dir.replace(/\/$/, "")}/`))) {
      return preDeny("ci-guard: the plugin folder and its data folder are protected from edits.");
    }
  }
  return null;
}
var block = (reason) => ({ decision: "block", reason });
async function approvalRecorder(payload, deps) {
  if (payload?.expansion_type !== "slash_command" || payload?.command_name !== APPROVE_NAME || payload?.command_source !== "plugin") {
    return null;
  }
  const usage = "Type `/ci-guard:approve ready [<owner>/<repo>] <PR number>`, `/ci-guard:approve update [<owner>/<repo>] <PR number>` or `/ci-guard:approve rerun [<owner>/<repo>] <run id>`.";
  const parts = String(payload.command_args ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 2 && parts.length !== 3) return block(`ci-guard recorded nothing: expected an action, an optional <owner>/<repo> and a number. ${usage}`);
  const action = parts[0];
  let target = parts[parts.length - 1];
  let repoArg = parts.length === 3 ? parts[1] : null;
  if (!ACTIONS.has(action)) return block(`ci-guard recorded nothing: unknown action "${action}". ${usage}`);
  const short = parts.length === 2 && action !== "rerun" ? /^([^#\s]+)#(.+)$/.exec(target) : null;
  if (short) [, repoArg, target] = short;
  let repo = null;
  if (repoArg !== null) {
    repo = parseRepo(repoArg);
    if (!repo) return block(`ci-guard recorded nothing: "${repoArg}" is not a valid GitHub <owner>/<repo>. ${usage}`);
  }
  if (!(action === "rerun" ? /^[1-9]\d{0,18}$/ : /^[1-9]\d{0,9}$/).test(target)) return block(`ci-guard recorded nothing: "${target}" is not a number. ${usage}`);
  if (!deps.dataDir) return block("ci-guard recorded nothing: CLAUDE_PLUGIN_DATA is not set.");
  const pair = deps.pair();
  if (!pair.ok) return block(`ci-guard recorded nothing: cannot read this session's process identity (${pair.error}).`);
  if (!repo) repo = deps.repoFromCwd(payload.cwd);
  if (!repo) return block(`ci-guard recorded nothing: cannot tell the GitHub repository of the current folder. Add it: /ci-guard:approve ${action} <owner>/<repo> ${target}`);
  let head;
  let what;
  try {
    if (action === "ready" || action === "update") {
      const pr = await deps.api(`repos/${repo}/pulls/${target}`);
      if (!pr || pr.state !== "open") return block(`ci-guard recorded nothing: ${repo} PR #${target} is not open.`);
      if (action === "ready" && !pr.draft) return block(`ci-guard recorded nothing: ${repo} PR #${target} is already ready for review.`);
      if (action === "update" && pr.draft) return block(`ci-guard recorded nothing: ${repo} PR #${target} is a draft, and a branch update needs no approval.`);
      head = pr.head?.sha;
      what = action === "ready" ? `mark ${repo} PR #${target} ready for review` : `update the branch of ${repo} PR #${target} (starts a full run)`;
    } else {
      const run2 = await deps.api(`repos/${repo}/actions/runs/${target}`);
      head = run2?.head_sha;
      what = `re-run ${repo} run ${target}`;
    }
  } catch (e) {
    return block(`ci-guard recorded nothing: GitHub could not be read (${e.message}).`);
  }
  if (!/^[0-9a-f]{40}$/.test(head ?? "")) return block("ci-guard recorded nothing: GitHub returned no head commit for that target.");
  const rec = writeRecord(
    deps.dataDir,
    {
      action,
      repo,
      target,
      ...action === "rerun" ? { run_id: target } : { pr: target },
      head_sha: head,
      session_id: payload.session_id,
      cc_pid: pair.pid,
      cc_start: pair.start,
      prompt_id: payload.prompt_id,
      prompt: payload.prompt
    },
    { now: deps.now?.() }
  );
  return block(`ci-guard approved once: ${what} at head ${head}. Valid until ${rec.expires_at}, for this session only. The model was not shown this command.`);
}

// src/plugin/main.js
var GH_TIMEOUT_MS = 15e3;
function gh(args, cwd) {
  return (0, import_node_child_process.execFileSync)("gh", args, { encoding: "utf8", timeout: GH_TIMEOUT_MS, cwd, env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] });
}
function repoFromRemoteUrl(url) {
  const m = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m ? `${m[1]}/${m[2]}` : null;
}
function realDeps(env = process.env) {
  const repoFromCwd = (dir) => {
    try {
      return repoFromRemoteUrl((0, import_node_child_process.execFileSync)("git", ["-C", dir, "remote", "get-url", "origin"], { encoding: "utf8", timeout: 5e3, stdio: ["ignore", "pipe", "ignore"] }));
    } catch {
      return null;
    }
  };
  const api = async (path) => JSON.parse(gh(["api", path]));
  return {
    dataDir: env.CLAUDE_PLUGIN_DATA || null,
    pluginRoot: env.CLAUDE_PLUGIN_ROOT || null,
    pair: () => spawnerPair({ env }),
    repoFromCwd,
    api,
    context: (payload) => ({
      cwd: payload.cwd || process.cwd(),
      env,
      repoFromCwd,
      api,
      readFile: async (p, cwd) => {
        try {
          return (0, import_node_fs3.readFileSync)((0, import_node_path3.resolve)(cwd, p), "utf8");
        } catch {
          return null;
        }
      },
      prNumber: async (repo, spec, cwd) => {
        if (spec && /^\d+$/.test(spec)) return Number(spec);
        try {
          const args = ["pr", "view", ...spec ? [spec] : [], "-R", repo, "--json", "number"];
          return JSON.parse(gh(args, cwd)).number ?? null;
        } catch {
          return null;
        }
      },
      nodeInfo: async (id) => {
        try {
          const q = "query($id:ID!){node(id:$id){... on PullRequest{number repository{nameWithOwner}}}}";
          const r = JSON.parse(gh(["api", "graphql", "-f", `query=${q}`, "-f", `id=${id}`]));
          const n = r?.data?.node;
          return n?.number ? { number: n.number, repo: n.repository.nameWithOwner } : null;
        } catch {
          return null;
        }
      }
    })
  };
}
async function run(mode, payload, deps) {
  switch (mode) {
    case "bash-gate":
      return bashGate(payload, deps);
    case "skill-gate":
      return skillGate(payload);
    case "edit-gate":
      return editGate(payload, deps);
    case "approval-recorder":
      return approvalRecorder(payload, deps);
    default:
      throw new Error(`unknown mode ${mode}`);
  }
}
function failClosed(mode, payload, e) {
  const msg = `ci-guard hook error in ${mode}: ${e.message}`;
  if (mode === "approval-recorder") return { decision: "block", reason: `ci-guard recorded nothing. ${msg}` };
  if (mode !== "bash-gate") return null;
  const cmd = String(payload?.tool_input?.command ?? "");
  if (payload === null || /gh|curl|wget|claude|tmux|screen|kitty|wezterm|xdotool|eval|\$/.test(cmd)) {
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: msg } };
  }
  return null;
}
async function main() {
  const mode = process.argv[2];
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let payload = null;
  try {
    payload = JSON.parse(raw);
    const out = await run(mode, payload, realDeps());
    if (out) process.stdout.write(`${JSON.stringify(out)}
`);
    process.exit(0);
  } catch (e) {
    const out = failClosed(mode, payload, e);
    if (out) process.stdout.write(`${JSON.stringify(out)}
`);
    process.exit(0);
  }
}
if (process.argv[1] && /(index\.cjs|plugin\/main\.js)$/.test(process.argv[1])) main();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  realDeps,
  repoFromRemoteUrl,
  run
});
