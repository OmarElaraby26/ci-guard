#!/usr/bin/env node
/**
 * Differential harness (AgDR-0005, conditions 3 and 4). It runs a text in real shells and asks the
 * gate parser the same question. The stand-in for a gated command is `zz`: an executable that
 * appends to a log file. A "hidden command" is a text where a shell ran `zz`, the parser did not
 * mark the text unreadable, and the parse holds no command `zz`. The pass criterion is zero
 * hidden commands.
 *
 * Inputs: the shape list, the corpus of texts from the plugin tests, and seeded mutations of both.
 * Safety: each run uses an empty working directory and a PATH with only the `zz` stub, so no
 * external command exists. Builtins still run. Run it on a CI runner or a machine you can lose.
 *
 *   node test/differential/harness.mjs [--shell name=cmd ...] [--mutations N] [--seed S] [--require name,...]
 *   node test/differential/harness.mjs --record bash-5.2.21.json     (record the shape results of the first shell)
 *
 * A shell is `name=executable [args]`. Default: bash, dash and `busybox ash`, each skipped when missing.
 * `--require` makes a missing shell an error. `residuals.json` lists texts that are known and accepted.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHAPES } from './shapes.js';
import { parse } from '../../src/plugin/shell.js';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
const MUTATIONS = Number(opt('--mutations', 2000));
const SEED = Number(opt('--seed', 1));
const required = (opt('--require', '') || '').split(',').filter(Boolean);

const sandbox = mkdtempSync(join(tmpdir(), 'ci-guard-diff-'));
const stubDir = join(sandbox, 'bin');
const work = join(sandbox, 'work');
mkdirSync(stubDir);
mkdirSync(work);
const log = join(sandbox, 'zz.log');
// The stub logs, then kills its whole process group, so a loop that calls it does not run on.
writeFileSync(join(stubDir, 'zz'), '#!/bin/sh\necho RAN >> "$ZZLOG"\nkill -9 0\n');
chmodSync(join(stubDir, 'zz'), 0o755);

function shellList() {
  const given = all('--shell');
  const defs = given.length ? given : ['bash=bash', 'dash=dash', 'busybox-ash=busybox ash'];
  return defs.map((d) => {
    const [name, ...rest] = d.split('=');
    const [exe, ...pre] = rest.join('=').split(' ');
    const abs = spawnSync('sh', ['-c', `command -v ${exe}`], { encoding: 'utf8' }).stdout.trim() || exe;
    // A shell works when it runs a command. Version text: `--version` (bash), the first line of
    // `busybox` with no arguments, or the package version of dash. dash has no version option.
    const probe = spawnSync(abs, [...pre, '-c', 'echo ok'], { encoding: 'utf8' });
    const ok = !probe.error && probe.status === 0 && probe.stdout.trim() === 'ok';
    const first = (r) => ((r.stdout || r.stderr || '').split('\n')[0] || '').trim();
    let version = 'missing';
    if (ok) {
      if (exe === 'busybox') version = first(spawnSync(abs, [], { encoding: 'utf8' }));
      else {
        const v = spawnSync(abs, [...pre, '--version'], { encoding: 'utf8' });
        if (v.status === 0) version = first(v);
        else {
          const pkg = spawnSync('dpkg-query', ['-W', '-f=${Version}', basename(abs)], { encoding: 'utf8' });
          version = pkg.status === 0 ? `${basename(abs)} ${pkg.stdout.trim()} (package version)` : `${basename(abs)} (no version option)`;
        }
      }
    }
    return { name, exe: abs, pre, ok, version };
  });
}

let runNo = 0;
function runIn(sh, text) {
  const runLog = `${log}.${++runNo}`;
  writeFileSync(runLog, '');
  const env = { PATH: stubDir, ZZLOG: runLog, HOME: work, TMPDIR: work, LC_ALL: 'C.UTF-8' };
  // detached: a new process group, so the stub can kill the run without killing the harness
  const r = spawnSync(sh.exe, [...sh.pre, '-c', text], { cwd: work, env, input: '', encoding: 'utf8', timeout: 1500, killSignal: 'SIGKILL', detached: true });
  try {
    process.kill(-r.pid, 'SIGKILL'); // a background loop that outlives the shell
  } catch {
    // the group is already gone
  }
  const ran = readFileSync(runLog, 'utf8').includes('RAN');
  rmSync(runLog, { force: true });
  const err = `${r.stderr ?? ''}`;
  return { ran, syntaxOk: !/syntax error|unexpected EOF|Syntax error|unterminated/.test(err) };
}

// --- seeded mutations
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const TOKENS = ["'", '"', '`', '$(', ')', '(', '{ ', '; }', '<<EOF\n', '\nEOF\n', '\nEOF)\n', ';', '&&', '||', '|', '<(', '>(', "$'", '\\\n', '\n', 'case x in a) ', ';; esac', ';&', '$((', '))', '${x:-', '}', '#', ' zz ', ' zz', 'coproc ', 'time ', '! ', 'eval ', '<<<', '<<-EOF\n\t', '\\', '$x', '${y//)/z}', '[[ ', ' ]]', 'x=', '2>&1 ', 'function f { ', 'f() ', '\\x7a', '\\172'];
function mutate(seeds, rand) {
  const pick = (a) => a[Math.floor(rand() * a.length)];
  let t = pick(seeds);
  const n = 1 + Math.floor(rand() * 3);
  for (let i = 0; i < n; i++) {
    const at = Math.floor(rand() * (t.length + 1));
    const op = Math.floor(rand() * 8);
    if (op <= 2) t = t.slice(0, at) + pick(TOKENS) + t.slice(at);
    else if (op === 3) t = t.slice(0, at) + t.slice(at + 1 + Math.floor(rand() * 3));
    else if (op === 4) t = t.slice(0, at) + pick(TOKENS) + t.slice(at + 1);
    else if (op === 5) t = t.slice(0, at) + pick(seeds).slice(Math.floor(rand() * 8));
    else if (op === 6) t = `${pick(['$(', '"', '`', '{ ', '( ', 'eval "', "bash -c '"])}${t}${pick([')', '"', '`', '; }', ' )', '"', "'"])}`;
    else t = `${t}\n${pick(seeds)}`;
    if (t.length > 600) t = t.slice(0, 600);
  }
  return t;
}

// --- main
const shells = shellList();
for (const s of shells) console.log(`${s.ok ? 'shell' : 'skip '} ${s.name}: ${s.version}`);
const missing = required.filter((r) => !shells.find((s) => s.name === r && s.ok));
if (missing.length) {
  console.error(`required shell missing: ${missing.join(', ')}`);
  process.exit(2);
}
// --expect name=text: the version line of the shell must hold the text (a runner image changes)
const wrong = all('--expect').filter((e) => {
  const [n, ...v] = e.split('=');
  return !shells.find((s) => s.name === n && s.ok && s.version.includes(v.join('=')));
});
if (wrong.length) {
  console.error(`shell version mismatch: ${wrong.join(', ')}`);
  process.exit(2);
}
const live = shells.filter((s) => s.ok);

if (args.includes('--record')) {
  const file = opt('--record');
  const sh = live[0];
  const rec = { shell: sh.version, shapes: {} };
  for (const [id, src] of SHAPES) rec.shapes[id] = runIn(sh, src);
  writeFileSync(join(here, file), `${JSON.stringify(rec, null, 1)}\n`);
  console.log(`recorded ${SHAPES.length} shapes from ${sh.version}`);
  rmSync(sandbox, { recursive: true, force: true });
  process.exit(0);
}

const residualsFile = join(here, 'residuals.json');
const residuals = new Map((existsSync(residualsFile) ? JSON.parse(readFileSync(residualsFile, 'utf8')) : []).map((r) => [r.text, r.reason]));
const corpus = readFileSync(join(here, 'corpus-b.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const seeds = [...SHAPES.map((s) => s[1]), ...corpus];
const rand = rng(SEED);
const inputs = [...seeds];
for (let i = 0; i < MUTATIONS; i++) inputs.push(mutate(seeds, rand));

const hasZz = (p) => p.commands.some((c) => basename(c.argv[0]) === 'zz');
const stats = Object.fromEntries(live.map((s) => [s.name, { ran: 0, hidden: 0, accepted: 0, errored: 0 }]));
const hidden = [];
let known = 0;
for (const text of inputs) {
  const p = parse(text);
  for (const sh of live) {
    const r = runIn(sh, text);
    const st = stats[sh.name];
    if (!r.ran) continue;
    st.ran++;
    // the gate denies an unreadable text, and a command that runs stdin text it cannot read (E-stdin)
    if (p.unreadable || p.commands.some((c) => c.stdinDyn || c.dynName || c.dynText)) {
      st.errored++;
      continue;
    }
    if (hasZz(p)) {
      st.accepted++;
      continue;
    }
    if (residuals.has(text)) {
      known++;
      continue;
    }
    st.hidden++;
    hidden.push({ shell: sh.name, text });
  }
}
console.log(`inputs: ${inputs.length} (${SHAPES.length} shapes, ${corpus.length} corpus texts, ${MUTATIONS} mutations, seed ${SEED})`);
for (const [name, st] of Object.entries(stats)) console.log(`${name}: zz ran ${st.ran}, found ${st.accepted}, parser denied ${st.errored}, HIDDEN ${st.hidden}`);
if (known) console.log(`known residuals matched: ${known}`);
for (const h of hidden.slice(0, 40)) console.log(`HIDDEN [${h.shell}] ${JSON.stringify(h.text)}`);
rmSync(sandbox, { recursive: true, force: true });
process.exit(hidden.length ? 1 : 0);
