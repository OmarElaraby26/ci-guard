import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, copyFileSync, symlinkSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { spawnerPair, readProcLinux } from '../../src/plugin/procbind.js';
import { tmp } from './helpers.js';

const MODE = 'bash-gate';
const WRAP = `\${CLAUDE_PLUGIN_ROOT}/hooks/run.sh ${MODE}`;

// A stubbed process table: pid -> {ppid, start, argv}
function table(rows) {
  return (pid) => (rows[pid] ? { pid: Number(pid), ...rows[pid] } : null);
}
const chain = (over = {}) => ({
  100: { ppid: 1, start: '5000', argv: ['claude'] },
  101: { ppid: 100, start: '5100', argv: ['/bin/sh', '-c', WRAP] },
  102: { ppid: 101, start: '5101', argv: ['/bin/sh', '/p/hooks/run.sh', MODE] },
  103: { ppid: 102, start: '5102', argv: ['node', '/p/dist/index.cjs', MODE] },
  ...over,
});
const env = { CI_GUARD_RUNSH_PID: '102' };

test('T8 stub: the spawner of the sh -c wrapper is the identity, whatever it is named', () => {
  assert.deepEqual(spawnerPair({ selfPid: 103, env, read: table(chain()) }), { ok: true, pid: 100, start: '5000' });
  // a renamed binary and a node entry file give their own pair, never an ancestor's
  const nested = chain({
    100: { ppid: 90, start: '4000', argv: ['/tmp/renamed-tool', 'x'] },
    90: { ppid: 1, start: '3000', argv: ['claude'] },
  });
  assert.deepEqual(spawnerPair({ selfPid: 103, env, read: table(nested) }), { ok: true, pid: 100, start: '4000' });
  const viaNode = chain({ 100: { ppid: 90, start: '4001', argv: ['node', '/opt/claude/cli.js', '-p'] }, 90: { ppid: 1, start: '3000', argv: ['claude'] } });
  assert.equal(spawnerPair({ selfPid: 103, env, read: table(viaNode) }).pid, 100);
});

test('T8 stub: a reused pid with another start time is another identity', () => {
  const a = spawnerPair({ selfPid: 103, env, read: table(chain()) });
  const b = spawnerPair({ selfPid: 103, env, read: table(chain({ 100: { ppid: 1, start: '9999', argv: ['claude'] } })) });
  assert.equal(a.pid, b.pid);
  assert.notEqual(a.start, b.start);
});

test('T8 stub: any other chain shape fails closed', () => {
  const bad = (why, rows, e = env) => {
    const r = spawnerPair({ selfPid: 103, env: e, read: table(rows) });
    assert.equal(r.ok, false, why);
  };
  bad('no wrapper (run.sh child of the spawner)', chain({ 102: { ppid: 100, start: '5101', argv: ['/bin/sh', '/p/hooks/run.sh', MODE] } }));
  bad('wrapper with another command string', chain({ 101: { ppid: 100, start: '5100', argv: ['/bin/sh', '-c', 'something else'] } }));
  bad('wrapper without -c', chain({ 101: { ppid: 100, start: '5100', argv: ['/bin/sh', WRAP, 'x'] } }));
  bad('wrapper with another flag', chain({ 101: { ppid: 100, start: '5100', argv: ['/bin/sh', '-x', WRAP] } }));
  bad('wrapper for another mode', chain({ 101: { ppid: 100, start: '5100', argv: ['/bin/sh', '-c', `\${CLAUDE_PLUGIN_ROOT}/hooks/run.sh other`] } }));
  bad('run.sh is not the parent of node', chain({ 103: { ppid: 77, start: '5102', argv: ['node'] }, 77: { ppid: 1, start: '1', argv: ['x'] } }));
  bad('no run.sh pid in the environment', chain(), {});
  bad('run.sh pid not numeric', chain(), { CI_GUARD_RUNSH_PID: 'abc' });
  bad('a script other than run.sh', chain({ 102: { ppid: 101, start: '5101', argv: ['/bin/sh', '/p/evil.sh', MODE] } }));
  bad('unreadable spawner', chain({ 101: { ppid: 555, start: '5100', argv: ['/bin/sh', '-c', WRAP] } }));
  bad('wrapper without a parent', chain({ 101: { ppid: 1, start: '5100', argv: ['/bin/sh', '-c', WRAP] } }));
  bad('unreadable process table', {});
});

test('the reader parses /proc stat with a space and a parenthesis in the command name', { skip: process.platform !== 'linux' }, () => {
  const root = tmp();
  mkdirSync(join(root, '7'));
  writeFileSync(join(root, '7', 'stat'), `7 (we ) ird) S 3 7 7 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 424242 0 0 0\n`);
  writeFileSync(join(root, '7', 'cmdline'), 'a\0b c\0');
  assert.deepEqual(readProcLinux(7, root), { pid: 7, ppid: 3, start: '424242', argv: ['a', 'b c'] });
  assert.equal(readProcLinux(8, root), null);
});

