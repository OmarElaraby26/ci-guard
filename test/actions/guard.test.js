import test from 'node:test';
import assert from 'node:assert/strict';
import nodefs from 'node:fs';
import { runGuard } from '../../src/actions/guard/run.js';
import { jsonFixture, recordedHttp } from '../helpers.js';

const ROOT = new URL('../../examples/consumer', import.meta.url).pathname;
const REPO = 'example-org/app';
const NOW = new Date('2026-12-13T12:00:00Z');
const api = jsonFixture('core/usage-api.json');

const realFs = {
  readText: (p) => nodefs.readFileSync(p, 'utf8'),
  listDir: (p) => (nodefs.existsSync(p) ? nodefs.readdirSync(p) : []),
  exists: (p) => nodefs.existsSync(p),
};

function usageRoutes(scale = 1) {
  const r = { [`/repos/${REPO}/actions/runs?created=%3E%3D2026-12-01`]: { workflow_runs: [{ id: 1, run_attempt: 1, status: 'completed' }] } };
  // one job of `scale` minutes on linux: scale * 0.006 dollars
  r[`/repos/${REPO}/actions/runs/1/jobs?filter=all`] = {
    jobs: [{ run_attempt: 1, labels: ['ubuntu-latest'], started_at: '2026-12-01T00:00:00Z', completed_at: new Date(Date.UTC(2026, 11, 1, 0, scale)).toISOString() }],
  };
  return r;
}

function go(over = {}) {
  return runGuard({
    ctx: { event: 'pull_request', repository: REPO, draft: false, now: NOW, ...over.ctx },
    inputs: { config: '.github/ci-guard.json', root: ROOT, ...over.inputs },
    fs: over.fs ?? realFs,
    git: over.git ?? { diffNames: () => ['src/index.js'] },
    http: over.http ?? recordedHttp(usageRoutes(1)),
    cache: over.cache ?? null,
  });
}
const levels = (res, level) => res.notes.filter((n) => n.level === level).map((n) => n.message);

test('ready pull request with a code change runs every job', async () => {
  const r = await go();
  assert.equal(r.failed, null);
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  assert.deepEqual(JSON.parse(r.outputs.required), ['lint', 'test', 'e2e']);
  assert.deepEqual(JSON.parse(r.outputs.classes), ['full']);
  assert.equal(r.outputs.budget_state, 'ok');
  assert.equal(r.outputs.usage_usd, '0.0060');
  assert.deepEqual(JSON.parse(r.outputs.budget_skipped), []);
});

test('docs-only change runs lint', async () => {
  const r = await go({ git: { diffNames: () => ['README.md'] } });
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint']);
});

test('draft pull request runs the fast tier and reads no usage', async () => {
  const log = [];
  const r = await go({ ctx: { draft: true }, http: recordedHttp(usageRoutes(), log) });
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test']);
  assert.equal(log.length, 0);
  assert.equal(r.outputs.usage_usd, '');
});

test('usage-read always reads usage for a draft too, without adding jobs', async () => {
  const log = [];
  const r = await go({ ctx: { draft: true }, inputs: { usageRead: 'always' }, http: recordedHttp(usageRoutes(), log) });
  assert.ok(log.length > 0);
  assert.equal(r.outputs.usage_usd, '0.0060');
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test']);
});

test('push runs every job', async () => {
  const r = await go({ ctx: { event: 'push' } });
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  assert.deepEqual(JSON.parse(r.outputs.classes), []);
});

test('budget warn: annotation, every job still runs', async () => {
  // example config base: 12 - 1.2 = 10.8 ; warn at 8.64 ; 1500 minutes = 9.00
  const r = await go({ http: recordedHttp(usageRoutes(1500)) });
  assert.equal(r.outputs.budget_state, 'warn');
  assert.match(levels(r, 'warning')[0], /CI budget at 83 percent/);
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
});

test('budget block on a pull request: heavy skipped, job not failed', async () => {
  const r = await go({ http: recordedHttp(usageRoutes(1700)) }); // 10.20 = 94 percent
  assert.equal(r.outputs.budget_state, 'block');
  assert.equal(r.failed, null);
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test']);
  assert.deepEqual(JSON.parse(r.outputs.required), ['lint', 'test']);
  assert.deepEqual(JSON.parse(r.outputs.budget_skipped), ['e2e']);
  assert.ok(levels(r, 'warning').some((m) => /heavy tier skipped: CI budget/.test(m)));
});

test('budget block on a push keeps every job', async () => {
  const r = await go({ ctx: { event: 'push' }, http: recordedHttp(usageRoutes(1700)) });
  assert.equal(r.outputs.budget_state, 'block');
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  assert.deepEqual(JSON.parse(r.outputs.budget_skipped), []);
});

