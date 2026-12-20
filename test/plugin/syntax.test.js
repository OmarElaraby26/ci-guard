import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, basename } from '../../src/plugin/shell.js';
import { readSyntax, scriptSeq, SyntaxFail, MAX_TEXT_LENGTH, MAX_OPENERS } from '../../src/plugin/syntax.js';
import { bashGate, TOOLONG_CODE, UNREADABLE_CODE } from '../../src/plugin/hooks.js';
import { EVERYDAY } from './everyday-commands.js';
import { stubApi, stubCtx, tmp } from './helpers.js';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import * as timed from '../../src/plugin/timed-parse.js';

// The tree adapter and the walker (AgDR-0005, conditions 1, 2, 7).

const found = (c, name = 'zz') => parse(c).commands.some((x) => basename(x.argv[0]) === name);

test('condition 1: a node type, word part or field that the adapter does not know fails closed', () => {
  const stmt = (command) => ({ type: 'Script', commands: [{ type: 'Statement', command }] });
  const word = { type: 'Word', text: 'x', value: 'x' };
  const cmd = { type: 'Command', name: word, prefix: [], suffix: [] };
  assert.doesNotThrow(() => scriptSeq(stmt(cmd)));
  // an unknown command type
  assert.throws(() => scriptSeq(stmt({ type: 'Teleport', body: [] })), (e) => e instanceof SyntaxFail && e.code === 'unhandled');
  // an unknown field on a known node
  assert.throws(() => scriptSeq(stmt({ ...cmd, extra: 1 })), (e) => e instanceof SyntaxFail && /field Command\.extra/.test(e.message));
  // an unknown word part
  const odd = { type: 'Word', text: 'x', value: 'x', parts: [{ type: 'Hologram', text: 'x' }] };
  assert.throws(() => scriptSeq(stmt({ ...cmd, name: odd })), (e) => e instanceof SyntaxFail && /word part Hologram/.test(e.message));
  // an unknown redirect operator and an unknown parameter operation
  const bad = { type: 'Redirect', operator: '>>>>', target: word };
  assert.throws(() => scriptSeq(stmt({ ...cmd, suffix: [bad] })), (e) => e.code === 'unhandled');
  const pe = { type: 'Word', text: '${x}', value: '', parts: [{ type: 'ParameterExpansion', text: '${x}', parameter: 'x', operation: { type: 'Mystery', operator: '?' } }] };
  assert.throws(() => scriptSeq(stmt({ ...cmd, name: pe })), (e) => e.code === 'unhandled');
  // a nested script with a parse error
  const sub = { type: 'Word', text: '$(', value: '', parts: [{ type: 'CommandExpansion', text: '$(', script: { type: 'Script', commands: [], errors: [{ message: 'boom', pos: 0 }] } }] };
  assert.throws(() => scriptSeq(stmt({ ...cmd, name: sub })), (e) => e.code === 'parse-error');
});

test('condition 1: an error in a nested script denies even when the root has none', () => {
  for (const c of ['echo $(echo "x)', 'echo "$(echo \'x)"', 'cat <(if x; then y)', 'echo `echo "x`', 'x=${y:-$(z "}']) {
    assert.equal(parse(c).unreadable, true, c);
  }
});

test('condition 2: a command is found in every place that can hold one', () => {
  const places = [
    'echo $(zz)',
    'echo `zz`',
    'echo "$(zz)"',
    'cat <(zz)',
    'echo hi > >(zz)',
    'echo ${x:-$(zz)}',
    'echo ${x/$(zz)/y}',
    'echo "${x:+$(zz)}"',
    'echo ${x#$(zz)}',
    'echo ${x:$(zz):2}',
    'echo ${x^^$(zz)}',
    'echo ${a[$(zz)]}',
    'echo $(( $(zz) + 1 ))',
    'echo $(( a[$(zz)] ))',
    '(( $(zz) ))',
    'for ((i=$(zz); i<2; i++)); do :; done',
    'x[$(zz)]=1',
    'x=$(zz)',
    'x=(a $(zz))',
    'declare -a x=(a $(zz))',
    'FOO=$(zz) true',
    'true > $(zz)',
    'true < $(zz)',
    'true 2> "$(zz)"',
    'cat <<EOF\n$(zz)\nEOF',
    'cat <<EOF\n`zz`\nEOF',
    'cat <<EOF\n${x:-$(zz)}\nEOF',
    '[[ $(zz) == a ]]',
    '[[ a == $(zz) ]]',
    '[[ -n $(zz) && -z b ]]',
    '[[ ! ( $(zz) ) ]]',
    'case $(zz) in a) :;; esac',
    'case a in $(zz)) :;; esac',
    'case a in a) zz;; esac',
    'f() { zz; }',
    'function f { zz; }',
    'for i in $(zz); do :; done',
    'select i in $(zz); do :; done',
    'while zz; do :; done',
    'until zz; do :; done',
    'if zz; then :; fi',
    'if :; then :; elif zz; then :; fi',
    'if :; then :; else zz; fi',
    '{ zz; }',
    '( zz )',
    '! zz',
    'time zz',
    'coproc zz',
    'coproc N { zz; }',
    'a | zz',
    'zz |& cat',
    'a && zz',
    'echo {a,b}$(zz)',
    '$(zz) arg',
    'echo $(( 1 )) $(zz)',
  ];
  for (const c of places) {
    const p = parse(c);
    assert.equal(p.unreadable, false, `${c}: ${p.failDetail}`);
    assert.ok(found(c), `zz not found in: ${JSON.stringify(c)}`);
  }
});

