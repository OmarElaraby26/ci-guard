/**
 * The only module that imports the shell parser (AgDR-0005, condition 12). It turns the tree of
 * `unbash` into ci-guard's own node types. The rule layer and the walker in `shell.js` see only
 * these types. Replacing the parser changes this file and no other.
 *
 * Fail closed (AgDR-0005, conditions 1 and 7). `readSyntax` throws a `SyntaxFail` when:
 *   - the text is longer than MAX_TEXT_LENGTH or holds more than MAX_OPENERS `$(`, `<(` or `>(` openers,
 *   - any script of the tree, including every nested substitution, reports a parse error,
 *   - the tree holds a node type, word part or field that this module does not handle.
 * The caller treats each failure as an unreadable command.
 *
 * Own node types ("t" field):
 *   seq     { items }                      commands in order, one stdin context
 *   pipe    { stages }                     `a | b`, each stage reads the output of the one before
 *   cmd     { assigns, words, redirs }     a simple command. assigns: [{ name, word }]
 *   group   { body, redirs }               `( ... )` and `{ ...; }`
 *   loop    { head, cond, body, redirs }   while, until, for, select, arithmetic for
 *   if      { blocks, redirs }             every condition and branch, in source order
 *   case    { word, items, redirs }        items: [{ pats, body }]
 *   fn      { body }                       a function definition
 *   coproc  { body }
 *   exprs   { words, redirs }              `[[ ]]` and `(( ))` operands
 * A word: { s, dyn, subs, ps }. `s` is the static text with U+0000 where an expansion stands.
 * `subs` lists nested scripts: { kind: 'cmd' | 'in' | 'out', seq }. `ps` is set for `<(...)`.
 * A redirect: { op, fd, target, doc }. op is one of 'in', 'here', 'heredoc', 'rw', 'indup', 'out'.
 */
import { parse as unbashParse } from 'unbash';
import { parseInWorker, FAST_MAX_LENGTH, FAST_MAX_OPENERS, WORKER_DEADLINE_MS } from './timed-parse.js';

export const MAX_TEXT_LENGTH = 65536;
export const MAX_OPENERS = 256;

export class SyntaxFail extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.code = code;
  }
}
const unhandled = (what) => new SyntaxFail('unhandled', what);

