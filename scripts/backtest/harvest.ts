// Harvests `window_months` (backtest/config.yaml) of incidents, reverts and regression fixes from public GitLab data
// and writes one backtest case per event to backtest/cases/<id>.yaml.
//
//   pnpm build && node scripts/backtest/harvest.ts [--limit N] [--dry-run]
//
// Public data only. Runs unauthenticated unless GITLAB_TOKEN is set (read_api only).
// Responses are cached in .backtest-cache/ so re-runs are cheap and reproducible.
// Source text (titles, descriptions) is untrusted: it is parsed with fixed regexes only,
// never executed, and never sent to a model here.

import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import {
  extractRefs,
  GitLabClient,
  GitLabIncidentConnector,
  projectPath,
  stderrLogger,
  type GitLabCommit,
  type GitLabDiff,
  type GitLabMergeRequest,
} from "../../packages/harvester/dist/index.js";
import { parseCodeowners, type Codeowners } from "../../packages/router/dist/index.js";
import { cachingFetch } from "./cache-fetch.ts";
import {
  classifyFile,
  isDependencyFile,
  isFeatureFlagFile,
  isProductionFile,
  type DomainMap,
} from "./domains.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const REPO = "gitlab-org/gitlab";
const REPO_API = projectPath(REPO);

interface Config {
  repo: string;
  window_months: number;
  window_end: string;
  cutoff: string;
  incident_project: string;
  incident_labels: string[];
  max_production_files: number;
}

type FixKind = "revert" | "forward_fix";

interface Candidate {
  origin: "revert" | "regression" | "incident";
  fixMr: GitLabMergeRequest;
  /** Incident document ids that point at this event. */
  incidents: Array<{ id: string; url: string; createdAt: string }>;
}

interface BacktestCase {
  id: string;
  date: string;
  split: "train" | "test";
  source: string;
  fix_kind: FixKind;
  confidence: "high" | "medium";
  buggy_commit: string;
  fix_commit: string;
  buggy_mr: string;
  fix_mr: string;
  files: string[];
  production_files: string[];
  domains: string[];
  domain_source: "codeowners" | "codeowners+fallback" | "fallback" | "none";
  cross_domain: boolean;
  group_labels: string[];
  linked_documents: string[];
  notes: string;
}

interface Skip {
  source: string;
  reason: string;
}

const args = process.argv.slice(2);
const LIMIT = Number(args[args.indexOf("--limit") + 1]) || Infinity;
const DRY_RUN = args.includes("--dry-run");

const log = stderrLogger;
// Authenticated runs can see non-public data: they use a separate cache so a later
// unauthenticated run never serves those responses, and non-public documents are skipped.
const AUTHENTICATED = Boolean(process.env["GITLAB_TOKEN"]);
const client = new GitLabClient({
  fetch: cachingFetch(join(ROOT, AUTHENTICATED ? ".backtest-cache/http-auth" : ".backtest-cache/http")),
  logger: log,
});

