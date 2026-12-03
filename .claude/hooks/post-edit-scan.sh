#!/usr/bin/env bash
# PostToolUse (Edit|Write): flags secrets that were just written, then formats the file.
# Exit 2 = stderr is shown to Claude so it removes the secret right away.
set -uo pipefail

INPUT=$(cat)
FILE_PATH=$(printf '%s' "$INPUT" | jq -r '.tool_input.file_path // empty')
if [ -z "$FILE_PATH" ] || [ ! -f "$FILE_PATH" ]; then
  exit 0
fi

SECRET_PATTERNS=(
  'AKIA[0-9A-Z]{16}'
  'gh[pousr]_[A-Za-z0-9]{36,}'
  'github_pat_[A-Za-z0-9_]{40,}'
  'glpat-[A-Za-z0-9_-]{20,}'
  'sk-ant-[A-Za-z0-9_-]{20,}'
  'sk-[A-Za-z0-9]{32,}'
  'xox[baprs]-[A-Za-z0-9-]{10,}'
  '-----BEGIN [A-Z ]*PRIVATE KEY-----'
)

for pattern in "${SECRET_PATTERNS[@]}"; do
  if grep -Eq -- "$pattern" "$FILE_PATH"; then
    echo "Possible secret written to $FILE_PATH (matched: $pattern). Remove it now and read the value from an environment variable instead." >&2
    exit 2
  fi
done

PRETTIER="${CLAUDE_PROJECT_DIR:-.}/node_modules/.bin/prettier"
if [ -x "$PRETTIER" ]; then
  "$PRETTIER" --write --ignore-unknown "$FILE_PATH" >/dev/null 2>&1 || true
fi

exit 0
