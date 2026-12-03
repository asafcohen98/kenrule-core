// 3-case mining probe: does the miner produce rules an owner would approve?
//
//   node scripts/probe/mine-probe.ts --dry-run          # fetch and size the inputs, no model call
//   op run --env-file=.env.example -- node scripts/probe/mine-probe.ts
//
// Train cases only (the miner refuses anything on or after the cutoff). Public GitLab data only:
// the GitLab client runs without a token even if GITLAB_TOKEN is set. Writes probe/ (candidates
// and a short report). Model calls go through the gateway, which redacts and audit-logs them.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { createGatewayFromEnv } from "../../packages/gateway/dist/index.js";
import { GitLabClient, projectPath, stderrLogger } from "../../packages/harvester/dist/index.js";
import {
  MINE_PROMPT_VERSION,
  mineCase,
  type MineResult,
  type MineSource,
} from "../../packages/miner/dist/index.js";
import { cachingFetch } from "../backtest/cache-fetch.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
// Train cases where the revert reason shows a user-facing rule broke (docs/revert-reasons.md).
const DEFAULT_CASES = ["gitlab-revert-195998", "gitlab-revert-215092", "gitlab-revert-208492"];
const MAX_DIFF_FILES = 60;

interface Config {
  repo: string;
  domain: string;
  cutoff: string;
}
interface Case {
  id: string;
  date: string;
  split: string;
  fix_kind: string;
  buggy_mr: string;
  fix_mr: string;
  linked_documents: string[];
  notes: string;
}
interface Mr {
  iid: number;
  title: string;
  description: string | null;
}
interface Diff {
  old_path: string;
  new_path: string;
  diff?: string;
}
interface Issue {
  title: string;
  description: string | null;
  confidential?: boolean;
}

const args = process.argv.slice(2);
const DRY_RUN = args.includes("--dry-run");
const caseArg = args[args.indexOf("--cases") + 1];
const CASES =
  args.includes("--cases") && caseArg ? caseArg.split(",").map((s) => s.trim()) : DEFAULT_CASES;
const log = stderrLogger;
// Explicitly no token: the probe reads public data only, whatever the environment holds.
const client = new GitLabClient({
  token: undefined,
  fetch: cachingFetch(join(ROOT, ".backtest-cache/http")),
  logger: log,
});

