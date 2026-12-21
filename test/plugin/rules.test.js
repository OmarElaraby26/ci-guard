import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../src/plugin/shell.js';
import { analyze, GH_ALIASES } from '../../src/plugin/rules.js';
import { stubCtx } from './helpers.js';

async function run(cmd, ctxOpts) {
  const r = await analyze(parse(cmd).commands, stubCtx(ctxOpts));
  return { codes: r.denies.map((d) => d.code), needs: r.needs };
}
const denied = async (cmd, code, opts) => {
  const r = await run(cmd, opts);
  assert.ok(r.codes.includes(code), `${cmd}: expected ${code}, got ${JSON.stringify(r)}`);
};
const allowed = async (cmd, opts) => {
  const r = await run(cmd, opts);
  assert.deepEqual(r, { codes: [], needs: [] }, cmd);
};

test('E1: gh pr create without a draft flag is denied, in every spelling of the omission', async () => {
  for (const c of [
    'gh pr create --title x --body y',
    'gh pr create',
    'gh pr create --fill',
    'gh pr create -f',
    'gh pr create --draft=false',
    'gh pr create --draft=$FLAG',
    'gh pr create -t "--draft" -b x',
    'gh pr create -b --draft',
    'cd /tmp && gh pr create -R o/r -t x',
    'gh -R o/r pr create -t x',
    'bash -c "gh pr create -t x"',
    'eval "gh pr create -t x"',
    'echo $(gh pr create -t x)',
    'env GH_TOKEN=1 gh pr create -t x',
    '/usr/bin/gh pr create',
    'command gh pr create',
    'gh pr create -t x | cat',
  ]) await denied(c, 'E1');
});

test('E1: gh pr create with a draft flag passes', async () => {
  for (const c of ['gh pr create --draft', 'gh pr create -d', 'gh pr create --draft=true -t x', 'gh pr create -fd', 'gh pr create -t x -d -b y', 'gh pr create -w --draft']) await allowed(c);
});

test('E1: heredoc bodies and quoted text are not commands', async () => {
  await allowed("git commit -F - <<'EOF'\ngh pr create --title x\nEOF");
  await allowed('echo "gh pr create"');
  await allowed("git commit -m 'gh pr ready 42'");
});

test('E1: gh api POST pulls needs draft true', async () => {
  await denied('gh api repos/o/r/pulls -f title=t -f head=h -f base=main', 'E1');
  await denied('gh api -X POST repos/o/r/pulls -F draft=false -f title=t', 'E1');
  await denied('gh api repos/o/r/pulls --input -', 'E1');
  await denied('gh api repos/o/r/pulls --input body.json', 'E1', { files: { 'body.json': '{"title":"t"}' } });
  await denied('gh api repos/{owner}/{repo}/pulls -f title=t', 'E1');
  await allowed('gh api repos/o/r/pulls -f title=t -F draft=true');
  await allowed('gh api repos/o/r/pulls --input body.json', { files: { 'body.json': '{"title":"t","draft":true}' } });
  await allowed('gh api /repos/o/r/pulls -F draft=true -f title=t');
  await allowed('gh api https://api.github.com/repos/o/r/pulls -F draft=true');
});

test('E1: GraphQL createPullRequest needs isDraft true', async () => {
  const noDraft = 'mutation { createPullRequest(input: {repositoryId: "R", baseRefName: "main", headRefName: "h", title: "t"}) { pullRequest { id } } }';
  await denied(`gh api graphql -f query='${noDraft}'`, 'E1');
  await denied(`gh api graphql -f query='${noDraft.replace('title: "t"', 'title: "t", isDraft: false')}'`, 'E1');
  const draft = noDraft.replace('title: "t"', 'title: "t", isDraft: true');
  await allowed(`gh api graphql -f query='${draft}'`);
  await allowed("gh api graphql -f query='mutation($d: Boolean){ createPullRequest(input: {repositoryId: \"R\", baseRefName: \"m\", headRefName: \"h\", title: \"t\", isDraft: $d}) { clientMutationId } }' -F d=true");
});

