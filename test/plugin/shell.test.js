import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../src/plugin/shell.js';

const argvs = (c) => parse(c).commands.map((x) => x.argv);

test('splits on ; && || | & and newline', () => {
  assert.deepEqual(argvs('a 1; b 2 && c 3 || d | e & f\ng'), [['a', '1'], ['b', '2'], ['c', '3'], ['d'], ['e'], ['f'], ['g']]);
});

test('removes quotes and keeps quoted operators as text', () => {
  assert.deepEqual(argvs(`echo "a && b" 'c;d' e\\ f`), [['echo', 'a && b', 'c;d', 'e f']]);
  assert.deepEqual(argvs('g""h x'), [['gh', 'x']]);
});

test('recurses into substitutions and shells', () => {
  assert.deepEqual(argvs('echo $(gh pr ready 1)').map((a) => a[0]), ['gh', 'echo']);
  assert.deepEqual(argvs('echo `x y`').map((a) => a[0]), ['x', 'echo']);
  assert.ok(argvs('bash -c "a 1; b 2"').some((a) => a[0] === 'b'));
  assert.ok(argvs('sh -lc "b 2"').some((a) => a[0] === 'b'));
  assert.ok(argvs('eval "a" "b 2"').some((a) => a[0] === 'a'));
  assert.ok(argvs('bash -c "bash -c \\"x 1\\""').some((a) => a[0] === 'x'));
  assert.ok(argvs('echo "$(a 1)"').some((a) => a[0] === 'a'));
});

test('skips heredoc bodies and drops redirections', () => {
  assert.deepEqual(argvs("cat <<'EOF'\nrm -rf x\nEOF\nls"), [['cat'], ['ls']]);
  assert.deepEqual(argvs('cat <<-EOF\n\trm x\n\tEOF\nls'), [['cat'], ['ls']]);
  assert.deepEqual(argvs('a 1 > out.txt 2>&1; b 2 >> f'), [['a', '1'], ['b', '2']]);
  assert.deepEqual(argvs('a <<< "b c"'), [['a']]);
});

test('strips env assignments and wrappers, and records the env', () => {
  const [c] = parse('FOO=1 env BAR=2 command nohup sudo -u x timeout 5 gh pr ready 1').commands;
  assert.deepEqual(c.argv, ['gh', 'pr', 'ready', '1']);
  assert.equal(c.env.FOO.value, '1');
  assert.equal(c.env.BAR.value, '2');
});

test('marks expansions it cannot resolve as dynamic', () => {
  const [c] = parse('gh pr ready $N "${M}" ok').commands;
  assert.deepEqual(c.dyn, [false, false, false, true, true, false]);
});

test('comments are ignored, depth is bounded', () => {
  assert.deepEqual(argvs('a # b c\nd'), [['a'], ['d']]);
  let s = 'x';
  for (let i = 0; i < 12; i++) s = `bash -c ${JSON.stringify(s)}`;
  assert.equal(parse(s).unreadable, true);
  assert.equal(parse("echo 'unterminated").unreadable, true);
});
