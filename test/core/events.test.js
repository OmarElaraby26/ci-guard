import test from 'node:test';
import assert from 'node:assert/strict';
import { withDefaults } from '../../src/core/config.js';
import { applyBudget, decideJobs, evaluateSummary, needsBudgetRead } from '../../src/core/events.js';
import { jsonFixture } from '../helpers.js';

const config = withDefaults(jsonFixture('p1/config.json'));
const CODE = ['src/a.js'];

test('push, dispatch and schedule run every job and require every job', () => {
  for (const event of ['push', 'workflow_dispatch', 'schedule']) {
    const d = decideJobs({ config, event, draft: false, files: [] });
    assert.deepEqual(d.jobs, ['lint', 'test', 'e2e']);
    assert.deepEqual(d.required, ['lint', 'test', 'e2e']);
  }
});

test('ready pull request runs every needed job', () => {
  const d = decideJobs({ config, event: 'pull_request', draft: false, files: CODE });
  assert.deepEqual(d.jobs, ['lint', 'test', 'e2e']);
  assert.deepEqual(d.classes, ['full']);
});

test('draft pull request runs the fast tier only', () => {
  const d = decideJobs({ config, event: 'pull_request', draft: true, files: CODE });
  assert.deepEqual(d.jobs, ['lint', 'test']);
  assert.deepEqual(d.required, ['lint', 'test']);
});

test('docs-only pull request runs lint only, draft or not', () => {
  for (const draft of [true, false]) {
    assert.deepEqual(decideJobs({ config, event: 'pull_request', draft, files: ['README.md'] }).jobs, ['lint']);
  }
});

test('budget read happens for push and ready pull requests only', () => {
  assert.equal(needsBudgetRead({ event: 'push', draft: false }), true);
  assert.equal(needsBudgetRead({ event: 'pull_request', draft: false }), true);
  assert.equal(needsBudgetRead({ event: 'pull_request', draft: true }), false);
  assert.equal(needsBudgetRead({ event: 'schedule', draft: false }), false);
});

test('budget block on a pull request removes the heavy tier from jobs and required', () => {
  const base = decideJobs({ config, event: 'pull_request', draft: false, files: CODE });
  const d = applyBudget({ config, event: 'pull_request', decision: base, state: 'block' });
  assert.deepEqual(d.jobs, ['lint', 'test']);
  assert.deepEqual(d.required, ['lint', 'test']);
  assert.deepEqual(d.budgetSkipped, ['e2e']);
});

test('budget block on a push keeps every job', () => {
  const base = decideJobs({ config, event: 'push', draft: false, files: [] });
  const d = applyBudget({ config, event: 'push', decision: base, state: 'block' });
  assert.deepEqual(d.jobs, ['lint', 'test', 'e2e']);
  assert.deepEqual(d.budgetSkipped, []);
});

test('warn, ok and unknown never remove a job', () => {
  const base = decideJobs({ config, event: 'pull_request', draft: false, files: CODE });
  for (const state of ['ok', 'warn', 'unknown']) {
    assert.deepEqual(applyBudget({ config, event: 'pull_request', decision: base, state }).jobs, base.jobs);
  }
});

const ok = { result: 'success' };
test('summary passes when the guard and every required job succeeded', () => {
  const r = evaluateSummary({ needs: { guard: ok, lint: ok, test: ok }, required: ['lint', 'test'], guardJob: 'guard' });
  assert.deepEqual(r, { ok: true, failures: [] });
});

test('summary passes when a job outside required was skipped', () => {
  const r = evaluateSummary({ needs: { guard: ok, lint: ok, e2e: { result: 'skipped' } }, required: ['lint'], guardJob: 'guard' });
  assert.equal(r.ok, true);
});

test('summary fails on a skipped required job', () => {
  const r = evaluateSummary({ needs: { guard: ok, lint: ok, test: { result: 'skipped' } }, required: ['lint', 'test'], guardJob: 'guard' });
  assert.equal(r.ok, false);
  assert.match(r.failures[0], /"test" was skipped/);
});

test('summary fails on a failed or cancelled job, required or not', () => {
  for (const result of ['failure', 'cancelled']) {
    const r = evaluateSummary({ needs: { guard: ok, lint: ok, e2e: { result } }, required: ['lint'], guardJob: 'guard' });
    assert.equal(r.ok, false);
  }
});

test('summary fails when the guard did not succeed or is absent', () => {
  assert.equal(evaluateSummary({ needs: { guard: { result: 'failure' }, lint: ok }, required: [], guardJob: 'guard' }).ok, false);
  assert.equal(evaluateSummary({ needs: { lint: ok }, required: [], guardJob: 'guard' }).ok, false);
});

test('summary fails when a required job is missing from needs', () => {
  const r = evaluateSummary({ needs: { guard: ok }, required: ['lint'], guardJob: 'guard' });
  assert.match(r.failures[0], /missing from needs/);
});

test('summary fails on an unexpected required result', () => {
  const r = evaluateSummary({ needs: { guard: ok, lint: { result: 'weird' } }, required: ['lint'], guardJob: 'guard' });
  assert.equal(r.ok, false);
});

test('a budget-skipped job is not required, so the summary stays green', () => {
  const base = decideJobs({ config, event: 'pull_request', draft: false, files: CODE });
  const d = applyBudget({ config, event: 'pull_request', decision: base, state: 'block' });
  const needs = { guard: ok, lint: ok, test: ok, e2e: { result: 'skipped' } };
  assert.equal(evaluateSummary({ needs, required: d.required, guardJob: 'guard' }).ok, true);
});

test('draft_only job runs on a draft only, not on a ready pull request or a push', () => {
  const c = { ...config, draft_only: ['test'] };
  assert.deepEqual(decideJobs({ config: c, event: 'pull_request', draft: true, files: CODE }).jobs, ['lint', 'test']);
  const ready = decideJobs({ config: c, event: 'pull_request', draft: false, files: CODE });
  assert.deepEqual(ready.jobs, ['lint', 'e2e']);
  assert.deepEqual(ready.required, ['lint', 'e2e']);
  const push = decideJobs({ config: c, event: 'push', draft: false, files: [] });
  assert.deepEqual(push.jobs, ['lint', 'e2e']);
  assert.deepEqual(push.required, ['lint', 'e2e']);
});
