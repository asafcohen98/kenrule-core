# ADR 0006: Saleor backtest with a repo-wide exam

Status: accepted (2026-12-03)

## Context

GitLab gives 13 train and 5 test cases in the chosen domain set, because most GitLab reverts are build, CI or deployment problems (`docs/revert-reasons.md`). Saleor fixes forward with a test, and most fixes name a business rule: 75 train and 21 test cases at the 2026-04-01 cutoff (`docs/saleor-check.md`). But any single Saleor domain has at most 5 test cases. Moving the cutoff earlier adds test cases that may be in the model's training data, which runs to mid-2026.

## Decision

- Saleor is the backtest repo for hypothesis 2. Cases come from `scripts/backtest/harvest-fixes.ts` into `backtest/saleor/`. The cutoff stays 2026-04-01.
- **The exam is repo-wide:** every countable test case, from any domain. Hypothesis 2 is "checks from approved invariants fail on the buggy state of Saleor's post-cutoff fixes".
- Mining covers every domain's train cases, so a test case in any domain can be caught. Hypothesis 1 (15 to 25 approved invariants) stays per domain, measured on `checkout-pricing`, the domain with the most train cases.
- The GitLab work stays: the 3-case probe tests whether mining yields rules an owner would approve, which doesn't depend on the repo.

## Consequences

- The exam is broader than one domain, so a catch rate says "across a codebase", not "within a domain". The report states this.
- Mining all 75 train cases costs more (about $25 to $30 with both ablation arms) and gives the owner more candidates to review. To keep review time bounded, the ablation (with and without linked text) runs on `checkout-pricing` only; other domains run the with-text arm only.
- Test labels are rule labels until checked by hand, as for GitLab. The hand check comes before the exam.
- Saleor's tests need Postgres, run by the owner in Docker.
