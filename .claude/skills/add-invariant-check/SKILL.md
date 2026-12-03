---
description: Turns an approved invariant into an executable check and proves it with the proof gate. Use when the user asks to compile, implement or add a check for an invariant.
argument-hint: [invariant-id]
---

# Add an invariant check

1. Load the invariant from the registry. If its status isn't `approved`, stop: only owners approve invariants.
2. Read `packages/compiler/CLAUDE.md` and `docs/adr/0004-proof-gate.md`.
3. Choose the check kind:
   - `static_rule` (ast-grep or Semgrep) when the rule is about code shape, such as "every route under /billing calls requireAuth".
   - `unit` or `property` when the rule is about behavior, such as "no notification is sent after consent is withdrawn".
4. Write the check under `packages/registry/checks/<domain>/<invariant-id>/`, never next to the code under test.
5. Prove it against the invariant's source incident:
   - Check out the buggy commit: the check must fail.
   - Check out the fix commit: the check must pass.
   - Record both results and the commits in the check's `proof` field.
6. If the check passes on the buggy commit, it tests nothing. Rewrite it or discard it. Never loosen an assertion to make it pass.

## Done when

- [ ] Fails on the buggy commit, passes on the fix
- [ ] `proof` is recorded
- [ ] The check's name and message quote the invariant's statement
