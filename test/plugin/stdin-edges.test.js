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

test('B1: an escape that shells decode differently makes the text unknown, not a literal', async () => {
  for (const c of [
    "printf '\\147h pr ready 42\\n' | sh",
    "printf '\\0147h pr ready 42\\n' | sh",
    "printf '%b\\n' '\\147h pr ready 42' | sh",
    "printf '\\u0067h pr ready 42\\n' | bash",
    "printf '\\U00000067h pr ready 42\\n' | bash",
    "printf '\\x67h pr ready 42\\n' | sh",
    "echo -e '\\u0067h pr ready 42' | bash",
    "echo -e '\\147h pr ready 42' | bash",
    "echo '\\147h pr ready 42' | sh", // the echo of dash decodes it
    "echo -e 'a\\cb' | sh",
  ]) {
    await denies(c);
  }
  // the escapes every shell reads the same way still give a literal
  await needs(`printf '${READY}\\n' | sh`, 'ready');
  await needs(`printf 'echo a\\t1\\n${READY}\\n' | sh`, 'ready');
  await needs(`echo -e 'echo a\\n${READY}' | sh`, 'ready');
  await needs(`printf '%b' '${READY}\\n' | sh`, 'ready');
  await passes("printf 'echo hi\\n' | sh");
});

test('B2: a script path that names stdin is found after the path is normalised', async () => {
  for (const p of ['/dev/stdin', '/dev//stdin', '/dev/./stdin', '//dev/stdin', '/dev/fd/0', '/dev/fd/00', '/proc/self/fd/0', '/proc/self/fd/../fd/0', '/proc/1234/fd/0']) {
    await needs(`echo '${READY}' | sh ${p}`, 'ready');
    await needs(`echo '${READY}' | bash -- ${p}`, 'ready');
    await denies(`sh ${p} < cmds.txt`);
  }
  await needs(`echo '${READY}' | source -- /dev/stdin`, 'ready');
  await needs(`echo '${READY}' | . -- /dev//stdin`, 'ready');
  await needs(`echo '${READY}' | . /dev/./stdin`, 'ready');
  // any other descriptor, and a path that is built at run time under /dev or /proc, is unknown
  await denies(`bash /dev/fd/3 3<<< '${READY}'`);
  await denies(`sh /dev/fd/3 3< cmds.txt`);
  await denies('sh /proc/$$/fd/0');
  await denies('sh /proc/self/fd/3');
  await denies('source /dev/fd/4');
  await denies('sh /dev/tty');
  // other paths are scripts, not stdin
  await passes('sh /dev/null');
  await passes('sh dev/stdin');
  await passes('sh ./dev/stdin');
  await passes('sh /tmp/script.sh');
  await passes('source -- ./env.sh');
});

test('B3: exec with only redirects sets the stdin of every later shell', async () => {
  await needs(`exec <<< '${READY}'; sh`, 'ready');
  await needs(`exec 0<<< '${READY}'; bash`, 'ready');
  await needs(`exec <<EOF\n${READY}\nEOF\nsh`, 'ready');
  await needs(`exec < <(echo '${READY}'); sh`, 'ready');
  await needs(`exec <<< '${READY}'\nsh -s`, 'ready');
  await denies('exec < cmds.txt; sh');
  await denies('exec <&3; bash');
  await denies('exec 3< cmds.txt; sh /dev/fd/3');
  await denies('exec <<< "$CMD"; sh');
  await denies('{ exec < cmds.txt; sh; }');
  // redirects of other descriptors, /dev/null, and exec with a command are not a source
  await passes('exec 3< cmds.txt; sh script.sh');
  await passes('exec < /dev/null; sh');
  await passes('exec >log 2>&1; ls');
  await passes('exec 2>&1; sh -c "echo hi"');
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

test('B5: coproc gives its command a pipe from the parent', async () => {
  await denies('coproc sh');
  await denies('coproc bash -s');
  await denies('coproc { sh; }');
  await denies('coproc X { sh; }');
  await denies('coproc X { bash -s; }');
  await denies(`coproc sh; echo '${READY}' >&"\${COPROC[1]}"`);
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
    'echo hi | (cat)',
  ]) {
    await passes(c);
  }
});