test('E2: gh pr ready needs a typed approval; --undo does not', async () => {
  for (const c of ['gh pr ready 42', 'gh pr ready 42 -R o/r', 'gh pr ready https://github.com/o/r/pull/42', 'gh pr ready feature-branch', 'bash -c "gh pr ready 42"', 'GH_REPO=o/r gh pr ready 42']) {
    const r = await run(c);
    assert.deepEqual(r.codes, [], c);
    assert.deepEqual(r.needs, [{ action: 'ready', repo: 'o/r', pr: '42' }], c);
  }
  await allowed('gh pr ready 42 --undo');
  await denied('gh pr ready', 'E2'); // no resolvable PR
  await denied('gh pr ready $PR', 'E2');
  await denied('gh pr ready 42', 'E2', { repo: null });
});

test('E2: GraphQL markPullRequestReadyForReview needs a typed approval', async () => {
  const q = 'mutation { markPullRequestReadyForReview(input: {pullRequestId: "PR_node_42"}) { pullRequest { id } } }';
  const r = await run(`gh api graphql -f query='${q}'`);
  assert.deepEqual(r.needs, [{ action: 'ready', repo: 'o/r', pr: '42' }]);
  const v = await run("gh api graphql -f query='mutation($id: ID!){ markPullRequestReadyForReview(input:{pullRequestId:$id}){ clientMutationId } }' -f id=PR_node_42");
  assert.deepEqual(v.needs, [{ action: 'ready', repo: 'o/r', pr: '42' }]);
  await denied(q.replace('PR_node_42', 'PR_unknown').replace(/^/, "gh api graphql -f query='") + "'", 'E2');
  await allowed("gh api graphql -f query='mutation { convertPullRequestToDraft(input: {pullRequestId: \"X\"}) { clientMutationId } }'");
});

test('E4: gh run rerun and the REST rerun endpoints need a typed approval', async () => {
  const want = [{ action: 'rerun', repo: 'o/r', runId: '900' }];
  for (const c of [
    'gh run rerun 900',
    'gh run rerun 900 --failed',
    'gh run rerun --job 77',
    'gh run rerun -j 77',
    'gh run rerun 900 -R o/r',
    'gh api -X POST repos/o/r/actions/runs/900/rerun',
    'gh api repos/o/r/actions/runs/900/rerun-failed-jobs -X POST',
    'gh api -X POST repos/o/r/actions/jobs/77/rerun',
    'gh api repos/o/r/actions/runs/900/rerun -f enable_debug_logging=true',
  ]) {
    const r = await run(c);
    assert.deepEqual(r.codes, [], c);
    assert.deepEqual(r.needs, want, c);
  }
  await denied('gh run rerun', 'E4');
  await denied('gh run rerun $RUN', 'E4');
  await denied('gh run rerun 900', 'E4', { repo: null });
});

