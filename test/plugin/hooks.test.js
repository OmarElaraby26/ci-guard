import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, symlinkSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { bashGate, skillGate, editGate, approvalRecorder } from '../../src/plugin/hooks.js';
import { approvalsDir, validateShape } from '../../src/plugin/approvals.js';
import { stubApi, stubCtx, tmp, SHA_A, SHA_B } from './helpers.js';

const fx = (name) => JSON.parse(readFileSync(new URL(`../fixtures/claude-code/${name}`, import.meta.url), 'utf8'));
const PAIR = { ok: true, pid: 4242, start: '777' };
const SESSION = 'sess-1';

function deps({ pair, ...over } = {}) {
  const api = over.api ?? stubApi();
  const pairObj = pair ?? PAIR;
  return {
    dataDir: over.dataDir ?? tmp(),
    pluginRoot: '/plugin/root',
    pair: () => pairObj,
    repoFromCwd: () => 'o/r',
    api,
    context: () => stubCtx({ api }),
    now: over.now,
    ...over,
  };
}
const typed = (args, over = {}) => ({ ...fx('approve-skill/user-prompt-expansion-typed-headless.json'), session_id: SESSION, command_args: args, prompt: `/ci-guard:approve ${args}`, ...over });
const bash = (command, over = {}) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: SESSION, cwd: '/work/repo', tool_input: { command }, ...over });
const records = (d) => (existsSync(approvalsDir(d.dataDir)) ? readdirSync(approvalsDir(d.dataDir)) : []);
const denyReason = (o) => o?.hookSpecificOutput?.permissionDecisionReason;
const isDeny = (o) => o?.hookSpecificOutput?.permissionDecision === 'deny';

async function approve(d, args) {
  const r = await approvalRecorder(typed(args), d);
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /approved once/, r.reason);
  return r;
}

// ------------------------------------------------------------ recorder

test('recorder: a typed ready command records once, resolves repo and head itself, and blocks the expansion', async () => {
  const d = deps();
  const r = await approve(d, 'ready 42');
  assert.match(r.reason, new RegExp(`o/r PR #42 ready for review at head ${SHA_A}`));
  const [file] = records(d);
  const rec = JSON.parse(readFileSync(join(approvalsDir(d.dataDir), file), 'utf8'));
  assert.equal(rec.action, 'ready');
  assert.equal(rec.repo, 'o/r');
  assert.equal(rec.target, '42');
  assert.equal(rec.head_sha, SHA_A);
  assert.equal(rec.session_id, SESSION);
  assert.equal(rec.cc_pid, 4242);
  assert.equal(rec.cc_start, '777');
  assert.equal(rec.used, false);
  assert.match(rec.nonce, /^[0-9a-f]{32}$/);
  assert.equal(rec.prompt_id, 'PROMPT_ID');
  assert.equal(rec.prompt, '/ci-guard:approve ready 42');
  assert.ok(Date.parse(rec.expires_at) > Date.parse(rec.ts));
  assert.equal(file, `${rec.nonce}.json`);
  assert.match(readFileSync(join(d.dataDir, 'approvals.log'), 'utf8'), /"event":"grant"/);
});

test('recorder: a typed rerun command records the run head', async () => {
  const d = deps();
  await approve(d, 'rerun 900');
  const rec = JSON.parse(readFileSync(join(approvalsDir(d.dataDir), records(d)[0]), 'utf8'));
  assert.deepEqual([rec.action, rec.run_id, rec.head_sha], ['rerun', '900', SHA_A]);
});

test('recorder: the recorded human fixture (one argument) records nothing and names the command to type', async () => {
  const d = deps();
  const r = await approvalRecorder(fx('approve-skill/user-prompt-expansion-typed-human.json'), d);
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /recorded nothing/);
  assert.match(r.reason, /\/ci-guard:approve ready \[<owner>\/<repo>\] <PR number>/);
  assert.deepEqual(records(d), []);
});

test('recorder: the recorded headless fixture shape ("merge 1") is an unknown action and records nothing', async () => {
  const d = deps();
  const r = await approvalRecorder(fx('approve-skill/user-prompt-expansion-typed-headless.json'), d);
  assert.match(r.reason, /unknown action "merge"/);
  assert.deepEqual(records(d), []);
});

