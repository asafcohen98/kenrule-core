---
description: Adds an incident, revert or regression to the backtest set with its buggy commit, fix commit, files, domains and linked discussions. Use when harvesting incidents for the backtest or when the user names an incident to add.
argument-hint: [incident-url]
---

# Write a backtest case

Each case is one file: `backtest/cases/<id>.yaml`.

```yaml
id: gitlab-inc-12449
date: 2026-05-14            # when the incident happened
source: https://...         # incident review, revert MR or regression issue
buggy_commit: <sha>
fix_commit: <sha>
files: [path/one.rb, path/two.rb]
domains: [ci-pipelines]     # from CODEOWNERS at the buggy commit
cross_domain: false         # true if files belong to more than one domain
linked_documents: []        # SourceDocument ids, explicit refs first
notes: one line on what broke
```

Rules:
1. Public data only.
2. Verify both commits exist and that the fix touches at least one of the listed files.
3. Derive `domains` from CODEOWNERS at the buggy commit, not from today's CODEOWNERS.
4. Respect the temporal split in `backtest/config.yaml`: cases dated after `cutoff` are for testing only and must never be fed to the miner.
5. If there's no clear buggy and fix commit, don't add the case. Write it in `backtest/skipped.md` with the reason.