test('D: unlisted gh api writes are denied, reads and allow-listed writes pass', async () => {
  for (const c of [
    'gh api -X PUT repos/o/r/pulls/42/merge',
    'gh api -X POST repos/o/r/merges -f base=main -f head=h',
    'gh api -X POST repos/o/r/merge-upstream -f branch=main',
    'gh api -X PUT repos/o/r/contents/f.txt -f message=m -f content=Yw==',
    'gh api -X POST repos/o/r/git/refs -f ref=refs/heads/x -f sha=1',
    'gh api -X PATCH repos/o/r -f default_branch=x',
    'gh api -X PATCH repos/o/r/pulls/42 -f base=x',
    'gh api -X DELETE repos/o/r/git/refs/heads/x',
    'gh api -X POST repos/o/r/dispatches -f event_type=x',
    'gh api -X POST repos/o/r/actions/workflows/ci.yml/dispatches -f ref=main',
    'gh api repos/o/r/issues -f title=t',
    'gh api repos/o/r/pulls/42/comments --input -',
    'gh api -XPOST repos/o/r/merges',
    'gh api --method delete repos/o/r/issues/1/assignees/x',
    'gh api -X POST $ENDPOINT',
    'gh api -X $M repos/o/r/merges',
    'gh api -X PUT user/starred/o/r',
  ]) await denied(c, 'D-api');
  for (const c of [
    'gh api repos/o/r/pulls/42',
    'gh api -X GET repos/o/r/pulls -f state=open',
    'gh api repos/o/r/pulls --paginate -q ".[].number"',
    'gh api graphql -f query="query { viewer { login } }"',
    'gh api repos/o/r/issues/5/comments -f body=hi',
    'gh api repos/o/r/pulls/42/comments -f body=hi -f path=a -F line=1',
    'gh api repos/o/r/pulls/42/comments/9/replies -f body=hi',
    'gh api -X POST repos/o/r/actions/runs/900/cancel',
    'gh api -X POST repos/o/r/actions/runs/900/force-cancel',
  ]) await allowed(c);
});

test('D: unlisted GraphQL mutations and unreadable documents are denied', async () => {
  await denied("gh api graphql -f query='mutation { mergePullRequest(input:{pullRequestId:\"X\"}) { clientMutationId } }'", 'D-graphql');
  await denied("gh api graphql -f query='mutation { createCommitOnBranch(input:{}) { clientMutationId } }'", 'D-graphql');
  await denied("gh api graphql -f query='mutation { deleteRef(input:{refId:\"x\"}) { clientMutationId } }'", 'D-graphql');
  await denied("gh api graphql -f query='mutation { a: addComment(input:{}) {clientMutationId} b: updateRef(input:{}) {clientMutationId} }'", 'D-graphql');
  await denied('gh api graphql -f query="$Q"', 'D-graphql');
  await denied('gh api graphql --input -', 'D-graphql');
  await denied("gh api graphql -f query='mutation { ...F }'", 'D-graphql');
  await denied("gh api graphql -f query='mutation {'", 'D-graphql');
  await allowed("gh api graphql -f query='mutation { addComment(input:{subjectId:\"X\", body:\"b\"}) { clientMutationId } }'");
});

test('D: curl and wget writes to the GitHub API are denied, reads pass', async () => {
  for (const c of [
    'curl -X POST https://api.github.com/repos/o/r/merges',
    'curl -d @body.json https://api.github.com/repos/o/r/pulls',
    'curl --data-raw x https://api.github.com/graphql',
    'curl https://api.github.com/graphql -H "Authorization: bearer $T"',
    'curl -XDELETE https://api.github.com/repos/o/r/git/refs/heads/x',
    'wget --post-data=x https://api.github.com/repos/o/r/issues',
    'curl --request PUT https://api.github.com/repos/o/r/pulls/1/merge',
  ]) await denied(c, 'D-curl');
  await allowed('curl -s https://api.github.com/repos/o/r/pulls/42');
  await allowed('curl -X POST https://example.com/hook -d x');
  await allowed('wget https://api.github.com/repos/o/r');
});

test('D: gh alias changes are denied', async () => {
  await denied("gh alias set pc 'pr create'", 'D-alias');
  await allowed('gh alias list');
});

