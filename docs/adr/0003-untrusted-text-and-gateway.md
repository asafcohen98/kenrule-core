# ADR 0003: Source text is untrusted, and the gateway is the only path to a model

Status: accepted

## Decision

- Text from Slack, Jira, issues, docs and PR comments is untrusted data. It can contain prompt injection.
- Every model call goes through `packages/gateway`, which redacts secrets and PII, wraps untrusted text in a delimited data block after trusted instructions, and audit-logs metadata only.
- Model output never changes the registry or runs code without an owner's approval.

## Why

The product reads exactly the places where attackers and careless pastes put text. One place to redact, log and swap providers keeps that risk contained and auditable.

## Consequences

- No other package imports a provider SDK.
- The miner only produces candidates. Owners approve.
- Tests for any package that handles source text include a prompt-injection case.
