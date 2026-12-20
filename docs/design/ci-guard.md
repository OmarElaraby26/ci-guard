# Technical design: ci-guard, a framework-independent CI usage guard

Status: approved by the Solution Architect and the code reviewer. Amended by #10 (typed approvals). The Solution Architect approved the amendment, and the repository owner accepted the keystroke-injection residual on 2026-12-13. This document ships no code.
Ticket: #1, amended by #10. Decision records: [ADR-0001](../adr/0001-layered-ci-guard.md), [ADR-0002](../adr/0002-typed-command-approvals.md).

## 1. Outcome and next action

ci-guard packages a set of CI usage controls so that any GitHub project can use them.
It has two products: a pair of GitHub JavaScript actions for the CI policy, and a Claude Code plugin for the agent rules.
No part depends on an agent framework other than Claude Code itself.

The design assumes the hardest case: a private repository on GitHub Free. There, GitHub cannot block a merge, because branch protection needs GitHub Pro.
The Claude Code plugin blocks agent merges and agent writes to the default branch instead. Every agent merge needs a human approval, which a person gives by typing a plugin command.
Nothing blocks a human who merges in the GitHub web UI.

The review signal is a reviewer verdict that the plugin records itself. It needs no second GitHub account, no GitHub App and no new token.

The #10 amendment changed sections 7.2, 10.1, 10.2, 10.3, 10.4, 10.5, 12, 13, 16, 17 and 18, and added ADR-0002. The Solution Architect approved it, and the repository owner accepted the keystroke-injection residual on 2026-12-13.

Next action: build task T8 (process binding, section 18). The rest of the plugin build follows it.

The #10 amendment follows the payload verification of #3 ([verification](../verification/claude-code-payloads.md), added by PR #9). That verification showed that a menu answer cannot prove a human chose it. Human approvals are now a typed plugin command (section 10.5).

The design went through four Solution Architect review rounds and one code review. The #10 amendment went through three more Solution Architect rounds and one code review. The decisions those rounds produced are in section 17.

## 2. Glossary

| Term | Meaning in this document |
|------|--------------------------|
| Consumer repository | A repository that uses ci-guard. |
| Guard action | The JavaScript action `actions/guard` in this repository. It classifies the change, checks the budget and tests the policy, in one job. |
| Summary action | The JavaScript action `actions/summary`. It runs in the `ci-ok` job and fails when a required job did not succeed. |
| Plugin | The Claude Code plugin in `plugin/` of this repository. It holds the hooks, the approval skill and a default reviewer agent. |
| Config file | `.github/ci-guard.json` in the consumer repository. One file holds the policy and the budget. |
| Change class | A named set of path globs and the jobs a change in those paths needs, for example `docs-only` or `full`. |
| Fast tier, heavy tier | Two job groups from the config file. Draft PRs run the fast tier only. |
| Included usage | The monthly Actions compute that the GitHub Free plan includes. GitHub now states it in US dollars. |
| Reviewer agent | A Claude Code subagent whose `subagent_type` is in `review.agent_types`. |
| Verdict record | A file that the plugin writes from a reviewer agent's result. It holds `APPROVED` or `CHANGES_REQUESTED` for one PR head SHA. It is the review signal. |
| Nonce | A fresh random value that the plugin puts in a reviewer prompt. A verdict counts only when it repeats that value. |
| Approval record | A single-use file that the plugin writes when `/ci-guard:approve` is entered as a prompt. It is bound to the session and the Claude Code process that recorded it (section 10.5). |
| Typed approval | An approval recorded from `/ci-guard:approve` entered at the agent's own Claude Code prompt. A headless or nested session can also enter the command, so process binding decides which records count (section 10.5). |
| Process binding | A record stores the PID and start time of the Claude Code process that spawned the recording hook, found by process structure, not by name. A gate accepts it only from the same process (section 10.5). |
| Guarded repository | A repository whose base branch holds a valid config file, or that the plugin has seen guarded before (section 10.2). |
| Head SHA | The commit SHA at the tip of the PR branch, as the GitHub API reports it. |
| Backstop | A control that reads command text. It lowers risk but cannot see every spelling. Hooks and the model's tools run as one user on one disk, so no command-text check is a proof. |
| Rule ids | B (budget guard), C (no nested Claude Code session, no keystroke injection), D (default-branch and write guard), E1 to E5 (agent working rules), R1 (reviewer waits for green), M (merge gate), P1 (policy test), P2 (protected files), MCP (MCP gate). Build tasks use T1 to T9. |

## 3. Context and decisions

ci-guard is derived from an earlier implementation. That implementation split the controls between a consumer repository (the CI policy and a pre-push hook) and the hooks of one agent framework. A project without that framework got none of the agent rules. ci-guard moves the logic and the behaviour test cases into one framework-independent repository.

These decisions are final. Section 17 records how the review rounds produced them.

| Decision | Value | Effect on this design |
|----------|-------|-----------------------|
| GitHub Pro for branch protection | Not assumed | No server-side merge block. Section 8 states what enforces merges instead. |
| Fine-grained token for the billing API | Not assumed | No billing API. Usage comes from the Actions API only (section 7.4). |
| Budget | The Free plan included usage, account-wide, as a config value | Default `amount_usd: 12`, equal to 2,000 Linux 2-core minutes (section 6). |
| Other private repositories that use Actions | Expected | `budget.repos` lists them. CI keeps a configurable reserve for the repositories it cannot see (section 7.4). |
| Warn and block thresholds | 80 and 90 percent | Config values. |
| Over the block line in CI | `ci-ok` does not fail | Heavy jobs are skipped with a clear warning only (section 7.4). |
| Managed settings | Not used | P2 protects the settings files as a backstop (section 10.6). |
| Agent framework dependency | None | No adapter and no dual approval. The hook-skip hardening is plugin rule E5. |
| Review signal | A verdict that the plugin records from the reviewer agent | No second GitHub account and no GitHub App (section 10.4). |
| Overrides | None that the model can type | Every exception is a typed approval, recorded by a plugin hook (section 10.5). |
| Future form | A reusable Claude Code skill | The plugin is the package. Its skill and hooks install with one command. |

## 4. Goals and non-goals

Goals:

1. Put each rule in the lowest layer that can enforce it. Use GitHub as the single source of truth.
2. Work for any GitHub repository, with no agent-framework file or hook.
3. Enforce every agent rule with a hook. Keep no rule as advice only.
4. State what each layer cannot enforce.
5. Reuse the tested logic and behaviour cases of the earlier implementation.

Non-goals:

- Other CI providers. The actions and the usage reader are GitHub-specific.
- A server-side merge block. It needs GitHub Pro on a private repository.
- Agents other than Claude Code. The plugin uses Claude Code hooks only.
- A billing total. The usage reader estimates included usage from job times (section 7.4).

## 5. Layer model

