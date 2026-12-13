# ADR-0002: Human approvals through a typed plugin command

**Status**: Proposed. Approved in principle by the repository owner. Pending Solution Architect review of the design amendment.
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

Claude Code has an event that only a typed command fires. `UserPromptExpansion` runs "when a user-typed command expands into a prompt, before it reaches Claude". Typing a command bypasses `PreToolUse`, and the Skill tool does not fire `UserPromptExpansion` ([hooks](https://code.claude.com/docs/en/hooks)). `UserPromptSubmit`, by contrast, also fires for a scheduled task, a `/loop` iteration, a background subagent report and a message from another session (same source).

## Decision

1. A person approves an exception by typing `/ci-guard:approve <action> <target>`. The plugin ships the skill `approve` with `disable-model-invocation: true` ([skills](https://code.claude.com/docs/en/skills)). Its body has no effect of its own.
2. A `UserPromptExpansion` hook with matcher `ci-guard:approve` records the approval. It acts only when `expansion_type` is `slash_command`, `command_name` is `ci-guard:approve` and `command_source` is `plugin`.
3. The hook validates both arguments, resolves the repository from the payload `cwd` with git and the head SHA from the API, and writes a single-use record `{action, repo, pr or target, head_sha, session_id, ts, nonce}` to the protected data folder.
4. The hook always returns `decision: "block"`, so the expansion never reaches the model. The block reason shows what was recorded, including the head SHA.
5. A consuming gate accepts a record only from the same `session_id`, for the live head SHA, unused and unexpired.
6. A PreToolUse deny on the `Skill` tool for `ci-guard:approve` keeps the skill body from the model. The verification found that a user message that only mentions the command lets the model load the skill despite the flag.
7. No hook uses `UserPromptSubmit`.
8. `AskUserQuestion` may only ask the person to type the command. No answer to it is an approval.
9. A new Bash rule C denies running the `claude` CLI with a prompt, `--print`, `--resume`, `--continue` or `--session-id`, so the model cannot type the command in a nested session.
10. In the same amendment, the reviewer gate sets `run_in_background: false`, the default reviewer type is `ci-guard:reviewer`, and the review recorder compares head SHAs, not `updated_at`.

## Consequences

### Positive

- The approval comes from an event that only a typed command fires. Every automated path that the verification tested produced no record: the model's `Skill` call, a scheduled firing and a background subagent report.
- The model never sees the expansion, so it cannot act on the skill text.
- The record binds the session and the head SHA, so a stale approval or an approval from another session unlocks nothing.
- The person sees the exact repository, PR and head SHA in the block reason.

### Negative

- A person must type a command instead of selecting a menu option.
- A headless `-p` run fired the event in the verification. A nested or headless session that the model starts could record an approval. Session binding and rule C limit it. Rule C reads command text, so it is a backstop. Build task T8 looks for a signal that rejects every non-interactive expansion.
- A person typing at a live terminal (T9) and a message from another session are not tested live. The second rests on the statement that such a command "arrives as plain text. Claude Code never executes it" ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging)).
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
| TA5. A typed command recorded on `UserPromptExpansion`, with a `Skill` deny and session binding (chosen) | Fires only for a typed command. Tested against four automated paths | Headless runs also fire it. Typed case pending a live run (T9) |

## Implementation

- Build task T9 first: a person types the command in an interactive terminal. If the event does not fire as in the headless fixture, the plugin build stops and the design returns to review.
- Build task T8 next: look for an interactive-session signal.
- Then the recorder, `skill-gate`, rule C and the consuming-gate checks, with the tests in design section 13.

## References

- Verification: [docs/verification/claude-code-payloads.md](../verification/claude-code-payloads.md)
- Claude Code: [hooks](https://code.claude.com/docs/en/hooks), [skills](https://code.claude.com/docs/en/skills), [cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging)
- ADR-0001 decision 7

## Decision Log

| Date | Change | By |
|------|--------|----|
| 2026-12-13 | Proposed after the #3 verification. Approved in principle by the owner | Tech Lead (Hisham) |