// Fields that each node type may hold. A field that is not listed is a node shape that this
// module has never seen, so the read fails closed (condition 1).
const BASE = ['type', 'pos', 'end', 'text'];
const KEYS = {
  Script: ['shebang', 'commands', 'source', 'errors'],
  Statement: ['command', 'background'],
  CompoundList: ['commands'],
  AndOr: ['commands', 'operators'],
  Pipeline: ['prefixes', 'commands', 'operators'],
  Time: ['keywordEnd', 'posix', 'endOfOptions'],
  Negation: [],
  Command: ['name', 'prefix', 'suffix', 'args', 'redirects'],
  Redirected: ['command', 'redirects'],
  If: ['clause', 'then', 'elif', 'else'],
  Elif: ['clause', 'then'],
  For: ['name', 'wordlist', 'body'],
  Select: ['name', 'wordlist', 'body'],
  While: ['kind', 'clause', 'body'],
  Function: ['name', 'body'],
  Subshell: ['body'],
  BraceGroup: ['body'],
  Case: ['word', 'items'],
  CaseItem: ['pattern', 'body', 'terminator'],
  Coproc: ['name', 'body'],
  ArithmeticFor: ['initialize', 'test', 'update', 'body'],
  ArithmeticCommand: ['expression', 'body'],
  TestCommand: ['expression'],
  TestUnary: ['operator', 'operand'],
  TestBinary: ['operator', 'left', 'right'],
  TestLogical: ['operator', 'operands'],
  TestNot: ['negations', 'operand'],
  TestGroup: ['expression'],
  Word: ['value', 'parts'],
  Literal: ['value'],
  Glob: ['kind', 'value', 'parts'],
  SingleQuoted: ['value'],
  DoubleQuoted: ['parts'],
  AnsiCQuoted: ['value'],
  LocaleString: ['parts'],
  SimpleExpansion: [],
  ParameterExpansion: ['parameter', 'parameterPos', 'parameterEnd', 'prefix', 'index', 'operation'],
  CommandExpansion: ['script'],
  ArithmeticExpansion: ['expression'],
  ProcessSubstitution: ['operator', 'script'],
  ExtendedGlob: ['operator', 'pattern', 'parts'],
  BraceExpansion: ['parts'],
  Default: ['operatorEnd', 'operator', 'operand'],
  Remove: ['operatorEnd', 'operator', 'operand'],
  Replace: ['operatorEnd', 'operator', 'pattern', 'replacement'],
  Slice: ['operatorEnd', 'operator', 'offset', 'length'],
  CaseModification: ['operatorEnd', 'operator', 'operand'],
  Transform: ['operatorEnd', 'operator', 'operand'],
  Names: ['operatorEnd', 'operator'],
  ArithmeticBinary: ['operator', 'left', 'right'],
  ArithmeticUnary: ['operator', 'operand', 'prefix'],
  ArithmeticTernary: ['test', 'consequent', 'alternate'],
  ArithmeticGroup: ['expression'],
  ArithmeticWord: ['value', 'parts'],
  ArithmeticCommandExpansion: ['script'],
  Assignment: ['name', 'value', 'append', 'index'],
  ArrayValue: ['elements'],
  Redirect: ['operator', 'descriptor', 'target'],
  HereString: ['operator', 'descriptor', 'target'],
  HereDoc: ['operator', 'descriptor', 'delimiter', 'body', 'closing'],
  HereDocDelimiter: ['value', 'quoted'],
  HereDocBody: ['parts'],
  FileDescriptor: ['value'],
  FileDescriptorVariable: ['name'],
};
const KEYSETS = Object.fromEntries(Object.entries(KEYS).map(([k, v]) => [k, new Set([...BASE, ...v])]));
// `closing` has no type of its own: it holds positions only.

function check(node, type = node?.type) {
  const allowed = KEYSETS[type];
  if (!allowed) throw unhandled(`node type ${type}`);
  for (const key of Object.keys(node)) if (!allowed.has(key)) throw unhandled(`field ${type}.${key}`);
}

const seq = (items) => ({ t: 'seq', items });
const newWord = () => ({ s: '', dyn: false, subs: [], ps: null });

// A nested script: it must carry no parse error, and its commands become a `seq`.
export function scriptSeq(script) {
  if (!script) throw new SyntaxFail('parse-error', 'a substitution holds no script');
  check(script, 'Script');
  if (script.errors?.length) throw new SyntaxFail('parse-error', script.errors[0].message);
  return seq(script.commands.map(statement));
}

function statement(st) {
  check(st);
  return commandNode(st.command);
}

