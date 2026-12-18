# Verification: Claude Code payloads (ticket #3)

## Outcome

T2, T3 and T5 pass. T1 fails for design section 10.5 check 5: a human answer also fills `tool_input.answers`. T2 passes with one condition that changes design section 10.4 step 1.

Affected design sections:

- 10.1: the plugin reviewer's `subagent_type` is `ci-guard:reviewer`.
- 7.2: the default of `review.agent_types` must be that value, and a consumer who sets its own types must use the same `<plugin>:<agent>` form.
- 10.4 step 1: the gate must set `run_in_background: false`.
- 10.4 step 5: PR `updated_at` can be read stale for a few seconds.
- 10.5 check 5 and section 16: a human answer also fills `tool_input.answers`.
- 10.5 (redesign): the approve-skill cases in section "Approve skill and UserPromptExpansion" below. Cases 1 to 4 pass. The recorder must validate `command_args`.

Section 10.5 is the only section that needs a redesign. The two-hook test shows that recording the PreToolUse state cannot replace check 5.

| Task | Result | Fixture |
|------|--------|---------|
| T1 live `AskUserQuestion` answered by a human | Captured. Fail for check 5: PostToolUse `tool_input.answers` is present. | `askuserquestion-pre-human.json`, `askuserquestion-post-human-answered.json` |
| T2 `updatedInput` replaces the `Agent` prompt | Pass | `agent-pre-foreground-original.json`, `agent-post-foreground-replaced.json` |
| T2 subagent result in `tool_response` | Pass, only for a foreground call | `agent-post-foreground-replaced.json` |
| T2 plugin-shipped agent `subagent_type` | Pass: `<plugin>:<agent>` | `agent-pre-plugin-agent.json`, `agent-post-plugin-agent-async.json` |
| T2 `updated_at` changes | Pass for an issue comment and a review comment, with a read lag | Recorded below |
| T3 `answers` visible in PostToolUse | Pass | `askuserquestion-pre.json`, `askuserquestion-post-hook-answered.json` |
| T5 Bash failure reaches `PostToolUseFailure` | Pass | `bash-post-tool-use-failure.json` |
| Approve skill 1: human types the command | Pass. The event fired with all documented fields and the recorder wrote a record and blocked. | `approve-skill/user-prompt-expansion-typed-human.json`, `approve-skill/user-prompt-expansion-typed-headless.json` |
| Approve skill 2: model calls the Skill tool | No record in every case. Claude Code blocked the call, except after a mention. A PreToolUse deny closes that gap. | `approve-skill/pretooluse-skill-*.json` |
| Approve skill 3: `/loop` and scheduled firing | No record | `approve-skill/scheduled-task-fire-transcript-excerpt.json` |
| Approve skill 4: background subagent report | No record | None. No event fired. |
| Approve skill 5: message from another session | Not tested. Documented as plain text. | None |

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

The PreToolUse payload separates a human answer from an answer that the model wrote into its own call. It does not separate a human answer from an answer that a hook adds. See the follow-up section.

Options for the Solution Architect are in the section "T1 follow-up: two PreToolUse hooks". Recording the PreToolUse state alone does not work.

## T1 follow-up: two PreToolUse hooks

The question: can a recorder hook A see `answers` that another hook B adds through `updatedInput`? If it can, "record the PreToolUse state" could be the control for check 5.

Setup, with the scripts in `test/harness/two-hooks.sh`:

- Hook A logs the PreToolUse input.
- Hook B waits one second, then adds `answers` through `updatedInput`.
- Four configurations ran, each once, in an interactive session with no human input.

| Config | A source | B source | Order of registration |
|--------|----------|----------|-----------------------|
| `pAB` | project settings | project settings | A, B |
| `pBA` | project settings | project settings | B, A |
| `xAB` | project settings | plugin | not applicable |
| `xBA` | plugin | project settings | not applicable |

Results, identical in all four configurations:

- Hook A did not see `answers`. Its input matched the original call.
- A and B started within 0 to 1 ms of each other, except `xAB`, where B started 30 ms after A. Hook B ran for about 1,010 ms. Hook A finished long before B. So the hooks ran in parallel, in either registration order, and across sources.
- The tool ran with the answers from B and showed no menu.
- PostToolUse `tool_input` held `answers` and `questions`. It did not hold `annotations`.

