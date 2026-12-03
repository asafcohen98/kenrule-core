# ADR 0005: YAML files as the registry during the POC

Status: accepted

## Decision

- Until the deployment work (Postgres with pgvector, per `packages/registry/CLAUDE.md`), the registry is YAML files under `registry/`: one file per invariant, and an append-only `registry/audit.jsonl` of every write (who, what, when).
- The file shape is the `Invariant` contract from `packages/shared/src/contracts.ts`, unchanged. Review decisions add metadata in a separate `registry/reviews.jsonl` (reviewer, decision, reason, edited or not, seconds spent).
- `candidate` → `approved` or `rejected` only through the owner review flow in `packages/ui`, which records the approver's id and time. The miner writes candidates only.

## Why

Weeks 2 to 4 need a registry that a human can read in a diff and that tests can create in a temp directory, before any database is deployed. Data in the POC is public GitLab data only, so plain files carry no extra risk.

## Consequences

- The registry package reads and writes through one module, so it can swap to Postgres without callers changing.
- No contract change. When Postgres lands, a migration imports the YAML files and the audit log.
- Customer deployments never use the YAML store.

## Addendum (2026-12-03)

The files are pretty-printed JSON, which is valid YAML, so the registry package needs no YAML dependency. The owner chose to keep JSON for the POC. Switching to YAML syntax later changes only `packages/registry/src/store.ts`.