async function main(): Promise<void> {
  const config = YAML.parse(await readFile(join(ROOT, "backtest/config.yaml"), "utf8")) as Config;
  const domainMap = YAML.parse(
    await readFile(join(ROOT, "backtest/domain-map.yaml"), "utf8"),
  ) as DomainMap;
  const end = new Date(`${config.window_end}T00:00:00Z`);
  const start = new Date(end);
  start.setUTCMonth(start.getUTCMonth() - config.window_months);
  const cutoff = new Date(`${config.cutoff}T00:00:00Z`);
  log("backtest.window", {
    start: start.toISOString(),
    end: end.toISOString(),
    cutoff: cutoff.toISOString(),
  });

  const skips: Skip[] = [];
  const candidates = new Map<number, Candidate>(); // keyed by fix MR iid

  // 1. Revert MRs merged in the window.
  for (const mr of await listMergedMrs(start, end, { search: "Revert", in: "title" })) {
    if (/^revert\b/i.test(mr.title.trim()))
      addCandidate(candidates, { origin: "revert", fixMr: mr, incidents: [] });
  }
  // 2. MRs labeled as regression fixes.
  for (const mr of await listMergedMrs(start, end, { labels: "regression" })) {
    if (!candidates.has(mr.iid))
      addCandidate(candidates, { origin: "regression", fixMr: mr, incidents: [] });
  }
  log("backtest.candidates", { reverts_and_regressions: candidates.size });

  // 3. Incidents caused by a software change or a feature flag, linked to gitlab-org/gitlab MRs.
  const incidentFixes = await collectIncidents(config, start, end, candidates, skips);
  log("backtest.candidates", {
    total: candidates.size,
    incident_forward_fixes: incidentFixes.length,
  });

  // 4. Map each candidate to a case.
  const cases: BacktestCase[] = [];
  const codeownersCache = new Map<string, Codeowners | null>();
  const all = [...candidates.values()].slice(0, LIMIT);
  await pool(all, 4, async (c) => {
    try {
      const r = await toCase(c, config, domainMap, cutoff, start, end, codeownersCache);
      if ("reason" in r) skips.push(r);
      else cases.push(r);
    } catch (err) {
      skips.push({
        source: c.fixMr.web_url,
        reason: `error: ${err instanceof Error ? err.name : "unknown"}`,
      });
    }
  });
  for (const f of incidentFixes.slice(0, LIMIT)) {
    try {
      const r = await incidentForwardFixCase(f, config, domainMap, cutoff, codeownersCache);
      if ("reason" in r) skips.push(r);
      else if (!cases.some((c) => c.fix_commit === r.fix_commit)) cases.push(r);
    } catch (err) {
      skips.push({
        source: f.incident.url,
        reason: `error: ${err instanceof Error ? err.name : "unknown"}`,
      });
    }
  }

  cases.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  skips.sort((a, b) => a.reason.localeCompare(b.reason) || a.source.localeCompare(b.source));
  log("backtest.result", { cases: cases.length, skipped: skips.length });
  if (DRY_RUN) {
    process.stdout.write(`${YAML.stringify(summaryData(cases, skips, config))}\n`);
    return;
  }
  await writeOutputs(cases, skips, config);
}

// ---------------------------------------------------------------------------------------------
// Candidate collection

function addCandidate(map: Map<number, Candidate>, c: Candidate): void {
  const existing = map.get(c.fixMr.iid);
  if (existing) existing.incidents.push(...c.incidents);
  else map.set(c.fixMr.iid, c);
}

async function listMergedMrs(
  start: Date,
  end: Date,
  extra: Record<string, string>,
): Promise<GitLabMergeRequest[]> {
  // Created up to a month before the window can still merge inside it.
  const createdAfter = new Date(start);
  createdAfter.setUTCMonth(createdAfter.getUTCMonth() - 1);
  const out: GitLabMergeRequest[] = [];
  let page: number | undefined = 1;
  while (page) {
    const res: { items: GitLabMergeRequest[]; nextPage?: number } =
      await client.getPage<GitLabMergeRequest>(`${REPO_API}/merge_requests`, {
        state: "merged",
        created_after: createdAfter.toISOString(),
        created_before: end.toISOString(),
        order_by: "created_at",
        sort: "asc",
        per_page: 100,
        page,
        ...extra,
      });
    out.push(...res.items.filter((m) => isWellFormedMr(m) && m.merged_at && inWindow(m.merged_at, start, end)));
    page = res.nextPage;
  }
  return out;
}

interface IncidentForwardFix {
  incident: { id: string; url: string; createdAt: string; title: string };
  buggyIid: number;
  fixMr: GitLabMergeRequest;
}

const CAUSE_RE =
  /(?:introduced|caused|regress(?:ed|ion)|broke|broken|root cause)[^.\n]{0,120}?(?:https:\/\/gitlab\.com\/gitlab-org\/gitlab\/-\/merge_requests\/(\d+)|gitlab-org\/gitlab!(\d+)|(?<![\w/])!(\d+))/gi;

/** MR iids named as the cause in untrusted text, in order of appearance. */
function causeMrIids(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(CAUSE_RE)) {
    const n = Number(m[1] ?? m[2] ?? m[3]);
    if (Number.isInteger(n) && !out.includes(n)) out.push(n);
  }
  return out;
}

