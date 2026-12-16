# ADR-0002: Human approvals through a typed plugin command

**Status**: Accepted. The Solution Architect approved the design amendment, and the repository owner accepted the keystroke-injection residual on 2026-12-13.
**Date**: 2026-12-13
**Deciders**: Repository owner, Tech Lead (author), Solution Architect (reviewer)
**Technical Area**: Claude Code plugin
**Ticket**: #10
**Supersedes**: ADR-0001 decision 7
**Design**: [docs/design/ci-guard.md](../design/ci-guard.md) section 10.5
**Evidence**: [docs/verification/claude-code-payloads.md](../verification/claude-code-payloads.md), added by PR #9 for #3

This record follows the ADR form of Michael Nygard ("Documenting Architecture Decisions", 2011). Option ids use the prefix TA.

## Context

ADR-0001 decision 7 took every human approval through Claude Code's `AskUserQuestion` menu, recorded by a PostToolUse hook. Its key check was "`tool_input.answers` is absent", so that a hook-supplied answer could not pass as a human one.

The payload verification for #3 showed that this cannot work:

- A human answer in the terminal also fills `tool_input.answers` in PostToolUse (T1).
- A hook-supplied answer fills the same field (T3). The only observed difference is an `annotations` key, which is undocumented and was seen in one human run.
- A PreToolUse recorder cannot see answers that another hook adds. Matching hooks "run in parallel", and in four configurations each hook received the original input ([hooks](https://code.claude.com/docs/en/hooks), verification "T1 follow-up").

So no hook can prove that a person chose a menu answer.

Claude Code has an event that fires for a slash command entered as a prompt, and not for the model's `Skill` call, a scheduled firing or a background subagent report. The prompt can be interactive or a headless `-p` run, so the event alone does not prove a person typed it. Process binding handles headless and nested sessions (decision 5). `UserPromptExpansion` runs "when a user-typed command expands into a prompt, before it reaches Claude". Typing a command bypasses `PreToolUse`, and the Skill tool does not fire `UserPromptExpansion` ([hooks](https://code.claude.com/docs/en/hooks)). `UserPromptSubmit`, by contrast, also fires for a scheduled task, a `/loop` iteration, a background subagent report and a message from another session (same source).

## Decision

1. A person approves an exception by typing `/ci-guard:approve <action> <target>`. The plugin ships the skill `approve` with `disable-model-invocation: true` ([skills](https://code.claude.com/docs/en/skills)). Its body has no effect of its own.
2. A `UserPromptExpansion` hook with matcher `ci-guard:approve` records the approval. It acts only when `expansion_type` is `slash_command`, `command_name` is `ci-guard:approve` and `command_source` is `plugin`.
3. The hook validates both arguments, resolves the repository from the optional `<owner>/<repo>` argument (validated against GitHub name rules), or else from the payload `cwd` with git, and the head SHA from the API, and writes a single-use record `{action, repo, pr or target, head_sha, session_id, cc_pid, cc_start, ts, nonce, prompt_id, prompt}` to the protected data folder. `cc_pid` and `cc_start` are the PID and start time of the process that spawned the hook command. The hook finds it by the proved spawn-chain shape, never by process name, so a nested session from a renamed binary or `node` cannot borrow the agent's pair.
4. The hook always returns `decision: "block"`, so the expansion never reaches the model. The block reason shows what was recorded, including the head SHA.
5. A consuming gate accepts a record only from the same `session_id` and the same Claude Code process (the same `cc_pid` and `cc_start`, computed from the gate's own ancestry), for the live head SHA, unused and unexpired. `session_id` alone is not enough: `--resume` and `--continue` reuse the original session ID unless `--fork-session` is given ([CLI reference](https://code.claude.com/docs/en/cli-reference)), and a headless run fires the event. If either side cannot read the process pair, or finds a spawn chain of another shape, it fails closed. A subagent's gate runs in the parent's process, so a subagent can consume an approval typed in the parent session. This is intended.
6. A PreToolUse deny on the `Skill` tool for `ci-guard:approve` keeps the skill body from the model. The verification found that a user message that only mentions the command lets the model load the skill despite the flag.
7. No hook uses `UserPromptSubmit`.
8. `AskUserQuestion` may only ask the person to type the command. No answer to it is an approval.
9. A new Bash rule C denies running the `claude` CLI with a prompt, `--print`, `--resume`, `--continue`, `--session-id` or `attach`, and the keystroke-injection commands `tmux send-keys`, `tmux paste-buffer`, `screen -X stuff`, `kitty @ send-text` and `wezterm cli send-text`. It reads command text, so it is a backstop only. Process binding (decision 5) is the control against a nested session. Keystroke injection is an accepted residual (Negative consequences).
10. In the same amendment, the reviewer gate sets `run_in_background: false`, the default reviewer type is `ci-guard:reviewer`, and the review recorder compares head SHAs, not `updated_at`.

## Consequences

### Positive

- The approval comes from an event that fires for a typed command and not for the tested automated paths: the model's `Skill` call, a scheduled firing and a background subagent report produced no record. A headless run also fires it, so process binding rejects that record (Negative).
- The model never sees the expansion, so it cannot act on the skill text.
- The record binds the session, the Claude Code process and the head SHA. A stale approval, or one recorded by a resumed, headless, scripted or SDK-driven session, unlocks nothing in the agent's session.
- The person sees the exact repository, PR and head SHA in the block reason.

### Negative

- A person must type a command instead of selecting a menu option.
- A headless `-p` run fired the event in the verification, and a resume reuses the agent's session ID. The design depends on process binding to reject such records. Build task T8 must prove the binding on Linux and macOS. If it fails, the build stops and the design returns to review.
- No documented signal separates an interactive session from a print-mode one. Hooks run without a controlling terminal, and `tmux` or `script` defeat a terminal check. So the design does not rely on one.
- A restart of Claude Code drops every unused approval, because the process pair changes.
- Keystroke injection into the agent's own interactive process is a residual: `tmux send-keys` or `paste-buffer`, `screen -X stuff`, `kitty @ send-text`, `wezterm cli send-text`, `claude attach` to a background session, and Remote Control. Injected text is a typed command in the agent's own process, so process binding accepts it. This cannot be fully closed in software on a shared terminal. Rule C is a backstop. The block reason on the person's screen and `approvals.log` are detective controls. This residual was accepted by the repository owner on 2026-12-13.
- A message from another session was not tested live. It rests on the statement that such a command "arrives as plain text. Claude Code never executes it" ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging)).
- `command_source` is `plugin` for every plugin. A second installed plugin with the same name would match. P2 protects the settings that install plugins, as a backstop.
- The record file is on the same disk as the model. Its trust level is that of the typed command, with P2 as a backstop.

### Neutral

- The action set and single-use rules of ADR-0001 stay. Only the channel changes.

## Alternatives Considered

| Option | Pros | Cons |
|--------|------|------|
| TA1. Keep the menu and use the `annotations` key as the human signal | No change for the person | Undocumented. Seen in one human run. Could change in any release |
| TA2. Keep the menu and treat a hook-supplied answer as a configuration problem | Simple | Accepts that any installed hook can approve. The check would prove nothing |
| TA3. Record from the PreToolUse state of `AskUserQuestion` | Uses documented fields | Parallel hooks do not see each other's `updatedInput`. Disproved in four configurations |
| TA4. A typed command recorded on `UserPromptSubmit` | Typed by a person | Fires for scheduled tasks, `/loop`, background reports and cross-session messages |
| TA5. A typed command recorded on `UserPromptExpansion`, with a `Skill` deny, session binding and process binding (chosen) | Fires for a typed command, proved with a person at a terminal in #3. Did not fire for the model's `Skill` call, a scheduled firing or a background report | Headless and resumed runs also fire it, so the design depends on process binding (T8). Approvals do not survive a restart |
| TA6. Session binding without process binding | Simple | A resume reuses the session ID, so a headless resume approves for the agent. Rejected by the Solution Architect review |
| TA7. An interactive-session signal (terminal, pseudo-terminal or payload field) | Would reject headless runs directly | No documented field. Hooks have no controlling terminal. `tmux` or `script` gives a pseudo-terminal |

## Implementation

- Build task T9 is done in #3: a person typed the command, the recorder wrote a record and blocked, and the model received nothing. A two-argument human run is optional.
- Build task T8 first: prove on Linux and macOS the exact spawn-chain shape of a hook, that the recorder and a PreToolUse gate in one session compute the same PID and start time, and that a `claude -p --resume <id>` run, a nested session from a renamed binary and a nested session through `node` and the CLI entry file each compute a different pair. If it fails, the build stops and the design returns to review.
- Then the recorder, process binding, `skill-gate`, rule C and the consuming-gate checks, with the tests in design section 13.

## References

- Verification: [docs/verification/claude-code-payloads.md](../verification/claude-code-payloads.md)
- Claude Code: [hooks](https://code.claude.com/docs/en/hooks), [skills](https://code.claude.com/docs/en/skills), [cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging), [CLI reference](https://code.claude.com/docs/en/cli-reference)
- ADR-0001 decision 7

## Decision Log

| Date | Change | By |
|------|--------|----|
| 2026-12-13 | Proposed after the #3 verification. Approved in principle by the owner | Tech Lead (Hisham) |
| 2026-12-13 | Revised after Solution Architect review: process binding added (decision 5), rule C reduced to a backstop, T9 marked done, TA6 and TA7 added | Tech Lead (Hisham) |
| 2026-12-13 | Revised after second review: the process is identified structurally, not by name. Keystroke injection added as a residual, with rule C backstop denies | Tech Lead (Hisham) |
| 2026-12-13 | Accepted. Solution Architect approval of the amendment. The keystroke-injection residual was accepted by the repository owner. T8 adds the subagent case | Tech Lead (Hisham) |