function commandNode(n) {
  switch (n.type) {
    case 'AndOr':
      check(n);
      return seq(n.commands.map(commandNode));
    case 'Pipeline': {
      check(n);
      for (const p of n.prefixes) check(p);
      const stages = n.commands.map(commandNode);
      return stages.length === 1 ? stages[0] : { t: 'pipe', stages };
    }
    case 'Command':
      return simple(n);
    case 'Redirected': {
      check(n);
      const inner = commandNode(n.command);
      inner.redirs = [...(inner.redirs ?? []), ...n.redirects.map(redirect)];
      return inner;
    }
    case 'Subshell':
    case 'BraceGroup':
      check(n);
      return { t: 'group', body: list(n.body), redirs: [] };
    case 'If': {
      check(n);
      const blocks = [list(n.clause), list(n.then)];
      for (const e of n.elif) {
        check(e);
        blocks.push(list(e.clause), list(e.then));
      }
      if (n.else) blocks.push(list(n.else));
      return { t: 'if', blocks, redirs: [] };
    }
    case 'While':
      check(n);
      return { t: 'loop', head: [], cond: list(n.clause), body: list(n.body), redirs: [] };
    case 'For':
    case 'Select':
      check(n);
      return { t: 'loop', head: [wordOf(n.name), ...(n.wordlist ?? []).map(wordOf)], cond: null, body: list(n.body), redirs: [] };
    case 'ArithmeticFor':
      check(n);
      return { t: 'loop', head: [n.initialize, n.test, n.update].filter(Boolean).flatMap(arith), cond: null, body: list(n.body), redirs: [] };
    case 'Case': {
      check(n);
      const items = n.items.map((it) => {
        check(it);
        return { pats: it.pattern.map(wordOf), body: list(it.body) };
      });
      return { t: 'case', word: wordOf(n.word), items, redirs: [] };
    }
    case 'Function':
      check(n);
      wordOf(n.name);
      return { t: 'fn', body: n.body.type === 'CompoundList' ? seq([list(n.body)]) : commandNode(n.body) };
    case 'Coproc':
      check(n);
      if (n.name) wordOf(n.name);
      return { t: 'coproc', body: n.body.type === 'CompoundList' ? list(n.body) : commandNode(n.body) };
    case 'TestCommand':
      check(n);
      return { t: 'exprs', words: testWords(n.expression), redirs: [] };
    case 'ArithmeticCommand':
      check(n);
      return { t: 'exprs', words: n.expression ? arith(n.expression) : [], redirs: [] };
    default:
      throw unhandled(`command type ${n.type}`);
  }
}

function list(l) {
  check(l);
  return seq(l.commands.map(statement));
}

function simple(n) {
  check(n);
  const assigns = [];
  const redirs = [];
  const words = [];
  const take = (items, isPrefix) => {
    for (const x of items) {
      if (x.type === 'Assignment') {
        const w = assignWord(x);
        if (isPrefix) assigns.push({ name: x.name, word: w, append: !!x.append });
        else words.push(w);
      } else if (x.type === 'Redirect' || x.type === 'HereString' || x.type === 'HereDoc') redirs.push(redirect(x));
      else words.push(wordOf(x));
    }
  };
  take(n.prefix, true);
  if (n.name) words.push(wordOf(n.name));
  take(n.suffix, false);
  return { t: 'cmd', assigns, words, redirs };
}

// `name=value` as a prefix assignment or as an argument (`declare -a x=(a b)`).
function assignWord(a) {
  check(a);
  const w = newWord();
  if (a.index) {
    const iw = wordOf(a.index);
    w.subs.push(...iw.subs);
  }
  if (a.value.type === 'ArrayValue') {
    check(a.value);
    w.dyn = true;
    for (const e of a.value.elements) w.subs.push(...wordOf(e).subs);
    w.s = `${a.name}=\u0000`;
  } else {
    const v = wordOf(a.value);
    w.subs.push(...v.subs);
    w.ps = v.ps;
    w.dyn = v.dyn;
    w.s = `${a.name}=${v.s}`;
    w.value = v.s;
  }
  w.value ??= '\u0000';
  return w;
}

function redirect(r) {
  check(r);
  let fd = null;
  if (r.descriptor) {
    check(r.descriptor);
    fd = r.descriptor.type === 'FileDescriptor' ? r.descriptor.value : 'var';
  }
  const target = r.target ? wordOf(r.target) : null;
  if (r.type === 'HereString') return { op: 'here', fd, target, doc: null };
  if (r.type === 'HereDoc') {
    check(r.delimiter);
    check(r.body);
    const quoted = r.delimiter.quoted;
    const strip = r.operator === '<<-';
    let body = r.body.text;
    if (strip) body = body.replace(/^\t+/gm, '');
    const doc = { quoted, body, subs: [] };
    // an unquoted body is expanded, so a substitution in it runs
    if (!quoted && r.body.parts) for (const p of r.body.parts) partInto(newWord(), p, doc);
    return { op: 'heredoc', fd, target: null, doc };
  }
  switch (r.operator) {
    case '<':
      return { op: 'in', fd, target, doc: null };
    case '<>':
      return { op: 'rw', fd, target, doc: null };
    case '<&':
      return { op: 'indup', fd, target, doc: null };
    case '>':
    case '>>':
    case '>|':
    case '&>':
    case '&>>':
    case '>&':
      return { op: 'out', fd, target, doc: null };
    default:
      throw unhandled(`redirect operator ${r.operator}`);
  }
}

