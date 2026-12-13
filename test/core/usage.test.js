import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetState, jobMinutes, periodId, periodStart, readUsage, runnerClass, sanitizeEntries } from '../../src/core/usage.js';
import { jsonFixture, recordedHttp } from '../helpers.js';

const api = jsonFixture('core/usage-api.json');
const NOW = new Date('2026-12-13T12:00:00Z');
const REPO = 'example-org/app';
const budget = { prices_usd_per_minute: { linux: 0.006, windows: 0.01, macos: 0.062, 'self-hosted': 0 } };

function routes() {
  const r = { [`/repos/${REPO}/actions/runs?created=%3E%3D2026-12-01`]: api.runs };
  for (const [id, body] of Object.entries(api.jobs)) r[`/repos/${REPO}/actions/runs/${id}/jobs?filter=all`] = body;
  return r;
}
const read = (over = {}) =>
  readUsage({ http: recordedHttp(routes()), repos: [REPO], budget, now: NOW, deadlineSeconds: 30, ...over });

// Expected cost by hand, from the fixture:
// run 101: lint 61s -> 2 min linux 0.012; test 180s -> 3 min 0.018; win 30s -> 1 min 0.010; mac 1s -> 1 min 0.062 = 0.102
// run 102: attempt 1 lint 120s -> 2 min 0.012; attempt 2 lint 10s -> 1 min 0.006; self-hosted 30 min -> 0 = 0.018
// run 103: lint 60s -> 1 min 0.006; in-flight test ignored = 0.006
// run 104: unknown label "gpu-large", 30s -> excluded and reported (bug #14), 0
// run 105: hosted lint 60s -> 1 min 0.006; self-hosted 30 min -> 0; third-party 40 min -> excluded and reported
const EXPECTED = 0.102 + 0.018 + 0.006 + 0 + 0.006;

test('period helpers use the UTC calendar month', () => {
  assert.equal(periodStart(new Date('2026-12-31T23:59:59Z')), '2026-12-01');
  assert.equal(periodId(new Date('2026-01-01T00:00:00Z')), '2026-01');
});

test('runner class from labels', () => {
  assert.equal(runnerClass(['ubuntu-latest']), 'linux');
  assert.equal(runnerClass(['Windows-2022']), 'windows');
  assert.equal(runnerClass(['macos-14']), 'macos');
  assert.equal(runnerClass(['self-hosted', 'linux']), 'self-hosted');
  assert.equal(runnerClass(['gpu-large']), null);
  assert.equal(runnerClass(undefined), null);
});

test('each job rounds up to a whole minute', () => {
  const j = (s, e) => jobMinutes({ started_at: s, completed_at: e });
  assert.equal(j('2026-12-01T00:00:00Z', '2026-12-01T00:00:01Z'), 1);
  assert.equal(j('2026-12-01T00:00:00Z', '2026-12-01T00:01:00Z'), 1);
  assert.equal(j('2026-12-01T00:00:00Z', '2026-12-01T00:01:01Z'), 2);
  assert.equal(j('2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'), 0);
  assert.equal(j('2026-12-01T00:00:00Z', null), null);
  assert.equal(j(null, '2026-12-01T00:00:00Z'), null);
  assert.equal(j('2026-12-01T00:01:00Z', '2026-12-01T00:00:00Z'), null);
});

test('reads usage from recorded fixtures: round-up, prices, attempts, in-flight, unknown labels', async () => {
  const u = await read();
  assert.equal(u.state, 'ok');
  assert.ok(Math.abs(u.usd - EXPECTED) < 1e-9, `got ${u.usd}, want ${EXPECTED}`);
  assert.deepEqual(u.unknownLabels, ['gpu-large', 'example-4vcpu-ubuntu-2204']);
  assert.deepEqual(u.byRepo, { [REPO]: u.usd });
});

test('only GitHub-hosted minutes count: self-hosted and third-party jobs add nothing (#14)', async () => {
  const only105 = routes();
  only105[`/repos/${REPO}/actions/runs?created=%3E%3D2026-12-01`] = { workflow_runs: [api.runs.workflow_runs[4]] };
  const u = await read({ http: recordedHttp(only105) });
  assert.ok(Math.abs(u.usd - 0.006) < 1e-9, `got ${u.usd}`);
  assert.deepEqual(u.unknownLabels, ['example-4vcpu-ubuntu-2204']);
});

test('a third-party label that merely contains ubuntu is not GitHub-hosted', () => {
  assert.equal(runnerClass(['example-4vcpu-ubuntu-2204']), null);
});

test('requests list jobs with filter=all and never use the timing endpoint', async () => {
  const log = [];
  await read({ http: recordedHttp(routes(), log) });
  assert.ok(log.every((p) => !p.includes('/timing')));
  assert.equal(log.filter((p) => p.includes('/jobs?filter=all')).length, 5);
});

