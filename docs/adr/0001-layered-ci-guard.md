# ADR-0001: Layered CI guard as GitHub actions plus a Claude Code plugin

**Status**: Accepted. Decision 7 is superseded by [ADR-0002](0002-typed-command-approvals.md).
**Date**: 2026-12-12 (revised 2026-12-13)
**Deciders**: Repository owner, Tech Lead (author), Solution Architect (reviewer)
**Technical Area**: CI/CD, developer tooling
**Ticket**: #1
**Design**: [docs/design/ci-guard.md](../design/ci-guard.md)

This record follows the ADR form of Michael Nygard ("Documenting Architecture Decisions", 2011).

Option ids in this record use two-letter prefixes (PK, US, ME, RS, HA, PL). They are not the rule ids of the design (B, D, E1 to E5, R1, M, P1, P2, MCP) or its build tasks (T1 to T7).

## Context

- ci-guard is derived from an earlier implementation. That implementation split the CI usage controls between a consumer repository and the hooks of one agent framework. A project without that framework got no agent rules.
- The goal is controls that work for any GitHub project and can become a reusable Claude Code skill.
- The target case is a private repository on GitHub Free. Branch protection there needs GitHub Pro, so GitHub cannot block a merge.
- No fine-grained token is assumed. The billing usage API needs the "Plan" user permission of a fine-grained token ([permissions](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens)). So usage must come from the Actions API.
- The GitHub Free plan includes $12 of Actions compute a month, which equals 2,000 Linux 2-core minutes at $0.006 a minute. GitHub rounds each job up to a whole minute ([runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing)).
- The agent pushes with the owner's account. GitHub cannot tell an agent action from an owner action. Human approval must therefore come from Claude Code's own question menu (superseded by ADR-0002: a typed plugin command).
- Advisory rules and model-typeable overrides are out of bounds.

## Decision

1. Put each rule in the lowest layer that can enforce it: provider limit (L0), CI policy (L1), branch protection (L2, not available), git pre-push hook (L3), Claude Code plugin (L4).
2. Ship L1 as two JavaScript actions (`actions/guard`, `actions/summary`, `runs.using: node24`), not as a reusable workflow. The consumer keeps its own workflow and jobs.
3. Keep one config file per consumer repository, `.github/ci-guard.json`, validated by a JSON Schema. CI reads it from the head. The plugin gates read it from the base branch through the API, as data.
4. Write one core library in JavaScript. The guard action and the plugin both use it. There is one class evaluator and one usage reader.
5. Read usage from the Actions API: `GITHUB_TOKEN` with `actions: read` in CI, the user's `gh` login in the plugin. Round each job up to a whole minute and price it by runner class.
6. Make the review signal a verdict record that the plugin writes itself. The plugin replaces the reviewer agent's prompt with a fixed prompt that names the PR, the live head SHA and a fresh nonce. A PostToolUse hook records the verdict only when the reviewer's last line repeats that nonce and SHA and the head has not moved. A `CHANGES_REQUESTED` verdict is sticky for its head, and one reviewer run per PR is open at a time. No GitHub `APPROVED` review, second account or GitHub App counts.
7. Superseded by ADR-0002. Originally: take every human approval through Claude Code's `AskUserQuestion` menu, recorded by a plugin PostToolUse hook. Now: a person types `/ci-guard:approve`, and a `UserPromptExpansion` hook records it. No environment variable, flag or file is an override.
8. Block every agent write to the default branch with a default-deny rule. In a guarded repository, every `gh` write subcommand, non-GET REST call and GraphQL mutation is denied unless it is on a minimal allow list. A push is allowed only when the gate can list every destination ref from the effective git config and none is the default branch. The gate M merge is the one permitted write to the default branch. A guarded repository that loses its config fails closed until a human `remove-guard` approval.
9. Ship no piece that depends on another agent framework. Close the earlier framework-hook implementation unmerged and move its generic logic and test cases into the plugin.

## Consequences

### Positive

