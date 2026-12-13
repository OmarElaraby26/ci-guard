import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const MAIN = new URL('../../src/actions/summary/main.js', import.meta.url).pathname;
const ok = { result: 'success' };

function run(inputs) {
  const env = { PATH: process.env.PATH };
  for (const [k, v] of Object.entries(inputs)) env[`INPUT_${k.toUpperCase()}`] = v;
  const r = spawnSync(process.execPath, [MAIN], { env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}
const j = JSON.stringify;

test('green when the guard and the required jobs succeeded', () => {
  const r = run({ needs: j({ guard: ok, lint: ok }), required: j(['lint']) });
  assert.equal(r.code, 0, r.out);
});

test('red on a skipped required job', () => {
  const r = run({ needs: j({ guard: ok, lint: { result: 'skipped' } }), required: j(['lint']) });
  assert.equal(r.code, 1);
  assert.match(r.out, /required job "lint" was skipped/);
});

test('red on a failed guard', () => {
  assert.equal(run({ needs: j({ guard: { result: 'failure' } }), required: '[]' }).code, 1);
});

test('budget-skipped jobs are named in a warning and stay green', () => {
  const r = run({ needs: j({ guard: ok, lint: ok, e2e: { result: 'skipped' } }), required: j(['lint']), 'budget-skipped': j(['e2e']) });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /heavy tier skipped by the CI budget pre-check: e2e/);
});

test('a custom guard-job id is honoured', () => {
  assert.equal(run({ needs: j({ gate: ok, lint: ok }), required: j(['lint']), 'guard-job': 'gate' }).code, 0);
});

test('bad input is a failure, not a crash', () => {
  for (const inputs of [
    { needs: 'not json' },
    { needs: '[]' },
    { needs: j({ guard: ok }), required: '{}' },
    { needs: j({ guard: ok }), required: 'x' },
  ]) {
    const r = run(inputs);
    assert.equal(r.code, 1, r.out);
  }
});
