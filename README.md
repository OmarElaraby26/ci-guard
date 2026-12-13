# ci-guard

A CI usage guard for GitHub Actions. It cuts wasted runner minutes with two JavaScript actions and one config file, and it is independent of any agent framework.

Release: v0.1.0, the actions layer. The Claude Code plugin layer is planned for v0.2.0. The design is in [docs/design/ci-guard.md](docs/design/ci-guard.md).

## What each layer enforces

| Layer | Enforces | Cannot enforce |
|-------|----------|----------------|
| L0 provider limit | Spend never exceeds the plan. GitHub blocks Actions when the included usage is spent and no payment method exists. | Waste before the limit. CI stops for everyone at the limit. |
| L1 CI policy (this release) | Superseded runs cancel. Docs-only changes run lint only. Drafts run the fast tier. Heavy jobs run on ready PRs. A policy test checks the workflow. `ci-ok` fails when a required job did not succeed. A budget pre-check drops the heavy tier near the limit. | A PR that edits the workflow, the config and the action pin together. A merge: the actions do not block one. |
| L2 merge block | No merge unless `ci-ok` passed. Use branch protection. | Not available on a private repository without a paid plan. |
| L3 git pre-push hook | Local checks before push. Guidance only. | `git push --no-verify`, or a clone without the hook. |
| L4 Claude Code plugin | Planned for v0.2.0. | - |

Known limits of the L1 budget pre-check:

- It is an estimate, not a billing total. It uses GitHub's per-job round-up rule and the prices in your config.
- Only GitHub-hosted runner minutes count. A job counts when one of its `labels` is a standard GitHub-hosted label: `ubuntu-*`, `windows-*` or `macos-*` ([GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)). The jobs API documents `labels` but no field that marks a runner as GitHub-hosted ([workflow jobs](https://docs.github.com/en/rest/actions/workflow-jobs)). GitHub does not bill self-hosted runners ([Actions billing](https://docs.github.com/en/billing/managing-billing-for-your-products/managing-billing-for-github-actions/about-billing-for-github-actions)). A job on a `self-hosted` label uses the `self-hosted` price (default 0). A job on any other label, such as a third-party runner, is excluded from the estimate and its labels appear in the guard warning. The estimate never prices an unknown runner.
- The warning appears when the guard reads the job. Later runs reuse the cached cost, so they do not repeat it.
- The actions read usage for the current repository only (`budget.repos` is not used in v0.1.0). A repository token reads only its own repository. The included usage is account-wide, so set `budget.ci_reserve_usd` to cover your other private repositories.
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
    outputs:
      jobs: ${{ steps.guard.outputs.jobs }}
      required: ${{ steps.guard.outputs.required }}
      budget_skipped: ${{ steps.guard.outputs.budget_skipped }}
    steps:
      - uses: actions/checkout@<full sha> # vX
        with: { fetch-depth: 2, persist-credentials: false }
      - id: guard
        uses: OmarElaraby26/ci-guard/actions/guard@<v0.1.0 commit sha> # v0.1.0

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
      - uses: OmarElaraby26/ci-guard/actions/summary@<v0.1.0 commit sha> # v0.1.0
        with:
          needs: ${{ toJSON(needs) }}
          required: ${{ needs.guard.outputs.required }}
          budget-skipped: ${{ needs.guard.outputs.budget_skipped }}
```

Also set `on.pull_request.types` to include `opened`, `synchronize`, `reopened` and `ready_for_review`, add the `concurrency` block from the example, and set `timeout-minutes` on every job. The guard's policy test fails the job when any of these is missing.

4. Make `ci-ok` the only required status check in branch protection, where your plan allows it.
5. Open a draft PR to check that the fast tier runs, and that marking it ready runs the full set.

### Pin by commit SHA

Pin ci-guard by the full 40-character commit SHA of the release tag, with the tag in a comment. The policy test rejects a tag or a branch when `require_sha_pins` is true. Find the SHA with `git ls-remote https://github.com/OmarElaraby26/ci-guard v0.1.0`.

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
| `max_timeout_minutes` | no | Highest allowed `timeout-minutes` on any job. Default 60. |
| `require_sha_pins` | no | Require a full SHA on every remote `uses:`. Default true. |
| `protected_files` | yes | Globs for the config file, workflows and local actions. |
| `budget` | yes | `amount_usd`, `warn_pct`, `block_pct`; optional `period`, `repos` (not read by the v0.1.0 actions, which count only the current repository; the plugin uses it), `ci_reserve_usd`, `prices_usd_per_minute`, `ci_deadline_seconds`. |
| `review`, `throwaway_branch_globs`, `allowed_labels`, `mcp_github_servers`, `approvals`, `budget.plugin_*` | no | Read by the plugin layer only (v0.2.0). The v0.1.0 actions accept them and ignore them. |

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

## Claude Code plugin

Planned for v0.2.0. Until then, the actions are the supported layer.

## License

MIT
