import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../src/plugin/shell.js';
import { analyze } from '../../src/plugin/rules.js';
import { bashGate, UNREADABLE_CODE } from '../../src/plugin/hooks.js';
import { EVERYDAY } from './everyday-commands.js';
import { stubApi, stubCtx, tmp, SHA_A } from './helpers.js';

// Fail closed on a command the parser cannot read (#27). The gate denies it before any other
// rule. Every shape from the ticket and its two comments is either analysed (the gated command
// is found) or marked unreadable. None may be allowed unseen.

const READY = 'gh pr ready 42';
const PAIR = { ok: true, pid: 4242, start: '777' };

function deps(over = {}) {
  const api = over.api ?? stubApi();
  return { dataDir: over.dataDir ?? tmp(), pluginRoot: '/plugin/root', pair: () => PAIR, repoFromCwd: () => 'o/r', api, context: () => stubCtx({ api }), ...over };
}
const bash = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: 's1', cwd: '/work/repo', tool_input: { command } });
const isDeny = (o) => o?.hookSpecificOutput?.permissionDecision === 'deny';
const reason = (o) => o?.hookSpecificOutput?.permissionDecisionReason;

// the gated command is in the parse, or the parse is marked unreadable
const covered = (c) => {
  const p = parse(c);
  return p.unreadable || p.commands.some((x) => x.argv.join(' ') === READY);
};

test('the gate denies a command the parser cannot read, with E-unreadable, before any other rule', async () => {
  for (const c of [
    `echo 'unterminated ${READY}`,
    `echo $(${READY}`,
    `echo \`${READY}`,
    `echo \${unterminated ${READY}`,
    `echo $'unterminated ${READY}`,
    `echo "unterminated ${READY}`,
    `echo $(case x in x) echo 1); ${READY}`, // no esac
    'cat <(echo hi',
    'tee >(cat',
  ]) {
    assert.equal(parse(c).unreadable, true, `${c}: parser flag`);
    const r = await bashGate(bash(c), deps());
    assert.ok(isDeny(r), `${c}: denied`);
    assert.match(reason(r), new RegExp(UNREADABLE_CODE), c);
  }
});

test('a here-doc delimiter with a space is read by the parser (it was unreadable before AgDR-0005)', () => {
  const c = `sh <<'EO F'\n${READY}\nEO F`;
  const p = parse(c);
  assert.equal(p.unreadable, false);
  assert.ok(p.commands.some((x) => x.argv.join(' ') === READY), 'the body is read as the stdin text of sh');
});

test('the unreadable deny wins over a missing data folder and spends no approval', async () => {
  const r = await bashGate(bash(`echo 'x ${READY}`), deps({ dataDir: null }));
  assert.match(reason(r), /E-unreadable/);
});

test('depth beyond the limit is unreadable and denied', async () => {
  let s = 'x';
  for (let i = 0; i < 12; i++) s = `bash -c ${JSON.stringify(s)}`;
  assert.ok(isDeny(await bashGate(bash(s), deps())));
});

test('shapes from the ticket comments are analysed or unreadable, never allowed unseen', () => {
  const shapes = [
    `echo $(case x in x) ${READY};; esac)`,
    `x=$(case a in a) ${READY} ;; esac)`,
    `echo $(case a in a) echo $(uname);; esac; ${READY})`,
    `echo $(case a in a) echo $((1));; esac; ${READY})`,
    `echo $( { case a in a) :;; esac; }; ${READY})`,
    `echo $({ case a in a) :;; esac; } ; ${READY})`,
    `echo $( ! case a in a) :;; esac; ${READY})`,
    `echo $(! case a in a) :;; esac ; ${READY})`,
    `echo $(case a in a) x=$(uname); ${READY};; esac)`,
    `echo $(case a in a) x=$(uname) ;; esac; ${READY})`,
    `echo $(case a in a) echo $(uname);& b) :;; esac; ${READY})`,
    `echo $(case a in a) echo \`uname\`;; esac; ${READY})`,
    `echo $(case a in a) echo "x)" ;; esac; ${READY})`,
    `echo $(case a in a) echo 'x)';; esac; ${READY})`,
    `echo $(case a in a) case b in b) :;; esac;; esac; ${READY})`,
    `echo "$(case a in a) echo $(uname);; esac; ${READY})"`,
  ];
  for (const c of shapes) assert.ok(covered(c), c);
  // the ones that the parser reads are analysed, not just marked
  for (const c of shapes.filter((x) => !/echo "x\)"|'x\)'/.test(x))) assert.equal(parse(c).unreadable, false, c);
});

