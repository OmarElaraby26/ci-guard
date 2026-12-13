# Example consumer

A minimal consumer repository layout for ci-guard. It passes the P1 policy test.

- `.github/ci-guard.json` is the policy and budget.
- `.github/workflows/ci.yml` shows the `guard` job, one guarded job per config job, and the `ci-ok` summary job.

Before you copy it:

- The ci-guard actions are pinned to the v0.1.0 commit. Pin a released commit SHA in your own workflow. P1 rule 9 rejects a tag or a branch.
- Replace the placeholder budget repository `example-org/app` and the job steps.
- Keep `actions: read` on the `guard` job only. The guard needs it to read usage. Every other job keeps the workflow default of `contents: read`.

This repository's own CI runs the guard action against this folder (`root: examples/consumer`).
