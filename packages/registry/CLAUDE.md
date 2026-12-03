# registry

Stores invariants, checks, owners, scopes and links. Postgres with pgvector; during the POC, YAML files under `registry/` (ADR 0005).

Rules:

- `candidate` → `approved` or `rejected` only through the owner review API, with the approver's id and time.
- Every write is audit-logged (who, what, when). The audit log is append-only.
- Migrations are forward-only and reviewed by a human.
- Data stays inside the customer's network. No external backups configured by default.
- Parameterized queries only.

POC store (`src/store.ts`, `FileRegistry`): `registry/invariants/<id>.yaml` (the `Invariant` contract), `registry/context/<id>.yaml` (evidence, rationale, links for the owner), append-only `registry/audit.jsonl` and `registry/reviews.jsonl`. Files are pretty-printed JSON, which is valid YAML, so the package needs no YAML dependency. `addCandidate` validates the full shape and never overwrites; `review` is the only status change. Writes are serialized per registry instance (one process writes at a time), and audit and review records are written before the file they describe. `LinkLabelFile` records the owner's link-label confirmations, audit first.

Changes here → `security-reviewer` before finishing.