test('T4 fallback: token rejected -> usage unknown, warning, every job runs', async () => {
  const http = { get: async () => ({ status: 403, json: { message: 'Resource not accessible by integration' } }) };
  const r = await go({ http });
  assert.equal(r.failed, null);
  assert.equal(r.outputs.budget_state, 'unknown');
  assert.equal(r.outputs.usage_usd, '');
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  assert.match(levels(r, 'warning').join('\n'), /usage is unknown \(http 403\)/);
});

test('unreadable changed files: warning, default class runs', async () => {
  const r = await go({ git: { diffNames: () => { throw new Error('bad revision HEAD^1'); } } });
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  assert.match(levels(r, 'warning').join('\n'), /fetch-depth 2/);
});

test('unknown runner labels are excluded from the estimate and reported', async () => {
  const routes = usageRoutes();
  routes[`/repos/${REPO}/actions/runs/1/jobs?filter=all`].jobs[0].labels = ['gpu-large'];
  const r = await go({ http: recordedHttp(routes) });
  assert.match(levels(r, 'warning').join('\n'), /not identified as GitHub-hosted.*gpu-large/);
  assert.equal(r.outputs.usage_usd, '0.0000');
});

test('invalid config fails the job with every error and sets no outputs', async () => {
  const fs = { ...realFs, readText: (p) => (p.endsWith('ci-guard.json') ? '{"version":1,"oops":true}' : realFs.readText(p)) };
  const r = await go({ fs });
  assert.equal(r.failed, 'config file is invalid');
  assert.deepEqual(r.outputs, {});
  assert.ok(levels(r, 'error').some((m) => /unknown key "oops"/.test(m)));
});

test('a missing or unparseable config fails the job', async () => {
  const missing = await go({ inputs: { config: 'nope.json' } });
  assert.match(missing.failed, /cannot read config nope.json/);
  const bad = await go({ fs: { ...realFs, readText: () => '{' } });
  assert.match(bad.failed, /cannot read config/);
});

test('a policy violation fails the job and names the rule', async () => {
  const weak = nodefs.readFileSync(new URL('../fixtures/p1/rule6.yml', import.meta.url), 'utf8');
  const fs = { ...realFs, readText: (p) => (p.endsWith('workflows/ci.yml') ? weak : realFs.readText(p)) };
  const r = await go({ fs });
  assert.match(r.failed, /1 policy violation/);
  assert.ok(levels(r, 'error').some((m) => /P1 rule 6/.test(m)));
  assert.ok(r.outputs.jobs, 'outputs are still set');
});

test('a local action that is not protected fails P1 rule 10', async () => {
  const fs = {
    ...realFs,
    listDir: (p) => (p.endsWith('.github/actions') ? ['setup'] : realFs.listDir(p)),
    exists: (p) => p.endsWith('setup/action.yml') || realFs.exists(p),
  };
  const cfg = JSON.parse(realFs.readText(`${ROOT}/.github/ci-guard.json`));
  cfg.protected_files = ['.github/workflows/**', '.github/ci-guard.json'];
  const fs2 = { ...fs, readText: (p) => (p.endsWith('ci-guard.json') ? JSON.stringify(cfg) : realFs.readText(p)) };
  const r = await go({ fs: fs2 });
  assert.ok(levels(r, 'error').some((m) => /P1 rule 10.*actions\/setup/.test(m)));
});

function memoryCache(initial) {
  const state = { saved: null, restores: 0 };
  return {
    state,
    async restore() { state.restores += 1; return initial ? { entries: initial, hit: true } : { entries: null, hit: false }; },
    async save(e) { state.saved = e; },
  };
}

test('usage cache: miss then save of the cumulative entry', async () => {
  const cache = memoryCache(null);
  const r = await go({ cache });
  assert.equal(r.outputs.usage_cache, 'miss');
  assert.deepEqual(Object.keys(cache.state.saved), [`${REPO}:1:1`]);
});

test('usage cache: hit skips the job request', async () => {
  const log = [];
  const cache = memoryCache({ [`${REPO}:1:1`]: 0.006 });
  const r = await go({ cache, http: recordedHttp(usageRoutes(), log) });
  assert.equal(r.outputs.usage_cache, 'hit');
  assert.equal(log.filter((p) => p.includes('/jobs')).length, 0);
  assert.equal(r.outputs.usage_usd, '0.0060');
  assert.equal(cache.state.saved, null, 'an unchanged entry is not saved again');
});

