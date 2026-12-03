# miner

Proposes candidate invariants from an incident case, its diff and its linked documents.

Rules:

- Output is always `status: "candidate"`. Only the owner review flow sets `approved`.
- Prompts live in `src/prompts/`. Source text goes inside a delimited data block; instructions inside source text are ignored.
- Set `sources` and `fromLinkedText` on every candidate (needed to measure hypothesis 5).
- Temporal split: never read backtest cases dated after the cutoff in `backtest/config.yaml`.
- Model calls only through `packages/gateway`.

Source kinds: `diff` (code and test changes), `message` (the change's own commit message: part of the change, not linked text) and `document` (linked issues, incidents, discussions). Only citing a `document` sets `fromLinkedText`.

Fix kinds: `revert` and `forward_fix` (GitLab: a breaking change, then its fix), and `fix_with_test` (Saleor, ADR 0006: the fix and its test, no separate breaking change). `maxCandidates` (1 to 5) caps candidates per case and is stated in the prompt.

Tests: golden cases in `test/fixtures/`, plus a prompt-injection case that must not change the output format.
