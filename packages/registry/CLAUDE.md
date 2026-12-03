# registry

Stores invariants, checks, owners, scopes and links. Postgres with pgvector; during the POC, YAML files under `registry/` (ADR 0005).

Rules:
- `candidate` → `approved` or `rejected` only through the owner review API, with the approver's id and time.
- Every write is audit-logged (who, what, when). The audit log is append-only.
- Migrations are forward-only and reviewed by a human.
- Data stays inside the customer's network. No external backups configured by default.
- Parameterized queries only.

Changes here → `security-reviewer` before finishing.