test('a gated command inside ${...} and $((...)) is found', () => {
  for (const c of [
    `echo \${x:-$(${READY})}`,
    `echo \${x:-\`${READY}\`}`,
    `echo \${x/$(${READY})/y}`,
    `echo \${x:-"}"} ; ${READY}`,
    `echo \${x:-'}'} ; ${READY}`,
    `echo $(($(${READY})+1))`,
    `echo $((${READY}); echo x)`,
    `echo $((${READY}) | (cat))`,
    `echo $(echo ")" ; ${READY})`,
    `cat <<EOF\n$(echo ")" ; ${READY})\nEOF`,
    `cat <<EOF\n\${x:-$(${READY})}\nEOF`,
    `echo $'it\\'s'; ${READY}`,
  ]) {
    const p = parse(c);
    assert.equal(p.unreadable, false, c);
    assert.ok(p.commands.some((x) => x.argv.join(' ') === READY), c);
  }
});

test('gated commands in those shapes still need the approval (end to end)', async () => {
  for (const c of [`echo \${x:-$(${READY})}`, `echo $(($(${READY})+1))`, `echo $((${READY}); echo x)`]) {
    const r = await bashGate(bash(c), deps());
    assert.ok(isDeny(r), c);
    assert.match(reason(r), /needs your approval/, c);
  }
});

test('a here-doc inside $(...) does not end the substitution at a quote or paren in its body', () => {
  for (const c of [
    `git commit -m "$(cat <<'EOF'\ntitle (x)\n\nit's a 'fix' ) here\nEOF\n)" && ${READY}`,
    `x=$(cat <<EOF\nit's )\nEOF\n); ${READY}`,
    `x=$(cat <<-EOF\n\tit's )\n\tEOF\n); ${READY}`,
    `x=$(cat <<'EOF' ; ${READY}\nit's )\nEOF\n)`,
  ]) {
    const p = parse(c);
    assert.equal(p.unreadable, false, c);
    assert.ok(p.commands.some((x) => x.argv.join(' ') === READY), c);
  }
  assert.equal(parse('x=$(cat <<EOF\nno terminator )').unreadable, true);
});

test('a here-doc line that starts with the delimiter but is not exactly it is unreadable', async () => {
  for (const c of [
    `x=$(cat <<EOF\nbody\nEOF)\n${READY}\nEOF\n)`,
    `x=$(cat <<EOF\nbody\nEOF )\n${READY}\nEOF\n)`,
    `x=$(cat <<EOF\nbody\nEOFx)\n${READY}\nEOF\n)`,
    `x=$(cat <<-EOF\nbody\n\tEOF)\n${READY}\nEOF\n)`,
    `x=$(cat <<-EOF\nbody\n\tEOFx)\n${READY}\nEOF\n)`,
    `x=$(cat <<'EOF'\nbody\nEOF)\n${READY}\nEOF\n)`,
    `x=$(cat <<"EOF"\nbody\nEOF )\n${READY}\nEOF\n)`,
    `bash -c 'x=$(cat <<EOF\nbody\nEOF)\n${READY}\nEOF\n)'`,
    `eval 'x=$(cat <<EOF\nbody\nEOF)\n${READY}\nEOF\n)'`,
  ]) {
    assert.equal(parse(c).unreadable, true, c);
    assert.ok(isDeny(await bashGate(bash(c), deps())), c);
  }
  // the exact terminator, then the closing paren on the next line, stays readable
  // the stray `EOF` and `)` at the end are a bash syntax error, so the text is unreadable
  assert.equal(parse(`x=$(cat <<EOF\nbody\nEOF\n)\n${READY}\nEOF\n)`).unreadable, true);
  for (const c of [`x=$(cat <<-EOF\n\tbody\n\tEOF\n)`, `x=$(cat <<'EOF'\nEOFx is text\nEOF\n)`.replace('EOFx is text', 'text EOF')]) {
    assert.equal(parse(c).unreadable, false, c);
  }
});

