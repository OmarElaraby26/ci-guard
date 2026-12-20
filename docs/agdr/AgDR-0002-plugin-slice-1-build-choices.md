---
id: AgDR-0002
timestamp: 2026-12-15T12:00:00Z
agent: platform-engineer
model: claude-sonnet-5-5
session: 74379756-d72f-4464-9054-f7c87528c83e
trigger: user-prompt
status: executed
category: tech-stack
---

# Plugin slice 1 build choices

> In the context of building slice 1 of the Claude Code plugin (ticket #5), facing a choice of shell parser, process-identity method, hook launcher and bundle layout, I decided on a small in-repo parser, a structural spawn-chain walk through a non-exec `run.sh`, and one esbuild bundle at `plugin/dist/index.cjs` that CI checks for staleness, to achieve a plugin that needs only Claude Code, Node.js and `gh`, accepting that macOS fails closed and the parser is a backstop.

## Context

- The brief limits runtime dependencies to Claude Code, Node.js and `gh`. Design 10.2 names `shell-quote` as a candidate tokenizer (build task T7).
- ADR-0002 requires the process pair to come from a proved spawn-chain shape, never from a process name.
- The probe in `docs/verification/claude-code-payloads.md` showed that Claude Code starts a hook as `sh -c '${CLAUDE_PLUGIN_ROOT}/hooks/<script> <args>'` with the command string unexpanded in argv.

## Options Considered

| Option | Pros | Cons |
|--------|------|------|
| `shell-quote` | Maintained | Does not model heredocs, `$(...)` or `sh -c` recursion, so the gate needs its own layer anyway. Adds a bundled dependency |
| Small in-repo parser (chosen, superseded in part by AgDR-0005: the parser is now `unbash` behind one adapter) | Models what the rules need. No dependency. Fully tested | Smaller than a shell. Some spellings escape (listed in README residuals) |
| Find Claude Code by process name | Simple | A renamed or `node`-launched nested session is skipped. Rejected by ADR-0002 |
| Structural walk from `run.sh` (chosen) | Independent of names. Proved on Linux | Needs `/proc`. macOS fails closed until proved |
| `run.sh` execs node | One process fewer | Removes the `run.sh` link the walk checks. The `sh -c` wrapper may then exec as well on some shells |
| `run.sh` runs node as a child (chosen) | The chain has a fixed shape | One extra process per hook |
| Commit `plugin/dist` and check it in CI (chosen) | The plugin installs from a git clone with no build step. Same rule as the actions | A generated file in git |

## Decision

Chosen: the in-repo parser, the structural walk, a non-exec `run.sh` that exports its own PID, and a committed esbuild bundle. The existing CI dist check now also covers `plugin/`. This follows the build and CI choices of AgDR-0001.

## Allow-list deviations from the design (recorded after review of PR 20)

The design text of section 10.3 and section 10.5 is updated to match. The rationale for each is in section 10.3, "Slice 1 deviations from the allow list above".

| Deviation | Design said | Slice 1 does | Why |
|-----------|-------------|--------------|-----|
| PATCH of a PR or issue | `PATCH .../pulls/{n}` denied | Allowed when the body has only `title` and `body` | No `gh pr edit` in slice 1. Editing text starts no run. Field names are checked, not values |
| Labels | Denied outside `allowed_labels` | REST add and remove allowed for every label | `allowed_labels` is not built. Open exposure to label-triggered workflows, stated in README and the threat table |
| `update-branch` | Not listed | Draft passes, ready PR needs the `update` approval | A branch update on a ready PR starts a full run. Same pattern as `ready` |
| `force-cancel` | Not listed | POST on a numeric run allowed | Saves CI, starts nothing |

Also decided: a built-in `gh` alias is resolved to its canonical verb, and a guarded command that can run more than once from one check is denied (`E-repeat`) instead of being bound to a single execution. Options for the repeat case: deny (chosen), a counted approval (rejected, it makes `rerun` multi-use), or ignore (rejected, it voids the single-use guarantee).

## Consequences

- Approvals work on Linux only. Elsewhere the pair cannot be read and every ready and re-run is denied.
- A hook command change in `hooks.json` must change the expected wrapper string in `src/plugin/procbind.js` too. A layout test pins both.
- Slice 1 applies to every repository, because the guarded-repository state is a later slice.
