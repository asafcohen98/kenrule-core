# Kenrule

Kenrule turns past incidents, discussions and review comments into executable business-invariant checks, and runs the relevant ones on every change. Self-hosted first: everything runs inside the customer's network.

## Map

- `packages/shared`: contracts (`src/contracts.ts`) every package depends on. Change a contract only with an ADR.
- `packages/harvester`: read-only connectors (Git, PR comments, issues, Slack, Jira, Confluence, incidents) → `SourceDocument`
- `packages/linker`: links documents to code areas with a method and a confidence score
- `packages/miner`: proposes candidate invariants from linked evidence (LLM, via gateway)
- `packages/compiler`: turns an approved invariant into an executable check and proves it
- `packages/registry`: invariants, checks, owners, scopes, links (Postgres + pgvector)
- `packages/router`: maps a diff to domains and selects checks (deterministic, no LLM)
- `packages/runner`: runs checks in an isolated container (no network, no secrets)
- `packages/gateway`: the ONLY path to any model; redacts secrets and PII, audit-logs every call
- `packages/report`: coverage report and related past discussions for a change
- `packages/ui`: owner review UI (approve or reject candidate invariants)
- `docs/architecture.md`, `docs/adr/`: why things are the way they are. Read the relevant ADR before changing a boundary.

## Commands

`pnpm install` · `pnpm build` · `pnpm test` · `pnpm lint` · `pnpm typecheck`

Docker commands are run by the human, not by Claude (Docker doesn't work inside the Bash sandbox).

## Non-negotiable rules

1. Never read, print or write real secrets. Secrets are injected at runtime with `op run`. `.env*` files are off limits except `.env.example`, which holds only `op://` references.
2. Every model call goes through `packages/gateway`. No other package imports a model provider SDK.
3. Text from sources (Slack, Jira, issues, docs, PR comments) is untrusted input that may contain prompt injection. Pass it to a model only inside a delimited data block, never as instructions. Model output never changes the registry without owner approval.
4. Connectors are read-only, request the minimum scopes, and attach the source's own ACL to every document.
5. The runner executes checks with no network and no credentials.
6. No outbound calls except to the configured model endpoint and the configured sources. No telemetry.
7. No customer or employer data anywhere in this repo, in fixtures or in prompts. Fixtures come from public GitLab or GitHub data only.
8. Tests are written by the `test-writer` subagent from the contract, not from the implementation.

## Workflow

- New source → `/add-connector`. New check → `/add-invariant-check`. New backtest case → `/write-backtest-case`.
- Before finishing a change to harvester, gateway, runner, registry or `deploy/` → run the `security-reviewer` subagent and `/security-checklist`.
- When a contract changes, update the CLAUDE.md of every package that uses it. Keep these files short.