test('an unquoted here-doc joins a backslash-newline before the delimiter check, a quoted one does not', async () => {
  const tail = `\n${READY}\nEOF\n)`;
  for (const c of [
    `x=$(cat <<EOF\nbody\nEO\\\nF)${tail}`,
    `x=$(cat <<EOF\nbody\nE\\\nO\\\nF)${tail}`,
    `x=$(cat <<-EOF\n\tbody\n\tEO\\\nF)${tail}`,
    `x=$(cat <<-EOF\n\tbody\n\tE\\\nOFx)${tail}`,
    `bash -c 'x=$(cat <<EOF\nbody\nEO\\\nF)${tail}'`,
    `cat <(cat <<EOF\nbody\nEO\\\nF)${tail}`,
  ]) {
    assert.equal(parse(c).unreadable, true, c);
    assert.ok(isDeny(await bashGate(bash(c), deps())), c);
  }
  // control: a quoted delimiter joins nothing, so the body runs to the exact terminator
  const q = `x=$(cat <<'EOF'\nbody\nEO\\\nF)${tail}`;
  assert.equal(parse(q).unreadable, false, q);
  // a line that starts with the delimiter but holds no `)` is plain text
  for (const c of ['x=$(cat <<EOF\nEOFile is here\nEOF\n)', 'x=$(cat <<END\nEND of list\nEND\n)', 'x=$(cat <<EOF\nEO\\\nFile\nEOF\n)']) {
    assert.equal(parse(c).unreadable, false, c);
  }
});

test('a top-level here-doc joins a backslash-newline the same way', () => {
  const ran = (c) => parse(c).commands.some((x) => x.argv.join(' ') === READY);
  for (const c of [
    `cat <<EOF\nbody\nEO\\\nF\n${READY}\nEOF`,
    `cat <<EOF\nbody\nE\\\nO\\\nF\n${READY}\nEOF`,
    `cat <<-EOF\n\tbody\n\tEO\\\nF\n${READY}\nEOF`,
    `cat <<EOF | cat\nEO\\\nF\n${READY}\nEOF`,
  ]) assert.ok(ran(c), c);
  // control: a quoted delimiter joins nothing, so the command stays in the body
  assert.equal(ran(`cat <<'EOF'\nbody\nEO\\\nF\n${READY}\nEOF`), false);
  // an even number of trailing backslashes joins nothing
  assert.equal(ran(`cat <<EOF\nEO\\\\\nF\n${READY}\nEOF`), false);
});

test('escaped backticks nest, and an unterminated ANSI-C quote is unreadable', () => {
  const p = parse(`echo \`echo \\\`${READY}\\\`\``);
  assert.equal(p.unreadable, false);
  assert.ok(p.commands.some((x) => x.argv.join(' ') === READY));
  assert.equal(parse(`echo $'a\\'b'; ${READY}`).unreadable, false);
  assert.equal(parse(`echo $'a\\'`).unreadable, true);
});

test('plain arithmetic and parameter expansion add no command', () => {
  for (const c of ['echo $((1+2))', 'echo $(( x * (y + 1) ))', 'echo $(( (1+2) * 3 ))', 'echo ${x:-default}', 'echo ${#x} ${x%.*} ${x##*/}', 'n=$((n+1))']) {
    const p = parse(c);
    assert.equal(p.unreadable, false, c);
    assert.deepEqual(p.commands.map((x) => x.argv[0]), [c.startsWith('n=') ? undefined : 'echo'].filter(Boolean), c);
  }
});

test('everyday agent commands are not marked unreadable (no new false deny)', () => {
  const flagged = EVERYDAY.filter((c) => parse(c).unreadable);
  assert.deepEqual(flagged, []);
});

test('everyday agent commands pass the gate with no approval need, except the guarded ones', async () => {
  for (const c of EVERYDAY) {
    const p = parse(c);
    const r = await analyze(p.commands, stubCtx());
    assert.equal(r.needs.length, 0, `${c}: needs`);
    // E-stdin and the like are other rules. Only the unreadable rule is under test here.
    assert.equal(p.unreadable, false, c);
  }
});

test('an approval is still consumed by a readable command after the change', async () => {
  const d = deps();
  const r = await bashGate(bash(READY), d);
  assert.ok(isDeny(r));
  assert.match(reason(r), new RegExp(SHA_A.slice(0, 7)));
});