- Any GitHub repository can use the CI policy and the agent rules without an agent framework.
- One evaluator for CI and the plugin removes the parity test between two implementations.
- The config file lives in the consumer repository. A change to it is a reviewed PR, and gates read the base branch copy, so a local edit cannot weaken a gate.
- The guard action does classification, budget pre-check and policy test in one job. GitHub rounds each job up, so this saves at least two minutes per run compared with three separate jobs.
- `ci-ok` becomes a required check the day the owner gets branch protection.
- The review signal needs no second GitHub identity and no new secret.
- An agent cannot go around the PR path by writing the default branch, and cannot switch the guard off by deleting the config.

### Negative

- No server-side merge block. A human merge in the web UI passes every check.
- Over the block line, `ci-ok` stays green with the heavy tier skipped. A human web merge then accepts a PR whose heavy jobs did not run.
- The CI usage reading covers one repository. The included usage is account-wide, so CI keeps a configurable reserve for the other repositories.
- A model write to a verdict or approval record file stays possible. P2 protects the plugin data and install folders as a backstop.
- The review signal depends on prompt replacement by `updatedInput` and on the `Agent` result in the PostToolUse payload. Build task T2 proves both first.
- Default-deny for GitHub writes means a new normal write needs an allow-list change in a plugin release.
- The plugin needs `node` 24 on every developer machine. A missing `node` blocks Bash calls.
- Command-text gates remain backstops.

### Neutral

- The earlier shell classifier and hand-written YAML parser are retired. Their cases and fixtures move into ci-guard's tests.
- An existing pre-push hook in a consumer repository stays unchanged.

## Alternatives Considered

### L1 packaging

| Option | Pros | Cons |
|--------|------|------|
| PK1. Reusable workflow (`on: workflow_call`) | One `uses:` line for the guard job. GitHub documents SHA pinning | The consumer's own jobs cannot live inside it, so the consumer still edits its workflow. Running the workflow's own code at the caller's pinned SHA needs `job.workflow_sha` with `actions/checkout`. No doc page gives that recipe ([contexts](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts)). The runner choice moves out of the consumer's control |
| PK2. JavaScript actions (chosen) | The runner fetches the action at the pinned SHA. The consumer keeps its runner, concurrency and permissions. The code can be shared with the plugin | Two `uses:` lines (guard and summary). A committed `dist/` bundle |
| PK3. Composite action with shell and jq | No build step | YAML parsing for the policy test needs a hand-written parser or an extra tool. No code shared with the plugin |

### Usage source

