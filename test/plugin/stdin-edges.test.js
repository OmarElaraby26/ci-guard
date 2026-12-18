import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../src/plugin/shell.js';
import { analyze } from '../../src/plugin/rules.js';
import { stubCtx } from './helpers.js';

// Edges of the stdin rule (#22, review of PR 26): escapes, descriptor paths, `exec`, output
// process substitution and `coproc`.

async function run(cmd) {
  const r = await analyze(parse(cmd).commands, stubCtx());
  return { codes: r.denies.map((d) => d.code), actions: r.needs.map((n) => n.action) };
}
const needs = async (cmd, ...actions) => assert.deepEqual(await run(cmd), { codes: [], actions }, cmd);
const denies = async (cmd, code = 'E-stdin') => {
  const r = await run(cmd);
  assert.ok(r.codes.includes(code), `${cmd}: expected ${code}, got ${JSON.stringify(r)}`);
  assert.deepEqual(r.actions, [], `${cmd}: a denied command leaves no approval need`);
};
const passes = async (cmd) => assert.deepEqual(await run(cmd), { codes: [], actions: [] }, cmd);

const READY = 'gh pr ready 42';

test('B1, N1: a text is a literal only if it has no backslash, except \n in a printf format', async () => {
  for (const c of [
    "printf '\\147h pr ready 42\\n' | sh",
    "printf '\\0147h pr ready 42\\n' | sh",
    "printf '%b\\n' '\\147h pr ready 42' | sh",
    "printf '%b\\n' 'echo \\\"a\\\"' | sh",
    "printf '\\u0067h pr ready 42\\n' | bash",
    "printf '\\x67h pr ready 42\\n' | sh",
    "printf 'echo \\\"a\\\"\\n' | sh",
    "printf '%s\\n' 'echo \\\"a\\\"' | sh",
    "printf '%d\\n' 5 | sh",
    "printf 'a\\tb\\n' | sh",
    "echo -e '\\u0067h pr ready 42' | bash",
    "echo -e 'echo a' | sh",
    "echo -E 'echo a' | sh",
    "echo -ne 'echo a' | sh",
    "echo '\\147h pr ready 42' | sh", // the echo of dash decodes it
    "echo 'echo \\\"a\\\"' | sh",
    "printf '%s\\n' $'\\x67h' | sh",
  ]) {
    await denies(c);
  }
  // a text without a backslash is read. printf takes `%s` and `\n` only
  await needs(`printf '${READY}\\n' | sh`, 'ready');
  await needs(`printf '%s\\n' '${READY}' | sh`, 'ready');
  await needs(`printf 'echo a\\n${READY}\\n' | sh`, 'ready');
  await needs(`echo -n '${READY}' | sh`, 'ready');
  await passes("printf 'echo hi\\n' | sh");
});

test('B2, N2: the script operand of a shell is a plain path, or its source is unknown', async () => {
  for (const p of [
    '/dev/stdin', '/dev//stdin', '/dev/./stdin', '//dev/stdin', '/dev/fd/0', '/dev/fd/3', '/dev/tty', '/proc/self/fd/0', '/proc/self/fd/../fd/0', '/proc/1234/fd/0',
    '/sys/kernel/x', '../../dev/stdin', '../../../dev/fd/0', '/dev/fd/../../self/fd/0', './../dev/stdin', '~/../../dev/stdin', '~/x.sh', '../x.sh', '$X', '"$X/y.sh"', '/proc/$$/fd/0', 'a/../b.sh',
  ]) {
    await denies(`echo '${READY}' | sh ${p}`);
    await denies(`sh ${p} < cmds.txt`);
    await denies(`bash -- ${p}`);
  }
  await denies('echo x | source -- /dev/stdin');
  await denies('echo x | . -- /dev//stdin');
  await denies('echo x | source ../../dev/stdin');
  await denies('. ~/.bashrc');
  await denies(`bash /dev/fd/3 3<<< '${READY}'`);
  await denies('sh /dev/fd/3 3< cmds.txt');
  // a plain path is a script file, as before
  await passes('sh dev/stdin');
  await passes('sh ./dev/stdin');
  await passes('sh /tmp/script.sh');
  await passes('sh ./scripts/build.sh');
  await passes('bash scripts/build.sh --fast');
  await passes('source -- ./env.sh');
  await passes('source .venv/bin/activate');
  await passes('. ./env.sh');
});

