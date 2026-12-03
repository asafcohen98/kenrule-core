import type { RedactionResult } from "../types.js";

// Patterns for credentials that commonly leak into tickets, chats and logs.
// Order matters: specific token formats first, generic key=value last.
const PATTERNS: ReadonlyArray<readonly [kind: string, re: RegExp]> = [
  [
    "private_key",
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  ],
  ["aws_access_key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ["github_token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/g],
  ["gitlab_token", /\bgl(?:pat|dt|ptt|rt|cbt|oas|soat|ffct|imt|agent)-[A-Za-z0-9_-]{20,}/g],
  ["anthropic_key", /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ["openai_key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g],
  ["slack_token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ["slack_webhook", /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/]+/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ["url_credentials", /(?<=[a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/gi],
  ["bearer", /(?<=\bBearer\s{1,8})[A-Za-z0-9._~+/=-]{16,}/g],
  // AWS secret access keys are 40 base64 chars; only redacted next to their usual names.
  [
    "aws_secret_key",
    /(?<=aws[_-]?secret[_-]?(?:access[_-]?)?key["']?\s{0,8}[:=]\s{0,8}["']?)[A-Za-z0-9/+=]{40}/gi,
  ],
  // NAME=value and "name": "value" forms, including env-style prefixes (DB_PASSWORD=,
  // X_API_KEY=, GITLAB_PRIVATE_TOKEN=). `_` is a word character, so no \b before the name.
  [
    "assignment",
    /(?<=(?<![A-Za-z0-9])(?:[A-Za-z0-9]+[_.-])*(?:password|passwd|pwd|secret|secret[_-]?access[_-]?key|api[_-]?key|access[_-]?key|access[_-]?token|auth[_-]?token|bot[_-]?token|token|client[_-]?secret|private[_-]?token)["']?\s{0,8}[:=]\s{0,8}["']?)[^\s"',;]{6,}/gi,
  ],
];

/** Replaces credentials with `[REDACTED:<kind>]`. Pure and synchronous. */
export function redactSecrets(input: string): RedactionResult {
  const counts: Record<string, number> = {};
  let text = input;
  for (const [kind, re] of PATTERNS) {
    text = text.replace(re, () => {
      counts[kind] = (counts[kind] ?? 0) + 1;
      return `[REDACTED:${kind}]`;
    });
  }
  return { text, counts };
}

export function total(counts: Record<string, number>): number {
  return Object.values(counts).reduce((a, b) => a + b, 0);
}
