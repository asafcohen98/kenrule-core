# Research and decisions

As of 2026-12-03. Source of truth for why Kenrule exists and what it's betting on. The full Hebrew plan, with diagrams: https://claude.ai/artifact/WzQrPY8YHnS6n5MpGxVBLV

## The problem, with evidence

- **Review is the bottleneck.** LeadDev AI Code Review Report 2026 (377 engineers and leaders, sponsored by CodeRabbit): 45% name code review the single biggest delivery bottleneck; 47% let the agent that wrote the code review it; only 14% have clearly defined, consistently applied standards for reviewing AI code; 38% say review cycles slowed since AI, 25% sped up.
- **People can't keep up.** Sonar State of Code survey (1,026 developers, Nov 2026): 53% spend more time reviewing than writing (18% before AI); 76% can't verify code as fast as AI generates it; 94% don't fully trust that AI code is functionally correct.
- **Failures concentrate in business logic.** CodeRabbit analysis of 470 open-source PRs: AI-authored PRs had about 1.7x more issues; logic and correctness issues rose 75%, including business logic errors.
- **It reaches production.** Cortex: PRs per author +20% year over year, incidents per PR +23.5%. Undo: 81% of engineering leaders had an incident linked to AI coding tools in the last six months.
- **The current fix doesn't scale.** After outages in March 2026, Amazon required senior sign-off on AI-assisted changes. Analysts noted this gives back the speed gain; the real fix is machine-enforced checks earlier.
- **Context files don't solve it.** ETH Zurich (Evaluating AGENTS.md, 2026): context files don't improve task success and raise cost by over 20%; developer-written files help about 4%.
- **Practitioners (Hacker News threads):** agent-written tests mirror the code instead of checking intent; the rules that matter are "landmines" learned from incidents that live in people's heads; nobody owns verification across teams.

## Competitive landscape

| Layer | Players | What's left for Kenrule |
| --- | --- | --- |
| Tool and MCP registries | Kong MCP Registry, MintMCP, TrueFoundry, Docker | Discovery and governance of tools, not verification |
| AI code review and rules | Qodo (Rules Miner from ~1,000 merged PRs, cross-repo review, on-prem and air-gapped since 3.0), Cursor with Graphite and Bugbot, CodeRabbit, Unblocked | An LLM judges the code. No executable business invariants owned by a domain |
| Spec verification | Aviator Verify (acceptance and invariant criteria, on-prem), Tessl, TestSprite | Per-feature specs. Aviator is the closest: watch it |
| Risk-based auto-merge | MergeShield, Dash0 AutoMerge, Unblocked | They consume a risk score. Kenrule can feed them |
| Testing agents | e2e (ex-TesterArmy), Meticulous, Momentic, CodeRabbit Verify | Generate UI and flow tests, not business invariants from history |
| Formal verification | Axiom, &Truth, Harmonic, Theorem | Proofs for code, far from business rules |
| Cross-team agent coordination | AWS blog post on domain agents, Nerveplane (draft spec), AgentNexus (open source) | Concepts and small projects, no funded product found |

## Kenrule's wedge

Executable business invariants, owned per domain, mined from incidents and the discussions linked to them (Slack, Jira, Confluence, PR comments), routed to every change that touches the domain, hidden from the agent that writes the code, and accepted only after the proof gate. Self-hosted from day one.

## Decisions

- **Name:** Kenrule. kenrule.com and kenrule.dev had no registry record on 2026-12-03. Trademark not checked yet.
- **Target customers:** mature companies with long histories and many teams. Start with mid-size mature companies, which decide faster. First design partners on a TypeScript or Node stack.
- **The historical run is not the product.** It validates the POC, demos in sales ("here are the incidents we would have caught") and fills the registry on day one. The product is the forward loop: every new incident becomes a rule, every change is checked.
- **Stack:** TypeScript core, Python only as sidecar containers (ADR 0002).
- **Security:** self-hosted first (ADR 0001); the gateway is the only path to a model and source text is untrusted (ADR 0003); proof gate (ADR 0004).
- **Validation without interviews:** backtest on open source (GitLab public incident reviews, AIDev agent PRs), publish the results, measure sign-ups on a landing page.
- **Legal:** personal time and equipment only, no employer data. Read the employment contract's IP clause before publishing.

## Open questions

1. Does the backtest catch at least 40% of incidents with at most 10% false positives?
2. How often do incidents cross domains?
3. Can an owner approve an invariant in under 5 minutes?
4. Will anyone pay? Only design partners can answer this.
5. Will Aviator or Qodo move into executable, organization-level invariants first?

## Sources

- LeadDev AI Code Review Report 2026: https://venturebeat.com/ai/nearly-half-of-surveyed-engineers-and-leaders-say-the-ai-agents-that-write-their-code-also-review-it
- Sonar State of Code survey: https://thenewstack.io/?p=22843893
- CodeRabbit, AI vs human code: https://www.coderabbit.ai/blog/state-of-ai-vs-human-code-generation-report
- Undo report: https://leaddev.com/ai/ai-code-causes-real-world-production-outages
- Amazon senior sign-off: https://www.techradar.com/pro/amazon-is-making-even-senior-engineers-get-code-signed-off-following-multiple-recent-outages
- Evaluating AGENTS.md: https://arxiv.org/abs/2602.11988
- HN, "When AI writes the software, who verifies it?": https://news.ycombinator.com/item?id=47234917
- HN, "Why AI code fails differently": https://news.ycombinator.com/item?id=45901525
- Qodo governance: https://www.qodo.ai/blog/introducing-qodo-rule-system/
- Aviator Verify: https://docs.aviator.co/verify/concepts/audit-trails-and-compliance
- AWS on domain agents: https://aws.amazon.com/blogs/enterprise-strategy/most-organizations-cant-use-ai-agents-across-teams-heres-why
- AIDev dataset: https://huggingface.co/datasets/hao-li/AIDev
- GitLab incident reviews: https://gitlab.com/gitlab-com/gl-infra/production