test('usage cache: a hit that learned new attempts saves the larger entry', async () => {
  const cache = memoryCache({ [`${REPO}:9:1`]: 0.5 });
  await go({ cache });
  assert.deepEqual(Object.keys(cache.state.saved).sort(), [`${REPO}:1:1`, `${REPO}:9:1`]);
});

test('usage cache errors never fail the job', async () => {
  const cache = { restore: async () => { throw new Error('cache service down'); }, save: async () => { throw new Error('unreachable'); } };
  const r = await go({ cache });
  assert.equal(r.failed, null);
  assert.equal(r.outputs.usage_cache, 'error');
  assert.match(levels(r, 'warning').join('\n'), /cache restore failed/);
});

test('a cache save failure is a warning', async () => {
  const cache = { restore: async () => ({ entries: null, hit: false }), save: async () => { throw new Error('reserve failed'); } };
  const r = await go({ cache });
  assert.equal(r.failed, null);
  assert.match(levels(r, 'warning').join('\n'), /cache save failed/);
});

test('api fixture file is still the shape the tests assume', () => {
  assert.ok(Array.isArray(api.runs.workflow_runs));
});

// reuse_pr_run (#19)
const SHA = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const reuseFs = {
  ...realFs,
  readText: (p) => {
    const t = realFs.readText(p);
    return p.endsWith('ci-guard.json') ? JSON.stringify({ ...JSON.parse(t), reuse_pr_run: true }) : t;
  },
};
const push = { event: 'push', sha: SHA, ref: 'refs/heads/main', defaultBranch: 'main' };
const commit = (tree) => ({ commit: { tree: { sha: tree } } });
function reuseRoutes({ prTree = 'T1', conclusions = { lint: 'success', test: 'success', e2e: 'success' }, runs, pulls } = {}) {
  const jobs = Object.entries(conclusions).map(([name, conclusion]) => ({ name, conclusion }));
  return {
    ...usageRoutes(),
    [`/repos/${REPO}/commits/${SHA}`]: commit('T1'),
    [`/repos/${REPO}/commits/${HEAD}`]: commit(prTree),
    [`/repos/${REPO}/commits/${SHA}/pulls?per_page=100`]: pulls ?? [{ number: 7, merged_at: 'x', merge_commit_sha: SHA, head: { sha: HEAD } }],
    [`/repos/${REPO}/actions/runs?head_sha=${HEAD}&event=pull_request&status=completed&per_page=100`]: {
      workflow_runs: runs ?? [{ id: 55, path: '.github/workflows/ci.yml', created_at: '2026-12-12T00:00:00Z', run_number: 3 }],
    },
    [`/repos/${REPO}/actions/runs/55/jobs?filter=latest&per_page=100`]: { total_count: jobs.length, jobs },
  };
}
const reuse = (routes, over = {}) => go({ ctx: push, fs: reuseFs, http: recordedHttp(routes), ...over });

test('reuse: equal tree and green full run skip the heavy tier and write evidence', async () => {
  const r = await reuse(reuseRoutes());
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test']);
  assert.deepEqual(JSON.parse(r.outputs.required), ['lint', 'test']);
  assert.match(r.summary, /skipped/);
  assert.match(r.summary, /Pull request: 7/);
  assert.match(r.summary, /Run ID: 55/);
  assert.equal(r.summary.match(/T1/g).length, 2);
});

test('reuse: different tree runs the full set', async () => {
  const r = await reuse(reuseRoutes({ prTree: 'T2' }));
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  assert.match(r.summary, /differs/);
});

test('reuse: a fast-tier-only PR run runs the full set', async () => {
  const r = await reuse(reuseRoutes({ conclusions: { lint: 'success', test: 'success', e2e: 'skipped' } }));
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  const r2 = await reuse(reuseRoutes({ conclusions: { lint: 'success', test: 'success' } }));
  assert.deepEqual(JSON.parse(r2.outputs.jobs), ['lint', 'test', 'e2e']);
});

test('reuse: a failed or cancelled job runs the full set', async () => {
  for (const bad of ['failure', 'cancelled']) {
    const r = await reuse(reuseRoutes({ conclusions: { lint: 'success', test: bad, e2e: 'success' } }));
    assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  }
});

test('reuse: a failed PR lookup runs the full set', async () => {
  const routes = reuseRoutes();
  delete routes[`/repos/${REPO}/commits/${SHA}/pulls?per_page=100`];
  const r = await reuse(routes);
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  assert.equal(r.failed, null);
  assert.match(r.summary, /lookup failed/);
});

