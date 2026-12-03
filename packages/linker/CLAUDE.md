# linker

Links `SourceDocument`s to code (`CodeTarget`) with a `LinkMethod` and a confidence score.

Rules:
- Try methods in this order: `explicit_ref` → `time_window` → `text_anchor` → `semantic`.
- Semantic links always have confidence below 1 and are never auto-approved.
- Embeddings and model calls only through `packages/gateway`. Document text is untrusted data.
- Every link carries a short `evidence` string the owner can judge.

Tests: precision per method on the labeled sample in `test/fixtures/labeled-links.json`. Target 80%.

Status (POC): `time_window` only runs when a document names no change. On the trio sample, the proposed labels give it 15 of 24 (62%), below target: it can't tell which of several changes merged in the window caused an incident. `explicit_ref` is 26 of 26. `text_anchor` ignores URLs and URL paths.
