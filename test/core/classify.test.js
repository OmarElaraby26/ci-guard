import test from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../../src/core/classify.js';
import { globToRegExp, matchGlob } from '../../src/core/glob.js';
import { jsonFixture } from '../helpers.js';

const { config, cases } = jsonFixture('core/classify-cases.json');

for (const c of cases) {
  test(`classify: ${c.name}`, () => {
    const out = classify(config, c.files);
    assert.deepEqual([...out.classes].sort(), [...c.classes].sort());
    assert.deepEqual(out.jobs, c.jobs);
  });
}

test('glob subset', () => {
  assert.ok(matchGlob('*.md', 'README.md'));
  assert.ok(!matchGlob('*.md', 'docs/README.md'), '* stays in one segment');
  assert.ok(matchGlob('**/*.md', 'README.md'), '**/ matches zero directories');
  assert.ok(matchGlob('**/*.md', 'a/b/c.md'));
  assert.ok(matchGlob('docs/**', 'docs/a/b/c.txt'));
  assert.ok(matchGlob('docs/**', 'docs/'));
  assert.ok(!matchGlob('docs/**', 'doc/a'));
  assert.ok(matchGlob('**', 'anything/at/all'));
  assert.ok(matchGlob('a.b', 'a.b'));
  assert.ok(!matchGlob('a.b', 'axb'), 'dot is literal');
  assert.ok(!matchGlob('a+b', 'aab'), 'regex characters are literal');
  assert.ok(matchGlob('.github/**', '.github/workflows/ci.yml'));
  assert.ok(globToRegExp('x') instanceof RegExp);
});