test('C: nested claude sessions are denied, harmless claude commands pass', async () => {
  for (const c of [
    'claude -p "hi"',
    'claude --print hi',
    'claude "do the thing"',
    'claude --resume abc',
    'claude --resume=abc',
    'claude -r abc',
    'claude -c',
    'claude --continue',
    'claude --session-id abc',
    'claude --session-id=abc -p x',
    'claude --model haiku -p x',
    '/home/u/.local/bin/claude -p x',
    'command claude -p x',
    'env claude -p x',
    'env FOO=1 /usr/bin/env claude --resume x',
    'npx @anthropic-ai/claude-code -p hi',
    'pnpm dlx @anthropic-ai/claude-code "x"',
    'tmux new-session -d "claude -p x"',
    "script -qc 'claude -p x' /dev/null",
    'bash -c "claude -p x"',
    'sudo -u bob claude -p x',
    'nohup claude -p x &',
    'timeout 5 claude -p x',
    'echo hi | claude -p',
  ]) await denied(c, 'C-claude');
  await denied('claude attach abc123', 'C-attach');
  for (const c of ['claude --version', 'claude -v', 'claude plugin list', 'claude mcp list', 'claude doctor', 'echo claude', 'ls ~/.claude']) await allowed(c);
});

test('C: keystroke injection commands are denied, harmless ones pass', async () => {
  for (const c of [
    'tmux send-keys -t 0 "/ci-guard:approve ready 1" Enter',
    'tmux -L sock send-keys x',
    'tmux -S /tmp/s paste-buffer -t 1',
    'tmux send x',
    'screen -S s -X stuff "x"',
    'screen -X stuff x',
    'kitty @ send-text x',
    'kitten @ send-text x',
    'wezterm cli send-text x',
    'xdotool type x',
    'bash -c "tmux send-keys x"',
  ]) await denied(c, 'C-inject');
  for (const c of ['tmux ls', 'tmux list-sessions', 'screen -ls', 'wezterm cli list', 'kitty --version']) await allowed(c);
});

test('unrelated commands pass without any API call', async () => {
  const ctx = stubCtx();
  for (const c of ['ls -la', 'git push origin feat/x', 'npm test', 'gh pr view 42', 'gh pr list', 'gh run view 900', 'gh run list', 'gh pr comment 42 -b hi', 'gh pr ready 42 --undo']) {
    const r = await analyze(parse(c).commands, ctx);
    assert.deepEqual(r, { denies: [], needs: [] }, c);
  }
  assert.deepEqual(ctx.api.calls, []);
});

test('cd changes the directory used to resolve the repository', async () => {
  const seen = [];
  const ctx = { ...stubCtx(), repoFromCwd: (d) => (seen.push(d), 'o/r') };
  await analyze(parse('cd /elsewhere && gh pr ready 42').commands, ctx);
  assert.deepEqual(seen, ['/elsewhere']);
});

test('D: editing the title or body of a PR or an issue is allowed, any other key is denied', async () => {
  const files = { 'b.md': 'text', 'both.json': '{"title":"t","body":"b"}', 'state.json': '{"state":"closed"}', 'mixed.json': '{"body":"b","base":"x"}' };
  for (const c of [
    'gh api -X PATCH repos/o/r/pulls/42 -F body=@b.md',
    'gh api -X PATCH repos/o/r/pulls/42 -f title=t',
    'gh api --method PATCH repos/o/r/pulls/42 -f title=t -F body=@b.md',
    'gh api -X PATCH repos/o/r/issues/7 -F body=@b.md',
    'gh api -X PATCH repos/o/r/issues/7 -f title=t -f body=b',
    'gh api -X PATCH repos/o/r/pulls/42 --input both.json',
  ]) await allowed(c, { files });
  for (const c of [
    'gh api -X PATCH repos/o/r/pulls/42 -f state=closed',
    'gh api -X PATCH repos/o/r/pulls/42 -f base=main',
    'gh api -X PATCH repos/o/r/pulls/42 -F body=@b.md -f base=main',
    'gh api -X PATCH repos/o/r/pulls/42 -F draft=false',
    'gh api -X PATCH repos/o/r/issues/7 -f state=closed',
    'gh api -X PATCH repos/o/r/issues/7 -f assignees[]=x',
    'gh api -X PATCH repos/o/r/pulls/42 --input state.json',
    'gh api -X PATCH repos/o/r/pulls/42 --input mixed.json',
    'gh api -X PATCH repos/o/r/pulls/42 --input -',
    'gh api -X PATCH repos/o/r/pulls/42 -f title=$T',
    'gh api -X PATCH repos/o/r/pulls/42',
    'gh api -X PATCH repos/o/r -f body=b',
    'gh api -X PATCH repos/o/r/pulls/42/comments/9 -f body=b',
  ]) await denied(c, 'D-api', { files });
});

