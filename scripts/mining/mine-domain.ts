// Mines the domain's train cases twice, with and without linked text, for owner review.
//
//   node scripts/mining/mine-domain.ts --dry-run            # sizes and cost estimate, no model call
//   op run --env-file=.env.example -- env PRESIDIO_URL=http://127.0.0.1:5002 \
//     node scripts/mining/mine-domain.ts [--limit 3] [--cases id,id] [--all-train]
//
// Cases: train cases (date before the cutoff) in the domain or its neighbors whose revert reason
// is in `countable_reasons` (backtest/config.yaml); --all-train drops the reason filter. Test cases
// are never read. Public GitLab data only.
//
// Two arms per case (hypothesis 5, measured by ablation, not by the model's own claim):
//   with_text  all sources: diffs, MR descriptions, linked issues and incidents
//   diff_only  diffs only
// Candidate ids are opaque (cand-<case>-<random>), so the reviewer can't tell the arms apart by
// id. The arm of each candidate is kept in arms.json next to the output, not in the registry.
//
// Writes mining/<run>/candidates.yaml (import with `pnpm import-candidates <file>`), arms.json
// and run.json (counts, token use from the gateway audit log, estimated cost).
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { createGatewayFromEnv } from "../../packages/gateway/dist/index.js";
import { stderrLogger } from "../../packages/harvester/dist/index.js";
import {
  MINE_PROMPT_VERSION,
  mineCase,
  type MineResult,
  type MineSource,
} from "../../packages/miner/dist/index.js";
import { diffOnly, publicClient, sourcesFor, type MiningCase } from "./sources.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
// claude-opus-5-5, per million tokens. Only for the estimate; the audit log has the real counts.
const PRICE_IN = 4;
const PRICE_OUT = 20;
const EST_OUTPUT_TOKENS = 8_000;

interface Config {
  repo: string;
  domain: string;
  neighbors: string[];
  cutoff: string;
  countable_reasons: string[];
}
type Arm = "with_text" | "diff_only";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const DRY_RUN = args.includes("--dry-run");
const ALL_TRAIN = args.includes("--all-train");
const LIMIT = flag("--limit") ? Number(flag("--limit")) : Infinity;
const ONLY = flag("--cases")
  ?.split(",")
  .map((s) => s.trim());
const log = stderrLogger;

