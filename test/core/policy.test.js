import test from 'node:test';
import assert from 'node:assert/strict';
import { withDefaults } from '../../src/core/config.js';
import { checkPolicy } from '../../src/core/policy.js';
import { fixture, jsonFixture } from '../helpers.js';

const config = () => withDefaults(structuredClone(jsonFixture('p1/config.json')));
const FILE = '.github/workflows/ci.yml';
const run = (text, cfg = config(), extra = {}) =>
  checkPolicy({ config: cfg, workflows: [{ file: FILE, text }], ...extra });
const rules = (vs) => [...new Set(vs.map((v) => v.rule))];

test('the valid fixture passes', () => {
  assert.deepEqual(run(fixture('p1/valid.yml')), []);
});

test('a config with draft_only still passes the policy test', () => {
  const cfg = config();
  cfg.draft_only = ['test'];
  assert.deepEqual(run(fixture('p1/valid.yml'), cfg), []);
});

// One weakened fixture per rule. Each must report exactly that rule.
for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
  test(`P1 rule ${n}: weakened fixture reports exactly rule ${n}`, () => {
    const vs = run(fixture(`p1/rule${n}.yml`));
    assert.deepEqual(rules(vs), [n], JSON.stringify(vs));
  });
}

test('P1 rule 5: a summary job without `if: always()` reports exactly rule 5', () => {
  const vs = run(fixture('p1/rule5-no-always.yml'));
  assert.deepEqual(rules(vs), [5], JSON.stringify(vs));
  assert.match(vs[0].message, /if: always\(\)/);
});

test('P1 rule 5: a conditional `if` on the summary job is not `always()`', () => {
  const text = fixture('p1/valid.yml').replace('    if: always()\n', "    if: github.event_name == 'push'\n");
  assert.deepEqual(rules(run(text)), [5]);
});

test('P1 rule 5: the wrapped form of `always()` is accepted', () => {
  const text = fixture('p1/valid.yml').replace('    if: always()\n', '    if: ${{ always() }}\n');
  assert.deepEqual(run(text), []);
});

test('P1 rule 10: protected_files must cover the config file', () => {
  const cfg = config();
  cfg.protected_files = ['.github/workflows/**'];
  assert.deepEqual(rules(run(fixture('p1/valid.yml'), cfg)), [10]);
});

test('P1 rule 10: protected_files must cover every workflow file', () => {
  const cfg = config();
  cfg.protected_files = ['.github/ci-guard.json'];
  assert.deepEqual(rules(run(fixture('p1/valid.yml'), cfg)), [10]);
});

test('P1 rule 10: protected_files must cover every local action path', () => {
  const cfg = config();
  cfg.protected_files = ['.github/workflows/**', '.github/ci-guard.json'];
  const vs = run(fixture('p1/valid.yml'), cfg, { localActionPaths: ['.github/actions/setup'] });
  assert.deepEqual(rules(vs), [10]);
  assert.match(vs[0].file, /actions\/setup/);
});

test('a covered local action passes rules 8 and 10', () => {
  const text = fixture('p1/rule8.yml');
  const cfg = config();
  cfg.protected_files.push('.github/scripts/**');
  assert.deepEqual(run(text, cfg, { localActionPaths: ['.github/actions/setup'] }), []);
});

test('rule 9 is off when require_sha_pins is false', () => {
  const cfg = config();
  cfg.require_sha_pins = false;
  assert.deepEqual(run(fixture('p1/rule9.yml'), cfg), []);
});

test('rule 9 accepts a docker digest and rejects a docker tag', () => {
  const digest = 'a'.repeat(64);
  const withUses = (u) => fixture('p1/valid.yml').replace('      - run: npm ci && npm test', `      - uses: ${u}\n      - run: npm ci && npm test`);
  assert.deepEqual(run(withUses(`docker://alpine@sha256:${digest}`)), []);
  assert.deepEqual(rules(run(withUses('docker://alpine:3.20'))), [9]);
});

test('rule 6 ignores a job that calls a reusable workflow, and rule 9 still covers it', () => {
  const text = fixture('p1/valid.yml') + `
  extra:
    needs: guard
    if: contains(fromJSON(needs.guard.outputs.jobs), 'extra')
    uses: example-org/shared/.github/workflows/x.yml@main
`;
  const cfg = config();
  cfg.jobs.push('extra');
  const vs = run(text.replace('needs: [guard, lint, test, e2e]', 'needs: [guard, lint, test, e2e, extra]'), cfg);
  assert.deepEqual(rules(vs), [9]);
});

test('the `if` may be written with the expression wrapper', () => {
  const text = fixture('p1/valid.yml').replace(
    "if: contains(fromJSON(needs.guard.outputs.jobs), 'lint')",
    "if: ${{ contains(fromJSON(needs.guard.outputs.jobs), 'lint') }}",
  );
  assert.deepEqual(run(text), []);
});

test('needs may be a single string', () => {
  assert.deepEqual(run(fixture('p1/valid.yml')), [], 'valid fixture uses `needs: guard` strings');
});

test('an unparseable workflow is reported', () => {
  const vs = run('jobs: [unclosed');
  assert.equal(vs[0].rule, 'parse');
});

test('a non-mapping workflow is reported', () => {
  assert.equal(run('- a\n- b\n')[0].rule, 'parse');
});

test('a missing configured workflow file is reported', () => {
  const vs = checkPolicy({ config: config(), workflows: [] });
  assert.equal(vs[0].rule, 'parse');
  assert.match(vs[0].message, /was not found/);
});

test('rules 1-5 and 7 read only the configured workflow; 6, 8, 9, 10 read every workflow', () => {
  const other = `name: other\non: push\njobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n`;
  const vs = checkPolicy({
    config: config(),
    workflows: [{ file: FILE, text: fixture('p1/valid.yml') }, { file: '.github/workflows/other.yml', text: other }],
  });
  assert.deepEqual(rules(vs), [6, 9]);
  assert.ok(vs.every((v) => v.file === '.github/workflows/other.yml'));
});

test('a guard action from another repository does not count', () => {
  const text = fixture('p1/valid.yml').replace('OmarElaraby26/ci-guard/actions/guard', 'someone-else/ci-guard/actions/guard');
  assert.deepEqual(rules(run(text)), [3]);
});

test('a summary step that omits required is rule 5', () => {
  const text = fixture('p1/valid.yml').replace('          required: ${{ needs.guard.outputs.required }}\n', '');
  assert.deepEqual(rules(run(text)), [5]);
});

test('the shipped example consumer passes P1', async () => {
  const { readFileSync } = await import('node:fs');
  const dir = new URL('../../examples/consumer/', import.meta.url);
  const cfg = withDefaults(JSON.parse(readFileSync(new URL('.github/ci-guard.json', dir), 'utf8')));
  const text = readFileSync(new URL('.github/workflows/ci.yml', dir), 'utf8');
  assert.deepEqual(checkPolicy({ config: cfg, workflows: [{ file: FILE, text }] }), []);
});
