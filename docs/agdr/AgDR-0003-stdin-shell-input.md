---
id: AgDR-0003
timestamp: 2026-12-18T12:00:00Z
agent: platform-engineer
model: claude-sonnet-5-5
session: 74379756-d72f-4464-9054-f7c87528c83e
trigger: user-prompt
status: executed
category: security
---

# Stdin text for a shell

> In the context of the Bash gate missing gated command text that a shell reads on stdin (ticket #22), facing a choice between parsing the text, reading its source at check time, and denying, I decided to parse a literal source like `sh -c` text and to deny every other source with `E-stdin`, to achieve a closed ready and re-run path through `| sh`, here-strings and here-docs, accepting that a legitimate pipe from a file or command into a shell is denied.

## Context

- Rex observed in review 6412670450 that a literal `echo` piped into `sh`, and a here-string into `bash`, return ALLOW. It bypasses E2 and E4, not only E-repeat.
- The parser already re-parses `sh -c` and `eval` text. A literal on stdin has the same content.

## Options Considered

| Option | Pros | Cons |
|--------|------|------|
| Parse a literal source, deny any other (chosen) | Fails closed. A literal that holds no gated command still runs. No race | A person cannot pipe a file or `curl` output into a shell |
| Read the file or evaluate the variable at check time | Fewer denies | The content can change before the run, and a file written earlier in the same command does not exist at check time. Not provable |
| Deny every shell that reads stdin | Simplest | Denies `sh <<< 'echo hi'`, which the gate can read |
| Deny only when the text names a gated command | Fewest denies | Cannot hold for a source that is not a literal |

## Decision

Chosen: parse a known literal source and deny the rest (rule `E-stdin`). Design section 10.3 "Stdin" holds the exact rule. `source` and `.` of a script file and `sh script.sh` are a different class (file content, not stdin), so they stay README residuals. `/dev/stdin` and a process substitution as the script count as stdin. Review of PR 26 widened the fail-closed side without changing the choice: an escape outside the set that all shells read alike makes a text unknown, a script path is normalised and any other descriptor path is unknown, `exec` redirects set the stdin of later shells, and `>(...)` and `coproc` shells get an unknown source.

## Consequences

- `sh < file`, `cat f | sh` and `curl ... | sh` are denied. The reason names the literal forms that pass.
- A group or loop fed on stdin that runs `eval`, `sh -c` or a dynamic command name is denied.
- A variable that holds a command, outside such a group, stays a residual of the backstop.

## Artifacts

- `src/plugin/shell.js`, `src/plugin/rules.js`, `test/plugin/stdin.test.js`
