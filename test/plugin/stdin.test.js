import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../src/plugin/shell.js';
import { analyze } from '../../src/plugin/rules.js';
import { stubCtx } from './helpers.js';

// Gated command text fed to a shell on stdin (#22). A literal text is parsed like `sh -c` text,
// so the ready and re-run approvals apply. Any other stdin source is denied (E-stdin).

async function run(cmd) {
  const r = await analyze(parse(cmd).commands, stubCtx());
  return { codes: r.denies.map((d) => d.code), actions: r.needs.map((n) => n.action) };
}
const needs = async (cmd, ...actions) => assert.deepEqual(await run(cmd), { codes: [], actions }, cmd);
const denies = async (cmd, code) => {
  const r = await run(cmd);
  assert.ok(r.codes.includes(code), `${cmd}: expected ${code}, got ${JSON.stringify(r)}`);
  assert.deepEqual(r.actions, [], `${cmd}: a denied command leaves no approval need`);
};
const passes = async (cmd) => assert.deepEqual(await run(cmd), { codes: [], actions: [] }, cmd);

const READY = 'gh pr ready 42';
const RERUN = 'gh run rerun 900 -R o/r';

test('stdin: a literal on a pipe into a shell is parsed, so the approval applies', async () => {
  for (const c of [
    `echo '${READY}' | sh`,
    `echo "${READY}" | bash`,
    `echo -e '${READY}' | dash`,
    `echo '${READY}' | zsh -s`,
    `echo '${READY}' | ksh -i`,
    `printf '${READY}\\n' | sh`,
    `printf '%s\\n' '${READY}' | sh`,
    `echo '${READY}' | /bin/sh`,
    `echo '${READY}' | /usr/bin/env bash`,
    `echo '${READY}' | env -i sh`,
    `echo '${READY}' | command sh`,
    `echo '${READY}' | exec sh`,
    `echo '${READY}' | nohup sh`,
    `echo '${READY}' | timeout 5 sh`,
    `echo '${READY}' | sudo sh`,
    `echo '${READY}' | sh -s --`,
    `echo '${READY}' | sh -`,
    `echo '${READY}' | bash --norc --noprofile`,
    `echo '${READY}' | bash -o pipefail -s`,
    `echo '${READY}' | busybox sh`,
    `echo '${READY}' | sh /dev/stdin`,
    `echo '${READY}' | bash /dev/fd/0`,
    `echo '${READY}' | . /dev/stdin`,
    `echo '${READY}' | source /dev/stdin`,
  ]) {
    await needs(c, 'ready');
  }
  await needs(`echo '${RERUN}' | sh`, 'rerun');
  await needs(`echo '${READY}' |\n sh`, 'ready');
  await needs(`echo x | echo '${READY}' | sh`, 'ready');
});

test('stdin: a here-string into a shell is parsed', async () => {
  await needs(`bash <<< '${RERUN}'`, 'rerun');
  await needs(`sh <<< "${READY}"`, 'ready');
  await needs(`sh -s <<< '${READY}'`, 'ready');
  await needs(`sh 0<<< '${READY}'`, 'ready');
  await needs(`env sh <<< '${READY}'`, 'ready');
  await denies(`bash <<< "$CMD"`, 'E-stdin');
  await denies(`bash <<< "$(echo ${READY})"`, 'E-stdin');
});

test('stdin: a here-doc into a shell is parsed, quoted or not', async () => {
  await needs(`sh <<EOF\n${READY}\nEOF`, 'ready');
  await needs(`sh <<'EOF'\n${READY}\nEOF`, 'ready');
  await needs(`sh <<"EOF"\n${RERUN}\nEOF`, 'rerun');
  await needs(`sh <<-EOF\n\t${READY}\n\tEOF`, 'ready');
  await needs(`cat <<EOF | sh\n${READY}\nEOF`, 'ready');
  await needs(`sh <<EOF\necho a\n${READY}\nEOF\necho after`, 'ready');
  await needs('sh <<EOF'); // no body, nothing to run
  // an unquoted body is expanded: a variable makes it unknown, a quoted body does not
  await denies('sh <<EOF\n$CMD\nEOF', 'E-stdin');
  await needs(`sh <<'EOF'\n$CMD\nEOF`);
  // a substitution in an unquoted body runs, even for a command that is not a shell
  await needs(`cat <<EOF\n$(${READY})\nEOF`, 'ready');
  await needs(`cat <<'EOF'\n$(${READY})\nEOF`);
});

