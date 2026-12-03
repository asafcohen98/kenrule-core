#!/usr/bin/env bash
# PreToolUse (Bash): blocks shell commands that could dump credentials or bypass safety.
# Exit 2 = block the tool call; stderr is shown to Claude.
set -euo pipefail

INPUT=$(cat)
CMD=$(printf '%s' "$INPUT" | jq -r '.tool_input.command // empty')
[ -z "$CMD" ] && exit 0

PATTERNS=(
  '(^|[;&|[:space:]])(printenv|env)([[:space:]]*$|[[:space:]]*[|>])'
  '(^|[;&|[:space:]])op[[:space:]]+(read|item[[:space:]]+get|inject)'
  'security[[:space:]]+find-(generic|internet)-password'
  '\.ssh/'
  '\.aws/credentials'
  'gh[[:space:]]+auth[[:space:]]+token'
  'dangerously-skip-permissions'
  'git[[:space:]]+push[[:space:]].*(--force|-f([[:space:]]|$))'
  'git[[:space:]]+config[[:space:]].*core\.hooksPath'
)

for pattern in "${PATTERNS[@]}"; do
  if printf '%s' "$CMD" | grep -Eq -- "$pattern"; then
    echo "Blocked: this command could expose credentials or weaken safety (matched: $pattern). If it's really needed, ask the human to run it." >&2
    exit 2
  fi
done

exit 0
