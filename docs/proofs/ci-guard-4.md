# Build proofs for ticket #4 (design section 18, tasks T4, T6, T7)

Status: T4 (public repository), T6 and T7 are recorded. T4 on a private repository is not done yet.

## T4: `GITHUB_TOKEN` with `actions: read` lists runs and jobs

Result on this public repository: proved. Source: the `self-test of the actions` job of CI run 49126100369 (head `2c59b5d`), step "T4, the workflow token lists runs and jobs", which runs `scripts/prove-actions-api.mjs` with `permissions: actions: read`.

| Check | Observed |
|-------|----------|
| `GET /repos/{owner}/{repo}/actions/runs?created=>=<month start>` | HTTP 200, 2 runs, every run has an integer `run_attempt` |
| `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs?filter=all` | HTTP 200, `total_count` 3, 2 completed |
| `x-accepted-github-permissions` header, both calls | `actions=read` |
| Sample completed job | `run_attempt` 1, `started_at` and `completed_at` present, `labels` `["ubuntu-latest"]` |
| Rate limit header | 4999 of 5000 |

The header maps the two endpoints to the `actions: read` permission by name, which closes the gap that design section 7.4 notes ("no sentence maps `actions: read` to these endpoints"). The fallback (usage `unknown`, every job runs) is covered by unit tests.

Not proved: the same call on a private repository. The proof script is `scripts/prove-actions-api.mjs`. A private repository needs a workflow with `permissions: actions: read` that runs it with `GITHUB_TOKEN`. The expected log is HTTP 200 on both calls and `accepted_permissions` of `actions=read`. The owner folds this into a later ticket.

## T6: `@actions/cache` save and restore from inside a JavaScript action

Result: proved. Source: the same CI run, steps "guard, first run" and "guard, second run". The guard action ran twice in one job with `usage-read: always`.

- First run: `saved usage cache entry ci-guard-usage-2026-12-49126100369-1`, output `usage_cache=miss`.
- Second run: `Cache hit for: ci-guard-usage-2026-12-49126100369-1`, `Cache restored successfully`, output `usage_cache=hit`.
- The step "T6, the second run restored the cache entry the first run saved" printed `first=miss second=hit usage_usd=0.0300 jobs=["lint","test"]` and passed.

The restore used the prefix `ci-guard-usage-2026-12-` and found the entry that the first run saved. The same guard run also read usage from the Actions API (`usage_usd=0.0300`), so T4 and T6 are exercised by the real action and not only by the script.

Cause of the first failed self-test (head `24b56e4`): the pull request was a draft, and a draft skips the usage read by design (design 7.4), so the cache showed `disabled` and usage was empty. The guard now has a `usage-read` input (`auto` by default, `always` in the self-test).

## T7: validator, shell tokenizer and hook failure behaviour

### JSON Schema validator

Chosen: Ajv 8.20.0, `ajv/dist/2020` (JSON Schema 2020-12), MIT licence. Strict mode is on, so a mistake in the schema file fails at compile time. `allErrors` reports every problem in one pass. Decision record: `docs/agdr/AgDR-0001-core-build-and-ci-choices.md`.

Rules that JSON Schema cannot express are checked in code (`src/core/config.js`): tier membership, threshold order, reserve below amount, protected-file coverage.

### Shell tokenizer: `shell-quote`

Result: fit for the plugin, with the limits below. Version checked: 1.12.0, MIT licence, last published 2026-10-02. It was installed in a scratch folder and run against sample command strings. It is not a dependency of this ticket.

| Input | Tokens |
|-------|--------|
| `git push origin main` | `git`, `push`, `origin`, `main` |
| `bash -c 'git push --force origin main'` | `bash`, `-c`, one token with the whole body (the plugin recurses into it) |
| `echo 'git push' && ls` | quoted text stays one data token, then `{op: "&&"}`, `ls` |
| `git push origin main; gh pr merge 1` | the `;` is an operator token, so two commands split cleanly |
| `env FOO=1 git push`, `X=1 git push` | the assignment and the wrapper stay visible as leading tokens |
| `git push # comment` | the comment becomes a `{comment}` token |
| `a \| b > f` | operator tokens for the pipe and the redirect |
| `git push $(echo x)` | `$` followed by `(`: command substitution shows as tokens, not as one string |
| `cat <<EOF` with a body line `git push origin main` | a `{op: "<<"}` token, then `EOF`, then the body words as ordinary tokens, then `EOF` |
| `echo $HOME` with an env callback that returns nothing | `echo`, an empty string (the variable is resolved, not kept) |