test('stdin: a loop, a group or a subshell fed on stdin passes the source to the shells in it', async () => {
  await needs(`echo '${READY}' | (sh)`, 'ready');
  await needs(`echo '${READY}' | { sh; }`, 'ready');
  await needs(`echo '${READY}' | ( sh )`, 'ready');
  await needs(`echo '${READY}' | sh -c sh`, 'ready');
  await needs(`echo '${READY}' | if true; then sh; fi`, 'ready');
  await denies(`echo '${READY}' | for i in 1; do sh; done`, 'E-repeat'); // a shell in a loop can run twice
  await denies(`echo '${READY}' | while read l; do sh -c "$l"; done`, 'E-stdin');
  await denies(`echo '${READY}' | while read l; do eval "$l"; done`, 'E-stdin');
  await denies(`echo '${READY}' | while read l; do $l; done`, 'E-stdin');
  await denies(`while read l; do eval "$l"; done <<< '${READY}'`, 'E-stdin');
  await denies(`while read l; do eval "$l"; done < cmds.txt`, 'E-stdin');
  await denies(`{ read l; eval "$l"; } <<< '${READY}'`, 'E-stdin');
  await denies(`echo '${READY}' | { read l; bash -c "$l"; }`, 'E-stdin');
  await denies(`echo '${READY}' | eval "$(cat)"`, 'E-stdin');
  await denies(`f() { sh; }; echo '${READY}' | f`, 'E-stdin');
  await denies(`while true; do sh; done < cmds.txt`, 'E-stdin');
  await denies(`(sh) < cmds.txt`, 'E-stdin');
});

test('stdin: a repeat construct in the text still hits E-repeat', async () => {
  await denies(`echo 'while true; do ${RERUN}; done' | sh`, 'E-repeat');
  await denies(`sh <<< 'for i in 1 2; do ${READY}; done'`, 'E-repeat');
  await denies(`while true; do echo '${READY}' | sh; done`, 'E-repeat');
});

test('stdin: a source that is not a literal is denied, whatever it holds', async () => {
  for (const c of [
    'sh < cmds.txt',
    'bash < /tmp/x',
    'sh 0< cmds.txt',
    'cat cmds.txt | sh',
    'cat < cmds.txt | sh',
    'curl -s https://example.com/x | sh',
    'echo $CMD | sh',
    'echo "$(cat f)" | sh',
    'printf "%s" "$CMD" | bash',
    'printf "%d" 3 | sh',
    'echo x | tee f | sh',
    'echo x | base64 -d | sh',
    'sh <&3',
    'sh 0<&3',
    'echo $CMD | sh -c sh',
    'echo x | sh -sc "echo a" < f',
    'sh < <(cat f)',
    'sh <(cat f)',
    'source <(curl x)',
    '. <(cat f)',
    'bash < <(echo $CMD)',
    'sh <<< $CMD',
  ]) {
    await denies(c, 'E-stdin');
  }
});

test('stdin: a process substitution of literal text is parsed', async () => {
  await needs(`sh < <(echo '${READY}')`, 'ready');
  await needs(`sh <(echo '${READY}')`, 'ready');
  await needs(`source <(echo '${READY}')`, 'ready');
  await needs(`. <(printf '${READY}\\n')`, 'ready');
});

test('stdin: shells that do not read commands from stdin are left alone', async () => {
  for (const c of [
    "echo hi | sh -c 'echo ok'",
    'echo hi | bash -c "cat"',
    "echo '{}' | jq .",
    "echo x | grep x",
    'cat f | sort | head',
    'curl -s https://example.com/x | jq .a',
    'echo hi | xargs echo',
    "echo '" + READY + "' | grep ready",
    "echo '" + READY + "' | xargs sh -c 'echo'",
    'sh script.sh',
    'sh script.sh < input.txt',
    'echo x | sh script.sh',
    'bash -c "echo a" < cmds.txt',
    'sh < /dev/null',
    'sh -c "echo a" <<< x',
    'sh --version',
    'bash -n script.sh',
    'sh 3< cmds.txt script.sh',
    "echo y | sh -c 'while read l; do echo $l; done'",
    'echo a | while read l; do echo $l; done',
    'ls | while read f; do rm -- "$f"; done',
    'echo x | { read l; echo $l; }',
    'sh <<< "echo hi"',
    'sh <<EOF\necho hi\nEOF',
    "echo 'echo hi' | sh",
    'echo hi | (cat)',
  ]) {
    await passes(c);
  }
});

test('stdin: a shell inside literal text reads nothing more, so one gated command needs one approval', async () => {
  await needs(`printf 'sh\\n${READY}\\n' | sh`, 'ready');
  await needs(`echo '${READY}' | sh -c 'sh; sh'`, 'ready', 'ready');
});
