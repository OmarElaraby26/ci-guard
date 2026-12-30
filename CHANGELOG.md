# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.2.0] - 2026-12-30

This release adds the first slice of the Claude Code plugin and two optional config fields. The config schema stays at `version: 1`, so an existing config stays valid.

To update from v0.1.1, add `pull-requests: read` to the permissions of the guard job. Without it, the guard may not be able to read the draft state. It then warns and uses the event payload, as before.

The plugin has its own version. This release contains plugin version 0.2.2. The plugin entries under "Fixed" correct faults in unreleased builds. v0.1.1 did not contain the plugin.

### Added

- `reuse_pr_run` config key (#19), off by default: a push to the default branch skips the heavy tier when its tree hash equals the merged pull request head's and that head's full run succeeded. The decision and evidence go to the job summary. The guard action bundle is rebuilt.
- `draft_only` config field (#21): jobs listed in it run on draft pull requests only and are skipped on ready pull requests, `push`, `workflow_dispatch` and `schedule`. A listed job that is not in `jobs` is rejected. The guard action bundle is rebuilt.
- Claude Code plugin, slice 1 (#5): draft-only PRs, a typed `/ci-guard:approve ready|rerun` approval bound to session, process and head SHA, default-deny of unlisted GitHub API writes, and a backstop against nested sessions and keystroke injection. Allows `gh api` edits of PR and issue title or body, label changes and branch updates (a ready PR needs `/ci-guard:approve update`). Built-in aliases of guarded commands follow the rules of the canonical command. A guarded command inside a loop, a function, or under `watch`, `xargs`, `parallel`, `repeat` or `find -exec` is denied, because one approval covers one execution. Approvals work on Linux only; macOS fails closed.

### Fixed

- Plugin: the Bash gate now denies one command line that holds both a `git push` and a `gh pr ready` or branch update, with `E-push-ready` (#24). The approval is checked against the head read before the command runs, and the push could move it. Push first, then run the ready or update as a separate command. Plugin version 0.2.2.
- A ready pull request no longer loses its full-tier run when a push and `ready_for_review` race (#17). The guard reads the draft state and head SHA from the pull request API at run time instead of the event payload, and the summary notes a run for an older head. The guard job needs `pull-requests: read`. The guard action bundle is rebuilt.
- Plugin: the Bash gate now denies a command the parser cannot read, with `E-unreadable`, before any other rule (#27). It used to allow it. The parser also reports as unreadable what it used to guess: a `$(...)`, `${...}` or process substitution with no closer it can find (the fallback to the first `)` is gone), and an unterminated `"` or `$'...'`. It now finds a command inside `${...}` and `$((...))`, a here-doc body inside `$(...)` no longer ends the substitution, and escaped backticks nest. Plugin version 0.2.1, so a reinstall does not reuse the cached 0.2.0-slice1 build.
- Plugin: the Bash gate now checks command text that a shell reads on stdin, such as `echo '...' | sh`, a here-string or a here-doc (#22). Literal text follows the same rules as `sh -c` text. A shell that reads any other stdin source is denied with `E-stdin`.

### Changed

- This repository's own CI fails its dependency audit on high and critical advisories only (#44). Consumers do not run this step.

## [0.1.1] - 2026-12-13

### Fixed

- The budget pre-check no longer counts jobs on self-hosted or third-party runners, and no longer prices an unidentified runner at the highest rate (#14). Only jobs with a standard GitHub-hosted label count. The guard warning names the labels it excluded.
- The usage cache key moved to `ci-guard-usage-v2-`, so entries priced by v0.1.0 are not reused.

## [0.1.0] - 2026-12-13

First release. It ships the GitHub Actions layer only. The Claude Code plugin is planned for v0.2.0.

### Added

- Guard action: validates the config, classifies changed files, selects jobs per event, applies the budget pre-check and runs the workflow policy test.
- Summary action: fails `ci-ok` when the guard failed or a required job did not succeed.
- Config schema `version: 1` (`schema/ci-guard.schema.json`).
- Example consumer repository in `examples/consumer`.
- README with setup, config reference, limits, the L0 provider-limit step and Dependabot guidance.