test('recorder: refuses incomplete, unknown, malformed and over-long arguments', async () => {
  for (const args of ['', 'ready', 'rerun', 'ready 42 extra', 'ready abc', 'ready 0', 'ready -1', 'ready 4.2', 'ready 42;ls', 'remove-guard -', 'merge 42', 'READY 42', 'ready 12345678901']) {
    const d = deps();
    const r = await approvalRecorder(typed(args), d);
    assert.equal(r.decision, 'block', args);
    assert.match(r.reason, /recorded nothing/, args);
    assert.deepEqual(records(d), [], args);
  }
});

test('recorder: ignores other commands, sources and expansion types without blocking', async () => {
  const d = deps();
  for (const over of [{ command_name: 'other:approve' }, { command_name: 'approve' }, { command_source: 'user' }, { command_source: 'project' }, { expansion_type: 'mcp_prompt' }, { expansion_type: undefined }]) {
    assert.equal(await approvalRecorder(typed('ready 42', over), d), null, JSON.stringify(over));
  }
  assert.deepEqual(records(d), []);
});

test('recorder: no record for a closed PR, a PR already ready, a missing PR, an unreadable process pair or an unknown repo', async () => {
  const cases = [
    ['ready 44', {}, /not open/],
    ['ready 43', {}, /already ready/],
    ['ready 999', {}, /could not be read/],
    ['ready 42', { pair: { ok: false, error: 'no /proc' } }, /process identity/],
    ['ready 42', { repoFromCwd: () => null }, /cannot tell the GitHub repository/],
    ['ready 42', { dataDir: null }, /CLAUDE_PLUGIN_DATA/],
    ['rerun 901', { api: stubApi({ 'repos/o/r/actions/runs/901': {} }) }, /no head commit/],
  ];
  for (const [args, over, re] of cases) {
    const d = deps(over);
    const r = await approvalRecorder(typed(args), d);
    assert.equal(r.decision, 'block', args);
    assert.match(r.reason, re, args);
    if (d.dataDir) assert.deepEqual(records(d), [], args);
  }
});

test('an AskUserQuestion answer of Approve records nothing', async () => {
  const d = deps();
  const post = fx('askuserquestion-post-human-answered.json');
  assert.equal(await approvalRecorder(post, d), null);
  assert.equal(await bashGate(post, d), null);
  assert.deepEqual(records(d), []);
});

// ------------------------------------------------------------ gate consumption

const READY = 'gh pr ready 42';

test('gate: denies without an approval and tells the person what to type', async () => {
  const d = deps();
  const r = await bashGate(bash(READY), d);
  assert.ok(isDeny(r));
  assert.match(denyReason(r), /Ask the person to type: \/ci-guard:approve ready o\/r 42/);
  assert.match(denyReason(r), new RegExp(SHA_A.slice(0, 7)));
});

test('gate: a typed approval unlocks exactly one use', async () => {
  const d = deps();
  await approve(d, 'ready 42');
  assert.equal(await bashGate(bash(READY), d), null);
  assert.ok(isDeny(await bashGate(bash(READY), d)), 'second use is denied');
  assert.match(readFileSync(join(d.dataDir, 'approvals.log'), 'utf8'), /"event":"use"/);
  assert.ok(records(d).every((n) => n.endsWith('.used')));
});

test('gate: A && A spends one record and the second action blocks the whole command', async () => {
  const d = deps();
  await approve(d, 'ready 42');
  const r = await bashGate(bash(`${READY} && ${READY}`), d);
  assert.ok(isDeny(r));
  assert.equal(records(d).filter((n) => n.endsWith('.json')).length, 1, 'nothing was spent by the denied command');
  assert.equal(await bashGate(bash(READY), d), null, 'the approval is still intact for one use');
});

