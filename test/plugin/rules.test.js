import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../../src/plugin/shell.js';
import { analyze } from '../../src/plugin/rules.js';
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
    'gh api -X POST repos/o/r/issues/1/labels -f labels[]=x',
    'gh api repos/o/r/issues -f title=t',
    'gh api repos/o/r/pulls/42/comments --input -',
    'gh api -XPOST repos/o/r/merges',
    'gh api --method delete repos/o/r/issues/1/labels/x',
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