async function collectIncidents(
  config: Config,
  start: Date,
  end: Date,
  candidates: Map<number, Candidate>,
  skips: Skip[],
): Promise<IncidentForwardFix[]> {
  const fixes: IncidentForwardFix[] = [];
  for (const label of config.incident_labels) {
    const connector = new GitLabIncidentConnector({
      project: config.incident_project,
      labels: `incident,${label}`,
      client,
      logger: log,
    });
    let cursor: string | undefined;
    do {
      const page = await connector.list({
        since: start.toISOString(),
        until: end.toISOString(),
        ...(cursor ? { cursor } : {}),
      });
      for (const doc of page.docs) {
        // Rule 7: public data only. Never write a non-public incident into committed files.
        if (doc.acl.visibility !== "public") {
          skips.push({ source: "(non-public incident omitted)", reason: "incident: not public" });
          continue;
        }
        const repoMrs = doc.refs.prs
          .filter((r) => r.startsWith(`${REPO}!`))
          .map((r) => Number(r.slice(REPO.length + 1)));
        if (repoMrs.length === 0) {
          skips.push({ source: doc.url, reason: "incident: no linked gitlab-org/gitlab MR" });
          continue;
        }
        const ref = { id: doc.id, url: doc.url, createdAt: doc.createdAt, title: doc.title ?? "" };
        const mrs = (await Promise.all(repoMrs.map((iid) => getMr(iid)))).filter(
          (m): m is GitLabMergeRequest => m !== null && m.merged_at !== null,
        );
        const reverts = mrs.filter((m) => /^revert\b/i.test(m.title.trim()));
        if (reverts.length > 0) {
          for (const r of reverts)
            addCandidate(candidates, { origin: "incident", fixMr: r, incidents: [ref] });
          continue;
        }
        // No revert: look for "introduced by !N" in the incident text, then the first
        // other linked MR merged after it is the forward fix.
        const named = causeMrIids(doc.text).filter((n) => repoMrs.includes(n));
        const buggy = mrs.find((m) => m.iid === named[0]);
        const fix = buggy
          ? mrs
              .filter((m) => m.iid !== buggy.iid && (m.merged_at ?? "") > (buggy.merged_at ?? ""))
              .sort((a, b) => (a.merged_at ?? "").localeCompare(b.merged_at ?? ""))[0]
          : undefined;
        if (!buggy || !fix) {
          skips.push({
            source: doc.url,
            reason: buggy
              ? "incident: cause MR named but no later linked fix MR"
              : "incident: linked MRs but no revert and no MR named as the cause",
          });
          continue;
        }
        fixes.push({ incident: ref, buggyIid: buggy.iid, fixMr: fix });
      }
      cursor = page.nextCursor;
    } while (cursor);
  }
  return fixes;
}

// ---------------------------------------------------------------------------------------------
// Case building