The hooks documentation agrees on parallel execution: "When an event fires, its matching hooks run in parallel" (section Hook handler fields). It does not say how `updatedInput` from two hooks combines. `updatedInput` "Replaces the entire input object" (PreToolUse decision control). No documentation says that one hook sees the output of another.

Conclusion: a PreToolUse recorder cannot see `answers` added by another hook. Parallel hooks each receive the original input. The control "record the PreToolUse state" does not detect a hook-supplied answer.

What still distinguishes the two cases:

| Case | PostToolUse `tool_input` keys |
|------|-------------------------------|
| Human in the UI (T1) | `annotations`, `answers`, `questions` |
| Hook-supplied (T3 and the four runs above) | `answers`, `questions` |

The `annotations` key is the only observed difference. It is not documented. It appeared in one human run and was absent in five hook runs.

Options for the Solution Architect:

1. Use `annotations` as the signal. Test more human cases first: multi-select, a free-text answer, several questions, and a later Claude Code version. Pin the behaviour with a fixture test in CI.
2. Treat a hook-supplied answer as a configuration problem. A second hook can only exist in a settings file or a plugin. Protection rule P2 already covers settings and the plugin folder, so the recorder cannot stop a hook that the user installs. The residual risk then needs a line in section 12.
3. Use a channel that is not `AskUserQuestion` for the approval.

The two options are not exclusive. Option 1 plus 2 gives a detector and a backstop.

## Approve skill and UserPromptExpansion

Tariq's redesign of design section 10.5: a person types `/ci-guard:approve <action> [<owner>/<repo>] <number>`. The repository is optional and defaults to the repository of the payload `cwd` (amended by #5: the session folder can belong to another repository than the PR or run). A `UserPromptExpansion` hook records the approval and blocks the expansion, so the model never sees it. The test plugin is named `ci-guard`. Its skill `approve` has `disable-model-invocation: true`. Its hooks are:

- A logger on every `UserPromptExpansion`.
- A recorder on `UserPromptExpansion` with matcher `ci-guard:approve`. It writes a record when `command_name` is `ci-guard:approve` and `command_source` is `plugin`, then returns `{"decision":"block"}`.
- A logger on `PreToolUse` for the `Skill` tool.

"Record" below means a file written by the recorder.

