// Classifies a forward fix by its title, for repos whose fixes ship without a revert template
// (Saleor). Same classes as reasons.ts. Titles are untrusted text: only matched, never obeyed.
import type { RevertReason } from "./reasons.ts";

const RULES: ReadonlyArray<readonly [RevertReason["class"], string, RegExp]> = [
  [
    "build_ci",
    "build, CI, release, tooling or tests only",
    /\b(?:ci|cicd|workflows?|devcontainer|release|pre-commit|ruff|lint|mypy|docker|container images?|readme|license|build|dependenc(?:y|ies)|flaky|typing|type hints?)\b/i,
  ],
  [
    "performance",
    "performance, locking or memory",
    /deadlock|\block(?:s|ing)?\b|\bmemory\b|\bslow|performance|n\+1|over-fetching|\bscan\b|timeout|circuit breaker/i,
  ],
  [
    "not_a_bug",
    "wording, logging or dead code",
    /\btypo|wording|\blogs?\b|logging|dead ?code|unused|markup|deprecat|docstring|changelog/i,
  ],
  ["other", "security advisory (title doesn't say what broke)", /\bcve-\d{4}-\d+/i],
  ["other", "migration", /\bmigrations?\b/i],
  [
    "other",
    "crash or error handling, not a business rule",
    /\bcrash|typeerror|keyerror|attributeerror|valueerror|\b500\b|error handling|unhandled|exception/i,
  ],
];

export function classifyFix(title: string): RevertReason {
  const t = title.replace(/\(#\d+\)/g, " ");
  for (const [cls, basis, re] of RULES)
    if (re.test(t)) return { class: cls, source: "rule", basis };
  return { class: "user_rule", source: "rule", basis: "fix with a test that names behavior" };
}
