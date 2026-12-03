#!/usr/bin/env bash
# PreToolUse (Edit|Write): blocks edits to secret files and to security configuration.
# Exit 2 = block the tool call; stderr is shown to Claude.
set -euo pipefail

INPUT=$(cat)
FILE_PATH=$(printf '%s' "$INPUT" | jq -r '.tool_input.file_path // empty')
FILE_PATH="${FILE_PATH//\\//}"
[ -z "$FILE_PATH" ] && exit 0

BASENAME=$(basename "$FILE_PATH")
case "$BASENAME" in
  .env.example)
    exit 0
    ;;
  .env|.env.*|*.pem|*.key|id_rsa*|id_ed25519*)
    echo "Blocked: $FILE_PATH looks like a secret file. Secrets are injected at runtime with 'op run' and never written to disk." >&2
    exit 2
    ;;
esac

PROTECTED=(".claude/settings.json" ".claude/hooks/" ".githooks/" ".devcontainer/" "pnpm-lock.yaml")
for pattern in "${PROTECTED[@]}"; do
  if [[ "$FILE_PATH" == *"$pattern"* ]]; then
    echo "Blocked: $FILE_PATH is security configuration or a lockfile. Ask the human to change it (lockfiles change through pnpm commands)." >&2
    exit 2
  fi
done

exit 0