function testWords(e) {
  check(e);
  switch (e.type) {
    case 'TestUnary':
      return [wordOf(e.operand)];
    case 'TestBinary':
      return [wordOf(e.left), wordOf(e.right)];
    case 'TestLogical':
      return e.operands.flatMap(testWords);
    case 'TestNot':
      return testWords(e.operand);
    case 'TestGroup':
      return testWords(e.expression);
    default:
      throw unhandled(`test expression ${e.type}`);
  }
}

// The words of an arithmetic expression. A command substitution inside it runs.
function arith(e) {
  check(e);
  switch (e.type) {
    case 'ArithmeticBinary':
      return [...arith(e.left), ...arith(e.right)];
    case 'ArithmeticUnary':
      return arith(e.operand);
    case 'ArithmeticTernary':
      return [...arith(e.test), ...arith(e.consequent), ...arith(e.alternate)];
    case 'ArithmeticGroup':
      return arith(e.expression);
    case 'ArithmeticWord': {
      const w = newWord();
      for (const p of e.parts ?? []) partInto(w, p);
      return [w];
    }
    case 'ArithmeticCommandExpansion': {
      const w = newWord();
      w.dyn = true;
      w.subs.push({ kind: 'cmd', seq: scriptSeq(e.script) });
      return [w];
    }
    default:
      throw unhandled(`arithmetic node ${e.type}`);
  }
}

