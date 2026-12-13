# Verification: Claude Code payloads (ticket #3)

## Outcome

T2, T3 and T5 pass. T1 fails for design section 10.5 check 5: a human answer also fills `tool_input.answers`. T2 passes with one condition that changes design section 10.4 step 1.

Affected design sections: 10.4 step 1 (T2 condition), 10.4 step 5 (read lag), 10.5 check 5 and section 16 (T1). Section 10.5 returns to the Solution Architect before the plugin build starts.

| Task | Result | Fixture |
|------|--------|---------|
| T1 live `AskUserQuestion` answered by a human | Captured. Fail for check 5: PostToolUse `tool_input.answers` is present. | `askuserquestion-pre-human.json`, `askuserquestion-post-human-answered.json` |
| T2 `updatedInput` replaces the `Agent` prompt | Pass | `agent-pre-foreground-original.json`, `agent-post-foreground-replaced.json` |
| T2 subagent result in `tool_response` | Pass, only for a foreground call | `agent-post-foreground-replaced.json` |
| T2 plugin-shipped agent `subagent_type` | Pass: `<plugin>:<agent>` | `agent-pre-plugin-agent.json`, `agent-post-plugin-agent-async.json` |
| T2 `updated_at` changes | Pass for an issue comment and a review comment, with a read lag | Recorded below |
| T3 `answers` visible in PostToolUse | Pass | `askuserquestion-pre.json`, `askuserquestion-post-hook-answered.json` |
| T5 Bash failure reaches `PostToolUseFailure` | Pass | `bash-post-tool-use-failure.json` |

## Environment

- Claude Code 2.1.346, model `claude-haiku-5-5`.
- A scratch project with its own `.claude/settings.json` registered capture hooks for `AskUserQuestion`, `Agent` and Bash. The hook and settings are in `test/harness/`.
- Runs used `claude -p` with `--setting-sources project`. T3 used an interactive session, because `AskUserQuestion` is not available in `-p` mode, even with `--tools default,AskUserQuestion`.
- The plugin test used a minimal plugin named `ci-guard-test` with one agent, `reviewer`, loaded with `--plugin-dir`.
- Fixtures replace the session id, prompt id, tool use id, agent id, paths and transcript path with fixed placeholders.

## T2: prompt replacement and result

A PreToolUse hook returned `updatedInput` with a new `prompt`. The subagent answered the new prompt. The model reported the replaced answer, not the one it asked for.

- PostToolUse `tool_input.prompt` shows the replaced prompt. The recorder can therefore verify what the reviewer was asked.
- `tool_response.prompt` shows the replaced prompt as well.
- The foreground result is in `tool_response.content[0].text`, with `status: "completed"`.

```json
"tool_response": { "status": "completed", "agentType": "echo-agent",
  "content": [ { "type": "text", "text": "PINEAPPLE-7731" } ] }
```

### Condition: an `Agent` call runs in the background by default

Without `run_in_background: false`, the call returned at once:

```json
"tool_response": { "isAsync": true, "status": "async_launched", "agentId": "AGENT_ID", ... }
```

This payload has no result text. The model did not set `run_in_background`. The test reproduced this in both the plain and the plugin-agent runs.

Implication for design section 10.4 step 1: the gate must set `run_in_background: false` in `updatedInput`. The design says the gate "sets the call to run in the foreground". It must name the field. The recorder must also treat `status` other than `completed` as no verdict, and must not wait for a result that does not come. Section 16 and build task T2 stay valid once the field is explicit.

### Plugin agent name

A plugin-shipped agent is addressed as `<plugin-name>:<agent-name>`. The test plugin `ci-guard-test` with agent `reviewer` ran as `ci-guard-test:reviewer`. PreToolUse and PostToolUse both show this value in `tool_input.subagent_type`.

Implication for design section 10.1 and the `review.agent_types` default: the plugin's own reviewer is `ci-guard:reviewer`. The match in `review-gate` must use that value.