async function main(): Promise<void> {
  const config = YAML.parse(await readFile(join(ROOT, "backtest/config.yaml"), "utf8")) as Config;
  const gateway = DRY_RUN ? null : createGatewayFromEnv(process.env);
  const results: Array<{ c: Case; sources: MineSource[]; result: MineResult | null }> = [];

  for (const id of CASES) {
    if (!/^gitlab-(revert|regression|inc)-\d+$/.test(id)) throw new Error(`Bad case id: ${id}`);
    const c = YAML.parse(
      await readFile(join(ROOT, "backtest/cases", `${id}.yaml`), "utf8"),
    ) as Case;
    if (c.split !== "train" || c.date >= config.cutoff)
      throw new Error(`${id} is not a train case`);
    const sources = await sourcesFor(c, config.repo);
    log("probe.sources", {
      case: c.id,
      sources: sources.length,
      chars: sources.reduce((n, s) => n + s.text.length, 0),
    });
    if (!gateway) {
      results.push({ c, sources, result: null });
      continue;
    }
    const result = await mineCase(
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
    log("probe.mined", {
      case: c.id,
      candidates: result.candidates.length,
      dropped: result.dropped.length,
      truncated: String(result.truncated),
    });
    results.push({ c, sources, result });
  }
  await writeOutputs(results);
}

async function sourcesFor(c: Case, repo: string): Promise<MineSource[]> {
  const api = projectPath(repo);
  const buggyIid = mrIid(c.buggy_mr, repo);
  const fixIid = mrIid(c.fix_mr, repo);
  const out: MineSource[] = [];
  const buggy = await client.get<Mr>(`${api}/merge_requests/${String(buggyIid)}`);
  const fix = await client.get<Mr>(`${api}/merge_requests/${String(fixIid)}`);
  out.push({
    id: "diff:buggy",
    kind: "diff",
    label: "diff of the change that broke it",
    text: await mrDiff(api, buggyIid),
  });
  // A revert's diff is the buggy diff inverted; only forward fixes add new information.
  if (c.fix_kind !== "revert") {
    out.push({
      id: "diff:fix",
      kind: "diff",
      label: "diff of the fix",
      text: await mrDiff(api, fixIid),
    });
  }
  out.push(mrDoc(repo, buggy, "description of the change that broke it"));
  out.push(
    mrDoc(
      repo,
      fix,
      c.fix_kind === "revert" ? "description of the revert" : "description of the fix",
    ),
  );
  for (const docId of c.linked_documents) {
    const m = /^gitlab:([\w.-]+(?:\/[\w.-]+)+)#(\d+)$/.exec(docId);
    if (!m?.[1] || !m[2]) continue;
    const issue = await client.tryGet<Issue>(`${projectPath(m[1])}/issues/${m[2]}`);
    if (!issue || issue.confidential === true) continue; // public only
    out.push({
      id: docId,
      kind: "document",
      label: m[1] === repo ? "issue" : "incident or issue",
      text: `${issue.title}\n\n${issue.description ?? ""}`,
    });
  }
  return out;
}

function mrDoc(repo: string, mr: Mr, label: string): MineSource {
  return {
    id: `gitlab:${repo}!${String(mr.iid)}`,
    kind: "document",
    label,
    text: `${mr.title}\n\n${mr.description ?? ""}`,
  };
}

async function mrDiff(api: string, iid: number): Promise<string> {
  const parts: string[] = [];
  let page: number | undefined = 1;
  let files = 0;
  while (page && files < MAX_DIFF_FILES) {
    const res: { items: Diff[]; nextPage?: number } = await client.getPage<Diff>(
      `${api}/merge_requests/${String(iid)}/diffs`,
      { per_page: 100, page },
    );
    for (const d of res.items) {
      if (files++ >= MAX_DIFF_FILES) break;
      parts.push(`--- a/${d.old_path}\n+++ b/${d.new_path}\n${d.diff ?? ""}`);
    }
    page = res.nextPage;
  }
  return parts.join("\n");
}

function mrIid(url: string, repo: string): number {
  const prefix = `https://gitlab.com/${repo}/-/merge_requests/`;
  const n = Number(url.startsWith(prefix) ? url.slice(prefix.length) : NaN);
  if (!Number.isInteger(n) || n <= 0) throw new Error("Unexpected MR URL in case file");
  return n;
}

async function writeOutputs(
  results: Array<{ c: Case; sources: MineSource[]; result: MineResult | null }>,
): Promise<void> {
  if (DRY_RUN) {
    for (const { c, sources } of results) {
      process.stdout.write(`${c.id}: ${c.notes}\n`);
      for (const s of sources)
        process.stdout.write(`  ${s.id} (${s.label}): ${String(s.text.length)} chars\n`);
    }
    return;
  }
  const dir = join(ROOT, "probe");
  await mkdir(dir, { recursive: true });
  const at = new Date().toISOString();
  await writeFile(
    join(dir, "candidates.yaml"),
    `# Generated by scripts/probe/mine-probe.ts (${MINE_PROMPT_VERSION}) at ${at}. All status: candidate.\n` +
      YAML.stringify(
        results.map((r) => r.result),
        { lineWidth: 0 },
      ),
  );
  const lines = [
    "# Mining probe",
    "",
    `Generated ${at} with prompt ${MINE_PROMPT_VERSION}. For each candidate, decide against \`docs/approval-criteria.md\`: would you approve it?`,
    "",
  ];
  for (const { c, result } of results) {
    if (!result) continue;
    lines.push(`## ${c.id}: ${c.notes}`, "", `Source: ${c.fix_mr} (call ${result.callId})`, "");
    if (result.truncated) lines.push("_Input was truncated to fit the budget._", "");
    if (result.candidates.length === 0) lines.push("No candidates.", "");
    for (const cand of result.candidates) {
      lines.push(
        `### ${cand.invariant.id}`,
        "",
        `**Rule:** ${cand.invariant.statement}`,
        "",
        `- Check kind: ${cand.checkKind}`,
        `- Scope: ${cand.invariant.scope.paths.map((p) => `\`${p}\``).join(", ")}`,
        `- From linked text: ${cand.invariant.fromLinkedText ? "yes" : "no"}`,
        `- Why: ${cand.rationale}`,
        "- Evidence:",
        ...cand.evidence.map((e) => `  - ${e.source}: "${e.quote.replace(/\s+/g, " ")}"`),
        "- Your decision: approve / edit / reject (reason: )",
        "",
      );
    }
    for (const d of result.dropped)
      lines.push(`- Dropped candidate ${String(d.index)}: ${d.reason}`);
    lines.push("");
  }
  await writeFile(join(dir, "report.md"), lines.join("\n"));
  process.stdout.write(`Wrote probe/report.md and probe/candidates.yaml\n`);
}

await main();