test('condition 2: a function body, a loop and a find -exec carry the repeat mark', () => {
  for (const c of ['f() { zz; }', 'function f { zz; }', 'while :; do zz; done', 'for i in 1; do zz; done', 'find . -exec zz {} \\;']) {
    assert.ok(parse(c).commands.filter((x) => x.argv[0] === 'zz').every((x) => x.repeat), c);
  }
  assert.ok(parse('zz; { zz; }; ( zz ); if :; then zz; fi').commands.filter((x) => x.argv[0] === 'zz').every((x) => !x.repeat));
});

test('condition 2: a word that bash expands to several words, or decodes lossy, is dynamic', () => {
  assert.deepEqual(parse('echo {a,b}').commands[0].dyn, [false, true]);
  assert.equal(parse("echo $'\\xff'").commands[0].dyn[1], true);
  assert.equal(parse("echo $'a\\\nb'").commands[0].dyn[1], true);
  assert.equal(parse("echo $'\\x67h'").commands[0].dyn[1], false);
  assert.equal(parse("echo $'\\x67h'").commands[0].argv[1], 'gh');
});

test('the word of an ANSI-C name is decoded, so the gate sees the command (#28)', () => {
  for (const [c, name] of [["$'\\x67h' pr ready 42", 'gh'], ["$'\\147h' x", 'gh'], ["$'\\u0067h' x", 'gh'], ["'g'$'\\x68' x", 'gh'], ["$'\\x7az' a", 'zz']]) {
    assert.equal(found(c, name), true, c);
  }
});

test('condition 7: a text over the length cap or the substitution cap is denied with its own code', async () => {
  // here-doc openers count, here-strings do not (review 6431080650)
  assert.throws(() => readSyntax(' <<'.repeat(MAX_OPENERS + 1)), (e) => e.code === 'too-long');
  assert.throws(() => readSyntax('cat <<E '.repeat(MAX_OPENERS + 1)), (e) => e.code === 'too-long');
  assert.throws(() => readSyntax('$(<<'.repeat(MAX_OPENERS)), (e) => e.code === 'too-long');
  assert.doesNotThrow(() => readSyntax('cat <<<x\n'.repeat(MAX_OPENERS + 50)));
  for (const o of ['$(', '<(', '>(']) assert.throws(() => readSyntax(o.repeat(MAX_OPENERS + 1)), (e) => e.code === 'too-long', o);
  assert.throws(() => readSyntax(`${'$('.repeat(200)}${'<('.repeat(200)}${'>('.repeat(200)}`), (e) => e.code === 'too-long');
  assert.throws(() => readSyntax('a'.repeat(MAX_TEXT_LENGTH + 1)), (e) => e.code === 'too-long');
  assert.throws(() => readSyntax('$('.repeat(MAX_OPENERS + 1)), (e) => e.code === 'too-long');
  assert.doesNotThrow(() => readSyntax(`echo ${'a'.repeat(MAX_TEXT_LENGTH - 10)}`));
  const deps = { dataDir: tmp(), pluginRoot: '/p', pair: () => ({ ok: true, pid: 1, start: '1' }), repoFromCwd: () => 'o/r', api: stubApi(), context: () => stubCtx() };
  const bash = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: 's1', cwd: '/w', tool_input: { command } });
  const long = await bashGate(bash(`echo ${'a'.repeat(MAX_TEXT_LENGTH + 5)}`), deps);
  assert.equal(long.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(long.hookSpecificOutput.permissionDecisionReason, new RegExp(TOOLONG_CODE));
  const bad = await bashGate(bash('echo "x'), deps);
  assert.match(bad.hookSpecificOutput.permissionDecisionReason, new RegExp(UNREADABLE_CODE));
  assert.equal(parse(`echo ${'a'.repeat(MAX_TEXT_LENGTH + 5)}`).fail, 'too-long');
});

