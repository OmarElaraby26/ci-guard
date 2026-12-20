import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmp } from './helpers.js';

const url = (p) => new URL(`../../${p}`, import.meta.url);
const json = (p) => JSON.parse(readFileSync(url(p), 'utf8'));

test('manifest and marketplace', () => {
  const m = json('plugin/.claude-plugin/plugin.json');
  assert.equal(m.name, 'ci-guard');
  assert.equal(m.license, 'MIT');
  const mk = json('.claude-plugin/marketplace.json');
  assert.equal(mk.name, 'ci-guard');
  assert.deepEqual(mk.plugins.map((p) => [p.name, p.source]), [['ci-guard', './plugin']]);
});

test('hook wiring: matchers, entrypoints, and never UserPromptSubmit', () => {
  const h = json('plugin/hooks/hooks.json').hooks;
  assert.deepEqual(Object.keys(h).sort(), ['PreToolUse', 'UserPromptExpansion']);
  const flat = (ev) => h[ev].map((e) => [e.matcher, e.hooks.map((x) => x.command).join()]);
  assert.deepEqual(flat('PreToolUse'), [
    ['Bash', '${CLAUDE_PLUGIN_ROOT}/hooks/run.sh bash-gate'],
    ['Edit|Write|MultiEdit|NotebookEdit', '${CLAUDE_PLUGIN_ROOT}/hooks/run.sh edit-gate'],
    ['Skill', '${CLAUDE_PLUGIN_ROOT}/hooks/run.sh skill-gate'],
  ]);
  assert.deepEqual(flat('UserPromptExpansion'), [['ci-guard:approve', '${CLAUDE_PLUGIN_ROOT}/hooks/run.sh approval-recorder']]);
  assert.ok(!JSON.stringify(h).includes('UserPromptSubmit'));
});

test('the Bash gate hook blocks on a failure or a timeout (AgDR-0005, condition 7)', () => {
  const [bashHook] = json('plugin/hooks/hooks.json').hooks.PreToolUse[0].hooks;
  assert.equal(bashHook.onFailure, 'block'); // Claude Code lets a timed-out PreToolUse hook through otherwise
  assert.ok(bashHook.timeout > 0 && bashHook.timeout <= 10);
});

test('the plugin ships the licence notice of the bundled parser (AgDR-0005, condition 10)', () => {
  const text = readFileSync(url('plugin/dist/licenses.txt'), 'utf8');
  assert.match(text, /unbash@6\.0\.6 \(ISC\)/);
  assert.match(text, /Permission to use, copy, modify, and\/or distribute/);
  assert.equal(json('plugin/.claude-plugin/plugin.json').version, '0.3.0');
});

test('unbash is pinned exactly, with the reviewed integrity hash (AgDR-0005, condition 8)', () => {
  assert.equal(json('package.json').dependencies.unbash, '6.0.6');
  const lock = json('package-lock.json');
  assert.equal(lock.packages[''].dependencies.unbash, '6.0.6');
  const entry = lock.packages['node_modules/unbash'];
  assert.equal(entry.version, '6.0.6');
  assert.equal(entry.integrity, 'sha512-1PnNuUgmJofwJNBuwpzV2EbopxyF+Y2lx25oQQ/PnVHGXLrWKUOQKrZXK7es5eg1vPjprbpu7NBDSegtfryHdw==');
});

test('the approve skill cannot be invoked by the model and carries no instruction', () => {
  const text = readFileSync(url('plugin/skills/approve/SKILL.md'), 'utf8');
  const fm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(fm);
  assert.match(fm[1], /^name: approve$/m);
  assert.match(fm[1], /^disable-model-invocation: true$/m);
  assert.match(fm[2], /does nothing by itself/);
});

test('run.sh is executable and the wrapper command string matches the spawn-chain check', () => {
  assert.ok(statSync(url('plugin/hooks/run.sh')).mode & 0o100);
  const src = readFileSync(url('plugin/hooks/run.sh'), 'utf8');
  assert.match(src, /CI_GUARD_RUNSH_PID=\$\$ node/);
  assert.ok(!/\bexec\b/.test(src.replace(/#.*$/gm, '')), 'run.sh must not exec node');
});

test('the built entrypoint denies a non-draft PR and passes unrelated commands', () => {
  const run = (command, env = {}) =>
    spawnSync('sh', [new URL('../../plugin/hooks/run.sh', import.meta.url).pathname, 'bash-gate'], {
      input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: 's', cwd: tmp(), tool_input: { command } }),
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PLUGIN_DATA: tmp(), ...env },
    });
  const deny = run('gh pr create --title x');
  assert.equal(deny.status, 0);
  assert.equal(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const ok = run('ls -la');
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout, '');
  const bad = spawnSync('sh', [new URL('../../plugin/hooks/run.sh', import.meta.url).pathname, 'bash-gate'], { input: 'not json gh pr create', encoding: 'utf8' });
  assert.equal(bad.status, 0);
  assert.equal(JSON.parse(bad.stdout).hookSpecificOutput.permissionDecision, 'deny'); // unreadable payload: fail closed
});

test('the built recorder blocks, and does not crash, on an unreadable payload', () => {
  const r = spawnSync('sh', [new URL('../../plugin/hooks/run.sh', import.meta.url).pathname, 'approval-recorder'], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(JSON.parse(r.stdout).decision, 'block');
});
