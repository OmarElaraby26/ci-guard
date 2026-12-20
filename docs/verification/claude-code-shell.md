# Which shell runs a Bash tool call, and what a hook timeout does

Checked on 2026-12-20 against the Claude Code documentation. This note supports AgDR-0005 (conditions 5, 6 and 7).

## Result

- The Bash tool runs the command in the user's own shell. The tools reference says: "Claude Code starts a non-interactive shell, sources `~/.zshrc` for Zsh or `~/.bashrc` for Bash, and applies the aliases, functions, and shell options it captures to Bash commands" ([tools reference](https://code.claude.com/docs/en/tools-reference)).
- On Linux this is usually bash. On macOS the default login shell is zsh.
- The documentation does not state the selection rule (for example the `SHELL` variable). This repository did not probe it on macOS.
- The gate parses bash. A zsh-only construct is a residual, for example the glob qualifier `*(e:'cmd':)` and the `=(cmd)` substitution. The README lists it.
- A hook command is not the Bash tool. A hook string runs with `sh -c` on Linux and macOS ([hooks reference](https://code.claude.com/docs/en/hooks)). The ci-guard hook is `run.sh`, a POSIX `sh` script.

## Hook timeout

- A command hook may run 600 seconds by default. The `timeout` field changes it.
- "On `PreToolUse`, a timed-out `command`, `http`, or `mcp_tool` hook doesn't block the tool call ... The call continues through the normal permission flow" ([hooks reference](https://code.claude.com/docs/en/hooks)).
- `"onFailure": "block"` makes a failure or a timeout block the tool call. It needs Claude Code 2.1.295 or later.
- Decision: the Bash gate entry in `plugin/hooks/hooks.json` sets `"timeout": 10` and `"onFailure": "block"`. The walker also has its own 2 second deadline and denies at the deadline. The parser cannot be interrupted, so the text caps (64 KiB, and 256 openers of `$(`, `<(`, `>(` and `<<` (a here-doc, not `<<<`) together) bound the parse time. A cap on counts does not bound the parse time (the cost grows with the text after the openers: 7 to 9 s in the parser for 128 `$(<<` pairs and filler at 64 KiB). So a text over 16 KiB, or with more than 16 openers, is parsed in a worker thread under a 200 ms deadline, and the hook denies when the deadline ends. The measured worst case through the whole hook is 380 ms (maximum) and 371 ms (p95) with a heavy text, against the 500 ms budget (AgDR-0005, addendum 5).
- Residual: Claude Code older than 2.1.295 ignores `onFailure`. A timed-out hook then lets the call through. The in-hook caps keep the hook far below the 10 second limit.
