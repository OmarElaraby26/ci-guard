# Build proofs for ticket #4 (design section 18, tasks T4, T6, T7)

Status: T7 is recorded below. T4 and T6 results are added after the first CI run of the pull request.

## T7: validator, shell tokenizer and hook failure behaviour

### JSON Schema validator

Chosen: Ajv 8.20.0, `ajv/dist/2020` (JSON Schema 2020-12), MIT licence. Strict mode is on, so a mistake in the schema file fails at compile time. `allErrors` reports every problem in one pass. Decision record: `docs/agdr/AgDR-0001-core-build-and-ci-choices.md`.

Rules that JSON Schema cannot express are checked in code (`src/core/config.js`): tier membership, threshold order, reserve below amount, protected-file coverage.

### Shell tokenizer: `shell-quote`

Result: fit for the plugin, with the limits below. Version checked: 1.12.0, MIT licence, last published 2026-10-02. It was installed in a scratch folder and run against sample command strings. It is not a dependency of this ticket.

| Input | Tokens |
|-------|--------|
| `git push origin main` | `git`, `push`, `origin`, `main` |
| `bash -c 'git push --force origin main'` | `bash`, `-c`, one token with the whole body (the plugin recurses into it) |
| `echo 'git push' && ls` | quoted text stays one data token, then `{op: "&&"}`, `ls` |
| `git push origin main; gh pr merge 1` | the `;` is an operator token, so two commands split cleanly |
| `env FOO=1 git push`, `X=1 git push` | the assignment and the wrapper stay visible as leading tokens |
| `git push # comment` | the comment becomes a `{comment}` token |
| `a \| b > f` | operator tokens for the pipe and the redirect |
| `git push $(echo x)` | `$` followed by `(`: command substitution shows as tokens, not as one string |
| `cat <<EOF` with a body line `git push origin main` | a `{op: "<<"}` token, then `EOF`, then the body words as ordinary tokens, then `EOF` |
| `echo $HOME` with an env callback that returns nothing | `echo`, an empty string (the variable is resolved, not kept) |

Limits for the plugin build:

- A heredoc body is not separated from the command. Its words arrive as plain tokens next to the real command, so the plugin must detect `<<` and drop the body itself, or it will read body text as a command.
- Variables resolve through the callback. A callback that returns nothing turns `$VAR` into an empty string, so the plugin must treat a command that uses an unresolved variable as unreadable (design rule D denies those).
- A command substitution is flattened to tokens.

The plugin parser corpus in design section 13 must cover these shapes. None of them rules `shell-quote` out. It splits operators, keeps quoted data as one token and exposes wrappers and nested `-c` bodies, which is the job the design gives it.

### Hook `onFailure`

Source: [Claude Code hooks](https://code.claude.com/docs/en/hooks), read on 2026-12-13.

- `onFailure` is documented for `command`, `http` and `mcp_tool` hook handlers. Values: `"continue"` and `"block"`. Unset is the default.
- Version: Claude Code 2.1.295 or later for command and HTTP hooks.
- Default: "On most events, when a hook fails or times out, Claude Code still carries out the action." With `"onFailure": "block"`, "a failure does what exit code 2 does on that event". A `PreToolUse` failure blocks the tool call.
- What counts as a failure: the command cannot start (for example a missing executable), an exit code other than 0 or 2, a timeout, and JSON output that cannot be parsed or fails schema validation.
- No effect on `Stop`, `SubagentStop`, `TaskCompleted`, `TeammateIdle`, and on background command hooks (`async`, `asyncRewake`).

Conclusion for the plugin build: set `"onFailure": "block"` on every PreToolUse hook in `plugin/hooks/hooks.json`. It gives fail-closed behaviour for a missing `node`, a crash and a timeout. It does not remove the need for the catch-all inside each entrypoint, because the entrypoint must still return `allow` for calls that do not match a guarded action. The `run.sh` exit 2 for a missing `node` stays as a second guard for Claude Code versions older than 2.1.295.
