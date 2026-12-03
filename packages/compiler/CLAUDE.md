# compiler

Turns an approved invariant into an executable `Check` and proves it.

Rules:
- Proof gate (ADR 0004): a check counts only if it fails on the buggy commit and passes on the fix commit. If it passes on both, discard it.
- Never weaken a check to make it pass.
- Prefer static rules (ast-grep or Semgrep) when the invariant is about code shape; use unit or property tests when it's about behavior.
- Write checks to `packages/registry/checks/<domain>/<invariant-id>/`, never next to the code under test.
- Model calls only through `packages/gateway`.

Use `/add-invariant-check`.
