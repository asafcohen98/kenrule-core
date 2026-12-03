# linker

Links `SourceDocument`s to code (`CodeTarget`) with a `LinkMethod` and a confidence score.

Rules:
- Try methods in this order: `explicit_ref` → `time_window` → `text_anchor` → `semantic`.
- Semantic links always have confidence below 1 and are never auto-approved.
- Embeddings and model calls only through `packages/gateway`. Document text is untrusted data.
- Every link carries a short `evidence` string the owner can judge.

Tests: precision per method on the labeled sample in `test/fixtures/labeled-links.json`. Target 80%.
