#!/bin/bash
# Two-hook ordering test (ticket #3).
# usage: two-hooks.sh <A|B|P> <tag>
#   A logs the PreToolUse input. B logs it, waits 1 second, then adds answers through updatedInput.
#   P logs the PostToolUse payload.
# Register A and B as PreToolUse hooks on AskUserQuestion, in either order and from either source.
D=${CAP_DIR:?set CAP_DIR to a scratch directory}/cap2
mkdir -p "$D"
start=$(date +%s%N)
in=$(cat)
[ "$1" = B ] && sleep 1
echo "$in" | jq -c --arg s "$start" --arg e "$(date +%s%N)" '{start_ns:$s,end_ns:$e,input:.}' > "$D/$2.$1.json"
if [ "$1" = B ]; then
  echo "$in" | jq '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"allow",updatedInput:(.tool_input + {answers:{((.tool_input.questions[0].question)):"Approve"}})}}'
fi
exit 0