Limits for the plugin build:

- A heredoc body is not separated from the command. Its words arrive as plain tokens next to the real command, so the plugin must detect `<<` and drop the body itself, or it will read body text as a command.
- Variables resolve through the callback. A callback that returns nothing turns `$VAR` into an empty string, so the plugin must treat a command that uses an unresolved variable as unreadable (design rule D denies those).
- A command substitution is flattened to tokens.

The plugin parser corpus in design section 13 must cover these shapes. None of them rules `shell-quote` out. It splits operators, keeps quoted data as one token and exposes wrappers and nested `-c` bodies, which is the job the design gives it.

### Hook `onFailure`

Source: [Claude Code hooks](https://code.claude.com/docs/en/hooks), read on 2026-12-13.

- `onFailure` is documented for `command`, `http` and `mcp_tool` hook handlers. Values: `"continue"` and `"block"`. Unset is the default.
- Version: Claude Code 2.1.295 or later for command and HTTP hooks.
- Default: "On most events, when a hook fails or times out, Claude Code still carries out the action." With `"onFailure": "block"`, "a failure does what exit code 2 does on that event". A `PreToolUse` failure blocks the tool call.
- What counts as a failure: the command cannot start (for example a missing executable), an exit code other than 0 or 2, a timeout, and JSON output that cannot be parsed or fails schema validation.
- No effect on `Stop`, `SubagentStop`, `TaskCompleted`, `TeammateIdle`, and on background command hooks (`async`, `asyncRewake`).

Conclusion for the plugin build: set `"onFailure": "block"` on every PreToolUse hook in `plugin/hooks/hooks.json`. It gives fail-closed behaviour for a missing `node`, a crash and a timeout. It does not remove the need for the catch-all inside each entrypoint, because the entrypoint must still return `allow` for calls that do not match a guarded action. The `run.sh` exit 2 for a missing `node` stays as a second guard for Claude Code versions older than 2.1.295.

## Residual: a pull request can save a crafted usage-cache entry

The guard restores the newest cache entry with the prefix `ci-guard-usage-<YYYY-MM>-` and trusts its numbers. A workflow run of a pull request can save an entry with the key `ci-guard-usage-<YYYY-MM>-<run_id>-<run_attempt>` that holds low or zero costs. Later runs of that same pull request then restore it and under-report their usage, so the budget pre-check may not reach the block line.

What limits it:

- Cache scope. An entry saved by a pull request run is visible to that pull request only ([caching dependencies](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#restrictions-for-accessing-a-cache)). It does not reach the default branch, whose runs keep every job, or any other pull request.
- Format checks. The reader keeps only entries whose key is `owner/repo:run_id:attempt` and whose value is a finite number of zero or more. Anything else is dropped before use (tests: "invalid cache values are dropped").
- The author of such a pull request can already change the workflow and the config together (design section 7.6, "Limit"). The crafted entry gives no power beyond that. The agent merge gate and P2 in the plugin cover that case.
- L0, the provider limit, is the hard stop whatever the estimate says. CI usage stays an estimate (design section 7.4, "Accuracy limits").

Accepted as a residual. A later hardening could sign entries with a key that pull request runs cannot read. That needs a secret and is out of scope for the public version.

## Other limits recorded during review

- The run list returns at most 1,000 results for a filtered query. The reader compares `total_count` with the items read and reports usage `unknown` (every job runs) when they differ.
- The API base comes from `GITHUB_API_URL`, so the actions work on GitHub Enterprise Server. The token is masked with `core.setSecret`.
- Each bundle ships `dist/licenses.txt` with the licence text of every bundled package. `npm run build` regenerates it, and the dist check covers it.
