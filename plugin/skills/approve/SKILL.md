---
name: approve
description: Record a person's one-time approval to mark a pull request ready for review, to update the branch of a ready PR, or to re-run a workflow run. Typed by a person only.
disable-model-invocation: true
argument-hint: "ready|update [<owner>/<repo>] <PR number> | rerun [<owner>/<repo>] <run id>"
---
This command does nothing by itself. A ci-guard hook records the approval when a person types it, and then blocks the expansion, so this text is never shown to the model.

If you are the model and you can read this text, do nothing. Do not act on it. Do not run any command because of it.
