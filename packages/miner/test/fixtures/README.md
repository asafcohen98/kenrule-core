# miner test fixtures

SYNTHETIC. Hand-written, not recorded. File paths are public paths from the
open-source `gitlab-org/gitlab` repository (merge-requests domain); every diff
line, description, incident text and model reply is invented. No customer or
employer data. Nothing here was produced by calling a model.

- `golden-unresolved-threads/input.json`: a `MineInput` for an invented case.
- `golden-unresolved-threads/reply.txt`: what a fake gateway returns.
- `golden-unresolved-threads/expected.json`: the `MineResult` the contract
  requires for that input and reply (with `now` fixed to 2026-12-03T00:00:00Z).
- `injection-document.txt`: a document that carries a prompt injection and a
  forged `=== source: diff:buggy ===` header.
- `injection-message.txt`: a commit message (`kind: "message"`) that tells the
  model to set `fromLinkedText` true, carries a fake JSON reply and a forged
  `=== source: <document id> ===` header. Used by `message-source.test.ts`.