test('only completed run attempts are cached', async () => {
  const u = await read();
  assert.deepEqual(Object.keys(u.entries).sort(), [
    `${REPO}:101:1`, `${REPO}:102:1`, `${REPO}:102:2`, `${REPO}:104:1`, `${REPO}:105:1`,
  ]);
  assert.ok(!(`${REPO}:103:1` in u.entries), 'in-progress run is not cached');
});

test('a warm cache skips job requests for cached attempts and gives the same figure', async () => {
  const cold = await read();
  const log = [];
  const warm = await read({ http: recordedHttp(routes(), log), entries: cold.entries });
  assert.ok(Math.abs(warm.usd - cold.usd) < 1e-9);
  assert.equal(log.filter((p) => p.includes('/jobs')).length, 1, 'only the in-progress run is read again');
});

test('the cache entry is cumulative: it keeps attempts that are not in this month list', async () => {
  const entries = { [`${REPO}:5:1`]: 1.5 };
  const u = await read({ entries });
  assert.equal(u.entries[`${REPO}:5:1`], 1.5);
  assert.ok(Math.abs(u.usd - EXPECTED) < 1e-9, 'a cached attempt that is not listed does not count');
});

test('a re-run with a cached first attempt only is read again for the new attempt', async () => {
  const log = [];
  const u = await read({ http: recordedHttp(routes(), log), entries: { [`${REPO}:102:1`]: 0.012 } });
  assert.ok(log.some((p) => p.includes('/runs/102/jobs')));
  assert.ok(Math.abs(u.usd - EXPECTED) < 1e-9);
});

test('invalid cache values are dropped, not trusted', async () => {
  const bad = {
    [`${REPO}:101:1`]: -5,
    [`${REPO}:102:1`]: 'NaN',
    [`${REPO}:104:1`]: Infinity,
    'not a key': 1,
    [`../etc:1:1`]: 1,
  };
  assert.deepEqual(sanitizeEntries(bad), {});
  assert.deepEqual(sanitizeEntries([1, 2]), {});
  assert.deepEqual(sanitizeEntries(null), {});
  const u = await read({ entries: bad });
  assert.ok(Math.abs(u.usd - EXPECTED) < 1e-9);
});

test('pagination follows every page of runs and of jobs', async () => {
  const runs = Array.from({ length: 150 }, (_, i) => ({ id: 1000 + i, run_attempt: 1, status: 'completed' }));
  const jobs = Array.from({ length: 101 }, (_, i) => ({
    id: i, run_attempt: 1, labels: ['ubuntu-latest'],
    started_at: '2026-12-01T00:00:00Z', completed_at: '2026-12-01T00:00:30Z',
  }));
  const base = `/repos/${REPO}/actions/runs?created=%3E%3D2026-12-01`;
  const r = {
    [`${base}#1`]: { workflow_runs: runs.slice(0, 100) },
    [`${base}#2`]: { workflow_runs: runs.slice(100) },
  };
  for (const run of runs.slice(0, 2)) {
    r[`/repos/${REPO}/actions/runs/${run.id}/jobs?filter=all#1`] = { jobs: jobs.slice(0, 100) };
    r[`/repos/${REPO}/actions/runs/${run.id}/jobs?filter=all#2`] = { jobs: jobs.slice(100) };
  }
  for (const run of runs.slice(2)) r[`/repos/${REPO}/actions/runs/${run.id}/jobs?filter=all`] = { jobs: [] };
  const u = await readUsage({ http: recordedHttp(r), repos: [REPO], budget, now: NOW, deadlineSeconds: 30 });
  assert.equal(u.state, 'ok', u.reason);
  assert.ok(Math.abs(u.usd - 2 * 101 * 0.006) < 1e-9);
  assert.equal(Object.keys(u.entries).length, 150);
});

test('a run list shorter than total_count (the 1,000 result cap) gives unknown usage', async () => {
  const base = `/repos/${REPO}/actions/runs?created=%3E%3D2026-12-01`;
  const runs = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, run_attempt: 1, status: 'completed' }));
  const r = { [`${base}#1`]: { total_count: 1500, workflow_runs: runs }, [`${base}#2`]: { total_count: 1500, workflow_runs: [] } };
  const u = await readUsage({ http: recordedHttp(r), repos: [REPO], budget, now: NOW, deadlineSeconds: 30 });
  assert.equal(u.state, 'unknown');
  assert.match(u.reason, /incomplete list.*total_count 1500, read 100/);
  assert.equal(u.usd, null);
});

test('a job list shorter than total_count also gives unknown usage', async () => {
  const r = routes();
  r[`/repos/${REPO}/actions/runs/101/jobs?filter=all`] = { total_count: 9, jobs: api.jobs['101'].jobs };
  const u = await read({ http: recordedHttp(r) });
  assert.equal(u.state, 'unknown');
  assert.match(u.reason, /incomplete list/);
});