test('gate: the approval is bound to the action, repo and target', async () => {
  const d = deps();
  await approve(d, 'ready 42');
  assert.ok(isDeny(await bashGate(bash('gh run rerun 900'), d)), 'ready does not unlock rerun');
  assert.ok(isDeny(await bashGate(bash('gh pr ready 42 -R x/y'), d)), 'another repo');
  assert.equal(await bashGate(bash(READY), d), null);
  const d2 = deps({ api: stubApi({ 'repos/o/r/pulls/45': { state: 'open', draft: true, head: { sha: SHA_A } } }) });
  await approve(d2, 'ready 42');
  assert.ok(isDeny(await bashGate(bash('gh pr ready 45'), d2)), 'another PR');
});

test('gate: a new push (another head SHA) voids the approval', async () => {
  const api = stubApi();
  const d = deps({ api });
  await approve(d, 'ready 42');
  api.table['repos/o/r/pulls/42'] = { state: 'open', draft: true, head: { sha: SHA_B } };
  assert.ok(isDeny(await bashGate(bash(READY), d)));
});

test('gate: rerun is bound to the run, and a job re-run resolves to its run', async () => {
  const d = deps();
  await approve(d, 'rerun 900');
  assert.equal(await bashGate(bash('gh api -X POST repos/o/r/actions/jobs/77/rerun'), d), null);
  assert.ok(isDeny(await bashGate(bash('gh run rerun 900'), d)));
  const d2 = deps();
  await approve(d2, 'rerun 900');
  assert.equal(await bashGate(bash('gh run rerun 900 --failed'), d2), null);
});

test('gate: rejects a record from another session', async () => {
  const d = deps();
  await approve(d, 'ready 42');
  assert.ok(isDeny(await bashGate(bash(READY, { session_id: 'other' }), d)));
});

test('gate: rejects a record from another Claude Code process with the same session id (resume, headless, nested)', async () => {
  const d = deps();
  await approve(d, 'ready 42');
  for (const pair of [{ ok: true, pid: 4243, start: '777' }, { ok: true, pid: 4242, start: '778' }]) {
    assert.ok(isDeny(await bashGate(bash(READY), { ...d, pair: () => pair })));
  }
  assert.equal(await bashGate(bash(READY), d), null, 'the same process still works');
});

test('gate: rejects every record when it cannot read its own pair', async () => {
  const d = deps();
  await approve(d, 'ready 42');
  const r = await bashGate(bash(READY), { ...d, pair: () => ({ ok: false, error: 'unexpected spawn chain' }) });
  assert.ok(isDeny(r));
  assert.match(denyReason(r), /process identity/);
});

test('gate: rejects an expired record', async () => {
  const d = deps({ now: () => Date.now() });
  await approve(d, 'ready 42');
  assert.ok(isDeny(await bashGate(bash(READY), { ...d, now: () => Date.now() + 2 * 3600 * 1000 })));
});

test('gate: rejects forged and malformed records', async () => {
  const base = async () => {
    const d = deps();
    await approve(d, 'ready 42');
    const name = records(d)[0];
    const file = join(approvalsDir(d.dataDir), name);
    return { d, file, name, rec: JSON.parse(readFileSync(file, 'utf8')) };
  };
  const mutations = {
    'used flag set': (r) => ({ ...r, used: true }),
    'wrong action': (r) => ({ ...r, action: 'merge' }),
    'no head': (r) => ({ ...r, head_sha: 'abc' }),
    'string pid': (r) => ({ ...r, cc_pid: '4242' }),
    'pid 1': (r) => ({ ...r, cc_pid: 1 }),
    'no session': (r) => ({ ...r, session_id: '' }),
    'bad target': (r) => ({ ...r, target: '42 ' }),
    'nonce differs from the file name': (r) => ({ ...r, nonce: 'f'.repeat(32) }),
    'unknown version': (r) => ({ ...r, version: 2 }),
    'bad expiry': (r) => ({ ...r, expires_at: 'never' }),
    'bad repo': (r) => ({ ...r, repo: '../x' }),
  };
  for (const [why, f] of Object.entries(mutations)) {
    const { d, file, rec } = await base();
    writeFileSync(file, JSON.stringify(f(rec)));
    assert.ok(isDeny(await bashGate(bash(READY), d)), why);
  }
  {
    const { d, file } = await base();
    writeFileSync(file, '{not json');
    assert.ok(isDeny(await bashGate(bash(READY), d)), 'malformed JSON');
  }
  {
    // a forged record written under a name that is not a nonce
    const { d, file, rec } = await base();
    writeFileSync(join(approvalsDir(d.dataDir), 'forged.json'), JSON.stringify(rec));
    writeFileSync(file, '{}');
    assert.ok(isDeny(await bashGate(bash(READY), d)), 'forged file name');
  }
  {
    // a symlinked record is not read
    const { d, file, rec } = await base();
    const target = join(d.dataDir, 'elsewhere.json');
    writeFileSync(target, JSON.stringify(rec));
    writeFileSync(file, '{}');
    mkdirSync(approvalsDir(d.dataDir), { recursive: true });
    const link = join(approvalsDir(d.dataDir), `${rec.nonce}.json`);
    await import('node:fs').then((fs) => fs.rmSync(link));
    symlinkSync(target, link);
    assert.ok(isDeny(await bashGate(bash(READY), d)), 'symlink');
  }
  assert.equal(validateShape({}, 'x'), 'unknown version');
  assert.equal(validateShape(null, 'x'), 'not an object');
});