test('B3, N3: exec with an input redirect makes every stdin-reading shell in the command unknown', async () => {
  for (const c of [
    `exec <<< '${READY}'; sh`,
    `exec 0<<< '${READY}'; bash`,
    `exec <<EOF\n${READY}\nEOF\nsh`,
    `exec < <(echo '${READY}'); sh`,
    'exec < cmds.txt; sh',
    'exec <&3; bash',
    'exec <<< "$CMD"; sh',
    // the redirect on exec reaches the shell through any scope
    `{ exec <<< '${READY}'; } < f; sh`,
    `{ exec <<< '${READY}'; sh; } < f`,
    `(exec <<< '${READY}'; sh) < f`,
    `(exec <<< '${READY}'; sh)`,
    `echo hi | (exec <<< '${READY}'; sh)`,
    `for i in 1; do exec <<< '${READY}'; done < f; sh`,
    `while true; do exec <<< '${READY}'; sh; break; done < f`,
    `eval "exec <<< '${READY}'"; sh`,
    `bash -c "exec <<< '${READY}'"; sh`,
    `sh -c 'exec < cmds.txt; sh'`,
    `sh; exec <<< '${READY}'`,
    '(exec < f; wc -l); sh', // a redirect that does not leak out of a subshell is still denied
    `if true; then exec < f; fi; echo hi | sh`,
  ]) {
    await denies(c);
  }
  // redirects of other descriptors, /dev/null, and exec with a command are not a source
  await passes('exec 3< cmds.txt; sh script.sh');
  await passes('exec < /dev/null; sh');
  await passes('exec >log 2>&1; ls');
  await passes('exec 2>&1; sh -c "echo hi"');
  await passes('exec 3>&1');
  await needs(`exec sh <<< '${READY}'`, 'ready');
});

test('B4: a shell inside an output process substitution reads an unknown stdin', async () => {
  await denies(`echo '${READY}' | tee >(sh)`);
  await denies(`echo '${READY}' > >(sh)`);
  await denies(`echo '${READY}' | tee >(bash -s) > /dev/null`);
  await denies(`echo '${READY}' | tee >(cat | sh)`);
  await denies(`tee >(eval "$(cat)")`);
  await passes('echo hi | tee >(grep x) > /dev/null');
  await passes('exec > >(tee log.txt)');
  await passes("echo hi | tee >(sh -c 'echo ok')");
});

test('B5, N4: coproc in any form makes every stdin-reading shell in the command unknown', async () => {
  for (const c of [
    'coproc sh',
    'coproc bash -s',
    'coproc { sh; }',
    'coproc X { sh; }',
    'coproc X { bash -s; }',
    'coproc (sh)',
    'coproc X (sh)',
    'coproc X ( bash -s )',
    'coproc X while true; do sh; done',
    'coproc X if true; then sh; fi',
    'coproc X for i in 1; do sh; done',
    'coproc X case a in a) sh;; esac',
    `coproc sh; echo '${READY}' >&"\${COPROC[1]}"`,
    'echo hi | sh; coproc cat',
    'coproc cat; sh < f',
  ]) {
    await denies(c);
  }
  await passes('coproc cat');
  await passes("coproc sh -c 'echo hi'");
  await passes('coproc X { echo hi; }');
  await passes('coproc grep x');
});

test('the common agent commands that pipe, redirect or substitute are not denied', async () => {
  for (const c of [
    'git log --oneline | less',
    'git diff | head -50',
    'cat f | wc -l',
    'npm test 2>&1 | tail -20',
    'jq . < f.json',
    'while read -r l; do echo "$l"; done < files.txt',
    'while IFS= read -r l; do echo "$l"; done <<< "$list"',
    'diff <(sort a) <(sort b)',
    "python3 - <<'EOF'\nprint(1)\nEOF",
    'cat <<EOF | kubectl apply -f -\nkind: Pod\nEOF',
    "tar -cf - d | ssh h 'cat > x'",
    'ls | grep x | sort | uniq -c',
    'echo "$x" | base64 -d > out',
    'curl -s https://example.com/a.json | jq .a',
    'sort < in.txt > out.txt',
    'tee log.txt < in.txt',
    'cat <<EOF > file.txt\nhello\nEOF',
    'ps aux | grep node | awk \'{print $2}\'',
    'find . -name "*.js" | xargs wc -l',
    'echo done 2>&1 | tee run.log',
    'bash -c "ls | wc -l"',
    'sh ./scripts/build.sh | tee build.log',
    'bash script.sh < input.txt',
    'sh -c "echo hi" < /dev/null',
    'mapfile -t a < f.txt',
    'read -r x < f.txt',
    'exec 3>&1',
    'node -e "1" | cat',
    'docker logs c 2>&1 | tail',
    'tee >(cat > a) < in.txt > /dev/null',
    'comm -12 <(sort a) <(sort b)',
    'source ./venv/bin/activate && pip list',
    'bash ./scripts/deploy.sh --env prod',
    'echo hi | (cat)',
  ]) {
    await passes(c);
  }
});
