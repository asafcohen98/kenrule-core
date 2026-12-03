# POC plan

Condensed from the Hebrew plan (https://claude.ai/artifact/WzQrPY8YHnS6n5MpGxVBLV). Six weeks of POC on open source, then a six-week scaled-down POV with a design partner.

## Hypotheses

| #   | Hypothesis                                                                                                    | Target                                 | Stop if                                            |
| --- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------------------------------------------------- |
| 1   | Mining: incidents, reverts and review comments of one domain yield 15 to 25 invariants an owner would approve | 60%+ of candidates approved            | Under 30%                                          |
| 2   | Value: checks from those invariants fail on the changes that caused incidents                                 | 40%+ caught                            | Under 30%                                          |
| 3   | Noise: checks rarely fire on good changes                                                                     | 10% or less of 200 good MRs            | Over 25%                                           |
| 4   | Cross-domain: incidents often touch more than one domain                                                      | 25%+ of incidents                      | Under 10% (drop routing, keep per-domain registry) |
| 5   | Linking: text linked to code adds invariants the diff alone wouldn't                                          | A third or more of approved invariants | Under 10%                                          |

Also measured: link precision (80%+ on a 50-link sample), owner approval time (5 minutes or less), clean install from an empty machine with no outbound network in local mode (30 minutes or less).

Temporal split: mine only from incidents before the cutoff date, test only on incidents after it.

Since week 2 (ADR 0006), hypothesis 2 is measured on Saleor: every countable fix after the cutoff, in any domain (17 cases after the hand check). Hypothesis 1 is measured on Saleor's `checkout-pricing`.

## Scope

In: one repo, one main domain and two neighbors; historical backtest; shadow runs on good MRs; CLI and GitHub Action; self-hosted from day one, including a local model.

Out (version 2): real-time shadow agent inside a developer session; agent-to-agent negotiation; full UI; per-user permissions in reports; actual auto-merge.

## Data

- GitLab public incident reviews (gitlab-com/gl-infra/production), linked to the MRs that caused and fixed them.
- GitLab monorepo (gitlab-org/gitlab): code, CODEOWNERS, MR history, reverts, review comments, issues, epics, and the public handbook (stands in for Confluence).
- AIDev (Hugging Face): agent-authored PRs, for a stretch test on agent code.
- Fallback with heavier business logic: Saleor or ERPNext.

Pick a domain with business rules (for example merge request approval rules), since many GitLab incidents are infrastructure.

## Weeks 1 to 6

**Week 1: data and skeleton.** Local deployment (Docker Compose, Postgres with pgvector, gateway with an API provider and a local model). Secret redaction and audit log. Pick the domain and neighbors. Uniform connector interface. First connectors: incident reviews, issues and epics, MR discussions, handbook. Pull 12 months of reverts and regression MRs. Map each event to buggy commit, fix commit, files and domains. Measure hypothesis 4. Confirm the domain's tests run locally.
Output: 30+ backtest cases. Gate: under 20 cases, or tests won't run → switch to Saleor.

**Week 2: linking and mining.** Linker with four methods (explicit reference, time window, text anchors, semantic) and a confidence per link; measure precision on 50 links. Miner proposes invariants from event, diff, review comments and linked text; record whether linked text contributed (hypothesis 5). Deduplicate and rank. Registry format in YAML. Write the approval criteria first, then act as owner. Measure approval rate and time.
Output: registry with 15 to 25 approved invariants.
Carry-over from week 1, first: put the backtest harvest behind a small code-host interface (list reverts and fixes, get commits, diffs and files at a commit, read CODEOWNERS), with GitLab as the first implementation. The harvest output must stay identical. Then GitHub (or Saleor) is one new adapter plus a config file. About half a day.

**Week 3: compile to checks.** Compiler writes a unit, property or static check per invariant. Proof gate: fails on the buggy commit, passes on the fix, or it's discarded. Checks run in a container with no network and no secrets, stored apart from the code the agent writes.
Output: 10+ proven checks.

**Week 4: routing and full backtest.** Router maps a diff to domains via CODEOWNERS and imports and selects checks. GitHub Action runs them and reports coverage. Backtest all events after the cutoff.
Gate: under 30% caught → stop or change direction.

**Week 5: shadow runs, noise and connectors.** Run on 200 recent good MRs; measure false positives; fix or drop noisy checks. Slack and Confluence connectors on the same interface, tested on a demo workspace. Add past discussions to the coverage report. Stretch: one AIDev repo with many agent PRs.

**Week 6: analysis and publishing.** Report: catch rate, noise, owner time, cross-domain share, three concrete examples. Post and landing page. Decide: continue, change direction, or stop.

## Weeks 7 to 12: scaled-down POV

One container the customer runs inside their network. It reads Git, Slack and Jira, mines and links, and outputs a report: which incidents from the last 12 months would have been caught, and which business rules come out of them. Read-only, one run, no CI access, no code changes, model of the customer's choice.

- Weeks 7 and 8: GitHub App with read-only scopes; Slack app and Jira read access with tokens in the customer's vault; one-command install and install docs.
- Weeks 9 and 10: run checks on a general TypeScript and Node stack (Jest or Vitest); automatic backtest report with the source of every finding; owner approval UI.
- Weeks 11 and 12: short security document (what's read, what's stored, what never leaves); install, run and a results meeting with the domain owner.

Design partner criteria: TypeScript or Node stack (so the founder can judge generated tests and debug the build), GitHub, Slack and Jira, 12+ months of history and documented incidents, a platform team or domain owner willing to spend an hour on the results.

Success: the customer confirms at least three incidents in the report would have been prevented, and agrees to shadow runs on live PRs.

Start recruiting design partners right after publishing in week 6: security reviews at mature companies take weeks.

## Demand validation without interviews

- Post: "We backtested X GitLab incidents: Y% would have been caught", with three concrete examples. Show HN, LinkedIn, platform engineering communities.
- English landing page with a waitlist that asks for role and company size.
- Open-source the backtest CLI so any team can run it on their repo.

Targets within 30 days of publishing (assumptions): 30 sign-ups from Platform, DevEx or VP Engineering roles; 5 inbound requests to run on their code; 3 companies with 500+ developers on the list.

## Budget

Under $500 in cash: tokens $100 to $300, GPU time for the local model a few tens of dollars (or an existing machine), CI free on a public repo, domain and landing page up to $50. The real cost is about 10 hours a week for six weeks.

## Risks

- GitLab's test environment is heavy (Rails, Postgres, Redis): prefer static rules and targeted tests; switch to Saleor if it doesn't run by mid-week 3.
- Incidents too infrastructure-heavy: pick a domain with business rules, add reverts and regression MRs.
- Backtest leakage: strict temporal split for incidents and linked discussions.
- Local model too weak: run the backtest with both local and cloud models and report the gap.
- Wrong links feed wrong rules: semantic links carry a confidence and the owner sees the source before approving.
- Founder is both owner and evaluator: written approval criteria, and a second developer reviews a sample if possible.
- IP: personal time and equipment only; read the contract's IP clause before publishing.