test('gate: fails closed when the live head cannot be read or no data folder exists', async () => {
  const d = deps();
  await approve(d, 'ready 42');
  const broken = { ...d, api: async (p) => { if (p.includes('/pulls/')) throw new Error('rate limited'); return {}; } };
  const r = await bashGate(bash(READY), broken);
  assert.ok(isDeny(r));
  assert.match(denyReason(r), /live head/);
  assert.ok(isDeny(await bashGate(bash(READY), { ...d, dataDir: null })));
});

test('gate: rule denies come before any approval check', async () => {
  const d = deps();
  const r = await bashGate(bash('gh pr create --title x'), d);
  assert.ok(isDeny(r));
  assert.match(denyReason(r), /draft/);
  assert.ok(!(await bashGate(bash('ls'), d)));
});

test('gate: Bash access to the plugin data folder is denied', async () => {
  const d = deps();
  assert.ok(isDeny(await bashGate(bash(`cat ${d.dataDir}/approvals/x.json`), d)));
  assert.ok(isDeny(await bashGate(bash(`echo '{}' > ${d.dataDir}/approvals/${'a'.repeat(32)}.json`), d)));
});

// ------------------------------------------------------------ skill-gate and edit-gate

test('skill-gate: denies ci-guard:approve in every spelling, allows other skills', () => {
  assert.ok(isDeny(skillGate(fx('approve-skill/pretooluse-skill-model-call-denied.json'))));
  assert.ok(isDeny(skillGate(fx('approve-skill/pretooluse-skill-model-call-after-mention.json'))));
  for (const skill of ['ci-guard:approve', '/ci-guard:approve', 'CI-Guard:Approve', ' ci-guard:approve ', 'approve', '//approve']) {
    assert.ok(isDeny(skillGate({ tool_input: { skill, args: 'ready 1' } })), skill);
  }
  for (const skill of ['review', 'ci-guard:other', 'foo:approve', undefined]) assert.equal(skillGate({ tool_input: { skill } }), null, String(skill));
});

test('edit-gate: protects the plugin folder and data folder', () => {
  const d = deps();
  for (const p of [`${d.dataDir}/approvals/x.json`, '/plugin/root/hooks/hooks.json', '/plugin/root']) {
    assert.ok(isDeny(editGate({ tool_input: { file_path: p } }, d)), p);
  }
  for (const p of ['/work/repo/src/a.js', '/plugin/rootless/x', undefined]) assert.equal(editGate({ tool_input: { file_path: p } }, d), null);
});