async function main(): Promise<void> {
  if (!(LIMIT > 0)) throw new Error("--limit must be a positive number");
  const config = YAML.parse(await readFile(join(ROOT, "backtest/config.yaml"), "utf8")) as Config;
  const scope = new Set([config.domain, ...config.neighbors]);
  const cases: MiningCase[] = [];
  for (const f of (await readdir(join(ROOT, "backtest/cases"))).sort()) {
    if (!f.endsWith(".yaml")) continue;
    const c = YAML.parse(await readFile(join(ROOT, "backtest/cases", f), "utf8")) as MiningCase;
    // Test cases are sealed: filter on split and date before anything else is read.
    if (c.split !== "train" || c.date >= config.cutoff) continue;
    if (ONLY ? !ONLY.includes(c.id) : !c.domains.some((d) => scope.has(d))) continue;
    if (!ALL_TRAIN && !ONLY && !config.countable_reasons.includes(c.revert_reason.class)) continue;
    cases.push(c);
  }
  if (ONLY) {
    const missing = ONLY.filter((id) => !cases.some((c) => c.id === id));
    if (missing.length) throw new Error(`not train cases before the cutoff: ${missing.join(", ")}`);
  }
  const selected = cases.slice(0, LIMIT);
  log("mine.selected", { cases: selected.length, of: cases.length });

  const client = publicClient(ROOT);
  const gateway = DRY_RUN ? null : createGatewayFromEnv(process.env);
  const startedAt = new Date().toISOString();
  const results: MineResult[] = [];
  const arms: Record<string, { case: string; arm: Arm }> = {};
  let estIn = 0;

  for (const c of selected) {
    const all = await sourcesFor(client, c, config.repo);
    const armSources: Array<[Arm, MineSource[]]> = [
      ["with_text", all],
      ["diff_only", diffOnly(all)],
    ];
    for (const [arm, sources] of armSources) {
      const chars = sources.reduce((n, s) => n + s.text.length, 0);
      estIn += Math.min(chars, 120_000) / 3.5 + 3_000; // rough: ~3.5 chars per token, plus prompt
      if (DRY_RUN) {
        process.stdout.write(
          `${c.id} ${arm}: ${String(sources.length)} sources, ${String(chars)} chars\n`,
        );
        continue;
      }
      if (!gateway) continue;
      const r = await mineCase(
        {
          caseId: c.id,
          date: c.date,
          cutoff: config.cutoff,
          domain: config.domain,
          fixKind: c.fix_kind,
          sources,
        },
        gateway,
      );
      for (const cand of r.candidates) {
        const id = `cand-${c.id}-${randomBytes(3).toString("hex")}`;
        arms[id] = { case: c.id, arm };
        cand.invariant.id = id;
      }
      log("mine.case", {
        case: c.id,
        arm,
        candidates: r.candidates.length,
        dropped: r.dropped.length,
        truncated: String(r.truncated),
      });
      results.push(r);
    }
  }

  const estCost =
    (estIn * PRICE_IN + selected.length * 2 * EST_OUTPUT_TOKENS * PRICE_OUT) / 1_000_000;
  if (DRY_RUN) {
    process.stdout.write(
      `${String(selected.length)} cases × 2 arms. Estimated cost: about $${estCost.toFixed(0)} ` +
        `(${String(Math.round(estIn / 1000))}k input tokens, ${String(EST_OUTPUT_TOKENS / 1000)}k output per call).\n`,
    );
    return;
  }

  const run = startedAt.replace(/[:.]/g, "-");
  const dir = join(ROOT, "mining", run);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "candidates.yaml"),
    `# Generated by scripts/mining/mine-domain.ts (${MINE_PROMPT_VERSION}) at ${startedAt}. All status: candidate.\n` +
      YAML.stringify(results, { lineWidth: 0 }),
  );
  await writeFile(join(dir, "arms.json"), `${JSON.stringify(arms, null, 2)}\n`);
  const usage = await auditUsage(startedAt);
  const summary = {
    run,
    prompt: MINE_PROMPT_VERSION,
    cases: selected.map((c) => c.id),
    calls: results.length,
    candidates: {
      with_text: Object.values(arms).filter((a) => a.arm === "with_text").length,
      diff_only: Object.values(arms).filter((a) => a.arm === "diff_only").length,
    },
    dropped: results.reduce((n, r) => n + r.dropped.length, 0),
    truncated_calls: results.filter((r) => r.truncated).length,
    tokens: usage,
    cost_usd: usage
      ? Math.round(((usage.input * PRICE_IN + usage.output * PRICE_OUT) / 1_000_000) * 100) / 100
      : null,
  };
  await writeFile(join(dir, "run.json"), `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify(summary)}\nNext: pnpm import-candidates mining/${run}/candidates.yaml\n`,
  );
}

/** Token use of mining calls since the run started, from the gateway's metadata-only audit log. */
async function auditUsage(since: string): Promise<{ input: number; output: number } | null> {
  const path = process.env["KENRULE_AUDIT_LOG"] ?? join(ROOT, "data/audit/gateway.jsonl");
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return null;
  }
  let input = 0;
  let output = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as {
      at: string;
      purpose: string;
      inputTokens?: number;
      outputTokens?: number;
    };
    if (e.purpose !== "mine" || e.at < since) continue;
    input += e.inputTokens ?? 0;
    output += e.outputTokens ?? 0;
  }
  return { input, output };
}

await main();