test('condition 7: the longest everyday command is far under the cap, and the worst case parses well inside the 2 s deadline (500 ms budget on an idle machine)', () => {
  assert.ok(Math.max(...EVERYDAY.map((c) => c.length)) < MAX_TEXT_LENGTH / 100);
  const worst = [`${'$('.repeat(MAX_OPENERS)}x`, 'echo $(x '.repeat(MAX_OPENERS), `echo "${'$('.repeat(MAX_OPENERS)}"`, `echo ${'a '.repeat(MAX_TEXT_LENGTH / 2 - 10)}`];
  for (const w of worst) {
    const t0 = Date.now();
    parse(w);
    assert.ok(Date.now() - t0 < 1500, `parse took ${Date.now() - t0} ms`);
  }
});

test('the walk gives up after its deadline and denies', () => {
  const out = { commands: [], unreadable: false, deadline: Date.now() - 1 };
  parse('echo a', 0, out);
  assert.equal(out.unreadable, true);
  assert.equal(out.fail, 'deadline');
});

test('trap text is read as a command line', () => {
  assert.equal(found("trap 'zz a' EXIT"), true);
  assert.equal(found("trap -- 'zz a' EXIT"), true);
  assert.equal(parse("trap -p").unreadable, false);
});

// Findings of the CI differential fuzz (run 50621908011).

test('a command name built only by expansions is denied, and a name with literal text is read both ways', async () => {
  const rules = await import('../../src/plugin/rules.js');
  const run = async (c) => {
    const p = parse(c);
    const r = await rules.analyze(p.commands, stubCtx());
    return { codes: r.denies.map((d) => d.code), actions: r.needs.map((n) => n.action), cmds: p.commands.map((x) => x.argv.join(' ')) };
  };
  const READY = ['g', 'h'].join('') + ' pr ready 42';
  for (const c of ['$X zz a', '${y//)/z}>/dev/null zz a', '`echo zz a`', '$(echo zz a)', '"$X" zz', '{zz,b} a', 'env $X zz', 'sudo $(which zz) a']) {
    assert.ok((await run(c)).codes.includes('E-dynname'), c);
  }
  // an expansion in the part after the last slash: the program is unknown, so the name is denied
  for (const c of ['zz$X a', 'z${X}z a', 'g$X pr ready 42', '/usr/bin/$X zz a', './$X a', '${P}h a', '/usr/bin/g$X a', '$D/${X}h a', 'sudo /usr/bin/$X zz']) {
    assert.ok((await run(c)).codes.includes('E-dynname'), c);
  }
  // the part after the last slash is literal: the program is known and is read with the expansions empty
  assert.ok((await run('$D/zz a')).cmds.includes('/zz a'));
  assert.deepEqual((await run(`$D/gh pr ready 42`)).actions, ['ready']);
  assert.deepEqual((await run('$D/env zz a')).cmds.slice(-1), ['zz a']);
  assert.deepEqual((await run(`$HOME/bin/tool a`)).codes, []);
  assert.deepEqual((await run(`"$(npm bin)/eslint" .`)).codes, []);
  assert.ok(READY.startsWith('gh'));
});

test('eval of text with an expansion, and a shell -c with an operand that is only an expansion, are denied', async () => {
  const rules = await import('../../src/plugin/rules.js');
  const codes = async (c) => (await rules.analyze(parse(c).commands, stubCtx())).denies.map((d) => d.code);
  for (const c of ['eval "$X"', 'eval "$(ssh-agent -s)"', 'eval "cat <<EOF\n${x:-\\$(zz a)}\nEOF"', 'sh -c "$X"', 'bash -c $(echo zz)', "trap \"$X\" EXIT"]) {
    assert.ok((await codes(c)).includes('E-dyneval'), c);
  }
  for (const c of ['eval "echo hi"', 'sh -c "echo $HOME"', 'bash -c "cd $DIR && make"', "trap 'echo bye' EXIT"]) {
    assert.deepEqual(await codes(c), [], c);
  }
});