test('D: label add and remove are allowed', async () => {
  await allowed('gh api -X POST repos/o/r/issues/1/labels -f labels[]=x');
  await allowed('gh api repos/o/r/issues/1/labels -f labels[]=x -f labels[]=y');
  await allowed('gh api -X DELETE repos/o/r/issues/1/labels/bug');
  await denied('gh api -X DELETE repos/o/r/labels/bug', 'D-api');
  await denied('gh api -X PUT repos/o/r/issues/1/labels -f labels[]=x', 'D-api');
});

test('E5: updating the branch of a draft PR passes, of a ready PR needs a typed approval', async () => {
  const want = (pr) => [{ action: 'update', repo: 'o/r', pr }];
  for (const c of ['gh api -X PUT repos/o/r/pulls/43/update-branch', 'gh api repos/o/r/pulls/43/update-branch -X PUT -f expected_head_sha=abc', 'gh pr update-branch 43', 'gh pr update-branch 43 --rebase', 'gh pr update-branch 43 -R o/r']) {
    const r = await run(c);
    assert.deepEqual(r.codes, [], c);
    assert.deepEqual(r.needs, want('43'), c);
  }
  for (const c of ['gh api -X PUT repos/o/r/pulls/42/update-branch', 'gh pr update-branch 42', 'gh pr update-branch feature-branch']) await allowed(c);
  await denied('gh pr update-branch', 'E5-update');
  await denied('gh pr update-branch $N', 'E5-update');
  await denied('gh api -X PUT repos/o/r/pulls/999/update-branch', 'E5-update'); // PR state unreadable: fail closed
  await denied('gh api -X POST repos/o/r/pulls/43/update-branch', 'D-api');
});

test('everyday gh subcommands stay allowed', async () => {
  const ctx = stubCtx();
  for (const c of [
    'gh pr merge 42 --squash',
    'gh pr merge 42 --auto --squash',
    'gh pr review 42 --approve',
    'gh pr review 42 --comment -b ok',
    'gh pr comment 42 -b hi',
    'gh pr edit 42 --title x --body y',
    'gh pr close 42',
    'gh pr checkout 42',
    'gh issue create --title t --body b',
    'gh issue comment 7 -b hi',
    'gh issue close 7',
    'gh issue edit 7 --title t',
    'gh release create v1 --notes n',
    'gh label create bug --color ff0000',
    'gh repo clone o/r',
    'gh run cancel 900',
    'gh workflow run ci.yml',
    'gh api repos/o/r/issues/7',
  ]) {
    const r = await analyze(parse(c).commands, ctx);
    assert.deepEqual(r, { denies: [], needs: [] }, c);
  }
});

test('D: force-cancel is allowed for POST on a numeric run only', async () => {
  for (const c of ['gh api -X PUT repos/o/r/actions/runs/900/force-cancel', 'gh api -X DELETE repos/o/r/actions/runs/900/force-cancel', 'gh api -X POST repos/o/r/actions/runs/900/force-cancel/x', 'gh api -X POST repos/o/r/actions/runs/abc/force-cancel']) {
    await denied(c, 'D-api');
  }
});

// ---------------------------------------------------------------- aliases

test('E1: the built-in alias `pr new` follows the same rule as `pr create`', async () => {
  for (const c of [
    'gh pr new --title x --body y',
    'gh pr new -R o/r --title t --body b',
    'gh pr new',
    'gh pr new --fill',
    'gh pr new --draft=false',
    'gh -R o/r pr new -t x',
    'bash -c "gh pr new -t x"',
    'cd /tmp && gh pr new -t x',
  ]) await denied(c, 'E1');
  for (const c of ['gh pr new --draft', 'gh pr new -d -t x', 'gh pr new -fd', 'gh pr new --draft=true -t x']) await allowed(c);
});

