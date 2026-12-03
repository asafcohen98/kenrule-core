# What happens to the test promised after an incident

Generated 2026-12-03 by `scripts/research/actions-report.ts` from public data (GitLab 2026-12-03, Mozilla Bugzilla 2026-12-03). Counts only; rerun the fetch to refresh.

## Findings

1. **When a fix ships without its test, the test usually never comes.** Mozilla: of 1370 fixed bugs marked "test owed", 53% still owe it after at least a year (median wait 4.3 years). Tests that do land, land within days (median 1).
2. **Incident reviews rarely ask for a test at all.** GitLab: 130 of 3090 corrective actions (4%) are about tests. Most are monitoring, process and code changes.
3. **A disciplined team does close the test items it files.** GitLab's product repository: 58 of 73 test items (79%) closed with a merged MR. The gap there is in what gets asked for, not in follow-through.

Together: the rule an incident taught is turned into a test only if someone files it as one and does it in the same few days. Otherwise it lives only in the incident write-up.

## Mozilla: fixed bugs where the test was left for later

Firefox's tracker marks a fixed bug `in-testsuite?` when the fix lands without its test and the test is still owed. `+` means the test landed; `-` means the team decided no test is needed. These are all fixed bugs (2019–2025) whose flag was set to `?` at some point.

Bugs fixed at least a year ago, so each one had time to get its test:

| Year filed | Bugs | Test landed | ...within 30 days | Still owed | Not needed |
| ---------- | ---- | ----------- | ----------------- | ---------- | ---------- |
| 2019 | 311 | 162 (52%) | 146 | 125 (40%) | 24 |
| 2020 | 285 | 136 (48%) | 128 | 136 (48%) | 12 |
| 2021 | 177 | 80 (45%) | 73 | 87 (49%) | 8 |
| 2022 | 174 | 51 (29%) | 43 | 115 (66%) | 8 |
| 2023 | 192 | 71 (37%) | 55 | 120 (63%) | 1 |
| 2024 | 155 | 51 (33%) | 38 | 100 (65%) | 3 |
| 2025 | 76 | 33 (43%) | 30 | 42 (55%) | 1 |
| **All** | **1370** | **584 (43%)** | **513** | **725 (53%)** | **57** |

- When the test does land, it lands fast: median 1 days after the fix; 88% within 30 days, 2% after six months.
- When it doesn't land within a month or two, it mostly never does: the 725 still-owed tests have waited a median 4.3 years.
- Bugs fixed in the last year (59) are left out above; 40 of them still owe a test.

## GitLab: corrective actions from incident reviews

GitLab.com files each follow-up from an incident review as an issue labeled `corrective action`. 3090 such issues (298 moved issues counted once), 2017–2026. Kinds come from the title (`scripts/research/action-items.ts`).

"Closed with MR" means a merged merge request closes or mentions the issue: the only outcome with evidence of work in the tracker. Infrastructure changes often land in other repositories, so "closed, no evidence" means unknown, not undone. "Cancelled" is won't do, duplicate, obsolete, or closed by the triage bot as stale.

### All projects

| Kind | Items | Open | Open > 1 year | Closed with MR | Cancelled | Closed, no evidence | Median days to close |
| ---- | ----- | ---- | ------------- | -------------- | --------- | ------------------- | -------------------- |
| test | 130 | 11 (8%) | 3 | 82 (63%) | 5 (4%) | 32 (25%) | 20.5 |
| monitoring | 586 | 56 (10%) | 9 | 283 (48%) | 61 (10%) | 186 (32%) | 44 |
| docs_process | 255 | 23 (9%) | 5 | 138 (54%) | 27 (11%) | 67 (26%) | 35 |
| other | 2119 | 176 (8%) | 45 | 899 (42%) | 214 (10%) | 830 (39%) | 25 |

### The product repository only (gitlab-org/gitlab)

Code changes here link their merge request, so "closed with MR" is a fair measure of done.

| Kind | Items | Open | Open > 1 year | Closed with MR | Cancelled | Closed, no evidence | Median days to close |
| ---- | ----- | ---- | ------------- | -------------- | --------- | ------------------- | -------------------- |
| test | 73 | 3 (4%) | 2 | 58 (79%) | 1 (1%) | 11 (15%) | 15 |
| monitoring | 40 | 4 (10%) | 1 | 22 (55%) | 4 (10%) | 10 (25%) | 101.5 |
| docs_process | 29 | 2 (7%) | 1 | 23 (79%) | 0 (0%) | 4 (14%) | 89 |
| other | 376 | 17 (5%) | 7 | 289 (77%) | 18 (5%) | 52 (14%) | 36 |

Infrastructure projects: 2572 items, of which 57 are test items.

## Caveats

- Kinds are a keyword classifier over titles, not a reading of each issue. A code fix often ships with a test its title doesn't mention, so the test share counts tests asked for, not tests written.
- Mozilla's flag is set by people; some tests land without the flag being updated, so "still owed" is an upper bound. Mozilla is a browser, not a business application; it is here because it is the one large public tracker that records "the test is owed" as data.
- GitLab's related merge requests only include those that reference the issue; work done without a reference counts as "no evidence".