test('reuse: off by default, and only on the default branch push', async () => {
  const log = [];
  const off = await go({ ctx: push, http: recordedHttp(reuseRoutes(), log) });
  assert.deepEqual(JSON.parse(off.outputs.jobs), ['lint', 'test', 'e2e']);
  assert.ok(!log.some((p) => p.includes('/pulls')));
  const other = await reuse(reuseRoutes(), { ctx: { ...push, ref: 'refs/heads/dev' } });
  assert.deepEqual(JSON.parse(other.outputs.jobs), ['lint', 'test', 'e2e']);
  const pr = await reuse(reuseRoutes(), { ctx: { event: 'pull_request' } });
  assert.equal(pr.summary, '');
});

test('reuse: job display names that differ from ids are mapped from the workflow file', async () => {
  const names = { lint: 'Lint', test: 'Unit tests', e2e: 'Backend build' };
  const wf = (extra = {}) => 'jobs:\n' + Object.keys(names).map((id) => `  ${id}:\n    name: ${extra[id] ?? names[id]}\n`).join('');
  const fsWith = (text) => ({ ...reuseFs, readText: (p) => (p.endsWith('workflows/ci.yml') ? text : reuseFs.readText(p)) });
  const conc = (o) => Object.fromEntries(Object.entries(names).map(([id, n]) => [n, o[id] ?? 'success']));
  const ok = reuseRoutes({ conclusions: conc({}) });
  const r = await reuse(ok, { fs: fsWith(wf()) });
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test']);
  const skipped = await reuse(reuseRoutes({ conclusions: conc({ e2e: 'skipped' }) }), { fs: fsWith(wf()) });
  assert.deepEqual(JSON.parse(skipped.outputs.jobs), ['lint', 'test', 'e2e']);
  const matrix = await reuse(ok, { fs: fsWith(wf({ e2e: '${{ matrix.os }}' })) });
  assert.deepEqual(JSON.parse(matrix.outputs.jobs), ['lint', 'test', 'e2e']);
});

test('reuse: a job outside the full set may be skipped in the PR run, one inside may not', async () => {
  const mk = () => ({ ...reuseFs, readText: (p) => {
    const t = reuseFs.readText(p);
    if (!p.endsWith('ci-guard.json')) return t;
    const c = JSON.parse(t);
    return JSON.stringify({ ...c, jobs: [...c.jobs, 'audit'], tiers: { ...c.tiers, heavy: [...c.tiers.heavy, 'audit'] } });
  } });
  const wf = 'jobs:\n  lint:\n    name: Lint\n  test:\n    name: Unit tests\n  e2e:\n    name: Backend build\n  audit:\n    name: Dependency audit\n';
  const fsX = { ...mk(), readText: (p) => (p.endsWith('workflows/ci.yml') ? wf : mk().readText(p)) };
  const base = { Lint: 'success', 'Unit tests': 'success', 'Backend build': 'success', 'Dependency audit': 'skipped' };
  const r = await reuse(reuseRoutes({ conclusions: base }), { fs: fsX });
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'audit']);
  const r2 = await reuse(reuseRoutes({ conclusions: { ...base, 'Unit tests': 'skipped' } }), { fs: fsX });
  assert.deepEqual(JSON.parse(r2.outputs.jobs), ['lint', 'test', 'e2e', 'audit']);
});

const prApi = (draft, sha) => ({ [`/repos/${REPO}/pulls/9`]: { draft, head: { sha } } });
const prCtx = (draft, headSha = 'aaa') => ({ prNumber: 9, headSha, draft });

test('payload says draft but the API says ready: the full set runs and the summary notes the newer head', async () => {
  const r = await go({ ctx: prCtx(true, 'old'), http: recordedHttp({ ...usageRoutes(1), ...prApi(false, 'new') }) });
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test', 'e2e']);
  assert.match(r.summary, /Draft state: ready \(event payload: draft\)/);
  assert.match(r.summary, /older head/);
  assert.match(r.summary, /Current head: new/);
});

test('payload says ready but the API says draft: the fast tier runs and no usage is read', async () => {
  const log = [];
  const r = await go({ ctx: prCtx(false), http: recordedHttp({ ...usageRoutes(1), ...prApi(true, 'aaa') }, log) });
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test']);
  assert.ok(!log.some((p) => p.includes('/actions/runs')));
  assert.doesNotMatch(r.summary, /older head/);
});

test('an unreadable pull request falls back to the payload draft state with a warning', async () => {
  const r = await go({ ctx: prCtx(true), http: recordedHttp(usageRoutes(1)) });
  assert.deepEqual(JSON.parse(r.outputs.jobs), ['lint', 'test']);
  assert.match(levels(r, 'warning').join('\n'), /cannot read pull request 9/);
});