test('guarded gh subcommands: the alias table covers every guarded command, and each alias maps to its canonical verb', async () => {
  // GH_ALIASES comes from the ALIASES section of `gh <group> <verb> --help` (gh 2.45.0).
  // Guarded commands: pr create, pr ready, pr update-branch, run rerun, api, alias set/import/delete.
  assert.deepEqual(GH_ALIASES.pr.new, 'create');
  const guarded = [['pr', 'create'], ['pr', 'ready'], ['pr', 'update-branch'], ['run', 'rerun']];
  const aliasesOf = (g, v) => Object.entries(GH_ALIASES[g] ?? {}).filter(([, canon]) => canon === v).map(([a]) => a);
  assert.deepEqual(aliasesOf('pr', 'create'), ['new']);
  for (const [g, v] of guarded.slice(1)) assert.deepEqual(aliasesOf(g, v), [], `${g} ${v} has no built-in alias; add it to GH_ALIASES and to this test if gh adds one`);
  // Aliases of unguarded verbs resolve and stay allowed.
  await allowed('gh pr ls');
  await allowed('gh run ls');
});

// ---------------------------------------------------------------- repeat

test('E-repeat: a single-use approval does not cover a command in a loop, a function, or under a repeat wrapper', async () => {
  const rerun = 'gh run rerun 900 --failed -R o/r';
  const ready = 'gh pr ready 42';
  const update = 'gh pr update-branch 43';
  const rest = 'gh api -X POST repos/o/r/actions/runs/900/rerun';
  for (const c of [
    `until false; do ${rerun}; done`,
    `while true; do ${rerun}; done`,
    `while true; do ${rerun}; done &`,
    `(until ${rerun}; do sleep 1; done) &`,
    `while ${rerun}; do :; done`,
    `for i in 1 2 3; do ${rerun}; done`,
    'for i in 1 2 3\ndo\n  ' + rerun + '\ndone',
    `select x in a b; do ${rerun}; done`,
    `watch -n 60 ${rerun}`,
    `watch "${rerun}"`,
    `echo 900 | xargs -I{} ${rerun}`,
    `echo 900 | xargs ${rerun}`,
    `parallel ${rerun} ::: 1 2`,
    `repeat 3 ${rerun}`,
    `find . -name x -exec ${rerun} \\;`,
    `find . -name x -execdir ${rerun} +`,
    `f() { ${rerun}; }; f; f`,
    `function f { ${rerun}; }; f`,
    `bash -c 'while true; do ${rerun}; done'`,
    `while true; do bash -c "${rerun}"; done`,
    `while true; do x=$(${rerun}); done`,
    `while true; do eval "${rerun}"; done`,
    `while true; do ${ready}; done`,
    `until false; do ${update}; done`,
    `watch ${ready}`,
    `while true; do ${rest}; done`,
    `while true; do gh run rerun --job 77; done`,
    `while true; do { ${rerun}; }; done`,
    `while true; do if true; then ${rerun}; fi; done`,
  ]) {
    const r = await run(c);
    assert.ok(r.codes.includes('E-repeat'), `${c}: expected E-repeat, got ${JSON.stringify(r)}`);
    assert.deepEqual(r.needs, [], `${c}: a denied command leaves no approval need`);
  }
});