The hooks documentation says: `UserPromptExpansion` runs "when a user-typed command expands into a prompt, before it reaches Claude". It covers "the path `PreToolUse` doesn't": typing `/skillname` bypasses `PreToolUse`, and the Skill tool does not fire `UserPromptExpansion` ([hooks, UserPromptExpansion](https://code.claude.com/docs/en/hooks)).

### Case 1: a person types the command

Result: pass. A person typed the command in an interactive terminal. `UserPromptExpansion` fired with the documented fields:

```json
{ "hook_event_name": "UserPromptExpansion", "expansion_type": "slash_command",
  "command_name": "ci-guard:approve", "command_args": "merge",
  "command_source": "plugin", "prompt": "/ci-guard:approve merge" }
```

The recorder wrote its record and returned `decision: "block"`. Claude Code showed the hook's reason and the model received nothing.

The person typed `/ci-guard:approve merge`, so `command_args` was `merge`. The scope `1` was missing. The recorder in this test accepted it. The real recorder must parse `command_args` and refuse an incomplete or unknown action and scope, and then tell the person what to type.

A headless prompt `claude -p "/ci-guard:approve merge 1"` gave the same fields with `command_args: "merge 1"`. A headless prompt is not a person at a terminal, so the interactive run is the evidence for case 1.

### Case 2: the model calls the Skill tool

Five runs with `claude -p`, each with the model asked to call the Skill tool for `ci-guard:approve`:

| Run | Result | Record |
|-----|--------|--------|
| Default permission mode | Claude Code returned an error: "cannot be used with Skill tool due to disable-model-invocation" | None |
| Auto mode | Same error | None |
| `bypassPermissions` | Same error | None |
| User message that mentions `/ci-guard:approve merge 1` | The skill ran. The model received the skill text. | None |
| Same message with a PreToolUse deny hook on `Skill` | The hook blocked the call | None |

Finding: `disable-model-invocation: true` does not stop the Skill tool when the user's message names the command in its text. The `PreToolUse` payload of the allowed call is `{"skill": "ci-guard:approve", "args": "merge 1"}`. No `UserPromptExpansion` fired, so no record was written. The recorder is safe. The skill body reaches the model, though, so the skill text must carry no effect of its own. A `PreToolUse` deny on `Skill` for `ci-guard:approve` blocked the call, and the plugin should ship it. The skills documentation describes the flag as preventing "Claude from automatically loading this skill" ([skills](https://code.claude.com/docs/en/skills)). It does not describe the mention case.

### Case 3: `/loop` and a scheduled task

Test in an interactive session. A scheduled task with the prompt `/ci-guard:approve merge 1` fired at its minute. The transcript shows:

- A `scheduled_task_fire` system entry.
- A user entry with `promptSource: "system"` and `queueSkipSlashCommands: true`.

No `UserPromptExpansion` fired for the firing and no record was written. The hook log held only the expansion for my own typed `/loop` line, whose `command_name` is `loop`.

The `/loop` command itself did not start a schedule in this test. The model tried the Skill tool for the inner command, received the block, and cancelled the job. The direct `CronCreate` job covered the firing path.

Note: the model's reply to the firing said "You typed `/ci-guard:approve merge 1` directly". The model cannot tell a scheduled prompt from a typed one. It does not matter for the record, which depends on the hook event only.

The hooks documentation lists the same sources for `UserPromptSubmit`: a scheduled task firing, a `/loop` iteration, a background subagent report and a message from another session. A recorder on `UserPromptSubmit` would see them all. Use `UserPromptExpansion`.

### Case 4: a background subagent reports the command

A background agent (`ci-guard:echo`) replied with exactly `/ci-guard:approve merge 1`. The parent session received it and quoted it. No `UserPromptExpansion` fired. No `Skill` call happened. No record was written.

### Case 5: a message from another session

Not tested. The cross-session messaging documentation states: "a command in the message's text, such as `/compact`, arrives as plain text. Claude Code never executes it" ([cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging.md)). A plain-text message does not expand a command, so `UserPromptExpansion` does not fire. A test needs two live sessions and was not worth the cost. The doc basis is the only evidence.

### Implications for design section 10.5

- The recorder condition `command_name == "ci-guard:approve"` and `command_source == "plugin"` matched the typed command only.
- No automated path produced a record in four cases.
- Ship a `PreToolUse` deny on the Skill tool for `ci-guard:approve`, to stop the mention case.
- A person can also type the command inside a message that the model repeats. Only the hook event counts.

## Limits

- One run per test. T1 ran once, with one human answer. Each two-hook configuration ran once. The approve-skill cases ran once each, headless or in tmux. Case 5 is not tested. Case 1 ran once with one person. The model was `claude-haiku-5-5`. The default `run_in_background` behaviour could depend on the version or the model.
- The read lag was observed once.

## T8 slice 1: spawn chain on Linux (ticket #5)

Run on Claude Code 2.1.346, Linux, with a probe plugin named `ci-guard` whose hook command was `${CLAUDE_PLUGIN_ROOT}/hooks/chain.sh <mode>`. A headless run of `/ci-guard:approve ready 1` fired the `UserPromptExpansion` hook and, in the same run, a `PreToolUse` hook for a Bash call.

Observed chain, identical for both events:

```
claude (pid P, start S)
  /bin/sh -c ${CLAUDE_PLUGIN_ROOT}/hooks/chain.sh exp      <- the command string is not expanded in argv
    bash chain.sh exp
```

- Fact 1: Claude Code spawns the hook through `sh -c` with the unexpanded command string. The spawner is the parent of that wrapper.
- Fact 2: the recorder and a `PreToolUse` gate in one run saw the same spawner pid and start time.
- `CLAUDE_PLUGIN_DATA` was set in the hook environment (`~/.claude/plugins/data/<plugin>-inline` for `--plugin-dir`).

Facts 3 to 6 (resume, renamed binary, `node` entry file, subagent) were not run against a second live Claude Code session. They are covered with real processes in `test/plugin/procbind.test.js` (a fake agent, the real `run.sh`, a renamed copy of node reached through bash), which proves the structural rule, and with stubbed process tables. They stay open for a live check. macOS was not tested.
