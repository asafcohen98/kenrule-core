// Harvests `window_months` (backtest/config.yaml) of incidents, reverts and regression fixes from a code host's public data (adapter per host in hosts/)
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
  GitLabClient,
  GitLabIncidentConnector,
  projectPath,
  stderrLogger,
} from "../../packages/harvester/dist/index.js";
import { parseCodeowners, type Codeowners } from "../../packages/router/dist/index.js";
import type { ChangeRequest, CodeHost } from "./code-host.ts";
import {
  classifyIncident,
  classifyReason,
  REASON_CLASSES,
  type ReasonClass,
  type RevertReason,
} from "./reasons.ts";
import { GitLabCodeHost } from "./hosts/gitlab.ts";
import { cachingFetch } from "./cache-fetch.ts";
import {
  classifyFile,
  isDependencyFile,
  isFeatureFlagFile,
  isProductionFile,
  type DomainMap,
} from "./domains.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
interface Config {
  code_host: string;
  repo: string;
  window_months: number;
  window_end: string;
  cutoff: string;
  incident_project: string;
  incident_labels: string[];
  max_production_files: number;
  /** Reason classes that count as evidence a business rule broke. */
  countable_reasons: ReasonClass[];
}

type FixKind = "revert" | "forward_fix";

interface Candidate {
  origin: "revert" | "regression" | "incident";
  fixMr: ChangeRequest;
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
  revert_reason: RevertReason;
  /** What the rules alone would say, kept to measure them against manual labels. */
  revert_reason_rule: ReasonClass;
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
const gitlabClient = new GitLabClient({
  fetch: cachingFetch(
    join(ROOT, AUTHENTICATED ? ".backtest-cache/http-auth" : ".backtest-cache/http"),
  ),
  logger: log,
});
let host: CodeHost;
let manualReasons = new Map<string, { class: ReasonClass; note: string }>();
/** How many candidate fixes each incident points at; an incident id names a case only if one. */
const fixesPerIncident = new Map<string, number>();

function makeHost(config: Config): CodeHost {
  switch (config.code_host) {
    case "gitlab":
      return new GitLabCodeHost({ repo: config.repo, client: gitlabClient });
    default:
      throw new Error(`Unknown code_host "${config.code_host}" (expected gitlab)`);
  }
}

async function main(): Promise<void> {
  const config = YAML.parse(await readFile(join(ROOT, "backtest/config.yaml"), "utf8")) as Config;
  const domainMap = YAML.parse(
    await readFile(join(ROOT, "backtest/domain-map.yaml"), "utf8"),
  ) as DomainMap;
  host = makeHost(config);
  manualReasons = await loadManualReasons();
  for (const r of config.countable_reasons)
    if (!REASON_CLASSES.includes(r)) throw new Error(`Unknown countable reason "${r}"`);
  if (!/^[a-z]+$/.test(host.idPrefix))
    throw new Error("Code host idPrefix must be lowercase letters");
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
  for (const mr of await host.listMergedChanges(start, end, { titleContains: "Revert" })) {
    if (/^revert\b/i.test(mr.title.trim()))
      addCandidate(candidates, { origin: "revert", fixMr: mr, incidents: [] });
  }
  // 2. MRs labeled as regression fixes.
  for (const mr of await host.listMergedChanges(start, end, { label: "regression" })) {
    if (!candidates.has(mr.number))
      addCandidate(candidates, { origin: "regression", fixMr: mr, incidents: [] });
  }
  log("backtest.candidates", { reverts_and_regressions: candidates.size });

  // 3. Incidents caused by a software change or a feature flag, linked to changes in the repo.
  const incidentFixes = await collectIncidents(config, start, end, candidates, skips);
  for (const c of candidates.values())
    for (const i of c.incidents) fixesPerIncident.set(i.id, (fixesPerIncident.get(i.id) ?? 0) + 1);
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
        source: c.fixMr.url,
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

  // Ids name files: a repeat would silently overwrite a case, so keep the first and skip the rest.
  const seen = new Set<string>();
  for (const c of [...cases]) {
    if (!seen.has(c.id)) {
      seen.add(c.id);
      continue;
    }
    cases.splice(cases.indexOf(c), 1);
    skips.push({ source: c.source, reason: "duplicate case id (same incident as another case)" });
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
  const existing = map.get(c.fixMr.number);
  if (existing) existing.incidents.push(...c.incidents);
  else map.set(c.fixMr.number, c);
}

interface IncidentForwardFix {
  incident: { id: string; url: string; createdAt: string; title: string };
  buggyIid: number;
  fixMr: ChangeRequest;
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
      client: gitlabClient,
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
          .map((r) => host.changeNumberFromRef(r))
          .filter((n): n is number => n !== null);
        if (repoMrs.length === 0) {
          skips.push({ source: doc.url, reason: `incident: no linked ${host.repo} MR` });
          continue;
        }
        const ref = { id: doc.id, url: doc.url, createdAt: doc.createdAt, title: doc.title ?? "" };
        const mrs = (await Promise.all(repoMrs.map((n) => host.getChange(n)))).filter(
          (m): m is ChangeRequest => m !== null && m.mergedAt !== null,
        );
        const reverts = mrs.filter((m) => /^revert\b/i.test(m.title.trim()));
        if (reverts.length > 0) {
          for (const r of reverts)
            addCandidate(candidates, { origin: "incident", fixMr: r, incidents: [ref] });
          continue;
        }
        // No revert: look for "introduced by !N" in the incident text, then the first
        // other linked MR merged after it is the forward fix.
        const named = host.causeChangeNumbers(doc.text).filter((n) => repoMrs.includes(n));
        const buggy = mrs.find((m) => m.number === named[0]);
        const fix = buggy
          ? mrs
              .filter(
                (m) => m.number !== buggy.number && (m.mergedAt ?? "") > (buggy.mergedAt ?? ""),
              )
              .sort((a, b) => (a.mergedAt ?? "").localeCompare(b.mergedAt ?? ""))[0]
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
        fixes.push({ incident: ref, buggyIid: buggy.number, fixMr: fix });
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
    return { source: fix.url, reason: "revert of a revert (re-landing a change)" };
  }
  if (c.origin !== "incident" && (!fix.mergedAt || !inWindow(fix.mergedAt, start, end))) {
    return { source: fix.url, reason: "fix merged outside the window" };
  }

  let buggy: ChangeRequest | null;
  let confidence: "high" | "medium" = "high";
  let closesIssues: number[] = [];
  if (isRevert) {
    buggy = await host.revertedChange(fix);
    if (!buggy) return { source: fix.url, reason: "revert: could not identify the reverted MR" };
  } else {
    closesIssues = await host.closedIssues(fix.number);
    const texts = [fix.description];
    for (const n of closesIssues) {
      const description = await host.issueDescription(n);
      if (description) texts.push(description);
    }
    const named = host.causeChangeNumbers(texts.join("\n")).filter((n) => n !== fix.number);
    if (named.length === 0)
      return { source: fix.url, reason: "regression: no MR named as the cause" };
    if (named.length > 1) confidence = "medium";
    buggy = await host.getChange(named[0] ?? 0);
    if (!buggy) return { source: fix.url, reason: "regression: cause MR not found" };
  }
  if (!buggy.mergedAt) return { source: fix.url, reason: "buggy MR was never merged" };
  if (fix.mergedAt && buggy.mergedAt >= fix.mergedAt) {
    return { source: fix.url, reason: "buggy MR merged after the fix" };
  }

  return buildCase({
    id:
      c.incidents[0] && fixesPerIncident.get(c.incidents[0].id) === 1
        ? `${host.idPrefix}-inc-${idNum(c.incidents[0].id)}`
        : `${host.idPrefix}-${isRevert ? "revert" : "regression"}-${fix.number}`,
    source: c.incidents[0]?.url ?? fix.url,
    date: (c.incidents[0]?.createdAt ?? fix.mergedAt ?? "").slice(0, 10),
    fixKind: isRevert ? "revert" : "forward_fix",
    confidence,
    buggy,
    fix,
    linked: [...c.incidents.map((i) => i.id), ...closesIssues.map((n) => host.issueId(n))],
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
  const buggy = await host.getChange(f.buggyIid);
  if (!buggy?.mergedAt) return { source: f.incident.url, reason: "incident: cause MR not merged" };
  return buildCase({
    id: `${host.idPrefix}-inc-${idNum(f.incident.id)}`,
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
  buggy: ChangeRequest;
  fix: ChangeRequest;
  linked: string[];
  notes: string;
  config: Config;
  map: DomainMap;
  cutoff: Date;
  coCache: Map<string, Codeowners | null>;
}): Promise<BacktestCase | Skip> {
  const { buggy, fix } = p;
  const buggyCommit = buggy.landedCommit;
  const fixCommit = fix.landedCommit;
  if (!buggyCommit || !fixCommit)
    return { source: p.source, reason: "missing merge commit for buggy or fix MR" };

  const [buggyOk, fixOk] = await Promise.all([
    host.commitExists(buggyCommit),
    host.commitExists(fixCommit),
  ]);
  if (!buggyOk || !fixOk)
    return { source: p.source, reason: `buggy or fix commit not found in ${host.repo}` };

  const files = await host.changedFiles(fix.number);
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
    const buggyFiles = new Set(await host.changedFiles(buggy.number));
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

  let ruleReason = classifyReason({
    description: fix.description,
    fromIncident: p.id.startsWith(`${host.idPrefix}-inc-`),
  });
  const manual = manualReasons.get(p.id);
  const incidentPrefix = `${host.idPrefix}:${p.config.incident_project}#`;
  const linked = [
    ...p.linked,
    host.changeId(buggy.number),
    host.changeId(fix.number),
    // Incidents referenced by the fix MR (e.g. "Reverts !N for incident <url>").
    ...host.ticketIds(fix.description).filter((t) => t.startsWith(incidentPrefix)),
  ];

  // An "incident" reason says little; the public incident issue usually says what broke.
  const incidentDoc = [...new Set(linked)].find((d) => d.startsWith(incidentPrefix));
  if (ruleReason.class === "incident" && incidentDoc) {
    const n = Number(incidentDoc.slice(incidentPrefix.length));
    const issue =
      Number.isInteger(n) && n > 0 ? await incidentIssue(p.config.incident_project, n) : null;
    if (issue) ruleReason = classifyIncident(issue.title, issue.description ?? "");
  }

  return {
    id: p.id,
    date: p.date,
    split: new Date(`${p.date}T00:00:00Z`) < p.cutoff ? "train" : "test",
    source: p.source,
    fix_kind: p.fixKind,
    confidence,
    buggy_commit: buggyCommit,
    fix_commit: fixCommit,
    buggy_mr: buggy.url,
    fix_mr: fix.url,
    files,
    production_files: prod,
    domains,
    domain_source: domainSource,
    cross_domain: domains.length > 1,
    group_labels: fix.labels.filter((l) => l.startsWith("group::")).sort(),
    linked_documents: [...new Set(linked)],
    revert_reason: manual
      ? { class: manual.class, source: "manual", basis: manual.note }
      : ruleReason,
    revert_reason_rule: ruleReason.class,
    notes: p.notes,
  };
}

// ---------------------------------------------------------------------------------------------
// CODEOWNERS (parsed once per buggy commit)

async function codeownersAt(
  sha: string,
  cache: Map<string, Codeowners | null>,
): Promise<Codeowners | null> {
  if (!cache.has(sha)) {
    const text = await host.codeownersAt(sha);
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
  const countable = (c: BacktestCase): boolean =>
    config.countable_reasons.includes(c.revert_reason.class);
  const perDomainCountable: Record<string, { cases: number; train: number; test: number }> = {};
  for (const c of cases.filter(countable))
    for (const d of c.domains.length > 0 ? c.domains : ["(none)"]) {
      const e = (perDomainCountable[d] ??= { cases: 0, train: 0, test: 0 });
      e.cases += 1;
      e[c.split] += 1;
    }
  const manual = cases.filter((c) => c.revert_reason.source === "manual");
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
    by_revert_reason: count(cases.map((c) => c.revert_reason.class)),
    countable_reasons: config.countable_reasons,
    countable_cases: count(cases.filter(countable).map((c) => c.split)),
    revert_reason_rules_vs_manual: {
      labeled: manual.length,
      agree: manual.filter((c) => c.revert_reason_rule === c.revert_reason.class).length,
    },
    cross_domain: {
      cases_with_domain: withDomain.length,
      cross_domain: cross,
      share: withDomain.length ? round(cross / withDomain.length) : 0,
    },
    per_domain: Object.fromEntries(
      Object.entries(perDomain).sort((a, b) => b[1].cases - a[1].cases),
    ),
    per_domain_countable: Object.fromEntries(
      Object.entries(perDomainCountable).sort((a, b) => b[1].cases - a[1].cases),
    ),
    skipped: skips.length,
    skip_reasons: skipReasons,
  };
}

async function writeOutputs(cases: BacktestCase[], skips: Skip[], config: Config): Promise<void> {
  const dir = join(ROOT, "backtest/cases");
  await mkdir(dir, { recursive: true });
  // Generated files only: remove previous generated cases so the set matches this run.
  const idRe = new RegExp(`^${host.idPrefix}-(revert|regression|inc)-\\d+$`);
  for (const f of await readdir(dir))
    if (f.endsWith(".yaml") && idRe.test(f.slice(0, -5))) await rm(join(dir, f));
  for (const c of cases) {
    if (!idRe.test(c.id)) throw new Error("Refusing to write a case with an unexpected id");
    await writeFile(
      join(dir, `${c.id}.yaml`),
      `# Generated by scripts/backtest/harvest.ts from public ${host.displayName} data.\n${YAML.stringify(c, { lineWidth: 0 })}`,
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

async function loadManualReasons(): Promise<Map<string, { class: ReasonClass; note: string }>> {
  const raw = YAML.parse(await readFile(join(ROOT, "backtest/revert-reasons.yaml"), "utf8")) as {
    labels?: Record<string, { class: string; note?: string }>;
  };
  const out = new Map<string, { class: ReasonClass; note: string }>();
  for (const [id, v] of Object.entries(raw.labels ?? {})) {
    const cls = REASON_CLASSES.find((c) => c === v.class);
    if (!cls) throw new Error(`revert-reasons.yaml: unknown class for ${id}`);
    out.set(id, { class: cls, note: v.note ?? "" });
  }
  return out;
}

/** A public, non-confidential incident issue, or null. Unauthenticated runs only see public ones. */
async function incidentIssue(
  project: string,
  n: number,
): Promise<{ title: string; description: string | null } | null> {
  const issue = await gitlabClient.tryGet<{
    title: string;
    description: string | null;
    confidential?: boolean;
  }>(`${projectPath(project)}/issues/${String(n)}`);
  if (!issue || issue.confidential === true || typeof issue.title !== "string") return null;
  return issue;
}

await main();
