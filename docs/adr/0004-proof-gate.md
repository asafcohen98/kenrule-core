# ADR 0004: A check counts only if it passes the proof gate

Status: accepted

## Decision

A generated check enters the registry only if it fails on the buggy commit of its source incident and passes on the fix commit. Both results and commits are stored in the check's `proof` field.

## Why

Checks written by a model can easily pass on everything and test nothing. The proof gate is the cheapest evidence that a check would have caught the real bug.

## Consequences

- Checks are never loosened to make them pass. A check that can't pass the gate is discarded.
- Invariants without a reproducible incident (for example, rules mined only from documentation) stay unproven and are reported separately.