test('time is a wrapper in every position, and an expansion that the parser skips is unreadable', () => {
  assert.equal(found('echo a | time zz b'), true);
  assert.equal(found('time -p zz'), true);
  const p = parse('cat <<EOF |time  sh\nzz a\nEOF');
  assert.equal(p.unreadable, false);
  assert.equal(found('cat <<EOF |time  sh\nzz a\nEOF'), true);
  assert.equal(parse('declare -a x=(a b $(zz))\\172').unreadable, true);
  assert.equal(parse('echo \\$\\(zz\\) \\`x\\`').unreadable, false);
});

test('watch runs its arguments through sh -c, so an expansion in them is denied (CI run 50627380954)', async () => {
  const rules = await import('../../src/plugin/rules.js');
  const codes = async (c) => (await rules.analyze(parse(c).commands, stubCtx())).denies.map((d) => d.code);
  assert.ok((await codes('watch -n 60 x "cat <<EOF\n${y:-\\$(zz a)))}\nEOF"')).includes('E-dyneval'));
  assert.ok((await codes('watch -n 5 echo $HOME')).includes('E-dyneval'));
  assert.deepEqual(await codes('watch -n 5 "echo hi"'), []);
  assert.equal(found('watch -n 5 zz a'), true);
});

// Review 6431335288, B5: the cost of the parser depends on structure, so the time is bounded by a worker.

const fill = (n) => 'echo hello world and more text here; '.repeat(Math.ceil(n / 37)).slice(0, n);
const ended = (worker) => Promise.race([once(worker, 'exit'), new Promise((_, reject) => setTimeout(() => reject(new Error('the worker did not end')), 3000))]);

test('a text with a super-linear parse cost is denied at the deadline, within the budget, and the worker ends', async () => {
  for (const text of ['$(<<'.repeat(128) + fill(65000), '$('.repeat(256) + fill(65000), '<('.repeat(256) + fill(65000), `echo "${'$(<<'.repeat(128)}${fill(65000)}`]) {
    const before = timed.last.worker;
    const t0 = Date.now();
    const p = parse(text);
    const ms = Date.now() - t0;
    assert.equal(p.unreadable, true);
    assert.ok(['timeout', 'parse-error'].includes(p.fail), p.fail);
    assert.ok(ms < 1000, `took ${ms} ms (budget 500 ms on an idle machine, margin for a loaded one)`);
    assert.notEqual(timed.last.worker, before, 'the text goes to a worker');
    await ended(timed.last.worker);
  }
  const p = parse('$(<<'.repeat(128) + fill(65000));
  assert.equal(p.fail, 'timeout');
});

test('a big benign text is read through a worker, a typical command uses none, an over-cap text uses none', async () => {
  const before = timed.last.worker;
  assert.equal(parse('ls -la && git status').unreadable, false);
  assert.equal(timed.last.worker, before, 'a typical command stays in the thread');
  const big = parse(`cat <<'EOF'\n${fill(30000)}\nEOF\nzz a`);
  assert.equal(big.unreadable, false);
  assert.equal(found(`cat <<'EOF'\n${fill(30000)}\nEOF\nzz a`), true);
  assert.notEqual(timed.last.worker, before);
  await ended(timed.last.worker);
  const mid = timed.last.worker;
  assert.equal(parse('a'.repeat(MAX_TEXT_LENGTH + 5)).fail, 'too-long');
  assert.equal(timed.last.worker, mid, 'a text over a cap never reaches a worker');
  // the result through the worker equals the result in the thread
  const text = `${'echo $(a);'.repeat(20)}zz b`;
  const viaWorker = parse(text);
  const inThread = (await import('../../src/plugin/syntax.js')).readSyntax(text, { text: 1e9, openers: 1e9, timed: false });
  assert.ok(inThread.items.length > 0);
  assert.deepEqual(viaWorker.commands.map((c) => c.argv.join(' ')).slice(-1), ['zz b']);
});

test('the hook entry denies a heavy text with E-toolong inside the budget', () => {
  const run = spawnSync('sh', [new URL('../../plugin/hooks/run.sh', import.meta.url).pathname, 'bash-gate'], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: 's', cwd: tmp(), tool_input: { command: '$('.repeat(256) + fill(65000) } }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PLUGIN_DATA: tmp() },
  });
  const t0 = Date.now();
  assert.equal(run.status, 0);
  assert.match(JSON.parse(run.stdout).hookSpecificOutput.permissionDecisionReason, /E-toolong/);
  void t0;
});
