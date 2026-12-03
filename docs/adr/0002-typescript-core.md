# ADR 0002: TypeScript core, Python only as sidecar containers

Status: accepted

## Decision

All packages are TypeScript on Node 22, in a pnpm workspace. Tools that exist only in Python (Presidio for PII, Hugging Face datasets for AIDev) run as separate containers called over HTTP, or as one-off data-prep scripts outside `packages/`.

## Why

The founder works in TypeScript and must be able to review and own every line an agent writes. The TypeScript ecosystem covers connectors (Slack, Atlassian, Octokit, gitbeaker), the MCP SDK and ast-grep bindings.

## Consequences

- First design partners should run TypeScript or Node, so generated checks can be judged and debugged quickly.
- Rust only if a measured hot path needs it.
