# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Plugin 0.3.0: the Bash gate reads commands with the maintained shell parser `unbash` 6.0.6 (pinned, bundled, ISC notice in `plugin/dist/licenses.txt`) instead of a hand-written scanner (#30, AgDR-0005). One adapter module (`src/plugin/syntax.js`) owns the parser import. The walk denies any parse error in any nested script, any node it does not know, a text over 64 KiB or with more than 256 openers of `$(`, `<(`, `>(` and `<<` (a here-doc, not `<<<`) together (`E-toolong`), and a walk over 2 seconds. The Bash gate hook now sets `onFailure: "block"` and a 10 second timeout, because Claude Code lets a timed-out `PreToolUse` hook through. A differential harness (`test/differential/`) runs 137 shapes, the test corpus and seeded mutations in real bash 5.2, bash 5.3, dash and busybox `ash`. A CI job runs it on every parser change and weekly.
- Plugin 0.3.0, verdict changes: `esac` as a `case` pattern is denied (`E-unreadable`, accepted over-denial). `sh <<'EO F'` (a here-doc delimiter with a space) is read, not denied. Text that bash rejects as a syntax error is denied where the old scanner allowed it (`case a b in ...`, a stray `)` after a here-doc). `printf '%s\n' $'\x67h' | sh` is read as the text `gh`.

### Fixed

- Plugin: the parse time is bounded, with one budget per hook call. The cost of the parser grows faster than the size of the text (7 to 9 s for a 64 KiB text with 128 `$(<<` pairs). A text over 16 KiB, or with more than 16 openers, is parsed with every nested `sh -c` and `eval` text in one worker thread, under one deadline of 200 ms that starts when the worker is ready and grows with the worker start-up time (up to 1 s) on a loaded machine. A parse past the deadline is denied with `E-toolong`. A worker that cannot start, does not answer or crashes is denied with `E-worker` (fail closed). The plugin bundle starts the worker on itself.
- Plugin: the CI differential fuzz found shells running a command that the gate did not see. A command name with an expansion in the part after the last `/` (`$X`, `$(cmd)`, `/usr/bin/$X`, `${P}h`, `zz$X`) is denied with `E-dynname`, because the program is unknown (it can be a guarded command or a wrapper such as `env`). A name whose last part is literal (`$HOME/bin/tool`, `$D/gh`) is read with the expansions empty. `eval` of text that an expansion builds, and `sh -c`, `bash -c` or `trap` with an operand that is only an expansion, are denied with `E-dyneval` (`eval "$(ssh-agent -s)"` is now denied). `time` is a wrapper after a pipe. A word that the parser reads as plain text but that holds an unescaped `$(` fails closed. A `watch` whose words hold an expansion is denied (`E-dyneval`). The CI fuzz gate is deterministic (committed shapes plus the fixed seeds 1, 2, 3, 47 and 48). A weekly run with a rotating seed opens an issue on a finding.
- Plugin: `$'\x67h' pr ready 42` and the other ANSI-C escapes (`\xHH`, `\NNN`, `\uHHHH`, `\e`, ...) are decoded, so the gate sees the command (#28).
- Plugin: `time`, `coproc`, a nested backtick pair, `{a,b}` brace expansion and `trap '...'` text are read, and the other shapes of #27 and #30 (`case_fn`, `${x//)/y}`, a here-doc line that starts with the delimiter, `EO\` + `F)` inside `"$(...)"`) no longer cause a false denial.

- Plugin: the Bash gate now denies a command the parser cannot read, with `E-unreadable`, before any other rule (#27). It used to allow it. The parser also reports as unreadable what it used to guess: a `$(...)`, `${...}` or process substitution with no closer it can find (the fallback to the first `)` is gone), and an unterminated `"` or `$'...'`. It now finds a command inside `${...}` and `$((...))`, a here-doc body inside `$(...)` no longer ends the substitution, and escaped backticks nest. Plugin version 0.2.1, so a reinstall does not reuse the cached 0.2.0-slice1 build.

### Added

- Claude Code plugin, slice 1 (#5): draft-only PRs, a typed `/ci-guard:approve ready|rerun` approval bound to session, process and head SHA, default-deny of unlisted GitHub API writes, and a backstop against nested sessions and keystroke injection. Allows `gh api` edits of PR and issue title or body, label changes and branch updates (a ready PR needs `/ci-guard:approve update`). Built-in aliases of guarded commands follow the rules of the canonical command. A guarded command inside a loop, a function, or under `watch`, `xargs`, `parallel`, `repeat` or `find -exec` is denied, because one approval covers one execution. Approvals work on Linux only; macOS fails closed.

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
