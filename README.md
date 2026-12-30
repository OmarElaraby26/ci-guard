# ci-guard

A CI usage guard for GitHub Actions. It cuts wasted runner minutes with two JavaScript actions and one config file, and it is independent of any agent framework. An optional Claude Code plugin adds rules for AI agents.

Release: v0.2.0, the actions layer and the first slice of the Claude Code plugin. The changes are in the [changelog](CHANGELOG.md). The design is in [docs/design/ci-guard.md](docs/design/ci-guard.md).

## What each layer enforces

| Layer | Enforces | Cannot enforce |
|-------|----------|----------------|
| L0 provider limit | Spend never exceeds the plan. GitHub blocks Actions when the included usage is spent and no payment method exists. | Waste before the limit. CI stops for everyone at the limit. |
| L1 CI policy | Superseded runs cancel. Docs-only changes run lint only. Drafts run the fast tier. Heavy jobs run on ready PRs. A policy test checks the workflow. `ci-ok` fails when a required job did not succeed. A budget pre-check drops the heavy tier near the limit. | A PR that edits the workflow, the config and the action pin together. A merge: the actions do not block one. |
| L2 merge block | No merge unless `ci-ok` passed. Use branch protection. | Not available on a private repository without a paid plan. |
| L3 git pre-push hook | Local checks before push. Guidance only. | `git push --no-verify`, or a clone without the hook. |
| L4 Claude Code plugin | Slice 1 (see below): draft-only PRs, typed approval for ready and re-runs, default-deny of unlisted GitHub API writes. | Merges, `git push` and a recorded reviewer verdict. They are not built. |

Known limits of the L1 budget pre-check:

- It is an estimate, not a billing total. It uses GitHub's per-job round-up rule and the prices in your config.
- Only GitHub-hosted runner minutes count. A job counts when one of its `labels` is a standard GitHub-hosted label: `ubuntu-*`, `windows-*` or `macos-*` ([GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)). The jobs API documents `labels` but no field that marks a runner as GitHub-hosted ([workflow jobs](https://docs.github.com/en/rest/actions/workflow-jobs)). GitHub does not bill self-hosted runners ([Actions billing](https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions)). A job on a `self-hosted` label uses the `self-hosted` price (default 0). A job on any other label, such as a third-party runner, is excluded from the estimate and its labels appear in the guard warning. The estimate never prices an unknown runner.
- The warning appears when the guard reads the job. Later runs reuse the cached cost, so they do not repeat it.
- The actions read usage for the current repository only (`budget.repos` is not used). A repository token reads only its own repository. The included usage is account-wide, so set `budget.ci_reserve_usd` to cover your other private repositories.
- A human can merge a PR in the web UI when `ci-ok` is green with the heavy tier skipped.
- A failed or slow usage read runs every job. L0 is the hard stop.

## Setup

1. L0, the provider spending limit: in GitHub billing, set the Actions spending limit so no overage is billed. On an account with no payment method, GitHub already blocks Actions at the included usage. If you add a payment method, set a budget in the same step and set `budget.amount_usd` to match.
2. Add `.github/ci-guard.json` (see the config reference below).
3. Add a `guard` job first and a `ci-ok` job last to your workflow. Give every other job `needs: guard` and the `if` line below. A complete example is in [examples/consumer](examples/consumer).

```yaml
jobs:
  guard:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
      actions: read
      pull-requests: read
    outputs:
      jobs: ${{ steps.guard.outputs.jobs }}
      required: ${{ steps.guard.outputs.required }}
      budget_skipped: ${{ steps.guard.outputs.budget_skipped }}
    steps:
      - uses: actions/checkout@<full sha> # vX
        with: { fetch-depth: 2, persist-credentials: false }
      - id: guard
        uses: OmarElaraby26/ci-guard/actions/guard@<v0.2.0 commit sha> # v0.2.0

  test:
    needs: guard
    if: contains(fromJSON(needs.guard.outputs.jobs), 'test')
    # ...

  ci-ok:
    if: always()
    needs: [guard, test]   # every job
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: OmarElaraby26/ci-guard/actions/summary@<v0.2.0 commit sha> # v0.2.0
        with:
          needs: ${{ toJSON(needs) }}
          required: ${{ needs.guard.outputs.required }}
          budget-skipped: ${{ needs.guard.outputs.budget_skipped }}
```

Also set `on.pull_request.types` to include `opened`, `synchronize`, `reopened` and `ready_for_review`, add the `concurrency` block from the example, and set `timeout-minutes` on every job. The guard's policy test fails the job when any of these is missing.

   The guard reads the pull request's current draft state and head SHA from [`GET /repos/{owner}/{repo}/pulls/{number}`](https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request) at run time, not from the event payload. A payload is fixed when the event fires, so a `synchronize` run created after a `ready_for_review` event still says `draft: true` and, with `cancel-in-progress`, would cancel the full-tier run. With the API read, whichever run survives selects the tier for the PR's current state. The job summary shows both states and says when the run's head is older than the PR head. If the API call fails, the guard warns and uses the payload. Give the guard job `pull-requests: read`.

4. Make `ci-ok` the only required status check in branch protection, where your plan allows it.
5. Open a draft PR to check that the fast tier runs, and that marking it ready runs the full set.

### Pin by commit SHA

Pin ci-guard by the full 40-character commit SHA of the release tag, with the tag in a comment. The policy test rejects a tag or a branch when `require_sha_pins` is true. Find the SHA with `git ls-remote https://github.com/OmarElaraby26/ci-guard v0.2.0`.

To keep pins current, enable Dependabot for the `github-actions` ecosystem in the consumer repository. It updates the SHA and the version comment together.

```yaml
# .github/dependabot.yml
version: 2
updates:
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
```

## Config reference

The file is `.github/ci-guard.json`. It is validated against [schema/ci-guard.schema.json](schema/ci-guard.schema.json). Unknown keys fail validation, so a typo cannot turn a rule off. `version` must be `1`.

| Key | Required | Meaning |
|-----|----------|---------|
| `version` | yes | Schema version. Always `1`. |
| `workflow` | yes | `file` (workflow path), `guard_job` and `summary_job` (job ids), optional `name`. |
| `jobs` | yes | Every job id the guard controls. Each is in exactly one tier. |
| `classes` | yes | Change classes: `name`, `globs`, `jobs`, optional `not_globs` and `additive`. |
| `default_class` | yes | `name` and `jobs` for paths no class matches. Unlisted paths run the full set. |
| `tiers` | yes | `fast` and `heavy` job lists. Drafts run the fast tier. |
| `draft_only` | no | Job ids that run on draft pull requests only. A ready pull request, `push`, `workflow_dispatch` and `schedule` skip them. Each must be in `jobs`. Example: `"draft_only": ["build"]` when a heavier job covers the build on full runs. |
| `reuse_pr_run` | no | Default false. When true, a `push` to the default branch skips the heavy tier if the same tree already passed on its pull request. See below. |
| `max_timeout_minutes` | no | Highest allowed `timeout-minutes` on any job. Default 60. |
| `require_sha_pins` | no | Require a full SHA on every remote `uses:`. Default true. |
| `protected_files` | yes | Globs for the config file, workflows and local actions. |
| `budget` | yes | `amount_usd`, `warn_pct`, `block_pct`; optional `period`, `repos` (accepted but not read; the actions count only the current repository), `ci_reserve_usd`, `prices_usd_per_minute`, `ci_deadline_seconds`. |
| `review`, `throwaway_branch_globs`, `allowed_labels`, `mcp_github_servers`, `approvals`, `budget.plugin_*` | no | Reserved for later plugin slices. The actions validate them but do not act on them, and the plugin does not read the config yet. |

### Skipping the heavy tier on the default branch

With `"reuse_pr_run": true`, a `push` to the default branch drops the heavy jobs when all of these hold. Any doubt, API error or missing data runs the full set.

- Exactly one merged pull request has the pushed commit as its merge commit.
- The pushed commit and the pull request head commit have the same tree hash. A squash merge keeps the tree only when the branch was up to date with the base, so trees are compared, not commit SHAs.
- The latest completed `pull_request` run of the config `workflow.file` on that head commit has every job of `default_class.jobs` (except `draft_only`) with the conclusion `success`, which is the full set a pull request selects. Only the heavy jobs among them are skipped; any other heavy job still runs. The API returns job names, not ids, so each id is mapped to its `name:` in `workflow.file` (the id when unnamed). A matrix job or a name with `${{ }}` is not supported and runs the full set. A skipped, failed or cancelled job, or a fast-tier-only run, runs the full set.

The decision, pull request number, run ID and both tree hashes go to the job summary. The token needs `contents: read`, `actions: read` and `pull-requests: read`. Endpoints used, from the [GitHub REST API](https://docs.github.com/en/rest):

- [List pull requests associated with a commit](https://docs.github.com/en/rest/commits/commits#list-pull-requests-associated-with-a-commit): `GET /repos/{owner}/{repo}/commits/{sha}/pulls`
- [Get a commit](https://docs.github.com/en/rest/commits/commits#get-a-commit): `GET /repos/{owner}/{repo}/commits/{sha}`
- [List workflow runs for a repository](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository): `GET /repos/{owner}/{repo}/actions/runs?head_sha=&event=pull_request&status=completed`
- [List jobs for a workflow run](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run): `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs?filter=latest`

Glob rules: `*` matches within one path segment, `**/` matches zero or more directories, a bare `**` matches anything, and the rest is literal.

Classification: every matching `additive` class adds its jobs. The first matching non-additive class adds its jobs, or `default_class` does if none matches. A renamed file counts on both paths.

Action inputs and outputs are listed in [actions/guard/action.yml](actions/guard/action.yml) and [actions/summary/action.yml](actions/summary/action.yml).

## Development

```sh
npm ci
npm run lint
npm test
npm run build   # regenerates the committed actions/*/dist; CI fails if it differs
```

Node 24 is required.

## Claude Code plugin (slice 1)

The first slice of the L4 layer. It needs Claude Code, Node.js 24 and the GitHub CLI `gh` (logged in). It has no other dependency. It exists because full runs started by marking PRs ready and by re-runs can use a monthly Actions allowance in days, and nothing on the agent side gated them.

Install from GitHub, or from a clone (local marketplace):

```sh
claude plugin marketplace add OmarElaraby26/ci-guard      # or: ./path/to/ci-guard
claude plugin install ci-guard@ci-guard
```

To try it for one session only, start Claude Code with `--plugin-dir ./plugin`. After an edit, run `/reload-plugins`. See [Create a marketplace](https://code.claude.com/docs/en/plugin-marketplaces).

What it blocks, through a `PreToolUse` hook on Bash:

- `gh pr create` and its built-in alias `gh pr new` unless it opens a draft, and the same for `gh api` `POST /repos/{o}/{r}/pulls` without `draft: true` and the GraphQL `createPullRequest` without `isDraft: true` (rule E1).
- Marking a PR ready (`gh pr ready`, the GraphQL `markPullRequestReadyForReview`) and re-running (`gh run rerun`, REST `/actions/runs/{id}/rerun`, `/rerun-failed-jobs`, `/actions/jobs/{id}/rerun`), unless a person typed an approval (rules E2 and E4). `gh pr ready --undo` is allowed.
- Every `gh api` write that is not on the allow list, and `curl` or `wget` writes to `api.github.com` (rule D). Reads pass. The allow list: draft PR create, issue and PR comments and review-comment replies, `PATCH` of a PR or an issue when the body holds only `title` and `body` (the gate reads the field names, not the values, so `-F body=@file` passes whether or not the file exists yet; with `--input` the JSON file must exist and be readable when the command is checked, otherwise it is denied), label add (`POST .../issues/{n}/labels`) and remove (`DELETE .../labels/{name}`), `PUT .../pulls/{n}/update-branch`, `actions/runs/{id}/cancel` and `actions/runs/{id}/force-cancel` (POST only), the GraphQL mutations `addComment`, `addPullRequestReviewComment` and `convertPullRequestToDraft`, and the approved ready and re-run calls.
- Updating the branch of a PR (`gh pr update-branch`, `PUT .../update-branch`). A draft PR passes, because only the fast tier runs. A PR that is ready starts a full run, so it needs a typed approval (`update`, below). Everything else in `gh` that is not `gh api`, `gh pr create`, `gh pr ready`, `gh pr update-branch` or `gh run rerun` is not gated in slice 1, including `gh pr merge`, `gh pr review`, `gh pr edit`, `gh issue ...`, `gh release create` and `gh label create`. The exception is `gh alias set`, `import` and `delete`, which are denied because an alias can hide a guarded command.
- Built-in aliases of guarded subcommands follow the same rules as the canonical name. `gh pr new` is the only one today.
- A nested `claude` session (`-p`, `--print`, `--resume`, `--continue`, `--session-id`, a prompt, `attach`) and the keystroke-injection commands `tmux send-keys` and `paste-buffer`, `screen -X stuff`, `kitty @ send-text`, `wezterm cli send-text` (rule C, a backstop).

### The typed approval

A person types one of these in the Claude Code prompt:

```
/ci-guard:approve ready [<owner>/<repo>] <PR number>
/ci-guard:approve update [<owner>/<repo>] <PR number>   (branch update of a PR that is already ready)
/ci-guard:approve rerun [<owner>/<repo>] <run id>
```

`<owner>/<repo>` is optional. Without it the repository comes from the current folder, so give it when your session runs in a different repository than the PR or run, for example `/ci-guard:approve rerun OmarElaraby26/marketplace 49919637567`. `ready` and `update` also accept `<owner>/<repo>#<number>`. A repository that is not a valid GitHub `<owner>/<repo>` records nothing. When a gate denies a command it prints the exact command to type, repository included.

A `UserPromptExpansion` hook records the approval and blocks the expansion, so the model never sees the command. It takes the repository from your argument, or else from the current folder with git, and the head SHA from GitHub, and prints both so you see exactly what you approved. The record is single use, expires after one hour, and is bound to the session and to the Claude Code process that recorded it. A new push, a restart of Claude Code, a resumed or headless session, or another session voids or rejects it. The model cannot call the skill: it has `disable-model-invocation: true`, and a `PreToolUse` deny on the `Skill` tool covers the case where a message only mentions the command. No answer to a question menu is an approval. Decision record: [ADR-0002](docs/adr/0002-typed-command-approvals.md).

State lives in `${CLAUDE_PLUGIN_DATA}` (`approvals/` and `approvals.log`).

### Residuals (slice 1)

- Keystroke injection into the agent's own terminal is accepted by the repository owner (ADR-0002). Rule C denies the plain command forms only. To close the path, run Claude Code outside a multiplexer or terminal remote control that the agent's shell can reach. Every grant is shown on your screen and logged in `approvals.log`.
- macOS is open. Process binding reads `/proc`. Without it the plugin cannot prove the process identity, so it fails closed: every ready and re-run is denied there until the macOS spawn chain is proved on a macOS host. Proved on Linux: the spawn chain, the same pair for recorder and gate, and another pair for a nested process (`test/plugin/procbind.test.js`, and the probe in `docs/verification/claude-code-payloads.md`).
- Not proved live: that a `claude -p --resume` run and a nested session started through `node` compute another pair than the agent (shown with real processes and stubs, not with a second Claude Code), and that a subagent's gate computes the parent's pair (by construction, not observed).
- The record files are on the same disk as the model. A forged record is a backstop case only: the Bash gate denies text that names the data folder, and an edit gate protects the plugin and data folders. A script that builds the path at run time escapes both.
- The command parser is a backstop. A wrapper it does not model, a variable-built command name, a script that calls `gh` or the API itself, and the GitHub MCP tools are not seen.
- The rules apply to every repository the command targets. The opt-in guarded-repository state, the budget rule B, the recorded reviewer verdict, the merge gate, the `git push` rules, the dispatch and throwaway-push rules and `allowed_labels` are not in slice 1. A merge call through `gh api` is denied because it is not on the allow list, while `gh pr merge` and `git push` are not gated yet. A label add or remove through `gh api` (REST) is allowed for every label, because `allowed_labels` is not built yet. A repository whose workflows run on `pull_request: labeled` stays exposed to a full run started by an agent label. The GraphQL label mutations are denied.
- A command the parser cannot read is denied with `E-unreadable` before any other rule (fail closed): an unterminated quote, backtick, `$(`, `${`, `<(` or `>(`, a here-doc delimiter that holds a space (`<<'EO F'`), a `case` that has no `esac` the scan can find, a here-doc with no terminator inside `$(...)`, and `sh -c` nesting deeper than 6. The reason says to split the command or run a script file. The parser is hand written and is not a full shell grammar, so it can also mis-read a valid but unusual command as unreadable. That is an over-deny, not an allow. Accepted: `$((...))` that holds a word list is read as a subshell as well as arithmetic, and inside backticks only the escapes `\``, `\\` and `\$` are removed.
- A `git push` and a `gh pr ready` or branch update (`gh pr update-branch`, REST or GraphQL form) in one command line is denied with `E-push-ready`. The approval is checked against the head read before the command runs, and the push could move it. Push first, then run the ready or update as a separate command.
- A guarded command (`gh pr ready`, `gh pr update-branch`, `gh run rerun` and the REST and GraphQL forms) that can run more than once from one check is denied with `E-repeat`, because one approval covers one execution. That covers `for`, `while`, `until` and `select` loops, function bodies, `watch`, `xargs`, `parallel`, `repeat` and `find -exec`. A single backgrounded command runs once and is allowed. Run the command once, as its own command.
- Command text fed to a shell on stdin (`echo 'gh pr ready 42' | sh`, `bash <<< '...'`, a here-doc, `sh < <(echo ...)`) is read by the gate when the text is a literal: a here-string, a here-doc with a quoted or `$`-free body, a literal `echo` or `printf`, or a `cat` of one of those. The text is checked like `sh -c` text, so the ready and re-run approvals and `E-repeat` apply. Any other stdin source for a shell is denied with `E-stdin`: a file (`sh < f`), `cat f | sh`, `curl ... | sh`, a variable, a command substitution, a descriptor (`<&3`), an unquoted here-doc that uses `$`, a backtick or a backslash, a `printf` or `echo` text with a backslash (only the `\n` of a `printf` format is read, with `%s` as the one conversion), a script operand that is not a proven file (an absolute path outside `/dev`, `/proc` and `/sys`, with no expansion, `~` or `..`) when the shell has a live stdin that is not a literal, or when the command line opens another input descriptor (`3<`, `<(...)`, `exec <`), a `coproc` in any form, or an `exec` with an input redirect anywhere in the command line. The last two make every stdin-reading shell in that command unknown, even after a subshell that would have ended the redirect. A script operand with no stdin and no other input descriptor is a file, as for any command: `source ~/.venv/bin/activate`, `bash ../x.sh` and `sh "$script"` pass. Accepted over-denies: `cat data | sh script.sh` and `sh script.sh < input.txt` (use an absolute path). A group, loop or subshell fed on stdin passes its source to the shells inside it, so `... | while read l; do eval "$l"; done` is denied with `E-stdin`. A shell that does not read commands from stdin (`sh -c '...'`, `sh script.sh`) and the other pipes (`| jq`, `| grep`) are not affected. Run the command as its own command, or as `sh -c '...'` text.
- Not covered, same family: a shell script file (`sh script.sh`, `source ./script.sh`, `. ./x`) runs file content that the gate does not read, and a file written earlier in the same command is not seen. A variable that holds a command (`x='gh pr ready 42'; sh -c "$x"`, `$x`) is not seen outside a group fed on stdin. Arguments that `xargs` reads from stdin for `gh` are not seen. A shell on another host or in a container (`ssh`, `docker exec -i`) is not seen. A symlink in the working directory that points at a descriptor (a file named `script.sh` that links to `/dev/stdin`) is not followed, so a shell that runs it reads stdin text the gate does not see: a fail-open residual. These are accepted residuals of the backstop.
- A gh alias that a person defines by editing the gh config file, not through `gh alias set`, is not seen. A host name in a different letter case in a `curl` or `wget` URL to `api.github.com` is not matched. Both are listed here as accepted residuals.
- Nothing stops a person from approving something unwise. The block reason shows what was approved.

## License

MIT
