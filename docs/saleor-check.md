# Saleor as the backtest repo: first check

As of 2026-12-03. A quick look at whether Saleor (public, github.com/saleor/saleor) gives more business-rule cases than GitLab. Source: commit titles on `main`, 2024-12-01 to 2026-12-01 (git history only; no issues or PR comments were read). Classified by keywords, not by hand, so the counts are rough.

**What its fixes look like.** 197 commits start with "fix" in 24 months, and only 7 are reverts. Saleor fixes forward, with a test: 63 of the 74 rule-like fixes change a test file in the same commit. The titles mostly name a user-facing rule:

- "Fix permission check for attributeUpdate and attributeDelete mutations"
- "Fixes incorrect gift card balances after covering the full order total"
- "Fix duplicate checkout line created by concurrent adds of the same variant"
- "disallow running confirmAccount on disabled accounts"

**Rough counts, after dropping build, CI, CVE, migration and performance fixes:**

| Domain                 | Rule-like fixes (24 months) |
| ---------------------- | --------------------------- |
| checkout & pricing     | 39                          |
| catalogue & attributes | 22                          |
| accounts & permissions | 17                          |
| orders & fulfilment    | 15                          |

About 70% of all fixes are before the 2026-04-01 cutoff, so **checkout & pricing alone may give roughly 27 train and 12 test cases**, against 13 and 5 for GitLab's trio (`docs/revert-reasons.md`). Checkout plus orders could give about 40 test cases.

**Why it may suit Kenrule better:**

- **Forward fixes with tests.** The proof gate is simpler: the check must fail on the fix's parent and pass on the fix. The fix's own test is a reference to compare our check with.
- **Clear business rules** (prices, discounts, gift cards, stock, permissions) in one Python/Django codebase, with tests that run without a GitLab-sized setup.

**What's unknown:**

- These are keyword counts on titles. The real number needs reading each fix, as was done for GitLab.
- Linked text: issues and PR discussions need the GitHub API. Commit messages alone are thin for hypothesis 5.
- Running Saleor's tests locally needs Postgres (Docker, run by you).

**Next step if you choose Saleor:** a GitHub code host adapter (the `CodeHost` interface from the week-2 refactor), a harvest of fix commits for one domain, and a hand classification like GitLab's.

## After the harvest (same day)

`scripts/backtest/harvest-fixes.ts` reads Saleor's history through git, with a GitHub code host (`scripts/backtest/hosts/github.ts`). A case is a fix that changes both code and a test; the buggy state is the fix's parent commit. Output: `backtest/saleor/`.

- **118 cases.** Rule labels (not yet checked by hand): 96 `user_rule`, 13 other, 7 performance, 2 build.
- **Plenty to learn from, a thin exam.** At the 2026-04-01 cutoff there are 75 countable train cases but 21 test cases. Checkout plus orders holds 41 train and only 5 test cases. Saleor lands about 8 fixes a month, so 8 months after the cutoff, split over five domains, leaves each domain with a handful.
- **The first estimate was too high:** it assumed the exam share of the whole window, not of one domain.

| Cutoff     | Repo-wide train / test | Checkout + orders train / test |
| ---------- | ---------------------- | ------------------------------ |
| 2026-04-01 | 75 / 21                | 41 / 5                         |
| 2026-01-01 | 65 / 31                | 39 / 7                         |
| 2025-12-01 | 62 / 34                | 36 / 10                        |
| 2025-10-01 | 50 / 46                | 28 / 18                        |

**Moving the cutoff earlier has a cost:** the model's training data runs to mid-2026, so a fix from before then may be something it has seen. Test cases after the cutoff are only clean if they are also after the model's training data.

**Options:**

1. **Exam over the whole repo** at the current cutoff: 21 test cases, from any domain. Learning still happens per domain. Most honest; the exam is broader than "one domain".
2. **Earlier cutoff** (2025-12-01): 10 exam cases in checkout plus orders, but some may be in the model's training data.
3. **Both repos:** GitLab's 5 plus Saleor's 21 gives 26 exam cases across two codebases.

All counts use rule labels; a hand check (like GitLab's) comes next and will lower them.

## Hand check (same day)

All 118 titles were read by hand (`backtest/saleor/fix-reasons.yaml`, 20 overrides; not yet confirmed by you). Crashes, refactors, telemetry and vague titles ("Fix issues") no longer count. **Countable: 59 train and 17 test cases.** The exam (ADR 0006) is those 17. Learning has 25 cases in checkout-pricing, 19 in catalogue and 18 in orders.
