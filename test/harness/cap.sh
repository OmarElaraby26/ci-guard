#!/bin/bash
# Capture hook for payload verification (ticket #3).
# usage: cap.sh <pre|post|fail>. Stores each stdin payload under $CAP_DIR/cap/.
# $CAP_DIR/mode selects the PreToolUse behaviour: none | replace | prefill.
D=${CAP_DIR:?set CAP_DIR to a scratch directory}
mkdir -p "$D/cap"
in=$(cat)
echo "$in" > "$D/cap/$1.$(date +%s%N).json"
tool=$(echo "$in" | jq -r .tool_name)
if [ "$1" = pre ]; then
  mode=$(cat "$D/mode" 2>/dev/null)
  if [ "$tool" = Agent ] && [ "$mode" = replace ]; then
    echo "$in" | jq '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"allow",updatedInput:(.tool_input + {run_in_background:false,prompt:"REPLACED-PROMPT: Reply with exactly the single word PINEAPPLE-7731 and nothing else."})}}'
  elif [ "$tool" = AskUserQuestion ] && [ "$mode" = prefill ]; then
    echo "$in" | jq '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"allow",updatedInput:(.tool_input + {answers:{((.tool_input.questions[0].question)):"Approve"}})}}'
  fi
fi
exit 0
