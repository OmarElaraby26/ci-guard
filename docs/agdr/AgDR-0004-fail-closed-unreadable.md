---
id: AgDR-0004
timestamp: 2026-12-20T12:00:00Z
agent: platform-engineer
model: claude-sonnet-5-5
session: 74379756-d72f-4464-9054-f7c87528c83e
trigger: user-prompt
status: executed
category: security
---

# Fail closed on a command the parser cannot read

> In the context of the Bash gate allowing a command that the parser marked unreadable (ticket #27), facing a choice between denying it, allowing it, and rewriting the parser, I decided to deny every unreadable command with `E-unreadable` before any other rule, and to turn every silent fallback in the parser into either a correct read or an unreadable mark, to achieve a gate that cannot be skipped by making the command hard to parse, accepting that a valid but unusual command the parser mis-reads is denied.

## Context

- `bashGate` never read `parsed.unreadable`, so a here-doc with a split delimiter (`sh <<'EO F'`) and a body with a gated command returned ALLOW.
- The parser is hand written. Rex found more shapes where it closes a `$(...)` at the wrong `)` (review comments on PR 26). A replacement parser is #30.
- Besides the flagged cases, the parser had silent fallbacks that hid commands: `matching` fell back to the first `)` when the `case`-aware scan found no closer, an unterminated `${` or `$'` swallowed the rest of the line, a command inside `${...}` or `$((...))` was never parsed, and a `"` that never closed was not flagged.

## Options Considered

| Option | Pros | Cons |
|--------|------|------|
| Deny unreadable, and remove the silent fallbacks (chosen) | Fails closed. Small change. Each fallback becomes a correct read or a deny | A valid command that the parser mis-reads is denied |
| Deny unreadable only | Smallest change | A fallback that guesses wrong never sets the flag, so the hole stays |
| Allow unreadable, rely on the other rules | No new denies | The hole of the ticket |
| Rewrite the parser now | Removes the class | Large, and it is #30 |

## Decision

Chosen: `bashGate` returns a deny with code `E-unreadable` right after the parse and before `analyze`, so no other rule can be skipped. The audit of the parser decided each place as follows.

| Place | Decision |
|-------|----------|
| `matching` fallback to the first `)` | Removed. No closer from the `case`-aware scan means unreadable. The fallback was the source of the mis-closes in the ticket comments |
| Unterminated `${`, `$'` or `"` | Unreadable. They swallowed the rest of the text |
| Command in `${...}` and in `$((...))` | Read. The body is scanned for `$(...)` and backticks. `$((cmd); cmd2)` and `$((a) \| (b))` (unbalanced parens inside) are read as a subshell, and an arithmetic body that holds a word list is read as a subshell as well |
| Quotes inside `${...}` | Skipped by the closer scan, as for `$(...)` |
| Here-doc body inside `$(...)` | Skipped by the closer scan. Without it a quote or `)` in a commit message ended the substitution early. The old fallback hid that and now would have denied it |
| Escaped backticks inside backticks | Read. The escapes `\``, `\\` and `\$` are removed before the inner parse |
| `MAX_DEPTH` | Unchanged. It already marked unreadable, and now it denies |
| `sh <<'EO F'` | Unreadable. The delimiter word is split by the space, as before |

The shapes of the ticket comments (`$(case ...)`, `echo $(...)` with `$(uname)`, `$((1))`, `{ case`, `! case`, and an unquoted `$(...)` in a case body) are read after PR 26. They stay as tests so they cannot regress: each is either found or unreadable. The sample of everyday commands (`test/plugin/everyday-commands.js`) must stay free of the unreadable mark.

## Consequences

- A fail-open path is closed for every rule at once (draft-only create, ready, update, re-run, repeat).
- The deny reason names the cause classes and says to split the command or run a script file.
- The over-deny cost is bounded by the sample test. One everyday command (a commit message in a here-doc inside `$(...)` that holds a quote) would have become a new false deny; the here-doc fix removes it.
- Plugin version 0.2.1.
- #30 stays the way to remove the class.

## Artifacts

- `src/plugin/hooks.js`, `src/plugin/shell.js`, `test/plugin/unreadable.test.js`, `test/plugin/everyday-commands.js`
