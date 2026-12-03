# Why were the trio's changes reverted?

As of 2026-12-03. Found while preparing the 3-case mining probe. The first three cases picked by title (216806, 175038, 178201) had all been reverted for build or test reasons: FOSS broken, flaky tests, QA on staging. None was reverted because a business rule broke for users. So I read the author's stated reason (the "Purpose of revert" section of the fix MR) for all 62 cases in merge-requests, source-code and authorization, and classified each by hand.

| Reason class                                                                     | Train (43) | Test (19) |
| -------------------------------------------------------------------------------- | ---------- | --------- |
| **A. A user-facing rule broke** (wrong permission, wrong merge or API behavior)  | 6          | 4         |
| B. Production incident, nature not stated in the MR (the incident issue may say) | 9          | 4         |
| C. Build, CI, flaky tests, QA or staging only                                    | 6          | 1         |
| D. Performance                                                                   | 2          | 0         |
| E. UI or visual                                                                  | 4          | 0         |
| F. Product decision or not a bug (logging removed, dependent revert, backport)   | 6          | 4         |
| G. No reason given in the MR                                                     | 10         | 5         |
| Other (breaking change for self-managed)                                         | 0          | 1         |

**Class A, train:**

- 195998: merging through the API failed while a pipeline was running
- 202830: deletion rule caused accumulating resources
- 206554: SAML re-auth broke the MR API
- 208492: custom roles and protected branches dependency
- 210742: the approve quick action posted many comments
- 215092: removed permission checks led to customer security concerns

**Class A, test:**

- 266468: AI governance setting gating
- 231253: a permission change stopped runners pulling images
- 245754: API status code contract
- 255026: replying to diff discussions broke

## What it means

- **Clear business-rule cases are about a quarter of the trio:** 10 of 62. Class B (12 cases) may add more once the incident text is read; the public incident issues are readable without a token.
- **Class C cases are misleading for the proof gate.** In 216806 the "buggy" MR was itself a _fix_ for a merge rule, reverted only because it broke the FOSS build. A check for that rule would fail on the revert and pass on the "buggy" commit, the reverse of what the backtest assumes. These cases should be excluded.
- **Hypothesis 2 is thin on GitLab:** the sealed test set has 4 clear business-rule cases, perhaps 7 with class B. "40% caught" would mean 2 or 3 cases.

## Now in every case

Every case in `backtest/cases/` has a `revert_reason` (class, source, basis):

- **Manual labels:** 62 of the 63 trio cases use the labels in `backtest/revert-reasons.yaml`. Claude set them; you haven't confirmed them yet. The trio grew from 62 to 63 when a harvest bug was fixed: one incident that led to two reverts had written both cases to the same file. The recovered case, gitlab-revert-180090, keeps its rule label.
- **Rule labels:** the other cases use the ordered rules in `scripts/backtest/reasons.ts`, which read the fix MR's "Purpose of revert" section.
- **How good the rules are:** they agree with the manual labels on 50 of 62 (81%), and the misses are mostly borderline cases.
- **Countable cases:** `countable_reasons` in `backtest/config.yaml` (`user_rule`, `incident`) selects the cases that count for hypotheses 1 and 2. `backtest/summary.yaml` reports them overall (`countable_cases`) and per domain (`per_domain_countable`).

## Options

1. **Done:** a `revert_reason` class on every case (above). Still to do: read the incident issue for class B cases to split them into rule breaks and others.
2. **Widen the domain set** beyond the trio, keeping only A and B cases, to grow the test set.
3. **Saleor,** whose bug fixes are mostly forward fixes with issues describing user-visible behavior. This needs checking the same way before switching.

The 3-case probe now uses class-A train cases: 195998, 215092 and 208492.