test('the plugin shape: several repositories are summed', async () => {
  const other = 'example-org/lib';
  const r = routes();
  r[`/repos/${other}/actions/runs?created=%3E%3D2026-12-01`] = { workflow_runs: [{ id: 7, run_attempt: 1, status: 'completed' }] };
  r[`/repos/${other}/actions/runs/7/jobs?filter=all`] = {
    jobs: [{ run_attempt: 1, labels: ['ubuntu-latest'], started_at: '2026-12-01T00:00:00Z', completed_at: '2026-12-01T00:10:00Z' }],
  };
  const u = await read({ http: recordedHttp(r), repos: [REPO, other] });
  assert.ok(Math.abs(u.byRepo[other] - 0.06) < 1e-9);
  assert.ok(Math.abs(u.usd - (EXPECTED + 0.06)) < 1e-9);
});

test('the deadline makes the reading unknown and keeps the progress', async () => {
  let t = 0;
  const clock = () => t;
  const http = recordedHttp(routes());
  const slow = { get: async (p, o) => { t += 12000; return http.get(p, o); } };
  const u = await readUsage({ http: slow, repos: [REPO], budget, now: NOW, deadlineSeconds: 30, clock });
  assert.equal(u.state, 'unknown');
  assert.equal(u.reason, 'deadline');
  assert.equal(u.usd, null);
});

test('a request that throws after the deadline is reported as a deadline', async () => {
  let t = 0;
  const http = { get: async () => { t = 31000; throw new Error('aborted'); } };
  const u = await readUsage({ http, repos: [REPO], budget, now: NOW, deadlineSeconds: 30, clock: () => t });
  assert.equal(u.reason, 'deadline');
});

test('T4 fallback: a rejected token (403) gives unknown usage, not an error', async () => {
  const http = { get: async () => ({ status: 403, json: { message: 'Resource not accessible by integration' } }) };
  const u = await readUsage({ http, repos: [REPO], budget, now: NOW, deadlineSeconds: 30 });
  assert.equal(u.state, 'unknown');
  assert.equal(u.reason, 'http 403');
  assert.equal(u.usd, null);
});

test('a network error gives unknown usage', async () => {
  const http = { get: async () => { throw new Error('socket hang up'); } };
  const u = await readUsage({ http, repos: [REPO], budget, now: NOW, deadlineSeconds: 30 });
  assert.equal(u.state, 'unknown');
  assert.match(u.reason, /socket hang up/);
});

test('an unexpected response shape gives unknown usage', async () => {
  const http = { get: async () => ({ status: 200, json: { oops: true } }) };
  const u = await readUsage({ http, repos: [REPO], budget, now: NOW, deadlineSeconds: 30 });
  assert.equal(u.state, 'unknown');
  assert.match(u.reason, /unexpected response shape/);
});

test('budget state thresholds', () => {
  const b = { amount_usd: 12, warn_pct: 80, block_pct: 90, ci_reserve_usd: 1.2 };
  assert.equal(budgetState(null, b, { ci: true }).state, 'unknown');
  assert.equal(budgetState(0, b, { ci: true }).state, 'ok');
  // CI base is 10.8: 80 percent is 8.64, 90 percent is 9.72
  assert.equal(budgetState(8.63, b, { ci: true }).state, 'ok');
  assert.equal(budgetState(8.64, b, { ci: true }).state, 'warn');
  assert.equal(budgetState(9.72, b, { ci: true }).state, 'block');
  // plugin base is the full 12: 9.72 is only 81 percent
  assert.equal(budgetState(9.72, b, { ci: false }).state, 'warn');
  assert.equal(budgetState(10.8, b, { ci: false }).state, 'block');
});

test('recorded jobs-API payloads: only GitHub-hosted minutes count, third-party jobs are reported (#14)', async () => {
  const rec = jsonFixture('core/usage-api-recorded.json');
  const r = { [`/repos/${REPO}/actions/runs?created=%3E%3D2026-12-01`]: rec.runs };
  for (const [id, body] of Object.entries(rec.jobs)) r[`/repos/${REPO}/actions/runs/${id}/jobs?filter=all`] = body;
  const u = await readUsage({ http: recordedHttp(r), repos: [REPO], budget, now: NOW, deadlineSeconds: 30 });
  assert.equal(u.state, 'ok', u.reason);
  // 19 GitHub-hosted ubuntu-latest jobs add up to 25 whole minutes. The 26 third-party jobs
  // ran 54 minutes, which the 0.1.0 reader priced at the macOS rate (3.348 dollars).
  assert.ok(Math.abs(u.usd - 25 * 0.006) < 1e-9, `got ${u.usd}`);
  assert.deepEqual(u.unknownLabels, ['third-party-ubuntu-latest-2-vcpu']);
});

test('only the documented hosted label prefixes match: ubuntu-, windows-, macos-', () => {
  assert.equal(runnerClass(['ubuntu-24.04-arm']), 'linux');
  assert.equal(runnerClass(['ubuntu']), null);
  assert.equal(runnerClass(['ubuntuserver']), null);
  assert.equal(runnerClass(['windows']), null);
  assert.equal(runnerClass(['macosx']), null);
});
