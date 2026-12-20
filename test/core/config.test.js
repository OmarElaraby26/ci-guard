import test from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, withDefaults } from '../../src/core/config.js';
import { jsonFixture } from '../helpers.js';

const valid = () => structuredClone(jsonFixture('p1/config.json'));
const CFG = { configPath: '.github/ci-guard.json' };

test('a valid config passes', () => {
  assert.deepEqual(validateConfig(valid(), CFG), { ok: true, errors: [] });
});

test('the design example shape passes with the optional keys', () => {
  const c = valid();
  Object.assign(c, {
    $schema: 'https://example.invalid/schema.json',
    review: { post_comment: true, pending_timeout_minutes: 60, agent_types: ['reviewer'], agent_definitions: ['plugin/agents/reviewer.md'] },
    throwaway_branch_globs: ['ci/*'],
    allowed_labels: [],
    approvals: { expiry_hours: 4 },
    mcp_github_servers: ['github'],
  });
  c.protected_files.push('plugin/agents/**');
  c.budget.prices_usd_per_minute = { linux: 0.006 };
  assert.deepEqual(validateConfig(c, CFG).errors, []);
});

const rejects = (name, mutate, pattern) =>
  test(`rejects: ${name}`, () => {
    const c = valid();
    mutate(c);
    const r = validateConfig(c, CFG);
    assert.equal(r.ok, false);
    assert.match(r.errors.join('\n'), pattern);
  });

rejects('unknown top-level key', (c) => { c.budgett = {}; }, /unknown key "budgett"/);
rejects('unknown nested key', (c) => { c.budget.warn = 1; }, /unknown key "warn"/);
rejects('unknown version', (c) => { c.version = 2; }, /unsupported config version 2/);
rejects('missing required key', (c) => { delete c.tiers; }, /tiers/);
rejects('job in a class that is not in jobs', (c) => { c.classes[0].jobs = ['nope']; }, /not in jobs/);
rejects('job in default_class that is not in jobs', (c) => { c.default_class.jobs.push('nope'); }, /default_class names job "nope"/);
rejects('job in tiers that is not in jobs', (c) => { c.tiers.heavy.push('nope'); }, /tiers.heavy names job "nope"/);
rejects('draft_only job that is not in jobs', (c) => { c.draft_only = ['nope']; }, /draft_only names job "nope" that is not in jobs/);
rejects('job in no tier', (c) => { c.tiers.heavy = []; }, /job "e2e" must be in exactly one tier, found 0/);
rejects('job in two tiers', (c) => { c.tiers.heavy.push('lint'); }, /job "lint" must be in exactly one tier, found 2/);
rejects('warn not below block', (c) => { c.budget.warn_pct = 90; }, /warn_pct must be lower/);
rejects('percent out of range', (c) => { c.budget.block_pct = 101; }, /block_pct/);
rejects('reserve not below amount', (c) => { c.budget.ci_reserve_usd = 12; }, /ci_reserve_usd must be lower/);
rejects('same guard and summary job', (c) => { c.workflow.summary_job = 'guard'; }, /must differ/);
rejects('guard listed in jobs', (c) => { c.jobs.push('guard'); c.tiers.fast.push('guard'); }, /must not list the guard job/);
rejects('protected_files without the config file', (c) => { c.protected_files = ['.github/workflows/**']; }, /must cover the config file/);
rejects('reviewer definition not protected', (c) => { c.review = { agent_definitions: ['agents/r.md'] }; }, /reviewer definition agents\/r.md/);

test('a non-object is rejected', () => {
  assert.equal(validateConfig(null, CFG).ok, false);
  assert.equal(validateConfig('x', CFG).ok, false);
});

test('defaults are filled', () => {
  const c = withDefaults(valid());
  assert.equal(c.max_timeout_minutes, 30);
  assert.equal(c.budget.ci_deadline_seconds, 30);
  assert.equal(c.budget.prices_usd_per_minute.macos, 0.062);
  const bare = valid();
  delete bare.max_timeout_minutes;
  delete bare.require_sha_pins;
  delete bare.budget.ci_reserve_usd;
  const d = withDefaults(bare);
  assert.equal(d.max_timeout_minutes, 60);
  assert.equal(d.require_sha_pins, true);
  assert.equal(d.budget.ci_reserve_usd, 0);
});
