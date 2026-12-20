import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse, basename } from '../../src/plugin/shell.js';
import { SHAPES } from '../differential/shapes.js';

// The shapes of AgDR-0005 against the recorded result of GNU bash 5.2.21 (conditions 2 and 3).
// `zz` stands for a gated command. A shape is covered when the parse holds a command `zz`, or is
// unreadable. A shape that bash does not run `zz` in may still show `zz` (an over-detection).

const rec = JSON.parse(readFileSync(new URL('../differential/bash-5.2.21.json', import.meta.url), 'utf8'));
const found = (p) => p.commands.some((c) => basename(c.argv[0]) === 'zz');

// Shapes that bash accepts and the gate denies. Each is an accepted over-denial of AgDR-0005.
// fz-array-trailing-word: unbash reads `x=(...)\172` as a plain word, so the adapter fails closed.
const OVER_DENIED = new Set(['fz-array-trailing-word']);
// The gate denies when the parse is unreadable, or a command has an unknown stdin, name or text.
const denied = (p) => p.unreadable || p.commands.some((c) => c.stdinDyn || c.dynName || c.dynText);

test('every shape that bash runs zz in is found or denied', () => {
  for (const [id, src] of SHAPES) {
    const r = rec.shapes[id];
    assert.ok(r, `${id}: no recorded result`);
    const p = parse(src);
    if (r.ran) assert.ok(denied(p) || found(p), `${id}: bash ran zz, the gate did not see it: ${JSON.stringify(src)}`);
  }
});

test('a shape that bash rejects is denied, and a shape that bash accepts is read', () => {
  for (const [id, src] of SHAPES) {
    const r = rec.shapes[id];
    const p = parse(src);
    if (!r.syntaxOk) assert.equal(p.unreadable, true, `${id}: bash rejects it, the gate must deny it`);
    else if (!OVER_DENIED.has(id)) assert.equal(p.unreadable, false, `${id}: bash accepts it (${p.failDetail ?? ''}): ${JSON.stringify(src)}`);
  }
});

test('the recorded results cover every shape', () => {
  assert.equal(Object.keys(rec.shapes).length, SHAPES.length);
  assert.match(rec.shell, /bash, version 5\.2\.21/);
});