test('update: a typed update command records for a ready PR only, and the gate spends it once', async () => {
  const d = deps({ api: stubApi({ 'repos/o/r/pulls/43': { state: 'open', draft: false, head: { sha: SHA_A } } }) });
  const none = await approvalRecorder(typed('update 42'), d);
  assert.match(none.reason, /is a draft/);
  assert.deepEqual(records(d), []);
  const closed = await approvalRecorder(typed('update 44'), d);
  assert.match(closed.reason, /not open/);
  const ok = await approvalRecorder(typed('update 43'), d);
  assert.match(ok.reason, /approved once: update the branch of o\/r PR #43/);
  const rec = JSON.parse(readFileSync(join(approvalsDir(d.dataDir), records(d)[0]), 'utf8'));
  assert.deepEqual([rec.action, rec.target, rec.pr, rec.head_sha], ['update', '43', '43', SHA_A]);
  const cmd = 'gh pr update-branch 43';
  assert.ok(isDeny(await bashGate(bash('gh pr update-branch 43 -R o/r', { session_id: 'other' }), d)));
  assert.ok(isDeny(await bashGate(bash('gh pr ready 43'), d)), 'update does not unlock ready');
  assert.equal(await bashGate(bash(cmd), d), null);
  const again = await bashGate(bash(cmd), d);
  assert.ok(isDeny(again));
  assert.match(denyReason(again), /type: \/ci-guard:approve update o\/r 43/);
});

test('update: the approval is voided by a new push', async () => {
  const api = stubApi({ 'repos/o/r/pulls/43': { state: 'open', draft: false, head: { sha: SHA_A } } });
  const d = deps({ api });
  await approve(d, 'update 43');
  api.table['repos/o/r/pulls/43'] = { state: 'open', draft: false, head: { sha: SHA_B } };
  assert.ok(isDeny(await bashGate(bash('gh pr update-branch 43'), d)));
});

// ------------------------------------------------------------ repository argument

const M = 'OmarElaraby26/marketplace';
const MSHA = 'c'.repeat(40);
const mApi = () =>
  stubApi({
    [`repos/${M}/actions/runs/49919637567`]: { head_sha: MSHA },
    [`repos/${M}/pulls/20`]: { state: 'open', draft: true, head: { sha: MSHA } },
    [`repos/${M}/pulls/21`]: { state: 'open', draft: false, head: { sha: MSHA } },
  });
// the session folder belongs to another repository (an ops repo), as in the owner's setup
const opsDeps = (over = {}) => {
  const api = mApi();
  return { ...deps({ api, repoFromCwd: () => 'org/ops', ...over }), context: () => stubCtx({ api, repo: 'org/ops' }) };
};

test('recorder: a repository argument beats the folder repository and binds the record to it', async () => {
  const d = opsDeps();
  const r = await approvalRecorder(typed(`rerun ${M} 49919637567`), d);
  assert.match(r.reason, /approved once: re-run OmarElaraby26\/marketplace run 49919637567/);
  const rec = JSON.parse(readFileSync(join(approvalsDir(d.dataDir), records(d)[0]), 'utf8'));
  assert.deepEqual([rec.repo, rec.action, rec.target, rec.head_sha], [M, 'rerun', '49919637567', MSHA]);
  assert.deepEqual(d.api.calls, [`repos/${M}/actions/runs/49919637567`]);
});

test('recorder: the owner/repo#number form works for ready and update only', async () => {
  const d = opsDeps();
  assert.match((await approvalRecorder(typed(`ready ${M}#20`), d)).reason, /approved once: mark OmarElaraby26\/marketplace PR #20/);
  assert.match((await approvalRecorder(typed(`update ${M}#21`), d)).reason, /approved once: update the branch of OmarElaraby26\/marketplace PR #21/);
  const bad = await approvalRecorder(typed(`rerun ${M}#49919637567`), d);
  assert.match(bad.reason, /recorded nothing/);
  assert.equal(records(d).length, 2);
});

test('recorder: an invalid repository records nothing and calls no API', async () => {
  const bads = ['o', 'o/', '/r', 'a/b/c', '-o/r', 'o-/r', 'o--x/r', 'o_x/r', 'o/r$x', 'o/r;ls', 'o/..', 'o/.', `${'a'.repeat(40)}/r`, `o/${'r'.repeat(101)}`, 'https://github.com/o/r', 'o/r%20', '../x', 'o/r\\x'];
  for (const bad of bads) {
    const d = opsDeps();
    const r = await approvalRecorder(typed(`ready ${bad} 20`), d);
    assert.equal(r.decision, 'block', bad);
    assert.match(r.reason, /recorded nothing/, bad);
    assert.deepEqual(records(d), [], bad);
    assert.deepEqual(d.api.calls, [], bad);
  }
});

test('recorder: no repository argument and an unresolvable folder tells the person to add owner/repo', async () => {
  const d = deps({ repoFromCwd: () => null });
  const r = await approvalRecorder(typed('rerun 900'), d);
  assert.match(r.reason, /recorded nothing/);
  assert.match(r.reason, /Add it: \/ci-guard:approve rerun <owner>\/<repo> 900/);
  assert.deepEqual(records(d), []);
});

test('recorder: without a repository argument the folder repository still applies', async () => {
  const d = opsDeps();
  const r = await approvalRecorder(typed('rerun 49919637567'), d);
  assert.match(r.reason, /GitHub could not be read/); // org/ops has no such run
  assert.deepEqual(records(d), []);
});

test('gate: the denial names the copyable command with the repository', async () => {
  const d = opsDeps();
  const rerun = await bashGate(bash(`gh run rerun 49919637567 --repo ${M}`, { cwd: '/ops' }), d);
  assert.match(denyReason(rerun), /Ask the person to type: \/ci-guard:approve rerun OmarElaraby26\/marketplace 49919637567$/);
  const ready = await bashGate(bash(`gh pr ready 20 -R ${M}`, { cwd: '/ops' }), d);
  assert.match(denyReason(ready), /Ask the person to type: \/ci-guard:approve ready OmarElaraby26\/marketplace 20$/);
});

test('gate: a record made with a repository argument from another folder is matched for every repository form, once', async () => {
  const forms = [
    [`ready ${M} 20`, `gh pr ready 20 --repo ${M}`],
    [`ready ${M} 20`, `gh pr ready 20 -R ${M}`],
    [`ready ${M} 20`, `gh pr ready 20 --repo=${M}`],
    [`ready ${M} 20`, `GH_REPO=${M} gh pr ready 20`],
    [`ready ${M} 20`, `gh pr ready https://github.com/${M}/pull/20`],
    [`ready ${M}#20`, `gh pr ready 20 -R ${M}`],
    [`update ${M} 21`, `gh pr update-branch 21 -R ${M}`],
    [`update ${M} 21`, `gh pr update-branch https://github.com/${M}/pull/21`],
    [`update ${M} 21`, `gh api -X PUT repos/${M}/pulls/21/update-branch`],
    [`rerun ${M} 49919637567`, `gh run rerun 49919637567 --repo ${M}`],
    [`rerun ${M} 49919637567`, `gh run rerun 49919637567 -R ${M}`],
    [`rerun ${M} 49919637567`, `GH_REPO=${M} gh run rerun 49919637567`],
    [`rerun ${M} 49919637567`, `gh api -X POST repos/${M}/actions/runs/49919637567/rerun`],
    [`rerun ${M} 49919637567`, `gh api -X POST repos/${M}/actions/runs/49919637567/rerun-failed-jobs`],
  ];
  for (const [args, command] of forms) {
    const d = opsDeps();
    assert.ok(isDeny(await bashGate(bash(command, { cwd: '/ops' }), d)), `before approval: ${command}`);
    await approvalRecorder(typed(args), d);
    assert.equal(await bashGate(bash(command, { cwd: '/ops' }), d), null, command);
    assert.ok(isDeny(await bashGate(bash(command, { cwd: '/ops' }), d)), `single use: ${command}`);
  }
});

test('gate: a record bound to one repository does not satisfy the same number in another', async () => {
  const d = opsDeps();
  await approvalRecorder(typed(`rerun ${M} 49919637567`), d);
  assert.ok(isDeny(await bashGate(bash('gh run rerun 49919637567 --repo other/repo', { cwd: '/ops' }), d)));
  assert.ok(isDeny(await bashGate(bash('gh run rerun 49919637567', { cwd: '/ops' }), d)));
});