export function wordOf(word) {
  check(word, 'Word');
  const w = newWord();
  if (!word.parts) {
    // A plain word holds no expansion. When its text still shows an unescaped `$(`, `${`, `$'`,
    // backtick or `<(`, the parser and bash disagree (for example `x=(a $(cmd))\172`), so the
    // read fails closed.
    if (/(^|[^\\])(\\\\)*(`|\$[({'"]|[<>]\()/.test(word.text)) throw new SyntaxFail('unhandled', `an expansion that the parser did not read in ${JSON.stringify(word.text)}`);
    w.s = word.value;
    return w;
  }
  for (const p of word.parts) partInto(w, p);
  return w;
}

// $'...' text that the decode of the parser may not give bash's bytes: a byte above 0x7f
// (a JavaScript string holds code points) or a backslash before a newline (bash keeps both).
const lossy = (p) => [...p.value].some((ch) => ch.codePointAt(0) > 0x7f) || p.text.includes('\\\n');

function partInto(w, p, doc = null) {
  // `doc` collects the substitutions of an unquoted here-doc body instead of a word
  const target = doc ?? w;
  switch (p.type) {
    case 'Literal':
      check(p);
      w.s += p.value;
      return;
    case 'Glob':
      check(p);
      w.s += p.text;
      for (const q of p.parts ?? []) partInto(w, q, doc);
      return;
    case 'ExtendedGlob':
    case 'BraceExpansion':
      check(p);
      w.s += p.text;
      if (p.type === 'BraceExpansion') {
        w.dyn = true; // `{a,b}` expands to several words
        w.brace = true;
      }
      for (const q of p.parts ?? []) partInto(w, q, doc);
      return;
    case 'SingleQuoted':
      check(p);
      w.s += p.value;
      return;
    case 'AnsiCQuoted':
      check(p);
      w.s += p.value;
      if (lossy(p)) w.dyn = true;
      return;
    case 'DoubleQuoted':
    case 'LocaleString':
      check(p);
      for (const q of p.parts) partInto(w, q, doc);
      return;
    case 'SimpleExpansion':
      check(p);
      w.dyn = true;
      w.s += '$';
      return;
    case 'ParameterExpansion':
      check(p);
      w.dyn = true;
      w.s += '$';
      if (p.index) target.subs.push(...wordOf(p.index).subs);
      if (p.operation) for (const o of operands(p.operation)) target.subs.push(...wordOf(o).subs);
      return;
    case 'CommandExpansion':
      check(p);
      w.dyn = true;
      w.s += '\u0000';
      target.subs.push({ kind: 'cmd', seq: scriptSeq(p.script) });
      return;
    case 'ArithmeticExpansion':
      check(p);
      w.dyn = true;
      w.s += '\u0000';
      if (p.expression) for (const x of arith(p.expression)) target.subs.push(...x.subs);
      return;
    case 'ProcessSubstitution': {
      check(p);
      if (p.operator !== '<' && p.operator !== '>') throw unhandled(`process substitution ${p.operator}`);
      w.dyn = true;
      w.s += p.operator === '<' ? '/dev/fd/ps' : '/dev/fd/ps';
      const sub = { kind: p.operator === '<' ? 'in' : 'out', seq: scriptSeq(p.script) };
      target.subs.push(sub);
      if (p.operator === '<') w.ps = sub;
      return;
    }
    default:
      throw unhandled(`word part ${p.type}`);
  }
}

function operands(op) {
  check(op);
  switch (op.type) {
    case 'Default':
    case 'Remove':
    case 'Transform':
      return [op.operand];
    case 'CaseModification':
      return op.operand ? [op.operand] : [];
    case 'Replace':
      return [op.pattern, op.replacement];
    case 'Slice':
      return op.length ? [op.offset, op.length] : [op.offset];
    case 'Names':
      return [];
    default:
      throw unhandled(`parameter operation ${op.type}`);
  }
}

const DEFAULT_LIMITS = { text: MAX_TEXT_LENGTH, openers: MAX_OPENERS, timed: true };
const countOpeners = (text) => (text.match(/[$<>]\(|(?<!<)<<(?!<)/g) ?? []).length;

/** The parse without the time bound. The worker of `timed-parse.js` runs it. Throws SyntaxFail. */
export function readSyntaxCore(text, limits = DEFAULT_LIMITS, openers = countOpeners(text)) {
  if (text.length > limits.text) throw new SyntaxFail('too-long', `${text.length} characters`);
  if (openers > limits.openers) throw new SyntaxFail('too-long', `${openers} substitution openers ($( <( >(, <<)`);
  let root;
  try {
    root = unbashParse(text);
  } catch (e) {
    throw new SyntaxFail('parse-error', e.message);
  }
  return scriptSeq(root);
}

/**
 * Parse `text` into own node types. Throws SyntaxFail. The caps are cheap pre-filters. A text
 * that is long or holds many openers is parsed first in a worker under a deadline, because the
 * time of the parser grows faster than the size of the text (AgDR-0005, addendum 5).
 */
export function readSyntax(text, limits = DEFAULT_LIMITS) {
  const openers = countOpeners(text);
  // the caps are checked first, so a text over a cap never reaches a worker
  if (text.length > limits.text) throw new SyntaxFail('too-long', `${text.length} characters`);
  if (openers > limits.openers) throw new SyntaxFail('too-long', `${openers} substitution openers ($( <( >(, <<)`);
  if (limits.timed !== false && (text.length > FAST_MAX_LENGTH || openers > FAST_MAX_OPENERS)) {
    const r = parseInWorker(text);
    if (r.timeout) throw new SyntaxFail('timeout', `the parse took more than ${WORKER_DEADLINE_MS} ms`);
    if (r.error) throw new SyntaxFail(r.error.code, r.error.message);
    return r.tree;
  }
  return readSyntaxCore(text, limits, openers);
}
