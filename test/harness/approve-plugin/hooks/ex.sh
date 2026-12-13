#!/bin/bash
# Test hook for the approve-skill cases (ticket #3). usage: ex.sh <exp|skill|record>
#   exp: log every UserPromptExpansion.
#   record: for ci-guard:approve from a plugin, write a RECORD file and block the expansion.
#   skill: log every PreToolUse on the Skill tool. Deny ci-guard:approve when $CAP_DIR/deny-skill exists.
D=${CAP_DIR:?set CAP_DIR to a scratch directory}/cap3
mkdir -p "$D"
in=$(cat)
echo "$in" > "$D/$1.$(date +%s%N).json"
if [ "$1" = record ]; then
  name=$(echo "$in" | jq -r '.command_name // empty')
  src=$(echo "$in" | jq -r '.command_source // empty')
  if [ "$name" = "ci-guard:approve" ] && [ "$src" = plugin ]; then
    echo "$in" | jq -c '{recorded:true,args:.command_args}' > "$D/RECORD.$(date +%s%N).json"
    echo '{"decision":"block","reason":"ci-guard approval recorded"}'
  fi
fi
if [ "$1" = skill ] && [ -f "$D/../deny-skill" ]; then
  if [ "$(echo "$in" | jq -r '.tool_input.skill // empty')" = "ci-guard:approve" ]; then
    echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"ci-guard:approve runs only when a person types it"}}'
  fi
fi
exit 0
