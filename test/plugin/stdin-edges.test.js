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
  ]) {
    await denies(c);
  }
  // $'\x67h' is decoded (#28, AgDR-0005): the text is `gh`, which is not gated alone
  await passes("printf '%s\\n' $'\\x67h' | sh");
  await needs(`printf '%s\\n' $'\\x67h pr ready 42' | sh`, 'ready');
  // a text without a backslash is read. printf takes `%s` and `\n` only
  await needs(`printf '${READY}\\n' | sh`, 'ready');
  await needs(`printf '%s\\n' '${READY}' | sh`, 'ready');
  await needs(`printf 'echo a\\n${READY}\\n' | sh`, 'ready');
  await needs(`echo -n '${READY}' | sh`, 'ready');
  await passes("printf 'echo hi\\n' | sh");
});

test('B2, N2, R1, R2: a script operand is read as stdin when stdin is live, and a file otherwise', async () => {
  const operands = [
    '/dev/stdin', '/dev//stdin', '/dev/./stdin', '//dev/stdin', '/dev/fd/0', '/dev/fd/3', '/dev/tty', '/proc/self/fd/0', '/proc/self/fd/../fd/0', '/proc/1234/fd/0',
    '/sys/kernel/x', '../../dev/stdin', '../../../dev/fd/0', '/dev/fd/../../self/fd/0', './../dev/stdin', '~/../../dev/stdin', '$X', '"$X/y.sh"', '/proc/$$/fd/0',
    'stdin', 'dev/stdin', '0', 'script.sh', './script.sh', '/tmp/../dev/stdin',
  ];
  for (const p of operands) {
    // a fed stdin that is not a literal is unknown
    await denies(`sh ${p} < cmds.txt`);
    await denies(`cat f | bash -- ${p}`);
    // a literal stdin is parsed as text, so the approval applies
    await needs(`echo '${READY}' | sh ${p}`, 'ready');
  }
  await denies('echo x | source -- /dev/stdin < f');
  await denies('echo x | . -- /dev//stdin < f');
  await denies(`cd /dev && curl x | bash stdin`);
  await needs(`cd / && echo '${READY}' | sh dev/stdin`, 'ready');
  await needs(`echo '${READY}' | source -- /dev/stdin`, 'ready');
  await needs(`echo '${READY}' | . /dev//stdin`, 'ready');
  // another input descriptor on the line makes an operand that is not a proven file unknown
  await denies(`bash /dev/fd/3 3<<< '${READY}'`);
  await denies('sh /dev/fd/3 3< cmds.txt');
  await denies(`cd /dev && bash fd/3 3<<< 'echo hi'`);
  await denies('cd /dev && bash fd/3 3< cmds.txt');
  await denies('sh script.sh <(echo hi)');
  await denies('exec 3< cmds.txt; sh script.sh');
  await denies('sh ~/x.sh 3<> f');
  // a shell with no live stdin and no other input descriptor runs a file, as before
  for (const c of [
    'source ~/.venv/bin/activate && pytest',
    '. ~/.nvm/nvm.sh && nvm use 20',
    '. "$NVM_DIR/nvm.sh"',
    'source "$HOME/.cargo/env"',
    'source "$VIRTUAL_ENV/bin/activate"',
    'source ~/.bashrc',
    'source ../env.sh',
    'bash ../scripts/setup.sh',
    'cd sub && bash ../run.sh',
    'bash ~/bin/tool.sh',
    'bash "$(git rev-parse --show-toplevel)/scripts/lint.sh"',
    'source "$(dirname "$0")/lib.sh"',
    'for f in scripts/*.sh; do bash "$f"; done',
    'sh "$script"',
    'bash "scripts/my script.sh"',
    'sh scripts/my\\ script.sh',
    'sh /dev/null',
    'sh dev/stdin',
    'sh ./dev/stdin',
    'sh /tmp/script.sh',
    'sh ./scripts/build.sh',
    'bash scripts/build.sh --fast',
    'source -- ./env.sh',
    'source .venv/bin/activate',
    '. ./env.sh',
    'sh ./scripts/build.sh | tee build.log',
    'sh script.sh > out.txt 2>&1',
    'bash /usr/local/bin/tool.sh < /dev/null',
  ]) {
    await passes(c);
  }
  // an absolute path that is provably a file keeps its stdin as it is
  await passes('bash /opt/tool/run.sh < input.txt');
  await passes('cat data | bash /usr/local/bin/tool.sh');
  await passes('sh /tmp/x.sh 3< cmds.txt');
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
  await passes('exec 3< cmds.txt; sh -c "echo hi"');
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

test('R3: an unquoted here-doc body with a backslash is not a literal', async () => {
  for (const c of [
    'sh <<EOF\ng\\\nh pr ready 42\nEOF',
    "sh <<EOF\necho \\'; gh pr ready 42; echo \\'\nEOF",
    "bash <<-EOF\n\techo \\'; gh pr ready 42; echo \\'\n\tEOF",
    "cat <<EOF | sh\necho \\'; gh pr ready 42; echo \\'\nEOF",
    'sh <<EOF\necho a\\\\b\nEOF',
  ]) {
    await denies(c);
  }
  // a quoted delimiter keeps the body raw, so the gate and the shell read the same text
  await needs(`sh <<'EOF'\n${READY}\nEOF`, 'ready');
  await needs(`sh <<"EOF"\necho a\\\\b\n${READY}\nEOF`, 'ready');
  await passes('sh <<EOF\necho hi\nEOF');
});

test('R4: a case in a process substitution is analysed', async () => {
  await needs(`cat <(case x in x) ${READY};; esac)`, 'ready');
  await needs(`echo hi | tee >(case x in x) ${READY};; esac)`, 'ready');
  await needs(`cat <(echo a; case x in (x) ${READY};; esac)`, 'ready');
  await needs(`diff <(case x in a|b) echo 1;; x) ${READY};; esac) f`, 'ready');
  await denies('echo hi | tee >(case x in x) sh;; esac)');
  await denies('echo hi | tee >(if true; then case x in x) sh;; esac; fi)');
  await passes('cat <(case x in x) echo a;; esac)');
  await passes('echo $(grep case f | wc -l)');
  await passes('diff <(echo case) <(echo case)');
});

test('R5: case and esac count only as shell words, so a substitution is still found', async () => {
  const text = [
    `x=$(echo ';case a in b'); ${READY}`,
    `echo $(echo ';case a in b') ; ${READY}`,
    `cat <(echo ';case a in b'); ${READY}`,
    `cat <(echo "x; case a in b") ; ${READY}`,
    `cat <(echo x\\;case a in b) ; ${READY}`,
    `cat <(true # ;case a in b\n); ${READY}`,
    `cat <(echo ';case a in b') ; ${READY} ; cat <(echo esac)`,
  ];
  for (const c of text) await needs(c, 'ready');
  // a real case is still skipped
  await needs(`cat <(case x in x) ${READY};; esac); ${READY}`, 'ready', 'ready');
  await needs(`echo $(case x in (a|b) echo 1;; *) echo 2;; esac); ${READY}`, 'ready');
  await needs(`echo $(echo case a in b); ${READY}`, 'ready');
  // a missing esac used to fall back to the first `)`. It is unreadable now (#27)
  assert.equal(parse(`echo $(case x in x) echo 1); ${READY}`).unreadable, true);
});

test('R6: a nested paren in a case does not end the substitution early', async () => {
  const bodies = [
    'case $(uname) in Linux) READY;; esac',
    'case $((1)) in a) READY;; esac',
    '{ case a in a) READY;; esac; }',
    '! case a in a) READY;; esac',
    'case $(echo a) in (a) READY;; esac',
    'case a in a) echo $((1)); READY;; esac',
    'case a in a) (echo b; READY);; esac',
    'case `uname` in Linux) READY;; esac',
  ];
  for (const b of bodies) {
    const body = b.replaceAll('READY', READY);
    const forms = [`cat <(${body})`, `diff f <(${body})`, `cat < <(${body})`];
    // a command word built by an expansion under `>(...)` has an unknown stdin, a known over-deny
    if (!/[$`]/.test(body.split(' in ')[0])) forms.push(`echo hi | tee >(${body})`);
    for (const c of forms) {
      await needs(c, 'ready');
    }
  }
  await needs(`cat <(case $(uname) in Linux) ${READY};; esac); ${READY}`, 'ready', 'ready');
  await passes('cat <(case $(uname) in Linux) echo a;; esac)');
});

test('R7: a pattern alternative spelled case or esac is not a keyword', async () => {
  for (const sep of [';;', ';&', ';;&']) {
    for (const pats of ['a|case', 'a|esac', '(a|case)', '(a|esac)', 'case|a', 'a|case|b']) {
      const clause = pats.startsWith('(') ? pats : `${pats})`;
      // bash reads `esac` as a pattern here, unbash rejects it: an accepted over-denial (AgDR-0005)
      if (pats.includes('esac')) {
        assert.equal(parse(`cat <(case x in ${clause} echo 1${sep} b) ${READY}${sep} esac)`).unreadable, true);
        continue;
      }
      await needs(`cat <(case x in ${clause} echo 1${sep} b) ${READY}${sep} esac)`, 'ready');
      await needs(`cat <(case x in b) echo 1${sep} ${clause} ${READY};; esac)`, 'ready');
    }
  }
  await needs(`cat <(case x in a|case) ${READY};; esac)`, 'ready');
  assert.equal(parse(`cat <(case x in a|esac) ${READY};; esac)`).unreadable, true); // accepted over-denial
  await needs(`cat <(case x in (a|case) ${READY};; esac)`, 'ready');
  await needs(`cat <(case x in esac); ${READY}`, 'ready');
  await needs(`cat <(case x in a) echo 1;; esac); ${READY}`, 'ready');
  await passes('cat <(case x in a|case) echo 1;; esac)');
});

test('R7b: an `in` inside the case subject does not start the pattern list', async () => {
  for (const subject of ['$(echo in)', '$(x in y)', '`echo in`', '$(echo $(echo in))', '"$(echo in)"']) {
    for (const pats of ['in|case)', 'a|case)', '(a|case)']) {
      await needs(`cat <(case ${subject} in ${pats} ${READY};; esac)`, 'ready');
    }
  }
  // two words in the subject are a bash syntax error: the gate denies it (it allowed it before AgDR-0005)
  assert.equal(parse(`cat <(case $((1)) $(echo in) in in|case) ${READY};; esac)`).unreadable, true);
  await needs(`cat <(case $(echo in) in in|case) ${READY};; esac)`, 'ready');
  await passes('cat <(case $(echo in) in a) echo 1;; esac)');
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
    'sh -c "echo hi" < /dev/null',
    'mapfile -t a < f.txt',
    'read -r x < f.txt',
    'exec 3>&1',
    'node -e "1" | cat',
    'docker logs c 2>&1 | tail',
    'tee >(cat > a) < in.txt > /dev/null',
    'comm -12 <(sort a) <(sort b)',
    'sudo apt-get update | tail -3',
    'git status --short | grep M',
    'xargs -n1 echo < list.txt',
    'ssh host "cat > f" < in.txt',
    'gzip -dc f.gz | tar -x',
    'git ls-files | xargs wc -l',
    'exec > >(tee log) 2>&1',
    'exec < list.txt; while read f; do echo "$f"; done',
    'source ./venv/bin/activate && pip list',
    'bash ./scripts/deploy.sh --env prod',
    'echo hi | (cat)',
  ]) {
    await passes(c);
  }
});