| Layer | Enforces | Mechanism | Standard | Cannot enforce |
|-------|----------|-----------|----------|----------------|
| L0 Provider limit | Spend never exceeds the plan | GitHub blocks Actions when the Free plan included usage is spent and no payment method exists | [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions) | Waste before the limit. CI stops for everyone at the limit. |
| L1 CI policy | Cancel superseded runs, docs-only runs lint, drafts run the fast tier, heavy jobs on ready PRs, policy test, `ci-ok` summary, budget pre-check | Guard action and summary action, called from the consumer workflow | [Concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency), [job-level skip](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks), [JavaScript actions](https://docs.github.com/en/actions/reference/workflows-and-actions/metadata-syntax) | A PR that edits the workflow and the policy test together. A merge (L2 is absent). |
| L2 Server-side merge block | No merge unless `ci-ok` passed on the final head | Branch protection | [GitHub plans](https://docs.github.com/en/get-started/learning-about-github/githubs-plans) | Not available on a private repository without GitHub Pro. |
| L3 Git hook | Local checks before push | The consumer repository's `pre-push` hook | [githooks](https://git-scm.com/docs/githooks) | A push with `--no-verify`. A clone with no hook installed. |
| L4 Agent rules | Draft PRs, ready after an approved review, one push per review round, approvals for re-runs and throwaway runs, reviewer waits for green fast tier, recorded reviewer verdict, merge gate, no agent write to the default branch, protected files, no hook skip | Claude Code plugin hooks | [Claude Code hooks](https://code.claude.com/docs/en/hooks), [plugins](https://code.claude.com/docs/en/plugins-reference) | Any action outside Claude Code: the web UI, a terminal, a script. |

## 6. L0: provider limit

- The GitHub Free plan includes "$12 USD of included compute usage per month" for private repositories. The included usage "is expressed as a monetary amount, not a quantity of minutes". Source: [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions) and [included usage](https://docs.github.com/en/billing/reference/product-usage-included).
- The Linux 2-core price is $0.006 a minute, so $12 equals 2,000 Linux minutes. Windows 2-core is $0.010 and macOS is $0.062. Source: [runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing).
- The docs disagree with each other. The [plans FAQ](https://docs.github.com/en/get-started/learning-about-github/faq-about-changes-to-githubs-plans) still says "2,000 Actions minutes for private repositories". This design follows the billing pages and keeps the value in config.
- GitHub rounds each job up: "GitHub rounds the minutes and partial minutes each job uses up to the nearest whole minute" ([runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing)). So each extra job costs at least one minute. The guard action therefore does three tasks in one job.
- Standard runners in public repositories and self-hosted runners do not reduce the included usage ([GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)).
- With no payment method, "usage is blocked once you consume the included compute usage" (same source). This is the hard stop. It applies to the whole account, not to one repository.
- The included usage is account-wide. A repository-level reader sees only its own repository. Section 7.4 states this limit.

An account with no payment method has L0 active. An owner who adds a payment method must set a budget in the same step and change `budget.amount_usd` to match.

## 7. L1: CI policy actions

### 7.1 Components

| Component | Path | Runs in | Does |
|-----------|------|---------|------|
| Guard action | `actions/guard/action.yml` (`runs.using: node24`) | Consumer job `guard` | Validates the config file. Classifies the change. Computes the jobs to run for this event. Reads usage and applies the budget pre-check. Runs the policy test (P1). |
| Summary action | `actions/summary/action.yml` (`runs.using: node24`) | Consumer job `ci-ok` | Fails when the guard failed, or when a required job did not conclude `success`. |
| Core library | `src/core/` | Both actions and the plugin | Config schema, glob evaluation, classification, usage reading, workflow policy rules. One implementation for CI and for the plugin. The GitHub HTTP client is an injected port, so core tests use recorded fixtures without network stubs. |
| Config schema | `schema/ci-guard.schema.json` (JSON Schema 2020-12) | Both actions and the plugin | Rejects an invalid config file. |

Node 24 is the only runtime choice. GitHub removed Node 20 from Actions runners on 2026-09-23 ([changelog](https://github.blog/changelog/2026-09-23-node-20-is-no-longer-available-in-github-actions/)).

ADR-0001 records why these are actions and not a reusable workflow.

### 7.2 Config file

The consumer repository holds `.github/ci-guard.json`. CI reads it from the checked-out head. The plugin reads it from the PR base branch through the contents API, as data. No gate reads it from the working tree.

An example for a Node monorepo:

```json
{
  "$schema": "https://raw.githubusercontent.com/OmarElaraby26/ci-guard/<sha>/schema/ci-guard.schema.json",
  "version": 1,
  "workflow": { "file": ".github/workflows/ci.yml", "name": "CI", "guard_job": "guard", "summary_job": "ci-ok" },
  "jobs": ["lint", "typecheck", "test", "build", "audit", "integration", "e2e"],
  "classes": [
    { "name": "manifest", "additive": true,
      "globs": ["package.json", "package-lock.json", "**/package.json"], "jobs": ["audit"] },
    { "name": "docs-only",
      "globs": ["**/*.md", "docs/**", ".github/pull_request_template.md"],
      "not_globs": ["docs/fixtures/**"],
      "jobs": ["lint"] }
  ],
  "default_class": { "name": "full", "jobs": ["lint", "typecheck", "test", "build", "integration", "e2e"] },
  "tiers": {
    "fast": ["lint", "typecheck", "test", "build", "audit"],
    "heavy": ["integration", "e2e"]
  },
  "max_timeout_minutes": 60,
  "require_sha_pins": true,
  "protected_files": [".github/workflows/**", ".github/actions/**", ".github/ci-guard.json", ".husky/**"],
  "budget": {
    "amount_usd": 12,
    "warn_pct": 80,
    "block_pct": 90,
    "period": "calendar-month-utc",
    "repos": ["example-org/app", "example-org/lib"],
    "ci_reserve_usd": 1.2,
    "prices_usd_per_minute": { "linux": 0.006, "windows": 0.010, "macos": 0.062, "self-hosted": 0 },
    "ci_deadline_seconds": 30,
    "plugin_deadline_seconds": 60,
    "plugin_cache_ttl_seconds": 600,
    "plugin_stale_max_age_seconds": 3600
  },
  "review": { "post_comment": true, "pending_timeout_minutes": 60 },
  "throwaway_branch_globs": ["ci/*"],
  "allowed_labels": [],
  "approvals": { "expiry_hours": 4 }
}
```

Schema rules that the validator enforces:

- Every job in `classes`, `default_class` and `tiers` is in `jobs`. Every job in `jobs` is in exactly one tier.
- Glob subset: `*` matches inside one path segment, `**/` matches zero or more directories, a bare `**` matches anything, and everything else is literal.
- `budget.warn_pct` is lower than `budget.block_pct`. Both are between 1 and 100.
- `budget.ci_reserve_usd` is lower than `budget.amount_usd`.
- `review.agent_types` is optional. Its default is `["ci-guard:reviewer"]`, the reviewer agent that the plugin ships (`plugin/agents/reviewer.md`). Claude Code addresses a plugin agent as `<plugin>:<agent>`, so the value in `subagent_type` is `ci-guard:reviewer` ([verification](../verification/claude-code-payloads.md), "Plugin agent name"). A consumer that sets its own reviewer types uses the value that appears in `subagent_type`: `<plugin>:<agent>` for a plugin agent, the plain name for a project agent. It must also list their definition files in `review.agent_definitions`.
- `protected_files` includes the config file and every path in `review.agent_definitions`.
- Unknown keys fail validation. A typo cannot turn a rule off.

Classification of one changed path:

1. Add every `additive` class whose globs match and whose `not_globs` do not match.
2. Add the first non-additive class that matches. If none matches, add `default_class`.
3. A renamed file counts on its old path and its new path.

The needed jobs are the union of the jobs of every class that any changed path added. An empty file list means `default_class`. Unlisted paths therefore run the full set.

### 7.3 Consumer workflow

The consumer keeps its own `ci.yml`. It keeps its job steps, runners and concurrency. ci-guard adds one job at the start and one at the end. Each other job gets one `needs` entry and one `if` line.

```yaml
on:
  push:
    branches: [main]
  pull_request:
    branches: [main]
    types: [opened, synchronize, reopened, ready_for_review]

concurrency:
  group: ci-${{ github.workflow }}-${{ github.head_ref || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

permissions:
  contents: read
  actions: read

jobs:
  guard:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    outputs:
      jobs: ${{ steps.guard.outputs.jobs }}
      required: ${{ steps.guard.outputs.required }}
    steps:
      - uses: actions/checkout@<sha> # v4
        with: { fetch-depth: 2, persist-credentials: false }
      - id: guard
        uses: OmarElaraby26/ci-guard/actions/guard@<sha> # v0.1.0

  test:
    needs: guard
    if: contains(fromJSON(needs.guard.outputs.jobs), 'test')
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps: [ ... ]

  ci-ok:
    if: always()
    needs: [guard, lint, typecheck, test, ...every job...]
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: OmarElaraby26/ci-guard/actions/summary@<sha> # v0.1.0
        with:
          needs: ${{ toJSON(needs) }}
          required: ${{ needs.guard.outputs.required }}
```

Standards behind each part:

- The concurrency group is GitHub's documented form. It cancels runs on `pull_request` events only, because `github.run_id` is unique on a push ([concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)).
- A job skipped by `if` reports success. A workflow skipped by a `paths` filter leaves required checks pending ([required status checks](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks)). So ci-guard skips jobs, never workflows.
- `contains(fromJSON(x), 'item')` tests an array member ([expressions](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions)).
- `needs.<job_id>.result` is `success`, `failure`, `cancelled` or `skipped` ([contexts](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts)).
- Actions are pinned to a commit SHA ([secure use](https://docs.github.com/en/actions/reference/security/secure-use)).
- A job without `timeout-minutes` can run for 360 minutes ([workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)). P1 rule 6 requires a lower limit.

### 7.4 Guard action

Inputs (all optional):

| Input | Default | Use |
|-------|---------|-----|
| `config` | `.github/ci-guard.json` | Path of the config file in the checkout |
| `token` | `${{ github.token }}` | Token for the Actions API. The caller grants `actions: read`. |

Outputs:

| Output | Value |
|--------|-------|
| `jobs` | JSON array of the job ids to run for this event |
| `required` | JSON array of the job ids that must conclude `success` for `ci-ok` to pass |
| `classes` | JSON array of the change classes |
| `budget_state` | `ok`, `warn`, `block` or `unknown` |
| `budget_skipped` | JSON array of the heavy jobs that the budget pre-check removed, or `[]` |
| `usage_usd` | Estimated usage this period, or empty when unknown |

Permissions: `contents: read` and `actions: read`. The action writes nothing to GitHub. The `GITHUB_TOKEN` is "limited to the repository that contains your workflow" ([GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token)). Callers can only lower its permissions.

Steps inside the one job:

1. Validate the config file against the schema. An invalid file fails the job, and `ci-ok` then fails.
2. Changed files. On `pull_request`, run `git diff --name-only --no-renames HEAD^1 HEAD` on the merge commit. `--no-renames` lists a rename as a delete of the old path and an add of the new path. On `push`, `workflow_dispatch` and `schedule`, skip classification and select every job.
3. Event rule:
   - `push`, `workflow_dispatch`, `schedule`: `jobs` and `required` are every job in `jobs`.
   - `pull_request`, draft: `jobs` and `required` are the needed jobs of the classes that are in `tiers.fast`.
   - `pull_request`, not draft: `jobs` and `required` are every needed job of the classes.
4. Budget pre-check, for pushes and for pull requests that are not drafts. A draft runs no heavy job, so the action skips the read:
   - Read usage for this repository with the rules below. Compare it with `amount_usd - ci_reserve_usd`.
   - At or above `warn_pct`: write a warning annotation with the figure.
   - At or above `block_pct`, on a `pull_request` event: remove the heavy-tier jobs from `jobs` and from `required`, and list them in `budget_skipped`. Write a warning annotation: "heavy tier skipped: CI budget at N percent". `ci-ok` does not fail. A push to the default branch keeps every job, so the default branch keeps full coverage.
   - Effect on an agent merge: gate M (section 10.3) still requires every class job to succeed on the head. Rule B also blocks a merge at `block_pct`. An agent merge over the block line therefore needs three typed approvals: `push-over-budget`, `merge-without-ci` and `merge`.
   - Effect on a human merge, accepted residual: `ci-ok` is green with the heavy tier skipped. A human can merge such a PR in the web UI, and nothing blocks it.
   - Unknown usage (API error or deadline): write a warning annotation and run every job. L0 is the hard stop, so a failed read must not stop CI.
5. Policy test P1 (section 7.6). A violation fails the job.

Usage reading, shared with the plugin:

- Period: the UTC calendar month (`calendar-month-utc`), per [billing cycles](https://docs.github.com/en/billing/concepts/billing-cycles).
- List runs with `GET /repos/{owner}/{repo}/actions/runs?created=>=<period start>`, every page.
- For each run, list jobs with `GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs?filter=all`. `filter=all` returns every attempt ([workflow jobs](https://docs.github.com/en/rest/actions/workflow-jobs)).
- For each job with `started_at` and `completed_at`: minutes = `ceil((completed_at - started_at) / 60 s)`. Cost = minutes times the price of the runner class.
- Runner class from `labels`: a `self-hosted` label is `self-hosted`. Otherwise a label that starts with `ubuntu` is `linux`, `windows` is `windows`, and `macos` is `macos`. A job with no such label is not provably GitHub-hosted (a third-party runner, for example). Its minutes are excluded from the estimate and the reader reports its labels (bug #14). The jobs API documents no field that marks a runner as GitHub-hosted, so `labels` is the only signal.
- In-flight jobs do not count. The figure lags by the running jobs.
- Cache: a completed run attempt never changes, so its cost is cached by `run_id` and `run_attempt`. In the plugin the cache is one file per run attempt under `${CLAUDE_PLUGIN_DATA}`.
- CI cache: the guard action uses `@actions/cache`, key `ci-guard-usage-v2-<YYYY-MM>-<run_id>`, restore prefix `ci-guard-usage-v2-<YYYY-MM>-` (v2 since 0.1.1, so entries priced by 0.1.0 are not reused). A prefix restore returns one entry, the newest. So each saved entry is cumulative: it holds every completed run attempt known so far this month, not only the current run.
- Deadline: one shared time limit for the whole read. In CI it is `budget.ci_deadline_seconds` (30), so the guard job stays inside one billed minute. In the plugin it is `budget.plugin_deadline_seconds` (60). When it ends, the cached progress stays and the reading is `unknown`.
- Rate limit: `GITHUB_TOKEN` has "1,000 requests per hour per repository" ([REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api)). A cold read costs one request per run plus one per job page. The cache keeps later reads small.
- The `/timing` endpoint is not used. Its page says "This endpoint is in the process of closing down" ([workflow runs](https://docs.github.com/en/rest/actions/workflow-runs)).

Endpoint permission evidence: the fine-grained token page lists the run-list and job-list endpoints under "Actions" repository permission (read). The installation-token page lists them for GitHub App installation tokens, and `GITHUB_TOKEN` is an installation token ([permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens), [installation tokens](https://docs.github.com/en/rest/authentication/endpoints-available-for-github-app-installation-access-tokens)). No sentence maps `actions: read` to these endpoints by name. Build task T4 proves it with a live run.

Accuracy limits:

- The reader is an estimate, not a billing total. It uses GitHub's own round-up rule and published prices.
- Per repository: in CI, the token reads only its own repository. The included usage is account-wide. Other private repositories spend from the same amount and stay invisible to CI. CI therefore compares its own usage with `amount_usd - ci_reserve_usd`. The example reserve is 10 percent. The plugin reads every repository in `budget.repos` with the user's `gh` login and compares the sum with the full `amount_usd`. It still misses repositories that are not listed.
- Storage: artifact storage has its own quota and is not counted.
- The `actions/cache` scope rules limit reuse. A PR run can restore caches from its base branch. A cache saved by a PR run is visible to that PR only. A cold PR read is therefore slower, not wrong.

### 7.5 Summary action

Inputs: `needs` (the `toJSON(needs)` text) and `required` (the guard output). It fails when:

- the guard job result is not `success`, or
- any job in `needs` concluded `failure` or `cancelled`, or
- any job in `required` did not conclude `success`. A required job that was `skipped` fails the summary. The guard knows which jobs the event requires, so a wrong skip is visible.

A job in `budget_skipped` is not in `required`, so it does not fail the summary. The summary repeats the warning with the job names. The summary needs no token and no permissions.

### 7.6 Policy test P1

The guard action parses the consumer workflows with the maintained `yaml` npm package, bundled into the action. It does not use a hand-written YAML parser. The rules:

1. `on.pull_request.types` includes `opened`, `synchronize`, `reopened` and `ready_for_review`.
2. Top-level `concurrency` uses `github.head_ref || github.run_id` in its group. `cancel-in-progress` is true only for `pull_request`.
3. The guard job exists, uses the guard action pinned to a 40-character SHA, and checks out with `fetch-depth` 2 or more.
4. Every job other than the guard and the summary has `needs` that includes the guard. Its `if` is exactly `contains(fromJSON(needs.guard.outputs.jobs), '<own job id>')`.
5. The summary job runs with `if: always()`, needs every other job, uses the summary action pinned to a SHA, and passes `toJSON(needs)` and the guard's `required` output.
6. Every job in every workflow file sets `timeout-minutes` at or below `max_timeout_minutes`.
7. The set of workflow jobs, without the guard and the summary, equals `jobs` in the config file.
8. Every local `uses: ./<path>` in any workflow matches a glob in `protected_files`.
9. When `require_sha_pins` is true, every remote `uses:` names a 40-character commit SHA.
10. `protected_files` includes the config file, every workflow file and every local action path.

Tests of the test: one fixture per rule holds a weakened workflow. The suite asserts that the checker reports exactly that rule. A valid fixture passes.

Limit: a PR can change the workflow, the config and the action pin together. CI then runs the PR's own rules. L4 P2 and the merge gate cover that case (section 10).

## 8. L2: server-side merge block (not available)

- Branch protection on a private repository needs GitHub Pro. The plans page lists "Protected branches" under Pro's tools "in private repositories" ([GitHub plans](https://docs.github.com/en/get-started/learning-about-github/githubs-plans)). During design, a private repository on GitHub Free returned HTTP 403 for the branch protection and rulesets APIs.
- So GitHub cannot block a merge on such a repository. No ci-guard component changes that.
- What enforces merges instead:
  1. The plugin merge gate (section 10.3, gate M). It blocks an agent merge in Claude Code unless `ci-ok` passed on the head, the change class check passed against the base config, a recorded reviewer verdict approved the head, and a person approved this merge by typing `/ci-guard:approve merge <PR>`.
  2. The human approval itself. Every agent merge needs a `merge` approval record for the PR and its head SHA.
  3. Rule D (section 10.3). It blocks every agent write to the default branch, so an agent cannot go around the PR path.
- What stays unenforceable: a human who merges in the GitHub web UI, or with `gh` in a terminal outside Claude Code. The default branch run after the merge still runs every job, so a bad merge shows red on the default branch.
- `ci-ok` stays the single summary check. An owner who later gets GitHub Pro, or makes the repository public, marks `ci-ok` as a required check. No ci-guard change is needed.
- A green `ci-ok` does not prove that the heavy tier ran. Over the block line it passes with the heavy tier skipped. So a human web merge, and a required `ci-ok` check in the future, both accept a PR whose heavy jobs did not run. This is an accepted residual of the warn-only decision.

## 9. L3: git pre-push hook (guidance)

ci-guard ships guidance in `docs/pre-push.md`, not a hook. The consumer chooses its tool.

- Git runs `pre-push` for every `git push`. "If this hook exits with a non-zero status, git push will abort" ([githooks](https://git-scm.com/docs/githooks)).
- Supported installers: Husky for Node projects, the pre-commit framework with `stages: [pre-push]`, Lefthook, or a committed hooks directory with `core.hooksPath`.
- Run the fast checks that CI runs on drafts: lint, typecheck and changed-scope unit tests. CI stays the source of truth.
- List the hook files in `protected_files`.
- Limits: `--no-verify` skips the hook completely ([git push](https://git-scm.com/docs/git-push)). A clone where the hook is not installed runs no check. The plugin blocks the agent's skip forms (rule E5): `--no-verify`, `HUSKY=0`, and changes to `core.hooksPath`. A human can still skip.

## 10. L4: Claude Code plugin

### 10.1 Package

```
.claude-plugin/marketplace.json   marketplace "ci-guard", one plugin entry
plugin/.claude-plugin/plugin.json manifest: name "ci-guard", version
plugin/hooks/hooks.json           hook wiring (section 10.2)
plugin/hooks/run.sh               POSIX wrapper: checks for node and gh, then runs the entrypoint
plugin/skills/approve/SKILL.md    /ci-guard:approve, disable-model-invocation: true, no effect of its own
plugin/agents/reviewer.md         default reviewer agent, addressed as ci-guard:reviewer
plugin/dist/                      bundled entrypoints, built from src/plugin and src/core
```

- Manifest and layout follow [plugins reference](https://code.claude.com/docs/en/plugins-reference). Hook commands use `${CLAUDE_PLUGIN_ROOT}`.
- State lives in `${CLAUDE_PLUGIN_DATA}`, which is "kept across plugin updates" (same source). State never goes in `${CLAUDE_PLUGIN_ROOT}`, which "changes when the plugin updates".
- Install: `claude plugin marketplace add OmarElaraby26/ci-guard`, then `claude plugin install ci-guard@ci-guard` ([plugin marketplaces](https://code.claude.com/docs/en/plugin-marketplaces)). A consumer repository enables it for every session in its `.claude/settings.json` with `extraKnownMarketplaces` and `enabledPlugins`.
- Prerequisites: `node` 24 and `gh` logged in with read access to the consumer repository. No other token. The `gh` login is the user's own.
- The skill `approve` exists only so that `/ci-guard:approve` is a command a person can type. Its body tells the reader that the hook records the approval and that the skill itself does nothing. The model can still receive that body in one case (section 10.5), so the body must carry no instruction that has an effect.
- Claude Code addresses the plugin's reviewer agent as `ci-guard:reviewer` ([verification](../verification/claude-code-payloads.md), "Plugin agent name").

### 10.2 Hook list

| Event | Matcher | Entrypoint | Rules |
|-------|---------|------------|-------|
| PreToolUse | `Bash` | `bash-gate` | B, C, D, E1, E2, E3 (record), E4, E5, M, P2 (Bash writes) |
| PreToolUse | `Edit\|Write\|MultiEdit\|NotebookEdit` | `edit-gate` | P2 protected files, plugin install folder and plugin state |
| PreToolUse | `Agent\|Task` | `review-gate` | R1, then the reviewer call rewrite (section 10.4) |
| PreToolUse | `mcp__.*` | `mcp-gate` | MCP: denies GitHub MCP tools that are not on the read allow list |
| PreToolUse | `Skill` | `skill-gate` | Denies the `Skill` tool for `ci-guard:approve` (section 10.5) |
| UserPromptExpansion | `ci-guard:approve` | `approval-recorder` | Writes approval records from a typed command, then blocks the expansion (section 10.5) |
| PostToolUse | `Agent\|Task` | `review-recorder` | Writes verdict records (section 10.4) |
| PostToolUse | `Bash` | `bash-post` | E3 settlement, end of `workflow-change` records on merge |
| PostToolUseFailure | `Bash` | `bash-post` | E3 settlement after a failed call |
| PostToolUseFailure | `Agent\|Task` | `review-recorder` | Marks a pending review used after a failed reviewer run |

- A matcher that is a plain name or a `|` list matches exactly. Other text is an unanchored JavaScript regular expression ([hooks](https://code.claude.com/docs/en/hooks)).
- A PreToolUse hook blocks with `permissionDecision: "deny"` and a reason. "deny > defer > ask > allow" when hooks disagree (same source).
- `PostToolUseFailure` exists and adds `error`, `is_interrupt` and `duration_ms` (same source). A Bash call that exits non-zero fires `PostToolUseFailure`, not `PostToolUse` ([verification](../verification/claude-code-payloads.md), T5).
- No hook of the plugin uses `UserPromptSubmit`. That event also fires for a scheduled task, a `/loop` iteration, a background subagent report and a message from another session ([hooks](https://code.claude.com/docs/en/hooks)), so it cannot tell a person from an automated prompt.
- Fail closed: a hook that exits with a code other than 0 or 2 is a non-blocking error in Claude Code. Each entrypoint therefore catches every error. For a call that matches a guarded action, it returns `deny` with the error. For any other call, it returns allow. `run.sh` exits 2 when `node` is missing, so a missing runtime blocks Bash instead of failing open. Build task T7 checks whether the per-hook `onFailure: "block"` field gives the same result without relying on the catch-all alone.
- Fast path: `bash-gate` first tests the raw command for `git`, `gh`, `curl`, `wget` and write operators. It exits before any API call for other commands.
- Target repository: from `--repo` or `-R` when present. Otherwise from git, using the payload `cwd`, each leading `cd`, and each `-C`. Git resolves the repository, not free text.
- Opt-in, fail closed after opt-in:
  - A repository becomes guarded when the plugin first reads a valid config file on its default branch. The plugin then records the repository in `${CLAUDE_PLUGIN_DATA}/guarded.json`.
  - A repository is also guarded when its committed `.claude/settings.json` enables the plugin.
  - A guarded repository whose default branch has no config file, or an invalid one, fails closed for every guarded action. Only a `remove-guard` typed approval ends the guard. So a deleted config never turns the gates off silently.
  - A repository that was never guarded and has no config file is not guarded. The hook prints one notice per session.
  - When the API cannot be reached for a repository that is not in `guarded.json`, the plugin cannot tell whether it is guarded. It denies the guarded actions with a notice. Those actions need the network anyway, so the cost is small.
- Command parsing uses a maintained shell parser, not regular expressions and not a hand-written scanner. The parser is `unbash` 6.0.6, pinned exactly (AgDR-0005, which supersedes the `shell-quote` candidate of build task T7 and the in-repository parser of AgDR-0002). One adapter module, `src/plugin/syntax.js`, is the only importer of the parser and turns its tree into ci-guard's own node types. A walk in `src/plugin/shell.js` lists the simple commands, removes quoted data, and recurses into every `sh -c`, `bash -c`, `eval` and `trap` body. The walk fails closed: a parse error in any script of the tree, a node or field the adapter does not know, a text over 64 KiB or with more than 256 openers of `$(`, `<(`, `>(` and `<<` (a here-doc, not `<<<`) together, a parse that runs past its deadline (a text over 16 KiB or with more than 16 openers is parsed with all its nested texts in one worker thread per hook call, under one deadline of 200 ms that starts when the worker is ready and grows with the start-up time, `src/plugin/timed-parse.js`, `E-toolong`), a worker that cannot start, answer or run (`E-worker`), and a walk that takes more than 2 seconds are all denied (`E-unreadable`, and `E-toolong` for the two limits). The hook entry sets `onFailure: "block"` and a 10 second timeout, because Claude Code lets a timed-out `PreToolUse` command hook through otherwise ([hooks reference](https://code.claude.com/docs/en/hooks)). The parser targets bash. Claude Code runs the Bash tool in the user's shell, and the docs name zsh and bash ([tools reference](https://code.claude.com/docs/en/tools-reference), `docs/verification/claude-code-shell.md`). Zsh-only syntax is a residual.

### 10.3 Rules

Each rule is a hook decision. Every exception is an approval record (section 10.5).

| Id | Rule | Blocks | Exception action |
|----|------|--------|------------------|
| B | Budget guard | Routine actions (`git push`, `gh pr create`, `gh pr ready`, `gh pr reopen`, merge) at or above `block_pct`. Warns at or above `warn_pct`. Unknown usage: the last reading younger than `plugin_stale_max_age_seconds`, else allow with a warning. | `push-over-budget` |
| D | No agent write to the default branch, and GitHub writes are default-deny | In a guarded repository: every `gh` write subcommand, REST call with a method other than GET, and GraphQL mutation that is not on the allow list, and every `git push` whose destinations the gate cannot list or that can reach the default branch. Details in "Rule D" below. The gate M merge is the one permitted write to the default branch. This also stops an agent from deleting or changing `.github/ci-guard.json` on the base. | None. The owner writes to the default branch directly. |
| E1 | PRs open as drafts | `gh pr create` and its built-in alias `gh pr new` without `--draft` or `-d`. REST `POST .../pulls` without `draft: true`. GraphQL `createPullRequest` without `isDraft: true`. | `create-non-draft` |
| E2 | Ready only after an approved review on the head | `gh pr ready` (not `--undo`) and GraphQL `markPullRequestReadyForReview`. REST has no ready endpoint, and rule D denies `PATCH .../pulls/{n}` that changes anything but `title` and `body` (slice 1 deviation 1 below). Allows only when the review signal (10.4) holds for the live head SHA. | `ready-without-review` |
| E3 | One push per review round | After the first review verdict, a second push before a new verdict. | `push-extra-round` |
| E4 | Approval for re-runs, dispatches and throwaway runs | `gh run rerun` (with or without `--failed`), REST `/rerun`, `/rerun-failed-jobs`, `/jobs/{id}/rerun`, `gh workflow run`, REST `/dispatches`, and a push whose destination ref matches `throwaway_branch_globs`, at any usage. A guarded command that can run more than once from one check is denied outright, because one single-use approval cannot cover it ("Single execution" below). | `rerun`, `dispatch`, `push-throwaway` |
| E5 | No hook skip | `git push --no-verify`, `git commit --no-verify`, `HUSKY=0` or `HUSKY=false` before git, `git -c core.hooksPath=...`, a `git config` write of `core.hooksPath`, and `GIT_CONFIG_*` variables that set it. A `git config` read passes. | None |
| R1 | Reviewer waits for green fast tier | An `Agent` or `Task` call whose `subagent_type` is in `review.agent_types`, unless every fast-tier job that the class needs concluded `success` on the exact head SHA. | `review-without-ci` |
| M | Merge gate | `gh pr merge` (including `--auto`, which is always blocked), REST `PUT .../merge`, GraphQL `mergePullRequest` and `enablePullRequestAutoMerge`, unless all checks below pass. | `merge-without-ci` replaces checks 2 and 3 only |
| P2 | Protected files | Edit, Write, MultiEdit and detected Bash writes to `protected_files`, to Claude Code settings files, to the plugin install folder `${CLAUDE_PLUGIN_ROOT}` and to the plugin data folder `${CLAUDE_PLUGIN_DATA}`. | `workflow-change` (repository files only) |
| C | No nested Claude Code session and no keystroke injection | A Bash command that runs the `claude` CLI with a prompt, `-p`/`--print`, `--resume`/`-r`, `--continue`/`-c`, `--session-id` or `attach`. A command that sends keystrokes to a terminal: `tmux send-keys`, `tmux paste-buffer`, `screen -X stuff`, `kitty @ send-text`, `wezterm cli send-text`. A nested session or injected keystrokes could type `/ci-guard:approve` on the agent's behalf. Rule C is a backstop: process binding is the control for nested sessions, and keystroke injection is a residual (section 10.5). A Bash command that runs the plugin's entrypoints directly is also denied (P2). | None |
| MCP | GitHub through MCP | Deny by default. Every tool of a GitHub MCP server is denied unless its name is on the plugin's read allow list (`get_*`, `list_*`, `search_*`). A new write tool therefore stays closed. | None. Use `gh`. |

Rule D replaces L2, so it uses the same default-deny model as the MCP gate. A missed form would be a direct write to the default branch. Rule D applies to guarded repositories only.

Rule D, `gh` subcommands:

- Read and local-only subcommands pass. They read from GitHub or change only the local working copy:
  - Reads: `view`, `list`, `status`, `diff`, `checks`, `search`, `run view`, `run watch`, `run list`, `auth status`, `browse` (opens a URL only).
  - Local working copy: `gh pr checkout`, `gh repo clone`, `gh run download`. A later `git push` from that copy still passes the push rules.
- Allowed write subcommands, each with its own rule:

| Subcommand | Other rules that apply |
|------------|------------------------|
| `gh pr create` | E1 (draft only), B |
| `gh pr comment`, `gh issue comment` | None |
| `gh pr review --comment` | None. `--approve` and `--request-changes` are denied, because no gate reads them. |
| `gh pr edit` with `--title`, `--body` or `--body-file` only | None. `--base` and every other flag are denied. |
| `gh pr edit` with `--add-label` or `--remove-label` | Label allow list (below) |
| `gh pr ready` | E2, B |
| `gh pr ready --undo` | None. Converting to draft saves CI. |
| `gh pr update-branch` | A draft PR passes, because only the fast tier runs. A PR that is ready needs the `update` approval (slice 1 deviation 3 below). |
| `gh pr reopen` | B |
| `gh pr close` without `--delete-branch` | None |
| `gh pr merge` without `--auto` | M, B |
| `gh issue create` | None |
| `gh run cancel` | None. Cancelling saves CI. |
| `gh run rerun`, `gh workflow run` | E4 |

- Every other `gh` subcommand that writes is denied. Examples: `gh repo sync` (it calls `merge-upstream`, which writes the default branch), `gh repo edit` (including `--default-branch`), `gh repo delete`, `gh release create`, `gh secret set`, `gh variable set`, `gh label create`.
- An unknown `gh` subcommand is denied. A new `gh` release therefore cannot add an open write path.

Rule D, raw API calls (`gh api`, and `curl` or `wget` to `api.github.com`):

- A REST call with a method other than GET is denied unless its method and path are on the allow list below. A body flag without `-X` (`-f`, `-F`, `--input`, `-d`, `--data*`) counts as POST.
- The gate must read the full call to allow it. It denies a write call whose body or query it cannot read. Examples: `--input -` or `-d @-` (stdin), a body or query file it cannot read and parse, a GraphQL document built from a variable, and a node ID that does not resolve to an object in the guarded repository.
- Every GraphQL mutation is denied unless its name is on the allow list below. A GraphQL query passes.
- REST allow list:
  - `POST /repos/{o}/{r}/pulls` with `draft: true` (E1)
  - `POST /repos/{o}/{r}/issues/{n}/comments`
  - `POST /repos/{o}/{r}/pulls/{n}/comments` and `POST .../pulls/{n}/comments/{id}/replies`
  - `POST /repos/{o}/{r}/issues/{n}/labels` and `DELETE /repos/{o}/{r}/issues/{n}/labels/{name}` (label allow list only; slice 1 allows every label, deviation 2 below)
  - `PATCH /repos/{o}/{r}/pulls/{n}` and `PATCH /repos/{o}/{r}/issues/{n}` when the body holds only `title` and `body` (slice 1 deviation 1 below)
  - `PUT /repos/{o}/{r}/pulls/{n}/update-branch` (slice 1 deviation 3 below)
  - `POST /repos/{o}/{r}/actions/runs/{id}/cancel` and `POST /repos/{o}/{r}/actions/runs/{id}/force-cancel` (slice 1 deviation 4 below)
  - the re-run and dispatch endpoints (E4)
  - `PUT /repos/{o}/{r}/pulls/{n}/merge` (M)
- GraphQL allow list: `createPullRequest` with `isDraft: true` (E1), `addComment`, `addPullRequestReviewComment`, `markPullRequestReadyForReview` (E2), `convertPullRequestToDraft`, `addLabelsToLabelable` and `removeLabelsFromLabelable` (label allow list only), `mergePullRequest` (M).
- Everything else is denied. That includes the forms that write the default branch or change its meaning: REST `/merges`, `/merge-upstream`, `/contents/...`, `/git/refs/...`, `PATCH /repos/{o}/{r}` with `default_branch`, and the GraphQL mutations `mergeBranch`, `createCommitOnBranch`, `updateRef`, `updateRefs`, `deleteRef` and `updateRepository`.

Rule D, `git push` forms. The principle: the gate allows a push only when it can list every destination ref exactly, and none of them is the default branch. It denies every push it cannot list. The default branch name comes from the API.

The gate evaluates the effective git configuration for the push:

- It reads the config from the directory the command runs in: the payload `cwd`, each leading `cd`, and each `-C`.
- It adds every `-c key=value` on the command, and `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>`, `GIT_CONFIG_VALUE_<n>` and `GIT_CONFIG_PARAMETERS` set on the command.
- It denies the push when the command uses `--git-dir`, `--work-tree` or `--config-env`, or sets `GIT_CONFIG`, `GIT_CONFIG_GLOBAL`, `GIT_CONFIG_SYSTEM`, `GIT_DIR` or `GIT_WORK_TREE`, or when the config has an include the gate cannot read.
- It resolves the remote to a repository through `remote.<name>.pushurl` first, then `remote.<name>.url`, after applying `url.<base>.pushInsteadOf` and `url.<base>.insteadOf`.
- It resolves the push target of the current branch through `branch.<name>.pushRemote`, `remote.pushDefault`, `branch.<name>.remote` and `branch.<name>.merge`.

The gate denies a push when any of these hold:

- A refspec destination is the default branch, in any spelling: `main`, `heads/main`, `refs/heads/main`, `HEAD:main`, `<any>:main`, `+main`, `+<any>:main`.
- The push deletes it: `:main`, `--delete main`, `-d main`.
- The push names every ref or prunes: `--all`, `--branches`, `--mirror` or `--prune`. These are denied in a guarded repository whatever the branch.
- A refspec contains a pattern (`*`). Its expansion cannot be listed before the push runs.
- The push has no refspec, or only `HEAD`, and any of these hold:
  - The effective `remote.<name>.mirror` is true.
  - A `remote.<name>.push` entry exists for the remote. The gate does not evaluate push refspecs from config.
  - The effective `push.default` is `matching`, or is not one of `simple`, `current` or `upstream`.
  - The current branch is the default branch, or its push target resolves to the default branch.
  - HEAD is detached.
- The remote is a URL, or a remote name that does not resolve to the guarded repository. The gate cannot then compare destinations with the right default branch.
- Force forms (`--force`, `-f`, `--force-with-lease`, `--force-if-includes`) do not change these rules. They add no exception.

Push configuration is protected like `core.hooksPath` (rule E5): a `git config` write of `push.default`, `remote.*.push`, `remote.*.mirror`, `remote.*.pushurl`, `remote.pushDefault`, `branch.*.pushRemote` or `url.*.pushInsteadOf` is denied. A `git config` read passes. The push denies above still hold if a write gets through, because the gate evaluates the effective config at push time.

Built-in aliases. A `gh` subcommand and its built-in alias are one command. The plugin resolves an alias to its canonical verb before it applies any rule, so a rule cannot be dodged by the other spelling. The aliases of every guarded subcommand come from the ALIASES section of `gh <group> <verb> --help` (gh 2.45.0): the only one is `gh pr new` for `gh pr create`. `pr ready`, `pr update-branch`, `run rerun`, `api` and `alias set`, `alias import`, `alias delete` have none. The table is `GH_ALIASES` in `src/plugin/rules.js`, and a test pins it, so a gh release that adds an alias for a guarded command must be added there. Aliases that a person defines in the gh config file are a residual (README). `gh pr create --help`, `-h` and the same for the other guarded commands print help and run nothing, so they pass. A `--help` that is the value of another flag (`-t --help`) does not count.

Stdin. A shell can read its commands from stdin, so a gated command passes as text on a pipe, a here-string, a here-doc, a `<` redirect or a process substitution (`echo 'gh pr ready 42' | sh`). The parser finds a shell that reads stdin (`sh`, `bash`, `dash`, `zsh`, `ksh`, `ash`, `mksh`, `rbash`, `csh`, `tcsh`, `fish`, `busybox sh`, also behind `env`, `command`, `exec`, `nohup`, `timeout`, `sudo` and an absolute path) from its options: no operand and no `-c`, or `-s`, or `-i`, or a process substitution as the script (a script path under `/dev` or `/proc` is an unknown source, see below). With `-c` and no `-s`, the shell reads its command string and not stdin. The stdin source is known when it is a here-string, a here-doc whose delimiter is quoted or whose body holds no `$` or backtick, the output of a literal `echo` or `printf` (see the allow-list below), a `cat` of such a source, or a process substitution of one of those. A known source is parsed as `sh -c` text, so every rule applies, `E-repeat` included. Any other source gives `E-stdin`: a file, `cat f`, `curl`, a variable, a command substitution, a descriptor, or any other command in the pipe. `< /dev/null` is no source. The rule is default-deny with narrow allow-lists. A stdin source is a literal only in these forms: a here-string, a here-doc (quoted, or unquoted with no `$`, no backtick and no backslash, because the shell decodes those before it passes the text on), or the output of `echo` (with at most the flag `-n`) or `printf` whose text has no backslash at all, except `\n` in a `printf` format, and whose only conversion is `%s`. Every other escape or conversion (octal, `\x`, `\u`, `\U`, `\c`, `\"`, `\'`, `%b`, `%d`) is decoded differently by bash, dash and busybox, so such a text is unknown. A script operand of a shell, `source` or `.` is a file, as for any command, except when the shell can reach a descriptor through it (`sh /dev/stdin`, `sh dev/stdin` with the working directory at `/`, `sh ../../dev/fd/0`, `sh /dev/fd/3 3<<< text`). The rule keys on the stdin, not on the path form. An operand is a proven file when it is an absolute path with no expansion, no `~` and no `..`, outside `/dev`, `/proc` and `/sys`. An operand that is not proven is read as stdin text when the shell has a live stdin: a literal is parsed, any other source gives `E-stdin`. When the shell has no live stdin, an operand that is not proven is unknown only if the command line opens another input descriptor (`N<`, `N<<`, `N<<<`, `N<&`, `<>`, `<(...)`, `exec <` or `coproc`). In every other case the operand is a file and its content is the documented residual of script files. Symlinks are not followed: a symlink in the working directory that points at a descriptor is a residual. An `exec` with an input redirect (any fd 0 redirect except `/dev/null`) or a `coproc` in any form, at any nesting, in `eval` or `sh -c` text too, makes every stdin-reading shell and every `eval`-like command in the command line unknown. Accepted over-denies: `echo y | sh install.sh` is parsed as stdin text, `cat data | sh script.sh` and `sh script.sh < input.txt` give `E-stdin` (a relative operand under a non-literal stdin), `sh script.sh <(cmd)` and `exec 3< f; sh script.sh` give `E-stdin`, a stdin-reading shell after `(exec < f; wc -l)` gives `E-stdin`, and every `printf` or `echo` text that holds a backslash other than the `\n` of a `printf` format gives `E-stdin`. A gated command inside `coproc` is checked as any other command, and it is not denied for being there. A `)` that ends a `case` pattern does not end a substitution `<(...)`, `>(...)` or `$(...)`. `xargs` and `parallel` give their command no stdin. A group, loop, `if`, `case`, subshell or function body takes the stdin of the pipe or redirect that feeds it (`... | { sh; }`, `done < f`, `(sh) < f`); a function body takes an unknown source. Inside such a group, `eval`, `sh -c`, `source` or a command name built from an expansion runs text that a `read` may have taken from stdin, so it also gives `E-stdin`. The alternative of reading the file or the variable at check time was rejected: the content can change between the check and the run, and a file written earlier in the same command does not exist yet (AgDR-0003).

Single execution. A typed approval is single use, and the gate spends it once per check. A command that the shell can run more than once from that one check cannot be bound to it. The parser marks such a command and the rules deny it with code `E-repeat` when it needs an approval (`ready`, `rerun`, `update`), without spending a record. The marked forms are: the body or the condition of `for`, `while`, `until` and `select`, a function body (`name() { ...; }` and `function name { ...; }`), the commands run by `watch`, `xargs`, `parallel` and `repeat`, and the command of `find -exec`, `-execdir`, `-ok` and `-okdir`. The mark carries into `$(...)`, backticks, `sh -c` and `eval` inside those forms. A backgrounded loop is a loop. A single backgrounded command runs once, so it is allowed. The person runs a guarded command once, as its own command. The alternative, a counted approval, was rejected: it would make `rerun` a multi-use action and weaken the cost guarantee this plugin exists to give.

Slice 1 deviations from the allow list above. Slice 1 ships four allow-list entries that the first design text denied. Each is a deliberate decision. They are recorded here and in AgDR-0002.

1. `PATCH .../pulls/{n}` and `PATCH .../issues/{n}`, when the body holds only `title` and `body`. Reason: `gh pr edit` is not on the slice 1 allow list, and an agent that cannot edit the title or body of its own PR cannot keep the PR description accurate after a review round. Editing the text starts no workflow run: a `pull_request` workflow runs on `opened`, `synchronize` and `reopened` by default, not on `edited`, unless a consumer workflow lists `edited`. Any other key (`state`, `base`, `draft`, `assignees`, ...) is denied, because it can close the PR, retarget it or change the draft state. The gate checks the field names only, not their values, so `-F body=@file` passes even when the file does not exist yet. With `--input`, the JSON file must be readable when the command is checked. A dynamic field value is denied. The E2 statement that rule D denies `PATCH .../pulls/{n}` stays true for every other body.
2. Label add (`POST .../issues/{n}/labels`) and remove (`DELETE .../issues/{n}/labels/{name}`) for every label name. Reason: `allowed_labels` is a config key, and the config reader that the label rule needs is not in slice 1. The agent needs labels for ordinary triage, and denying all of them would make the plugin unusable for that. The cost is the risk that "Labels" below names: a consumer workflow that runs on `pull_request: labeled` can start a full run that no gate sees. This is a known open exposure of slice 1, in the threat table (section 12, label row). Closing it is the work that adds `allowed_labels` to the plugin, and slice 1 must not be read as closing it. A consumer that triggers heavy jobs on a label should not enable the plugin before that work. GraphQL label mutations (`addLabelsToLabelable`, `removeLabelsFromLabelable`) stay denied in slice 1, so only the REST form is open.
3. `PUT .../pulls/{n}/update-branch` and `gh pr update-branch`, with the new approval action `update`. Reason: updating a branch pushes a merge commit to the PR head. On a draft PR only the fast tier runs, so it passes. On a ready PR it starts a full run, which is the cost that E2 and E4 guard, and rule D alone would give no way to do it. So it follows the E2 pattern: allowed with a typed approval. The gate reads `draft` from the API, and denies with `E5-update` when it cannot (fail closed). `update` is single use, bound to the head SHA like `ready`, and is typed as `/ci-guard:approve update [<owner>/<repo>] <PR>`.
4. `POST .../actions/runs/{id}/force-cancel` with a numeric run id. Reason: a run that does not stop after `cancel` keeps using minutes, and cancelling saves CI, the same reason `cancel` and `gh run cancel` are allowed. `force-cancel` ends only a run, creates nothing, and cannot start one. The method is POST and the id must be numeric.

Branch rename (`POST .../branches/{name}/rename`) is not on any list, so it is denied by default. A rename changes the default branch if it names it. A test names this case.

Labels: a consumer workflow that triggers on `pull_request: labeled` can merge, deploy or run heavy jobs outside every gate. So label adds and removes, through `gh pr edit`, the label mutations or the label endpoints, are denied by default. The optional config key `allowed_labels` lists the label names an agent may add or remove. Labels the plugin does not allow cannot trigger such a workflow through the agent. A human can still add any label.

The named forms in this section are the rule D test corpus (section 13).

Merge gate M checks, in order:

1. The PR is not a draft.
2. The latest run of `workflow.name` for the `pull_request` event on the head SHA has a `ci-ok` job with conclusion `success`.
3. Class check against the base branch:
   - Read the config file from the base branch through the contents API.
   - Read every page of the PR file list, with `previous_filename` for renames. Refuse when the count is lower than `changed_files`.
   - Compute the needed jobs with the core library. Require each to have concluded `success` in that run.
   - Jobs that the head config adds are also required. A base job that the head config removes or renames is still required, unless a `policy-change` record exists.
4. When the diff touches a file in the base config's `protected_files`, a `policy-change` record for `<repo>#<PR>@<head sha>` exists. The record also stores the base config blob SHA at grant time. A changed base config voids it.
5. The review signal (10.4) holds for the head SHA.
6. A `merge` record for `<repo>#<PR>@<head sha>` exists. This is the per-PR human approval. It is single-use.
7. The run's head SHA equals the PR head SHA now.

When CI is down (for example, at the L0 limit), checks 2 and 3 cannot pass. The owner can grant `merge-without-ci` for one head. Checks 4, 5 and 6 still apply.

E3 details:

- A verdict is the newest verdict record for the PR (section 10.4), `APPROVED` or `CHANGES_REQUESTED`.
- No verdict yet: every push is allowed.
- The state file maps each PR to the verdict record id whose round was spent. A push is allowed when the newest verdict differs from it.
- Settlement by head comparison, not exit codes: before the push, the hook records the remote branch tip from `git ls-remote`. On the next call, or in PostToolUse or PostToolUseFailure, an unchanged tip means the push did not land, and the round comes back. A successful Bash result carries no exit status, so the tip is the only reliable signal. The remote tip is read directly because the PR head that GitHub reports can lag a push by seconds.
- Two pushes to the same branch in one command are blocked.
- When the tip cannot be read at record time, no refund happens. This errs safe. `push-extra-round` is the recovery.
- A fast-tier job on the head that concluded `failure` or `timed_out` allows one push without spending the round. `cancelled` does not count, so a self-issued `gh run cancel` buys nothing.

R1 details:

- PR identity: qualified `owner/repo#N` references in the prompt. Keep only references to repositories with a config file whose number is a PR. Require exactly one. Zero or several block, and the message asks for one `owner/repo#N`.
- The head SHA comes from the API, never from the prompt.
- Pending, failed, cancelled, skipped and missing jobs all block.

MCP gate: the matcher `mcp__.*` sees every MCP tool. The gate treats a server as a GitHub server when its name contains `github`, or when the optional config key `mcp_github_servers` names it. It allows only tools whose names start with `get_`, `list_` or `search_`. It denies every other tool of that server, so the gate needs no list of write tools.

### 10.4 Review signal

The review signal is a verdict record that the plugin writes from the reviewer agent's own result. No GitHub review, second account or GitHub App is involved.

Why not a GitHub `APPROVED` review: "Pull request authors cannot approve their own pull requests" ([approving a pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/approving-a-pull-request-with-required-reviews)). The agent opens PRs with the owner's account, so an approver needs a second account or a GitHub App. Either one stores a token or a private key on the same disk as the build model. The model can read that secret and post the approval itself. A second identity therefore adds a secret to manage and no protection against this threat. ADR-0001 compares the options.

The mechanism, all inside the plugin:

1. Rewrite the reviewer call. `review-gate` (PreToolUse, `Agent|Task`) runs R1 first. When the call's `subagent_type` is in `review.agent_types` and R1 passes, the gate returns `updatedInput`. `updatedInput` "Replaces the entire input object" ([hooks](https://code.claude.com/docs/en/hooks)). The new input keeps `subagent_type` and `description`. It replaces `prompt` with a fixed plugin-authored prompt, and it sets `run_in_background: false`. The caller's prompt text is discarded, so the build model cannot tell the reviewer what to answer. The field must be set explicitly: without it, the verification saw the `Agent` call return at once with `status: "async_launched"` and no result text ([verification](../verification/claude-code-payloads.md), "Condition: an `Agent` call runs in the background by default"). PostToolUse `tool_input.prompt` shows the replaced prompt, so the recorder can check what the reviewer was asked (same source, T2).
2. The fixed prompt names `owner/repo#N`, the live head SHA from the API, and a fresh random nonce (128 bits from the operating system's secure random source). When the PR has an earlier `CHANGES_REQUESTED` record, the prompt also carries those findings, so the reviewer checks whether the new head addresses them. An empty commit then gains nothing. The prompt tells the reviewer to review that head and to end its answer with exactly one line:

   `ci-guard-verdict: <APPROVED|CHANGES_REQUESTED> <nonce> <head sha>`

3. The gate stores `{repo, pr, head_sha, nonce_sha256, tool_use_id, created_at}` as a pending review in `${CLAUDE_PLUGIN_DATA}/reviews/`.
4. Record the verdict. `review-recorder` (PostToolUse, `Agent|Task`) finds the pending review by `tool_use_id`. It reads the subagent result from `tool_response.content[].text`. Claude Code writes that payload, not the model. It writes a verdict record only when all of these hold:
   - `tool_response.status` is `completed`. Any other status, such as `async_launched`, is no verdict, and the recorder does not wait for a later result.
   - PostToolUse `tool_input.prompt` equals the prompt the gate wrote.
   - The last non-empty line of the result matches the verdict line exactly. Its nonce hashes to the stored hash, and its SHA equals the stored head SHA.
   - The live PR head SHA, read from the API, still equals the stored head SHA.
   - The pending review is unused and younger than `review.pending_timeout_minutes` (default 60).
5. The nonce stops a planted verdict line. These controls apply:
   - A planting push changes the head. The plugin creates the nonce after the head is fixed, so the stored head SHA then fails the check.
   - The PR body and comments can change without a new head. The model does not know the nonce, so it cannot write a matching line there. The foreground run also keeps the parent model from starting a new tool call while the reviewer runs.
   - The pending record stores only a SHA-256 hash of the nonce. The plaintext exists only in the rewritten prompt, so a parallel tool call cannot read it from `${CLAUDE_PLUGIN_DATA}`.
   - The gate compares head SHAs, not the PR's `updated_at`. The verification saw an `updated_at` read stay stale for several seconds after a comment, and a `COMMENT` review without an inline comment did not change it ([verification](../verification/claude-code-payloads.md), "PR `updated_at`"). A head SHA change needs a push, which the plugin sees.
6. Each pending review is single-use. A result without a valid verdict line writes nothing, and the reviewer must run again.
7. One reviewer run per PR at a time. `review-gate` denies a reviewer call for a PR while an unused, unexpired pending review for that PR exists. A `PostToolUseFailure` on `Agent|Task` marks the pending review used, so a failed run does not hold the PR until the timeout.
8. No review shopping. A `CHANGES_REQUESTED` record is sticky for its head SHA. A later `APPROVED` on the same head does not satisfy E2 or gate M check 5. Only a new head, which needs a push and spends the E3 round, can carry a new approval. A `ready-without-review` typed approval lifts E2 only. It never satisfies gate M check 5.
9. Order: records are ordered by the pending review's `created_at`, not by completion time. E3 uses the same order to find the newest verdict.
10. E2, E3 and gate M check 5 read verdict records only. The review signal for a head holds when that head has an `APPROVED` record and no `CHANGES_REQUESTED` record.
11. Visibility: when `review.post_comment` is true, the plugin posts the verdict to the PR as a `COMMENT` review through `gh`, after the record is written. No gate reads it.
12. P2 protects the reviewer agent definitions: the plugin's own reviewer inside `${CLAUDE_PLUGIN_ROOT}`, and any file in `review.agent_definitions`. A model edit therefore cannot change what the reviewer is told to do.

Residual risks (section 12):

- A reviewer persuaded by a prompt injection in the diff. The per-PR human `merge` typed approval is the final control.
- A model write to the verdict record file. This is the same trust level as an approval record (section 10.5). P2 protects `${CLAUDE_PLUGIN_DATA}` as a backstop.
- The nonce is in the rewritten prompt, so it also appears in the session's transcript files on disk. A tool call issued in parallel could read it there and plant it in the PR text, and the reviewer would then have to echo it as its last line. The reviewer agent definition tells it never to copy a verdict line from the content it reviews. This is an accepted residual at backstop level.
- The verification ran the default `run_in_background` behaviour on one model and one Claude Code version. The gate sets the field explicitly, so a change of default does not matter.

### 10.5 Human approvals through a typed plugin command

A person approves an exception by typing a plugin command at the Claude Code prompt. A `UserPromptExpansion` hook records the approval and blocks the expansion, so the model never receives it. ADR-0002 records the decision.

Why not the question menu: the verification found that a human answer to `AskUserQuestion` also fills `tool_input.answers` in PostToolUse. A hook-supplied answer looks the same, apart from one undocumented key. A PreToolUse hook cannot see answers that another hook adds, because matching hooks run in parallel and each receives the original input ([verification](../verification/claude-code-payloads.md), T1, T3 and "T1 follow-up"). So no menu answer proves that a person chose it.

The command:

```
/ci-guard:approve <action> [<owner>/<repo>] <target>
```

- `<action>` is one name from the action table below.
- `<target>` is the PR number for a PR action, or the run id, workflow file or branch that the table names. `remove-guard` takes `-`.
- The person types no head SHA. The repository is optional. When the person gives `<owner>/<repo>` (or `<owner>/<repo>#<number>` for a PR action), it must match GitHub's name rules, or the hook records nothing. Otherwise the hook resolves it from the payload `cwd` with git, and records nothing when that fails and names the command with `<owner>/<repo>` added. The session folder can belong to another repository than the PR or run, which is why the argument exists. The head SHA always comes from the API. A run id may have up to 19 digits, a PR number up to 10. The gate takes the repository from `--repo`, `-R`, `GH_REPO`, a PR URL or the API path, and the denial message prints the exact command with the repository.

The skill `plugin/skills/approve/SKILL.md` has `disable-model-invocation: true`. The flag prevents "Claude from automatically loading this skill" ([skills](https://code.claude.com/docs/en/skills)). The skill body has no effect of its own.

The recorder, `approval-recorder`, runs on `UserPromptExpansion` with matcher `ci-guard:approve`. `UserPromptExpansion` runs "when a user-typed command expands into a prompt, before it reaches Claude". Typing a command bypasses `PreToolUse`, and the Skill tool does not fire `UserPromptExpansion` ([hooks](https://code.claude.com/docs/en/hooks)). The recorder writes a record only when all of these hold:

1. `expansion_type` is `slash_command`.
2. `command_name` is `ci-guard:approve`.
3. `command_source` is `plugin`.
4. `command_args` has two parts, or three when a repository is given. The action is in the action table. The target has the form that the table names for that action. A given repository is a valid GitHub `<owner>/<repo>`.
5. The repository is the given one, or else the payload `cwd` resolves to a guarded repository.
6. For a PR action, the PR exists in that repository and is open. The hook reads its head SHA from the API.

Whatever the result, the hook returns `{"decision": "block"}` with a reason, so the expansion never reaches the model. The reason names what the hook recorded, including the repository, the PR and the head SHA, or why it recorded nothing. The person therefore sees the exact head they approved.

The record: `{action, repo, pr or target, head_sha, session_id, cc_pid, cc_start, ts, nonce, prompt_id, prompt}`, with `expires_at` from `approvals.expiry_hours` and a `used` flag. `nonce` is a fresh random id for the record. `prompt_id` and `prompt` go to the audit log only. The record lives in `${CLAUDE_PLUGIN_DATA}/approvals/`, which P2 protects.

Process binding. `session_id` alone does not identify the agent's session. `--resume` and `--continue` reuse the original session ID unless `--fork-session` is given ([CLI reference](https://code.claude.com/docs/en/cli-reference)). The model can read its own session ID from its transcript files. A headless resume fires `UserPromptExpansion` ([verification](../verification/claude-code-payloads.md), "Case 1"). So the record is also bound to the Claude Code process that recorded it:

- The process is identified structurally, never by name. It is the process that spawned the hook command: the parent of `plugin/hooks/run.sh`, or the next process up when Claude Code runs the hook through its fixed `sh -c` wrapper. T8 proves the exact spawn-chain shape on each platform. The walk climbs only that proved number of levels. It never searches the ancestry for a process named `claude` or `node`.
- Why not by name: a nested session that the model starts is a descendant of the agent's process (agent process, Bash tool shell, nested Claude Code, nested hook). A walk that recognises Claude Code by executable name or command line would skip a nested session started from a renamed binary or with `node` and the CLI entry file. It would then reach the agent's process and give the nested record the agent's own pair. With the structural rule, a nested session of any name is the spawner of its own hooks, so its pair differs.
- The recorder stores the spawner's PID (`cc_pid`) and start time (`cc_start`). On Linux the start time is field 22 of `/proc/<pid>/stat`. On macOS it is the process start time from the kernel process table. A PID alone can be reused, so the pair is the identity.
- A consuming gate computes the same pair by the same structural rule. A resumed, headless, scripted, SDK-driven, renamed-binary or `node`-entry session runs in another Claude Code process, so its pair differs and its record unlocks nothing in the agent's session.
- If the recorder cannot read the pair, or the spawn chain does not have the proved shape, it writes no record and tells the person why. If a gate cannot read its own pair, or its chain does not have the proved shape, it rejects every record. Both fail closed.
- A subagent's `PreToolUse` gate runs in the parent session's Claude Code process. So a subagent can consume an approval that the person typed in the parent session. This is intended: the person approved the action for that session.
- A person who restarts Claude Code loses every unused approval, because the new process has a new pair. The person types the command again.
- No documented field or environment variable separates an interactive session from a print-mode one ([hooks](https://code.claude.com/docs/en/hooks)). Hooks run without a controlling terminal, and a pseudo-terminal under `tmux` or `script` defeats a terminal check. So the design does not rely on an interactive signal.
- Build task T8 proves the binding on Linux and macOS.

A consuming gate accepts a record only when all of these hold:

- Its action and target match the action the gate is about to allow.
- Its `session_id` equals the `session_id` of the gate's own payload.
- Its `cc_pid` and `cc_start` equal the pair that the gate computes from its own process ancestry.
- For a PR action, its `head_sha` equals the live head SHA. A new push voids it.
- It is unused and not expired.

Rule C (no nested Claude Code session from Bash) stays as a backstop. It reads command text, so a script, an SDK call, a `node` call of the CLI entry file or a `tmux` wrapper does not show it the flags. Process binding is the control.

Keystroke injection into the agent's own process. Process binding cannot tell a person's keystrokes from injected ones. Text that reaches the agent's own interactive input fires `UserPromptExpansion` in the agent's own process, with the correct session and pair. The model's Bash tool can reach that input in these ways:

- `tmux send-keys` or `tmux paste-buffer`, when Claude Code runs inside `tmux`. The `TMUX` variable and the socket are inherited.
- `screen -X stuff`, when Claude Code runs inside `screen`.
- Terminal remote-control commands, such as `kitty @ send-text` and `wezterm cli send-text`.
- `claude attach <id>` when the agent runs as a background session, driven through a pseudo-terminal under `script` or `tmux`.
- Remote Control, when it is connected.

This path cannot be fully closed in software on a shared terminal. The model and the person type into the same terminal as the same user. Controls:

- Rule C denies these command forms, as a backstop. It reads command text, so a script or a variable-built command escapes it.
- Detective control: every grant prints its record in the block reason on the person's screen, with the repository, PR and head SHA. `approvals.log` records every grant and use.
- A person who wants to close the path runs Claude Code outside a multiplexer that the agent's shell can reach, with no terminal remote control and no Remote Control connection.

Other rules carried from the earlier version of this section:

- Single-use records are reserved in PreToolUse, before the action runs. So `A && A` spends one record and the second action blocks. A failed action still spends the approval.
- `workflow-change <branch>` is the one multi-use action. It ends at expiry, on merge of the branch's PR, or on branch delete. Every use is logged.
- Every grant and every use is appended to `${CLAUDE_PLUGIN_DATA}/approvals.log`.

| Action | Target | Single use |
|--------|--------|------------|
| `push-throwaway` | branch | yes |
| `rerun` | run id | yes |
| `update` | PR number (branch update of a PR that is already ready) | yes |
| `dispatch` | workflow file | yes |
| `push-over-budget` | PR number or branch | yes |
| `push-extra-round` | PR number | yes |
| `ready-without-review` | PR number | yes |
| `create-non-draft` | branch | yes |
| `workflow-change` | branch | no |
| `policy-change` | PR number | yes |
| `review-without-ci` | PR number | yes |
| `merge-without-ci` | PR number | yes |
| `merge` | PR number | yes |
| `remove-guard` | `-` (the repository of `cwd`) | yes |

The model's part:

- A gate that denies an action names the exact command for the person to type, for example `/ci-guard:approve merge 42`.
- The model may use `AskUserQuestion` only to ask the person to type that command. No answer to `AskUserQuestion` is an approval, and no hook reads one.
- `skill-gate` denies the `Skill` tool for `ci-guard:approve`. The verification found that a user message that only mentions the command lets the model load the skill body through the `Skill` tool, despite `disable-model-invocation`. No `UserPromptExpansion` fired, so no record was written, but the deny keeps the skill body away from the model ([verification](../verification/claude-code-payloads.md), "Case 2").

Paths and their results, with their evidence:

| Path | Result | Evidence |
|------|--------|----------|
| A person types the command in an interactive terminal | Record, then the expansion is blocked | A person typed `/ci-guard:approve merge`. The event fired with `expansion_type: "slash_command"`, `command_name: "ci-guard:approve"`, `command_source: "plugin"`. The recorder wrote a record and blocked, and the model received nothing. The headless run gave the same fields with `command_args: "merge 1"`. ([verification](../verification/claude-code-payloads.md), "Case 1") |
| The model calls the `Skill` tool | No record. `skill-gate` denies it. | Claude Code refused the call in default, auto and `bypassPermissions` modes. After a mention it ran, and no event fired. (same source, "Case 2") |
| A scheduled task or a `/loop` iteration with the command as its prompt | No record | No `UserPromptExpansion` fired for the firing. (same source, "Case 3") |
| A background subagent reports the command | No record | No event fired. (same source, "Case 4") |
| A message from another session that contains the command | No record | "a command in the message's text, such as `/compact`, arrives as plain text. Claude Code never executes it" ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging)). Not tested live. (same source, "Case 5") |
| A nested, resumed or headless `claude` session that the model starts, by any route | No record that the agent's session accepts | The other session runs in another Claude Code process, so its record carries another `cc_pid` and `cc_start`. Rule C denies the plain command forms as a backstop. T8 proves the binding. |

Trust level: hooks and the model's tools run as one user on one disk. No file is out of the model's reach. So a record has the trust level of the typed command, and the write guards (P2 on the data folder) are backstops.

No model-typeable override exists. No hook reads an environment variable, a flag or a file that the model writes as an exception.

### 10.6 Protecting the plugin itself

- P2 always protects `.claude/settings.json`, `.claude/settings.local.json` and `~/.claude/settings.json`. A model edit there could set `enabledPlugins` to false or `disableAllHooks` to true ([hooks](https://code.claude.com/docs/en/hooks)).
- P2 always protects `${CLAUDE_PLUGIN_DATA}` (state, records, caches) and `${CLAUDE_PLUGIN_ROOT}` (the installed plugin, including `hooks/hooks.json`). An edit to the installed hook wiring would remove the recorder checks.
- P2 also blocks Bash commands that run the plugin's entrypoints or write its records directly, as a text-match backstop.
- Managed settings are not used. A managed file with `allowManagedHooksOnly` would close the settings-edit path, but it needs administrator rights on each machine ([hooks](https://code.claude.com/docs/en/hooks)).
- A human can always disable the plugin with `/plugin`. That is a human action and out of scope.

## 11. Requirements carried from the earlier implementation's reviews

| Finding | Requirement in ci-guard |
|---------|-------------------------|
| A guard failed open when `jq` was missing | No `jq` dependency. Node runs every check. A missing `node` blocks (10.2). |
| A build agent could rewrite local review files and reset the push round | E3 reads plugin verdict records, written only by the review recorder from a nonce-bound result. The records are in the protected plugin data folder. |
| A missing config turned every guard off | Gates read the config from the base branch through the API, so a local delete has no effect. Rule D blocks an agent delete on the base. A guarded repository that loses its config fails closed until `remove-guard` (section 10.2). |
| Wrapper prefixes, nested shells and config through environment variables escaped the text scan | Shell tokenizer for wrappers and nested shells. MCP gate. `GIT_CONFIG_*` handling. Remaining classes in section 12. |
| A budget change record checked an exact key set, not a subset | Budget changes are PRs to the config file. P2 and merge check 4 gate them. No separate budget record. |
| The budget is account-wide, but usage was read per repository | The plugin sums `budget.repos`. CI reads one repository and keeps a reserve. The limit is stated in 7.4. |
| A `git config` read and quoted prose were blocked as hook skips | `git config` reads pass. Quoted data is not scanned as commands. |
| A job id was hardcoded in the gate | No job name in code. All names come from the config file. |
| A ticket reference next to the PR reference made the reviewer gate refuse | Exactly one PR reference to a guarded repository counts. Issue references are ignored. |
| A policy-change record could excuse a job added later to the base policy | `policy-change` stores the base config blob SHA and is void when it changes. |
| A helper trusted paths from its environment | Entrypoints take no paths from the environment except `CLAUDE_PLUGIN_DATA` and `CLAUDE_PLUGIN_ROOT`. Cached values are validated as numbers. |
| The nested-shell scan read only the last body and read quoted prose as commands | Tokenizer-based parsing with recursion into every nested body. A test corpus covers each listed shape. |
| An uncached run list could exceed the read deadline | The deadline makes the reading `unknown`, not a lockout. Accepted and documented. |
| The PR head GitHub reports can lag a push | E3 compares the remote branch tip from `git ls-remote`. |
| Two pushes in one command spent one round | Blocked. |
| An unreadable head before a push gave no refund | No refund. Accepted, because it errs safe. |

## 12. Threat and bypass table

| Path | Closed? | Effect and mitigation |
|------|---------|-----------------------|
| Human merges in the web UI or a terminal | No | Cannot be closed without L2. The default branch run shows a bad merge. |
| Human merges over the block line with heavy jobs skipped | No | `ci-ok` is green under the warn-only decision. Accepted residual. |
| Agent merges through `gh` in Claude Code | Yes | Gate M. |
| Agent uses `gh pr merge --auto` | Yes | Always blocked, because the merge would happen later without the gate. |
| Agent pushes or force-pushes to the default branch | Yes, for recognised forms | Rule D, including `--all`, `--mirror`, deletes, and bare or `HEAD` pushes on the default branch. Parser corpus. |
| Agent writes the default branch from a feature branch through push config (`push.default=matching`, `remote.<name>.push`, `remote.<name>.mirror`, pattern refspecs, `--prune`) | Yes | Rule D lists every destination from the effective config, including `-c` and `GIT_CONFIG_*`, and denies a push it cannot list. Writes of those config keys are denied. |
| Agent writes the default branch through REST or GraphQL | Yes, default-deny | Rule D denies every non-GET call and every mutation that is not on the allow list. Calls built from variables or sent by another HTTP client (for example a script) are not seen (backstop). |
| Agent runs a `gh` write subcommand that is not listed (`gh repo sync`, `gh repo edit --default-branch`) | Yes, default-deny | Rule D denies every `gh` write subcommand that is not on the allow table. |
| Agent adds a label that triggers a consumer workflow | Yes, by default | Label changes are denied outside `allowed_labels`. A human can still add any label. **Slice 1:** open. Slice 1 allows REST label add and remove for every label (section 10.3, deviation 2), because `allowed_labels` is not built yet. |
| Gated command text fed to a shell on stdin (`echo '...' \| sh`, a here-string, a here-doc) | Yes, by default | A literal source is parsed like `sh -c` text, and any other source is denied with `E-stdin` (section 10.3 "Stdin"). Script files and variables that hold a command stay residuals (README). |
| A command the parser cannot read (a syntax error that bash rejects, an unhandled node, an unclosed quote or substitution) | Yes, by default | The gate denies it with `E-unreadable` before any other rule, so a gated command cannot hide in text the parser lost track of (AgDR-0004, #27). Since AgDR-0005 (#30) the maintained parser `unbash` reads the text. A text over 64 KiB or with more than 256 openers of `$(`, `<(`, `>(` and `<<` (a here-doc, not `<<<`) together gets `E-toolong`. |
| One approval spent many times by a loop, `watch`, `xargs` or a function | Yes, by default | A guarded command that can run more than once from one check is denied (`E-repeat`, section 10.3 "Single execution"). |
| A guarded command through its built-in alias (`gh pr new`) | Yes, by default | Aliases resolve to the canonical verb before the rules run (section 10.3 "Built-in aliases"). |
| Agent re-runs the reviewer until it approves | Yes | `CHANGES_REQUESTED` is sticky per head. One reviewer run per PR at a time. |
| Agent deletes or weakens `.github/ci-guard.json` on the base | Yes | Rule D blocks the write. A guarded repository without a config fails closed until `remove-guard`. |
| Agent deletes the config in a PR | Yes | P2 on the edit. Gate M check 4 needs `policy-change`. |
| Agent edits the installed plugin (`hooks.json`, entrypoints) | Partly | P2 on `${CLAUDE_PLUGIN_ROOT}` (backstop). |
| Build model tells the reviewer what to answer | Yes | `review-gate` replaces the whole prompt (section 10.4). |
| Verdict line planted in the diff or PR text | Mostly | The nonce is created after the head is fixed, and the model does not know it. A planting push changes the head SHA. A parallel tool call that reads the nonce from the transcript files on disk is an accepted residual (section 10.4). |
| Reviewer call runs in the background and returns no result | Yes | The gate sets `run_in_background: false`. A status other than `completed` records nothing. |
| Reviewer persuaded by a prompt injection in the diff | No | The per-PR human `merge` approval is the final control. |
| Model writes a verdict record directly | Partly | P2 on `${CLAUDE_PLUGIN_DATA}` (backstop). Same level as approval records. |
| Model edits the reviewer agent definition | Partly | P2 on the plugin root and `review.agent_definitions`, and gate M check 4 for the PR. |
| Agent pushes from a script that calls git internally | No | The hook sees only the command text. L3 still runs. L0 is the hard stop. |
| Wrapper forms: `command git`, `env git`, absolute paths, `bash -c` | Mostly | Tokenizer and recursion. Test corpus. Some spellings remain (backstop). |
| Direct REST calls with `curl` or `wget` | Partly | Rule D treats them like `gh api`: non-GET denied unless allowed. Calls built from variables are not seen. |
| GitHub MCP tools | Yes, deny by default | MCP gate allows read tools only. A GitHub MCP server whose name does not contain `github` and is not in `mcp_github_servers` is not recognised. |
| Model edits the config file or workflows in a PR | Partly | P2 needs `workflow-change`. Gate M check 4 needs `policy-change`. CI runs the PR's own rules, so CI alone cannot catch it. |
| Model edits settings to disable the plugin | Partly | P2 backstop. Managed settings are not used. |
| Model forges an approval record | Partly | P2 backstop on the data folder. Same trust level as the typed command. |
| Model or a hook answers an `AskUserQuestion` menu | Yes | No answer to `AskUserQuestion` is an approval. Only the typed command records one (section 10.5). |
| Model calls the `Skill` tool for `ci-guard:approve`, for example after a user message mentions the command | Yes | `skill-gate` denies it. The `Skill` tool fires no `UserPromptExpansion`, so it never records an approval. |
| A scheduled task, a `/loop` iteration or a background subagent report carries the command | Yes | No `UserPromptExpansion` fires, so no record. The plugin never uses `UserPromptSubmit`, which fires for these sources. |
| A message from another session carries the command | Yes, by documentation | Claude Code delivers it as plain text and never executes it. The #3 verification relied on the documentation for this case. |
| Model starts a nested `claude` session from Bash, including `--resume` or `--continue` of its own session ID, and types the command there | Yes, if T8 holds | The nested session runs in another Claude Code process. Its record carries another `cc_pid` and `cc_start`, so the agent's gates reject it. Rule C denies the plain command forms as a backstop. |
| Model reaches a nested session through a script, an Agent SDK resume, a `node` call of the CLI entry file, or a `tmux` or `script` wrapper | Yes, if T8 holds | Rule C cannot see these forms. Process binding does not depend on the command text, so the record still carries the other process's pair. |
| Model forges a record with its own process's PID and start time | Partly | The model can read both values. A forged write is the record-file residual: P2 protects the data folder as a backstop, at the trust level of the typed command. |
| Model persuades the person to type the command | No | The person makes the decision. The hook's block reason shows the repository, PR and head SHA that the record covers. |
| A second installed plugin also named `ci-guard` | Partly | `command_source` is `plugin` for any plugin. P2 protects the settings files that install and enable plugins (backstop). |
| An SDK host or a headless `-p` run types the command, including a resume of the agent's own session ID | Yes, if T8 holds | A headless run fires the event and can carry the agent's `session_id`. It runs in another Claude Code process, so process binding rejects its record in the agent's session. An SDK host that drives the agent's own process is the approver by design. Out of scope. It is the same class of path as keystroke injection (next row). |
| Model injects keystrokes into the agent's own interactive process: `tmux send-keys` or `paste-buffer`, `screen -X stuff`, `kitty @ send-text`, `wezterm cli send-text`, `claude attach` to a background session, or Remote Control | Partly | The injected text is a typed command in the agent's own process, so process binding accepts it. This cannot be fully closed in software on a shared terminal. Rule C denies the plain command forms (backstop). The block reason shows every grant on the person's screen, and `approvals.log` records it (detective). A person can close the path by not running Claude Code inside a multiplexer, terminal remote control or Remote Control that the agent's shell can reach. |
| Model runs `gh run cancel` to get extra pushes | Yes | `cancelled` does not count as red for E3. |
| Reviewer spawned with another agent type | No | R1 and the rewrite apply to `review.agent_types` only. Such a review writes no verdict record, so gate M still blocks. |
| `--no-verify`, `HUSKY=0`, `core.hooksPath` | Yes for the agent | E5. A human can still skip. |
| Stale usage reading | Partly | Cache age is limited and shown. L0 is the hard stop. |
| Other private repositories spend the shared amount | Partly | The plugin sums `budget.repos`. CI keeps `ci_reserve_usd`. Section 7.4. |
| Supply chain of ci-guard itself | Partly | Consumers pin by SHA. Bundled dependencies are reviewed and audited (section 14). |

## 13. Test strategy

All tests run in this repository's CI, on every PR. Coverage of `src/core` and `src/plugin` stays above 80 percent.

| Suite | Tool | Content | Source |
|-------|------|---------|--------|
| Core: globs and classification | `node:test` | A shared case file of (changed files, expected classes) pairs, plus rename, additive and empty-list cases | Ported from the earlier implementation |
| Core: config schema | `node:test` with a JSON Schema validator | Valid and invalid configs, unknown keys, tier membership, threshold order, reserve below amount | New |
| Core: usage reader | `node:test` with recorded API fixtures | Round-up per job, prices per runner class, re-run attempts, in-flight jobs, pagination, deadline, per-run cache, cumulative CI cache entry, unknown labels, invalid cache values | Ported and new |
| Guard action: policy test P1 | `node:test` | One weakened fixture per rule, one valid fixture | Ported and new |
| Guard and summary actions: event rule and summary | `node:test` | Draft, ready, push, budget warn, budget block (heavy skipped, `ci-ok` green), unknown usage, skipped required job | New |
| Plugin: hook entrypoints | `node:test`, JSON payloads on stdin | Each rule's block and allow cases, each exception record, fail-closed on error | Ported and new |
| Plugin: command parser corpus | `node:test` | Wrappers, quotes, heredocs, nested shells, refspecs, and every shape from the findings in section 11 | Ported and new |
| Plugin: guarded-repository state | `node:test` | First valid config records the repository. Missing or invalid config on a guarded repository blocks. `remove-guard` ends it. Settings-enabled repository without a config blocks. API error on an unknown repository denies. | New |
| Plugin: approval recorder and skill gate | `node:test` | Fixtures from #3 in `test/fixtures/claude-code/approve-skill/`. The human fixture `user-prompt-expansion-typed-human.json` (`command_args: "merge"`) is the evidence for the typed path and the ready one-argument negative case: it records nothing and the block reason names the command to type. The headless fixture `user-prompt-expansion-typed-headless.json` (`command_args: "merge 1"`) records once and returns `decision: "block"`. No record for: another `command_name`, `command_source` other than `plugin`, `expansion_type` other than `slash_command`, an unknown action, a target of the wrong form, three arguments, an unguarded `cwd`, a closed or missing PR, an unreadable process pair. The record holds the head SHA from the API, the payload `session_id`, `cc_pid`, `cc_start`, a fresh nonce, `prompt_id` and `prompt`. A consuming gate rejects a record from another session, from another Claude Code process (same `session_id`, other pair), for another head, already used or expired, and rejects every record when it cannot read its own pair. `A && A` spends one record. `skill-gate` normalises the skill name (a leading `/`, the plugin-qualified and the bare name) and denies `Skill` for `ci-guard:approve`, `/ci-guard:approve` and `approve` from this plugin. It allows other skills. An `AskUserQuestion` answer of `Approve` records nothing. | Ported and new |
| Plugin: rule C (backstop) | `node:test` | `claude -p ...`, `claude --print`, `claude "prompt"`, `claude --resume <id>`, `claude --resume <transcript path>`, `claude -c`, `claude --session-id <id>`, `npx @anthropic-ai/claude-code`, an absolute path to the binary, `command claude`, `env claude`, and `tmux` or `script` wrappers are denied. `claude attach <id>`, `tmux send-keys`, `tmux paste-buffer`, `screen -X stuff`, `kitty @ send-text` and `wezterm cli send-text` are denied. `claude --version`, `claude plugin list` and `tmux ls` pass. | New |
| Plugin: process binding | `node:test` with a stubbed process table, plus the T8 live proof | The walk takes the process that spawned the hook command, by the proved chain shape, and reads its PID and start time. It never matches by name: a stubbed chain whose nested process is named `node` or a renamed binary still yields the nested process. A chain of another shape fails closed. A reused PID with another start time does not match. An unreadable pair fails closed in the recorder and in the gate. | New |
| Plugin: review gate and recorder | `node:test` | A live-captured `Agent` payload (T2). Prompt replaced and caller text absent. Earlier findings carried into the prompt. Pending record holds the nonce hash, not the nonce. Verdict line with the right nonce and SHA records. The rewritten input sets `run_in_background: false`. Wrong nonce, wrong SHA, line not last, moved head SHA, a PostToolUse prompt that differs from the gate's prompt, reused pending review, and a `status` other than `completed` (the captured `async_launched` payload) all record nothing. The default `review.agent_types` matches `ci-guard:reviewer`. A second reviewer call for the same PR while one is pending is denied. A failed run frees the PR. `CHANGES_REQUESTED` then `APPROVED` on the same head: E2 and gate M still block. The same sequence across a new head: allowed. Two records ordered by `created_at`, with completion in the opposite order: the earlier-started record is older. | New |
| Plugin: rule D, `gh` and API | `node:test` | Every `gh` subcommand in the allow table passes its own rules. `gh pr checkout`, `gh repo clone`, `gh run download` and `gh browse` pass. `gh repo sync`, `gh repo edit --default-branch`, an unknown subcommand, `gh pr edit --base` and `gh pr review --approve` are denied. Every REST and GraphQL form named in "Rule D" is denied, and each allow-list entry passes. Body flags without `-X` count as POST. Write calls with an unreadable body (stdin, unreadable file, variable-built GraphQL, unresolved node ID) are denied. Label changes outside `allowed_labels` are denied through `gh`, GraphQL and REST. | New |
| Plugin: rule D, `git push` | `node:test` with throwaway local repositories | Every push form named in "Rule D" is denied, in every spelling of the default branch: `main`, `heads/main`, `refs/heads/main`. A bare push and a `HEAD` push while on the default branch or tracking it are denied. A bare push from a feature branch is denied with each of: `push.default=matching` (in repo config, by `-c`, and by `GIT_CONFIG_COUNT`/`KEY`/`VALUE`), a `remote.<name>.push` entry, `remote.<name>.mirror=true`, and a detached HEAD. Remote resolution through `pushurl`, `insteadOf` and `pushInsteadOf`. `--git-dir`, `--work-tree`, `--config-env` and the config environment variables deny. Config is read from the directory set by `cd` and by `-C`. Branch tracking through `branch.<name>.pushRemote`, `remote.pushDefault`, `branch.<name>.remote` and `branch.<name>.merge` resolves to the default branch and denies. A pattern refspec, `--prune`, `--branches` and a URL remote are denied. `git config` writes of the protected push keys are denied, and reads pass. | New |
| Self-test workflow | GitHub Actions | This repository's CI calls `uses: ./actions/guard` on a fixture consumer workflow | New |
| Static checks | ESLint, `actionlint`, `npm audit`, a check that `dist/` matches a fresh build | Lint and supply chain | Standard |

Behaviour cases from the earlier implementation are ported as cases, not as shell code.

## 14. Versioning and release

- Semantic version tags (`v0.1.0`) and a CHANGELOG.
- Consumers pin the actions and the plugin by full commit SHA, with the tag in a comment. "Using the commit SHA is the safest option for stability and security" ([reusing workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations), [secure use](https://docs.github.com/en/actions/reference/security/secure-use)).
- Consumers update pins with Dependabot's `github-actions` ecosystem.
- The plugin marketplace entry pins `sha`, "a full 40-character lowercase commit SHA" ([marketplace reference](https://code.claude.com/docs/en/plugins/marketplace-reference)).
- The bundled `dist/` is committed, because a JavaScript action runs without an install step. CI fails when `dist/` differs from a fresh build.
- The config file has `version: 1`. A breaking schema change raises it, and the actions refuse a version they do not know.

## 15. Migration plan

Direct replacement, no parallel run. Rollback is `git revert` of the consumer PR.

1. ci-guard: build tickets, then release `v0.1.0`.
2. A consumer with an in-repo CI policy, one PR (needs a `workflow-change` approval):
   - Add `.github/ci-guard.json`, translated from the in-repo policy data.
   - In `ci.yml`, replace the in-repo classifier and policy-test jobs with the `guard` job. Replace the summary job's steps with the summary action. Change each job's `if` to the guard form. Add `actions: read` to `permissions`.
   - Pin every remote action by SHA (P1 rule 9).
   - Delete the in-repo policy file, case file, classifier script and policy test. The cases move into ci-guard's tests.
   - Keep an existing pre-push hook. It matches section 9. Add its files to `protected_files`.
3. Same consumer, second PR: enable the plugin in `.claude/settings.json` with `extraKnownMarketplaces` and `enabledPlugins`, pinned by SHA.
4. Verify on a draft PR: the fast tier runs, ready runs the full set, `ci-ok` fails on a skipped required job, and the plugin blocks a non-draft create.
5. The earlier framework-hook implementation: close it unmerged, with a comment that cites ci-guard. No framework PR follows. The hook-skip hardening is plugin rule E5.

Bootstrap: the first consumer PR adds the config file. Its base has no config, so gate M's class check does not apply to it. Review, P2 and the PR's own P1 run cover it.

## 16. Risks

- No server-side merge block. A human web merge passes every check. Mitigation: the default branch runs every job.
- Over the block line, CI skips the heavy tier and `ci-ok` stays green. A human can then merge in the web UI with the heavy tier skipped (accepted residual). For an agent, gate M still needs the heavy jobs, or a `merge-without-ci` approval.
- The review signal depends on prompt replacement by `updatedInput` and on the `Agent` result in `tool_response`. The verification proved both for a foreground call (T2). The gate sets `run_in_background: false`, because the default ran in the background in the verification.
- The human channel depends on `UserPromptExpansion` firing for a slash command entered as a prompt, interactive or headless, and not for the model's `Skill` call, scheduled firings or background reports. Process binding rejects records from headless and nested sessions. The #3 verification captured a person typing the command, and a model `Skill` call, a scheduled firing and a background report that recorded nothing. The cross-session case rests on documentation.
- A headless, resumed or nested session can fire `UserPromptExpansion` with the agent's `session_id`. Process binding is the control. If T8 cannot prove it on Linux and macOS, the plugin build stops and the design returns to review.
- A restart of Claude Code drops every unused approval, because the process pair changes.
- Keystroke injection into the agent's own interactive process (`tmux send-keys`, `screen -X stuff`, terminal remote control, `claude attach`, Remote Control) produces a real typed command. It cannot be fully closed in software on a shared terminal. Rule C is a backstop, and the on-screen block reason and `approvals.log` are detective controls (section 10.5).
- The skill body can reach the model if `skill-gate` fails. The body has no effect of its own.
- The earlier menu design failed because a human answer and a hook answer look the same in PostToolUse (T1, T3). ADR-0002 records the replacement.
- A reviewer can be persuaded by a prompt injection in the diff. The per-PR human `merge` approval is the final control.
- The usage figure is an estimate. CI sees one repository and keeps `ci_reserve_usd` for the others. L0 is the hard stop. The plugin sums `budget.repos`.
- Doc conflict on 2,000 minutes versus $12 (section 6). The values match for Linux runners only.
- Command-text gates are backstops. Section 12 lists what stays open.
- A required `node` blocks every Bash call when it is missing. This is intended fail-closed behaviour.
- Default-deny for GitHub writes means a new normal write needs an allow-list change in a plugin release.

## 17. Decisions recorded during review

No question is open.

| Id | Question | Answer |
|----|----------|--------|
| Q1 | Which identity approves PRs? | None. The plugin records the reviewer agent's verdict itself (section 10.4). |
| Q2 | Is the budget for one repository? | No. It is account-wide, and other private repositories also use Actions. CI keeps a configurable reserve (`ci_reserve_usd`). |
| Q3 | Does a budget block on a ready PR fail `ci-ok`? | No. Heavy jobs are skipped with a clear warning only. |
| Q4 | Install managed settings? | No. |
| Q5 | Ship a framework-specific adapter or hardening? | No. The hardening is plugin rule E5. |
| Q6 | Dual approval with another framework's merge approval? | No. One plugin approval. |
| Q7 | How does a person approve, now that a menu answer cannot be told from a hook answer (#10)? | By typing `/ci-guard:approve <action> <target>`, recorded by a `UserPromptExpansion` hook. `AskUserQuestion` may only ask the person to type it (section 10.5, ADR-0002). |

## 18. Build tasks found by this design

T1, T2, T3, T5 and T9 are done in #3 ([verification](../verification/claude-code-payloads.md)). Do T8 first in the rest of the plugin build. The human channel depends on it.

- T1 (done, #3): a live `AskUserQuestion` PostToolUse payload. Result: a human answer also fills `tool_input.answers`. The menu design is replaced (section 10.5).
- T2 (done, #3): `updatedInput` replaces the `Agent` prompt, and a foreground result is in `tool_response.content`. The call must set `run_in_background: false`. The plugin reviewer is `ci-guard:reviewer`. `updated_at` changes after a comment but can read stale, so the design compares head SHAs.
- T3 (done, #3): a PostToolUse payload shows hook-supplied `answers`. A PreToolUse hook does not see another hook's answers.
- T4: prove with a live run that `GITHUB_TOKEN` with `actions: read` lists runs and jobs (with `filter=all`, `run_attempt`, `started_at`, `completed_at`, `labels`) on a private repository. Fallback if it fails: usage is `unknown` and every job runs.
- T5 (done, #3): a Bash call with a non-zero exit fires `PostToolUseFailure`, not `PostToolUse`.
- T6: confirm `actions/cache` save and restore from inside a JavaScript action with `@actions/cache`.
- T7: name the JSON Schema validator, confirm `shell-quote` as the shell tokenizer, and check whether the hook `onFailure: "block"` field gives fail-closed behaviour.
- T8: prove process binding on Linux and macOS (section 10.5). Six facts:
  1. The exact spawn-chain shape: which process spawns the hook command, and whether Claude Code adds a fixed `sh -c` wrapper. The plugin can read the spawner's PID and start time.
  2. The `UserPromptExpansion` recorder and a PreToolUse gate in the same session compute the same pair.
  3. A `claude -p --resume <id>` run of the same session ID computes a different pair.
  4. A nested session started from a renamed copy of the binary computes a different pair.
  5. A nested session started with `node` and the CLI entry file computes a different pair.
  6. A subagent's PreToolUse gate computes the same pair as the parent session's recorder.
  If the chain shape differs from the proved one, or the pair cannot be read on a platform, the recorder and the gates fail closed there, and the build stops for that platform until the design is reviewed again. A secondary goal: look for a documented signal that separates an interactive session from a print-mode one. None is known today.
- T9 (done, #3): a person typed the command in an interactive terminal. The event fired, the recorder wrote a record and blocked, and the model received nothing. A second human run with both arguments (for example `merge <PR>`) is optional and runs only if the owner wants it.

## 19. Verification limits

- No plugin code ran for this design. The live facts come from the #3 verification. Every other fact comes from the cited docs, the earlier implementation and its reviews.
- Facts marked as inferred: the `actions: read` mapping (T4), process binding (T8), and the cross-session case, which rests on documentation only.
- The #3 verification ran each case once, on one Claude Code version and one model.
- The 2,000 minute figure conflicts with the current $12 statement in GitHub's docs. The effective date of the change is not verified.
