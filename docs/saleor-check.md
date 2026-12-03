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