### PR `updated_at`

The test used a throwaway draft PR in this repository. It was closed and its branch deleted afterwards.

| Step | `updated_at` |
|------|--------------|
| Before | 14:58:38 |
| After an issue comment | 14:59:15 (changed) |
| After an inline review comment | 14:59:18 (changed) |
| After a `COMMENT` review with no inline comment | 14:59:18 (no further change at the time of the last read) |

A REST read taken two seconds after the review comment still returned the old value, 14:59:15. A read five seconds later returned the new value. The API has a read lag of a few seconds.

Implication for design section 10.4 step 5: an issue comment and a review comment do change `updated_at`. The recorder compares the stored value with a read that may be stale. A comment posted just before the recorder reads can go unseen. The recorder should wait several seconds before its final read, and the design should record this residual. A review without an inline comment did not change the value in this test. The foreground rule remains the main control for that case.

## T3: hook-supplied answers

A PreToolUse hook returned `updatedInput` with the original `questions` and an `answers` object. The tool completed with no human input.

- PostToolUse `tool_input.answers` shows the hook-supplied answers.
- `tool_response.answers` shows them too.

```json
"tool_input": { "questions": [ ... ],
  "answers": { "Approve ci-guard merge for example/repo #1?": "Approve" } }
```

Implication for design section 10.5 check 5: a PostToolUse payload exposes hook-supplied answers, so check 5 can detect them. T1 shows that a human answer also fills `tool_input.answers`, so check 5 as written fails. See T1.

## T5: Bash failure

A Bash call `exit 3` fired `PostToolUseFailure`. It did not fire `PostToolUse`.

```json
{ "hook_event_name": "PostToolUseFailure", "tool_name": "Bash",
  "tool_input": { "command": "exit 3", ... },
  "error": "Exit code 3", "is_interrupt": false, "duration_ms": 57 }
```

The payload has `error`, `is_interrupt` and `duration_ms`, as design section 10.2 states. It has no `tool_response`.

## T1: human answer

A person answered a live `AskUserQuestion` in the interactive terminal. The person selected `Approve`. No hook supplied an answer.

- PreToolUse `tool_input` has no `answers` field.
- PostToolUse `tool_input.answers` is present: `{"<question>": "Approve"}`.
- PostToolUse `tool_response.answers` holds the same value.
- Both PostToolUse objects also hold `"annotations": {}`.

Result: design section 10.5 check 5 ("`tool_input.answers` is absent") fails. The recorder would reject every human approval. The check cannot tell a human answer from a hook-supplied answer in PostToolUse.

Comparison of the PostToolUse `tool_input` keys:

| Source of the answer | Keys |
|----------------------|------|
| Human in the UI (T1) | `annotations`, `answers`, `questions` |
| PreToolUse hook `updatedInput` (T3) | `answers`, `questions` |

The PreToolUse payload separates the two cases. Before the tool runs, a human path has no `answers`. A model that supplies `answers` in its own call has them in the PreToolUse payload.

Options for the Solution Architect:

1. Record in PreToolUse. The `approval-recorder` stores `tool_use_id` and whether `tool_input.answers` was absent. The PostToolUse hook then writes a record only for a call stored as absent. `tool_use_id` is the same in both events.
2. Also require `annotations` in the PostToolUse payload. This was a difference in one run. It is an undocumented field, so use it as a second signal and not as the control.

Limits of both options:

- A PreToolUse hook sees the input before any other hook rewrites it. This was not tested with two hooks. A second hook that adds `answers` through `updatedInput` may therefore not show in the stored PreToolUse payload. Test two PreToolUse hooks before the redesign relies on option 1.
- `duration_ms` was 2 for the human answer. It is not a usable signal.

## Limits

- One run per test. T1 ran once, with one human answer. The model was `claude-haiku-5-5`. The default `run_in_background` behaviour could depend on the version or the model.
- The read lag was observed once.