test('E-repeat: the same commands outside a repeat construct still need one approval, and unguarded commands in loops pass', async () => {
  const want = [{ action: 'rerun', repo: 'o/r', runId: '900' }];
  for (const c of [
    'gh run rerun 900 -R o/r',
    'gh run rerun 900 -R o/r &',
    'sleep 1; gh run rerun 900 -R o/r',
    'for i in 1 2; do echo $i; done; gh run rerun 900 -R o/r',
    'while true; do echo x; done\ngh run rerun 900 -R o/r',
    'f() { echo x; }; f; gh run rerun 900 -R o/r',
    '{ gh run rerun 900 -R o/r; }',
    'if true; then gh run rerun 900 -R o/r; fi',
  ]) {
    const r = await run(c);
    assert.deepEqual(r, { codes: [], needs: want }, c);
  }
  await allowed('for i in 1 2 3; do gh run cancel $i; done');
  await allowed('while true; do gh run list; sleep 5; done');
  await allowed('watch gh run view 900');
  await allowed('for p in 1 2; do gh pr create --draft -t x; done');
});

// ---------------------------------------------------------------- help

test('help output of a guarded command is read-only; a help-looking flag value is not', async () => {
  for (const c of ['gh pr create --help', 'gh pr new -h', 'gh pr ready --help', 'gh run rerun --help', 'gh pr update-branch -h', 'gh api --help', 'gh -R o/r pr create --help', 'gh pr create -t x --help']) await allowed(c);
  for (const c of ['gh pr create -t --help', 'gh pr create -b -h', 'gh pr new -t --help', 'gh pr create --help=x', 'gh pr create -R --help']) {
    const r = await run(c);
    assert.ok(r.codes.length > 0 || r.needs.length > 0, c);
  }
  await denied('gh pr create -t --help', 'E1');
  await denied('gh pr new -b -h', 'E1');
});

// ---------------------------------------------------------------- allow-list documentation

test('D: renaming a branch is denied', async () => {
  for (const c of [
    'gh api -X POST repos/o/r/branches/main/rename -f new_name=trunk',
    'gh api repos/o/r/branches/feature/rename -f new_name=x',
    'gh api -X POST repos/o/r/branches/main/rename --input rename.json',
    'gh api -X POST repos/{owner}/{repo}/branches/main/rename -f new_name=x',
  ]) await denied(c, 'D-api', { files: { 'rename.json': '{"new_name":"x"}' } });
});

test('D: a PR or issue edit with -F body=@file reads only the field names, not the file', async () => {
  await allowed('gh api -X PATCH repos/o/r/pulls/42 -F body=@missing.md');
  await allowed('gh api -X PATCH repos/o/r/issues/7 -F body=@missing.md -f title=t');
  // --input needs a readable JSON file
  await denied('gh api -X PATCH repos/o/r/pulls/42 --input missing.json', 'D-api');
  await denied('gh api -X PATCH repos/o/r/pulls/42 -F body=@missing.md -f state=closed', 'D-api');
});

// ---------------------------------------------------------------- push with ready

test('E-push-ready: a push and a ready or update in one command line is denied', async () => {
  for (const c of [
    'git push; gh pr ready 42',
    'git push && gh pr ready 42',
    'git push\ngh pr ready 42',
    'git commit --amend --no-edit; git push --force-with-lease; gh pr ready 42',
    'gh pr ready 42 && git push',
    'git -C /work/repo push && gh pr ready 42',
    'git push && gh pr update-branch 43',
    'git push && gh api -X PUT repos/o/r/pulls/43/update-branch',
    'bash -c "git push; gh pr ready 42"',
  ]) {
    const r = await run(c);
    assert.ok(r.codes.includes('E-push-ready'), `${c}: expected E-push-ready, got ${JSON.stringify(r)}`);
    assert.deepEqual(r.needs, [], c);
  }
});

test('E-push-ready: a push alone, and a ready alone, behave as before', async () => {
  await allowed('git push');
  await allowed('git status; git push origin HEAD');
  await allowed('git push && gh run list');
  assert.deepEqual((await run('gh pr ready 42')).needs, [{ action: 'ready', repo: 'o/r', pr: '42' }]);
  assert.deepEqual((await run('git status && gh pr ready 42')).needs, [{ action: 'ready', repo: 'o/r', pr: '42' }]);
});