| Option | Pros | Cons |
|--------|------|------|
| US1. Billing usage API | GitHub's own figures | Needs a fine-grained token with the "Plan" permission |
| US2. `/actions/runs/{id}/timing` | One call per run | "This endpoint is in the process of closing down" ([workflow runs](https://docs.github.com/en/rest/actions/workflow-runs)) |
| US3. Actions runs and jobs API with per-job round-up (chosen) | Works with `GITHUB_TOKEN` and `gh`. Same rule as billing | One repository per token in CI. An estimate, not a billing total |
| US4. Manual figure from the billing page | No API | Operator discipline. Not mechanical |

### Merge enforcement

| Option | Pros | Cons |
|--------|------|------|
| ME1. Branch protection with `ci-ok` required | Server-side. Covers every merger | Needs GitHub Pro on a private repository |
| ME2. Make the repository public | Free branch protection and free Actions minutes | Exposes a private product. Not an option for the target case |
| ME3. Plugin merge gate, a block on agent writes to the default branch, and a per-PR human menu approval (chosen. The approval channel is superseded by ADR-0002) | Mechanical for every agent merge and default-branch write in Claude Code | A human merge in the web UI is not covered |

### Review signal

The threat is the build model on the same disk as every credential.

| Option | Pros | Cons |
|--------|------|------|
| RS1. Local review-marker files written by a framework skill | Exists in the earlier implementation | Framework-specific. A local file the model can rewrite |
| RS2. GitHub `APPROVED` review from a second account (machine user) | GitHub-native signal | Authors cannot approve their own PRs, so a second account and its token are needed. The token sits on the same disk, so the model can post the approval. Adds a secret |
| RS3. GitHub `APPROVED` review from a GitHub App | GitHub-native signal | The App private key sits on the same disk. The model can mint an installation token and approve |
| RS4. A PR comment with a verdict line | No second identity | The model can post the same comment with the owner's login |
| RS5. Plugin-recorded reviewer verdict, bound to a nonce and the head SHA (chosen) | No new account, App or token. The model's prompt text is discarded. The nonce defeats a planted verdict line. `CHANGES_REQUESTED` is sticky per head and only one reviewer run per PR is open, so the model cannot re-run the reviewer until it approves | Forgeable only by a write to the record file, the same level as approval records. A reviewer can still be misled by prompt injection in the diff. Depends on T2 |

### Human approval channel

| Option | Pros | Cons |
|--------|------|------|
| HA1. Environment variable or flag | Simple | The model can type it |
| HA2. Typed skill that writes a marker | Simple | The model can run the same write |
| HA3. `AskUserQuestion` menu, recorded by a PostToolUse hook (chosen, then superseded by ADR-0002) | The human's selection is the approval. The recorder ignores a call whose `answers` field was pre-filled by a hook, and checks the full question shape | Same trust level as any file on a shared disk. An SDK host can answer |

### Plugin language

| Option | Pros | Cons |
|--------|------|------|
| PL1. Bash and jq, as in the earlier implementation | Existing code and many test assertions | Regex command parsing missed nested shells and misread quoted prose. No shared code with the actions. A missing `jq` failed open |
| PL2. JavaScript on Node 24, shared with the actions (chosen) | One core library. A maintained shell tokenizer and YAML parser. `node:test` | Requires Node on developer machines. Earlier tests are ported as cases, not reused as code |

## Implementation

- Build order: core library with the config schema and classification, then the guard and summary actions with P1. The plugin starts with build tasks T1, T2 and T3, then the approval skill and recorder, then the review gate and recorder, then rule D, gate M and P2, then R1, E1, E2, E4 and E5, then the budget guard B, then E3 last.
- One PR per component, each with its tests. Design section 13 lists the suites.
- Then the migration in design section 15.

## References

- Design: [docs/design/ci-guard.md](../design/ci-guard.md)
- GitHub: [Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions), [runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing), [workflow jobs API](https://docs.github.com/en/rest/actions/workflow-jobs), [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [secure use](https://docs.github.com/en/actions/reference/security/secure-use), [approving a pull request](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/approving-a-pull-request-with-required-reviews)
- Claude Code: [hooks](https://code.claude.com/docs/en/hooks), [plugins reference](https://code.claude.com/docs/en/plugins-reference), [plugin marketplaces](https://code.claude.com/docs/en/plugin-marketplaces), [marketplace reference](https://code.claude.com/docs/en/plugins/marketplace-reference), [skills](https://code.claude.com/docs/en/skills)

## Decision Log

| Date | Change | By |
|------|--------|----|
| 2026-12-12 | Proposed | Tech Lead (Hisham) |
| 2026-12-13 | Revised after Solution Architect review: plugin-recorded reviewer verdict (decision 6), default-branch write block and fail-closed guard state (decision 8), no framework-dependent piece (decision 9) | Tech Lead (Hisham) |
| 2026-12-13 | Revised after second review: default-deny for GitHub writes (decision 8), sticky `CHANGES_REQUESTED` and one reviewer run per PR (RS5) | Tech Lead (Hisham) |
| 2026-12-13 | Revised after third review: a push is allowed only when every destination is listed from the effective git config (decision 8) | Tech Lead (Hisham) |
| 2026-12-13 | Accepted after Solution Architect and code review approval. Option ids renamed to avoid collisions, private references removed | Tech Lead (Hisham) |
| 2026-12-13 | Decision 7 superseded by ADR-0002 after the payload verification in #3 (#10) | Tech Lead (Hisham) |