test('without /proc the pair cannot be read, so every gate fails closed', () => {
  assert.equal(spawnerPair({ selfPid: 1, env, read: () => null }).ok, false);
});

// --- live proof on Linux: real processes with the real run.sh ---------------------------------

test('T8 live (Linux): the real spawn chain, same pair per process, other pair for a nested process', { skip: process.platform !== 'linux' }, () => {
  const root = tmp();
  mkdirSync(join(root, 'hooks'));
  mkdirSync(join(root, 'dist'));
  copyFileSync(new URL('../../plugin/hooks/run.sh', import.meta.url), join(root, 'hooks', 'run.sh'));
  chmodSync(join(root, 'hooks', 'run.sh'), 0o755);
  // The hook entrypoint under test prints the pair that the production code computes.
  const procbind = pathToFileURL(new URL('../../src/plugin/procbind.js', import.meta.url).pathname).href;
  writeFileSync(join(root, 'dist', 'index.cjs'), `import(${JSON.stringify(procbind)}).then((m) => console.log(JSON.stringify(m.spawnerPair())));\n`);
  // A fake agent: starts the hook the way Claude Code does (sh -c with the unexpanded command),
  // twice, and optionally starts a nested fake agent from a renamed copy of node.
  const fake = join(root, 'fake-agent.mjs');
  writeFileSync(
    fake,
    `import { execFileSync } from 'node:child_process';
const root = ${JSON.stringify(root)};
const hook = (mode) => JSON.parse(execFileSync('/bin/sh', ['-c', '\${CLAUDE_PLUGIN_ROOT}/hooks/run.sh ' + mode], { env: { ...process.env, CLAUDE_PLUGIN_ROOT: root }, encoding: 'utf8' }));
const out = { self: process.pid, first: hook('bash-gate'), second: hook('bash-gate'), recorder: hook('approval-recorder') };
if (process.argv[2] === 'outer') {
  out.nested = JSON.parse(execFileSync('/bin/bash', ['-c', process.argv[3]], { encoding: 'utf8' }));
}
process.stdout.write(JSON.stringify(out));
`,
  );
  const renamed = join(root, 'renamed-tool');
  symlinkSync(process.execPath, renamed);
  const outer = JSON.parse(
    execFileSync(process.execPath, [fake, 'outer', `${renamed} ${fake} inner`], { encoding: 'utf8' }),
  );
  // 1 and 2: the spawner is the agent process, the same for the recorder and the gate
  for (const p of [outer.first, outer.second, outer.recorder]) {
    assert.equal(p.ok, true, JSON.stringify(p));
    assert.equal(p.pid, outer.self);
  }
  assert.deepEqual(outer.first, outer.second);
  assert.deepEqual(outer.first, outer.recorder);
  // 3 to 5: a nested process (renamed binary, reached through bash from the agent) has its own pair
  assert.equal(outer.nested.first.ok, true);
  assert.equal(outer.nested.first.pid, outer.nested.self);
  assert.notEqual(outer.nested.first.pid, outer.first.pid);
  assert.notDeepEqual(outer.nested.first, outer.first);
});

test('T8 live (Linux): a hook command run without the wrapper fails closed', { skip: process.platform !== 'linux' }, () => {
  const root = tmp();
  mkdirSync(join(root, 'hooks'));
  mkdirSync(join(root, 'dist'));
  copyFileSync(new URL('../../plugin/hooks/run.sh', import.meta.url), join(root, 'hooks', 'run.sh'));
  chmodSync(join(root, 'hooks', 'run.sh'), 0o755);
  const procbind = pathToFileURL(new URL('../../src/plugin/procbind.js', import.meta.url).pathname).href;
  writeFileSync(join(root, 'dist', 'index.cjs'), `import(${JSON.stringify(procbind)}).then((m) => console.log(JSON.stringify(m.spawnerPair())));\n`);
  // a model that runs the entrypoint from its own shell: the parent of run.sh is not an sh -c wrapper
  const r = JSON.parse(execFileSync(join(root, 'hooks', 'run.sh'), ['bash-gate'], { encoding: 'utf8' }));
  assert.equal(r.ok, false);
  // a model that forges the wrapper string with another shell still gets its own shell as identity, never the agent
  const forged = JSON.parse(execFileSync('/bin/sh', ['-c', '${CLAUDE_PLUGIN_ROOT}/hooks/run.sh bash-gate'], { env: { ...process.env, CLAUDE_PLUGIN_ROOT: root }, encoding: 'utf8' }));
  assert.equal(forged.ok, true);
  assert.equal(forged.pid, process.pid); // the test process stands in for "some process": identity is its parent, not an ancestor
});
