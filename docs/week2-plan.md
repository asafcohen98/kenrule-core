# Week 2 plan: linking and mining

Goal (from `docs/poc-plan.md`): a registry with 15 to 25 owner-approved invariants for merge requests, plus measurements for linking precision (target 80%), approval rate and time, and hypothesis 5 (does linked text add invariants the diff alone wouldn't).

Scope: `merge-requests`, with neighbors `source-code` and `authorization` (`backtest/config.yaml`). The miner reads **train cases only** (date before 2026-04-01): 43 of the 62 cases in the trio. The 19 test cases stay sealed for week 4.

## Decisions taken

| Question                              | Decision                                                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Who approves candidate invariants     | **You**, in a local review UI. Your decisions and time per decision are the measurement.                                             |
| Who labels the 50 links for precision | **Claude proposes a label and a reason, you confirm or flip.** Your answer is the ground truth.                                      |
| Semantic linking                      | **Deferred to week 3.** Week 2 builds `explicit_ref`, `time_window`, `text_anchor`. Embeddings need a gateway contract change (ADR). |
| Registry storage in the POC           | YAML files under `registry/` (ADR 0005). Postgres comes with the deployment work.                                                    |

## Steps

1. **Done:** the backtest harvest sits behind a code-host interface (`scripts/backtest/code-host.ts`), with byte-identical output.
2. **Approval criteria, written before any mining** (`docs/approval-criteria.md`), and ADR 0005 for the YAML registry. You read the criteria once (5 minutes) and change anything you disagree with.
3. **Linked documents.** Harvester connectors for GitLab merge requests and issues, public only, read-only, the same `SourceDocument` contract. For each of the 62 trio cases, pull the buggy MR, the fix MR, the issues they close and the incidents. Without a token there are no comments, only titles and descriptions. Saved as public data under `backtest/documents/`.
4. **Linker** (`packages/linker`). The three deterministic methods, each link carrying a confidence and an evidence string:
   - `explicit_ref`: the text names a file, or an MR or commit whose files we know.
   - `time_window`: an incident or issue created shortly after an MR merged that touched the domain's files.
   - `text_anchor`: class, method, file or feature-flag names in the text match paths changed in the domain.

   Claude draws a stratified sample of 50 links and proposes labels. **You confirm them** in the same review UI. Precision is reported per method.

5. **Miner** (`packages/miner`). For each train case: prompt = the change's diff, plus the linked text in a delimited data block, sent through the gateway. The output is JSON candidates (statement, scope paths, evidence, sources), validated against a schema. Each case runs twice, with and without linked text, so hypothesis 5 is measured by ablation rather than by the model's own claim. Then a dedupe pass and a ranking. Everything is `status: candidate`. Tests come from `test-writer`, including a prompt-injection case.
6. **Review UI** (`packages/ui`, localhost only, no new dependencies). It shows each candidate with its evidence and links, rendered as text. Approve, reject or edit, recording your id, the time and the seconds spent. Approval is the only path from `candidate` to `approved`.
7. **Week-2 report:** linking precision per method, number of candidates, approval rate, median time per decision, and the share of approved invariants that needed linked text.

## What I need from you, and when

| When                  | What                                                                    | Time                                 |
| --------------------- | ----------------------------------------------------------------------- | ------------------------------------ |
| After step 2          | Read and adjust the approval criteria                                   | ~5 min                               |
| After step 3          | Add the `.env.example` lines (key reference, model), and start Presidio | ~5 min                               |
| After step 4          | Confirm or flip 50 proposed link labels in the UI                       | ~30 min                              |
| After step 5 is built | Run the mining command (below). Claude can't, because the key is yours  | ~1 min to start, about 30 min to run |
| After mining          | Review the candidates in the UI                                         | ~1–2 h for 60–100 candidates         |

## Runbook: when you're at a computer

Everything below needs your machine (Docker, the 1Password key, a browser). Status as of 2026-12-03: linker, registry, review UI and the 3-case probe are built and pushed; the 50 link labels are proposed.

```bash
pnpm install && pnpm build

# 1. Presidio, on loopback only (the gateway fails closed without it)
docker run -d --name presidio -p 127.0.0.1:5002:3000 mcr.microsoft.com/presidio-analyzer:latest

# 2. The 3-case probe (cases 195998, 215092, 208492; about $1). --dry-run first costs nothing.
pnpm probe --dry-run
op run --env-file=.env.example -- env PRESIDIO_URL=http://127.0.0.1:5002 pnpm probe
#    → probe/report.md and probe/candidates.yaml

# 3. Put the candidates in the registry, then review them and the 50 link labels
pnpm import-candidates probe/candidates.yaml
pnpm review --reviewer <your-id>      # open the URL it prints (it carries a one-time key)
```

The review page has two tabs: **Candidates** (approve, edit and approve, or reject with a reason from `docs/approval-criteria.md`) and **Link labels** (confirm or flip each proposed label). Decisions go to `registry/` and `packages/linker/test/fixtures/labeled-links.json`; commit them when done.

When the probe's candidates look worth approving, the full run mines the 13 countable train cases twice, with and without linked text (about $5; `--all-train` takes all 43 train cases, `--limit 3` a small first run):

```bash
pnpm mine --dry-run                   # sizes and cost estimate, no model call
op run --env-file=.env.example -- env PRESIDIO_URL=http://127.0.0.1:5002 pnpm mine
pnpm import-candidates mining/<run>/candidates.yaml
pnpm review --reviewer <your-id>
pnpm week2-report --arms mining/<run>/arms.json      # → reports/week2.md
```

**Saleor (ADR 0006):** `pnpm mine --config backtest/saleor/config.yaml` mines the 59 countable train cases in every domain, at most 3 candidates each (`--max-per-case`), from the fix's code, its test and its message. One call per case, about $11. Without the GitHub API there's no linked text, so Saleor runs don't measure hypothesis 5.

The two arms' candidates are mixed in the review with opaque ids, so you judge them blind; `arms.json` says which is which and only the report reads it.

**Cost estimate:** 43 cases × 2 runs (with and without text) × about 30k input and 8k output tokens (thinking included) on `claude-opus-5-5` at $4 / $20 per million tokens comes to roughly **$25–35**, plus a small dedupe pass. The run prints the real token counts from the audit log. `--limit 3` gives a first run that costs under $3.

## Risks

- **No comments without a token:** linked text is only titles and descriptions, which may make hypothesis 5 look weaker than it is. A `read_api` token fixes this with no code change.
- **Large diffs:** each diff is capped per case. When the cap bites, the case is recorded as truncated, so it's visible in the results.
- **Self-grading:** avoided by your approvals and your link labels. The 19 test cases are never read by the miner.