async function toCase(
  c: Candidate,
  config: Config,
  map: DomainMap,
  cutoff: Date,
  start: Date,
  end: Date,
  coCache: Map<string, Codeowners | null>,
): Promise<BacktestCase | Skip> {
  const fix = c.fixMr;
  const isRevert = /^revert\b/i.test(fix.title.trim());
  if (isRevert && /^revert\s+["“']?revert\b/i.test(fix.title.trim())) {
    return { source: fix.web_url, reason: "revert of a revert (re-landing a change)" };
  }
  if (c.origin !== "incident" && (!fix.merged_at || !inWindow(fix.merged_at, start, end))) {
    return { source: fix.web_url, reason: "fix merged outside the window" };
  }

  let buggy: GitLabMergeRequest | null;
  let confidence: "high" | "medium" = "high";
  let closesIssues: number[] = [];
  if (isRevert) {
    buggy = await revertedMr(fix);
    if (!buggy)
      return { source: fix.web_url, reason: "revert: could not identify the reverted MR" };
  } else {
    closesIssues = await closedIssues(fix.iid);
    const texts = [fix.description ?? ""];
    for (const iid of closesIssues) {
      const issue = await client.tryGet<{ description: string | null }>(
        `${REPO_API}/issues/${iid}`,
      );
      if (issue?.description) texts.push(issue.description);
    }
    const named = causeMrIids(texts.join("\n")).filter((n) => n !== fix.iid);
    if (named.length === 0)
      return { source: fix.web_url, reason: "regression: no MR named as the cause" };
    if (named.length > 1) confidence = "medium";
    buggy = await getMr(named[0] ?? 0);
    if (!buggy) return { source: fix.web_url, reason: "regression: cause MR not found" };
  }
  if (!buggy.merged_at) return { source: fix.web_url, reason: "buggy MR was never merged" };
  if (fix.merged_at && buggy.merged_at >= fix.merged_at) {
    return { source: fix.web_url, reason: "buggy MR merged after the fix" };
  }

  return buildCase({
    id: c.incidents[0]
      ? `gitlab-inc-${idNum(c.incidents[0].id)}`
      : `gitlab-${isRevert ? "revert" : "regression"}-${fix.iid}`,
    source: c.incidents[0]?.url ?? fix.web_url,
    date: (c.incidents[0]?.createdAt ?? fix.merged_at ?? "").slice(0, 10),
    fixKind: isRevert ? "revert" : "forward_fix",
    confidence,
    buggy,
    fix,
    linked: [...c.incidents.map((i) => i.id), ...closesIssues.map((n) => `gitlab:${REPO}#${n}`)],
    notes: `${isRevert ? "Reverted" : "Regression from"}: ${oneLine(buggy.title)}`,
    config,
    map,
    cutoff,
    coCache,
  });
}

async function incidentForwardFixCase(
  f: IncidentForwardFix,
  config: Config,
  map: DomainMap,
  cutoff: Date,
  coCache: Map<string, Codeowners | null>,
): Promise<BacktestCase | Skip> {
  const buggy = await getMr(f.buggyIid);
  if (!buggy?.merged_at) return { source: f.incident.url, reason: "incident: cause MR not merged" };
  return buildCase({
    id: `gitlab-inc-${idNum(f.incident.id)}`,
    source: f.incident.url,
    date: f.incident.createdAt.slice(0, 10),
    fixKind: "forward_fix",
    // The fix is inferred as the first linked MR merged after the cause.
    confidence: "medium",
    buggy,
    fix: f.fixMr,
    linked: [f.incident.id],
    notes: `Incident: ${oneLine(f.incident.title)}`,
    config,
    map,
    cutoff,
    coCache,
  });
}

async function buildCase(p: {
  id: string;
  source: string;
  date: string;
  fixKind: FixKind;
  confidence: "high" | "medium";
  buggy: GitLabMergeRequest;
  fix: GitLabMergeRequest;
  linked: string[];
  notes: string;
  config: Config;
  map: DomainMap;
  cutoff: Date;
  coCache: Map<string, Codeowners | null>;
}): Promise<BacktestCase | Skip> {
  const { buggy, fix } = p;
  const buggyCommit = buggy.merge_commit_sha ?? buggy.squash_commit_sha;
  const fixCommit = fix.merge_commit_sha ?? fix.squash_commit_sha;
  if (!buggyCommit || !fixCommit)
    return { source: p.source, reason: "missing merge commit for buggy or fix MR" };

  const [buggyOk, fixOk] = await Promise.all([commitExists(buggyCommit), commitExists(fixCommit)]);
  if (!buggyOk || !fixOk)
    return { source: p.source, reason: "buggy or fix commit not found in gitlab-org/gitlab" };

  const files = await mrFiles(fix.iid);
  if (files.length === 0) return { source: p.source, reason: "fix MR has no file changes" };
  const prod = files.filter((f) => isProductionFile(f) && !isDependencyFile(f));
  if (prod.length === 0) {
    if (files.some(isFeatureFlagFile))
      return { source: p.source, reason: "feature flag toggle only (no code change)" };
    if (files.some(isDependencyFile))
      return { source: p.source, reason: "dependency or version bump only" };
    return { source: p.source, reason: "tests, docs or tooling only" };
  }
  if (prod.length > p.config.max_production_files) {
    return { source: p.source, reason: `broad change (${prod.length} production files)` };
  }
  // The fix must touch at least one listed file. Listed files are the fix's own files, so
  // for forward fixes we also require overlap with the buggy MR, or record lower confidence.
  let confidence = p.confidence;
  if (p.fixKind === "forward_fix") {
    const buggyFiles = new Set(await mrFiles(buggy.iid));
    if (!files.some((f) => buggyFiles.has(f))) confidence = "medium";
  }

  const co = await codeownersAt(buggyCommit, p.coCache);
  if (!co) return { source: p.source, reason: "CODEOWNERS not readable at the buggy commit" };
  const classified = prod.map((f) => classifyFile(f, co, p.map));
  const domains = [...new Set(classified.flatMap((c) => c.domains))].sort();
  const sources = new Set(classified.filter((c) => c.domains.length > 0).map((c) => c.source));
  const domainSource =
    sources.size === 0
      ? "none"
      : sources.has("codeowners") && sources.has("fallback")
        ? "codeowners+fallback"
        : sources.has("fallback")
          ? "fallback"
          : "codeowners";

  const refs = extractRefs(fix.description ?? "", REPO);
  const linked = [
    ...p.linked,
    `gitlab:${REPO}!${buggy.iid}`,
    `gitlab:${REPO}!${fix.iid}`,
    // Incidents referenced by the fix MR (e.g. "Reverts !N for incident <url>").
    ...refs.tickets
      .filter((t) => t.startsWith(`${p.config.incident_project}#`))
      .map((t) => `gitlab:${t}`),
  ];

  return {
    id: p.id,
    date: p.date,
    split: new Date(`${p.date}T00:00:00Z`) < p.cutoff ? "train" : "test",
    source: p.source,
    fix_kind: p.fixKind,
    confidence,
    buggy_commit: buggyCommit,
    fix_commit: fixCommit,
    buggy_mr: buggy.web_url,
    fix_mr: fix.web_url,
    files,
    production_files: prod,
    domains,
    domain_source: domainSource,
    cross_domain: domains.length > 1,
    group_labels: fix.labels.filter((l) => l.startsWith("group::")).sort(),
    linked_documents: [...new Set(linked)],
    notes: p.notes,
  };
}

// ---------------------------------------------------------------------------------------------
// GitLab lookups (all GET, cached)

const mrCache = new Map<number, Promise<GitLabMergeRequest | null>>();
function getMr(iid: number): Promise<GitLabMergeRequest | null> {
  // Results are checked by isWellFormedMr before use.
  if (!Number.isInteger(iid) || iid <= 0) return Promise.resolve(null);
  let p = mrCache.get(iid);
  if (!p) {
    p = client
      .tryGet<GitLabMergeRequest>(`${REPO_API}/merge_requests/${iid}`)
      .then((mr) => (mr && isWellFormedMr(mr) ? mr : null));
    mrCache.set(iid, p);
  }
  return p;
}

const REVERT_REF_RE =
  /revert(?:s|ing|ed)?\b[^\n]{0,80}?(?:https:\/\/gitlab\.com\/gitlab-org\/gitlab\/-\/merge_requests\/(\d+)|gitlab-org\/gitlab!(\d+)|(?<![\w/])!(\d+))/i;
const REVERT_COMMIT_RE = /this reverts commit ([0-9a-f]{40})/i;

async function revertedMr(revert: GitLabMergeRequest): Promise<GitLabMergeRequest | null> {
  const desc = revert.description ?? "";
  const m = REVERT_REF_RE.exec(desc);
  const iid = m ? Number(m[1] ?? m[2] ?? m[3]) : NaN;
  if (Number.isInteger(iid) && iid !== revert.iid) {
    const mr = await getMr(iid);
    if (mr) return mr;
  }
  // "This reverts commit <sha>" in the description or in the revert MR's commit messages.
  const commits =
    (await client.tryGet<GitLabCommit[]>(`${REPO_API}/merge_requests/${revert.iid}/commits`, {
      per_page: 100,
    })) ?? [];
  for (const text of [desc, ...commits.map((c) => c.message)]) {
    const commit = REVERT_COMMIT_RE.exec(text)?.[1];
    if (!commit) continue;
    const mrs = await client.tryGet<GitLabMergeRequest[]>(
      `${REPO_API}/repository/commits/${commit}/merge_requests`,
    );
    const merged = mrs?.find((x) => x.state === "merged" && x.iid !== revert.iid);
    if (merged) return merged;
  }
  // Revert "Merge branch 'X' into 'master'": the merged MR whose source branch is X.
  const branch = /^revert\s+["“]merge branch '([^']+)' into '(?:master|main)'["”]/i.exec(
    revert.title.trim(),
  )?.[1];
  if (branch) {
    const byBranch = await client.get<GitLabMergeRequest[]>(`${REPO_API}/merge_requests`, {
      state: "merged",
      source_branch: branch,
      per_page: 20,
    });
    const hit = byBranch
      .filter((x) => x.iid !== revert.iid && (x.merged_at ?? "") < (revert.merged_at ?? ""))
      .sort((a, b) => (b.merged_at ?? "").localeCompare(a.merged_at ?? ""))[0];
    if (hit) return hit;
  }
  // Exactly one other gitlab-org/gitlab MR linked in the description ("Original MR: <url>").
  const linked = extractRefs(desc, REPO)
    .prs.filter((r) => r.startsWith(`${REPO}!`))
    .map((r) => Number(r.slice(REPO.length + 1)))
    .filter((n) => n !== revert.iid);
  if (linked.length === 1) {
    const mr = await getMr(linked[0] ?? 0);
    if (mr?.merged_at && mr.merged_at < (revert.merged_at ?? "")) return mr;
  }
  // Fall back to an exact title match: Revert "Original title".
  const title = /^revert\s+["“](.+)["”]\s*$/i.exec(revert.title.trim())?.[1];
  if (!title) return null;
  const found = await client.get<GitLabMergeRequest[]>(`${REPO_API}/merge_requests`, {
    state: "merged",
    search: title,
    in: "title",
    per_page: 20,
  });
  return (
    found
      .filter(
        (x) =>
          x.title.trim() === title &&
          x.iid !== revert.iid &&
          (x.merged_at ?? "") < (revert.merged_at ?? ""),
      )
      .sort((a, b) => (b.merged_at ?? "").localeCompare(a.merged_at ?? ""))[0] ?? null
  );
}

async function closedIssues(iid: number): Promise<number[]> {
  const issues = await client.tryGet<Array<{ iid: number; project_id: number }>>(
    `${REPO_API}/merge_requests/${iid}/closes_issues`,
  );
  return (issues ?? []).map((i) => i.iid);
}

const filesCache = new Map<number, Promise<string[]>>();
function mrFiles(iid: number): Promise<string[]> {
  let p = filesCache.get(iid);
  if (!p) {
    p = (async () => {
      const out = new Set<string>();
      let page: number | undefined = 1;
      while (page) {
        const res: { items: GitLabDiff[]; nextPage?: number } = await client.getPage<GitLabDiff>(
          `${REPO_API}/merge_requests/${iid}/diffs`,
          { per_page: 100, page },
        );
        for (const d of res.items) {
          out.add(d.new_path);
          if (d.old_path !== d.new_path) out.add(d.old_path);
        }
        page = res.nextPage;
      }
      return [...out].sort();
    })();
    filesCache.set(iid, p);
  }
  return p;
}

async function commitExists(sha: string): Promise<boolean> {
  if (!/^[0-9a-f]{40}$/.test(sha)) return false;
  return (await client.tryGet<GitLabCommit>(`${REPO_API}/repository/commits/${sha}`)) !== null;
}

async function codeownersAt(
  sha: string,
  cache: Map<string, Codeowners | null>,
): Promise<Codeowners | null> {
  if (!cache.has(sha)) {
    const text = await client.tryGetText(
      `${REPO_API}/repository/files/${encodeURIComponent(".gitlab/CODEOWNERS")}/raw`,
      {
        ref: sha,
      },
    );
    cache.set(sha, text === null ? null : parseCodeowners(text));
  }
  return cache.get(sha) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Output

function summaryData(cases: BacktestCase[], skips: Skip[], config: Config) {
  const perDomain: Record<
    string,
    { cases: number; train: number; test: number; cross: number; high: number }
  > = {};
  for (const c of cases) {
    for (const d of c.domains.length > 0 ? c.domains : ["(none)"]) {
      const e = (perDomain[d] ??= { cases: 0, train: 0, test: 0, cross: 0, high: 0 });
      e.cases += 1;
      e[c.split] += 1;
      if (c.cross_domain) e.cross += 1;
      if (c.confidence === "high") e.high += 1;
    }
  }
  const withDomain = cases.filter((c) => c.domains.length > 0);
  const cross = withDomain.filter((c) => c.cross_domain).length;
  const skipReasons: Record<string, number> = {};
  for (const s of skips)
    skipReasons[s.reason.replace(/\(\d+ production files\)/, "(N files)")] =
      (skipReasons[s.reason.replace(/\(\d+ production files\)/, "(N files)")] ?? 0) + 1;
  return {
    window_end: config.window_end,
    cutoff: config.cutoff,
    cases: cases.length,
    by_origin: count(cases.map((c) => c.id.split("-")[1] ?? "")),
    by_fix_kind: count(cases.map((c) => c.fix_kind)),
    by_split: count(cases.map((c) => c.split)),
    by_confidence: count(cases.map((c) => c.confidence)),
    by_domain_source: count(cases.map((c) => c.domain_source)),
    cross_domain: {
      cases_with_domain: withDomain.length,
      cross_domain: cross,
      share: withDomain.length ? round(cross / withDomain.length) : 0,
    },
    per_domain: Object.fromEntries(
      Object.entries(perDomain).sort((a, b) => b[1].cases - a[1].cases),
    ),
    skipped: skips.length,
    skip_reasons: skipReasons,
  };
}

async function writeOutputs(cases: BacktestCase[], skips: Skip[], config: Config): Promise<void> {
  const dir = join(ROOT, "backtest/cases");
  await mkdir(dir, { recursive: true });
  // Generated files only: remove previous generated cases so the set matches this run.
  for (const f of await readdir(dir))
    if (/^gitlab-(revert|regression|inc)-\d+\.yaml$/.test(f)) await rm(join(dir, f));
  for (const c of cases) {
    if (!/^gitlab-(revert|regression|inc)-\d+$/.test(c.id)) throw new Error("Refusing to write a case with an unexpected id");
    await writeFile(
      join(dir, `${c.id}.yaml`),
      `# Generated by scripts/backtest/harvest.ts from public GitLab data.\n${YAML.stringify(c, { lineWidth: 0 })}`,
    );
  }
  await writeFile(
    join(ROOT, "backtest/skipped.md"),
    [
      "# Skipped events",
      "",
      "Generated by `scripts/backtest/harvest.ts`. Events without a clear buggy and fix commit, or that aren't a targeted code change.",
      "",
      "| Source | Reason |",
      "| --- | --- |",
      ...skips.map((s) => `| ${s.source} | ${s.reason} |`),
      "",
    ].join("\n"),
  );
  await writeFile(
    join(ROOT, "backtest/summary.yaml"),
    `# Generated by scripts/backtest/harvest.ts. Input to the domain recommendation.\n${YAML.stringify(summaryData(cases, skips, config))}`,
  );
}

// ---------------------------------------------------------------------------------------------
// Helpers

/** API values go into request paths and file names: check their shape first. */
function isWellFormedMr(m: GitLabMergeRequest): boolean {
  const sha = (x: string | null): boolean => x === null || /^[0-9a-f]{40}$/.test(x);
  return (
    Number.isInteger(m.iid) &&
    m.iid > 0 &&
    sha(m.merge_commit_sha) &&
    sha(m.squash_commit_sha) &&
    typeof m.web_url === "string" &&
    m.web_url.startsWith(`https://gitlab.com/${REPO}/-/merge_requests/`)
  );
}

function inWindow(iso: string, start: Date, end: Date): boolean {
  const t = new Date(iso).getTime();
  return t >= start.getTime() && t < end.getTime();
}

function idNum(docId: string): string {
  return /#(\d+)$/.exec(docId)?.[1] ?? docId.replace(/\W+/g, "-");
}

/** Untrusted titles: single line, no markup characters that could break YAML or Markdown tables. */
function oneLine(s: string): string {
  return s
    .replace(/[\r\n|`<>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

function count(xs: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[x] = (out[x] ?? 0) + 1;
  return out;
}

function round(x: number): number {
  return Math.round(x * 1000) / 1000;
}

async function pool<T>(items: T[], size: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length) {
        const item = items[i++];
        if (item !== undefined) await fn(item);
      }
    }),
  );
}

await main();
