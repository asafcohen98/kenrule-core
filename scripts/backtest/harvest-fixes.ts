// Harvests backtest cases from forward fixes that ship with a test, on a GitHub repo read through
// a local clone (public data, no token).
//
//   node scripts/backtest/harvest-fixes.ts [backtest/saleor/config.yaml]
//
// A case is a first-parent commit on the default branch whose title starts with "fix", that
// changes production code and a test. Buggy state = the fix's parent; fix = the commit itself.
// Writes <config dir>/cases/*.yaml, summary.yaml and skipped.md. Cases on or after the cutoff
// are test cases: they are written but never read by the miner.
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { classifyFix } from "./fix-reasons.ts";
import { REASON_CLASSES, type RevertReason } from "./reasons.ts";
import { GitHubCodeHost, prNumber } from "./hosts/github.ts";
import { LocalGitRepo } from "./hosts/local-git.ts";
import { domainOf, isProductionPath, isTestFile } from "./python-paths.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");

interface Config {
  code_host: string;
  repo: string;
  window_start: string;
  window_end: string;
  cutoff: string;
  domain_by_app: Record<string, string[]>;
  domain: string;
  neighbors: string[];
  countable_reasons: string[];
  /** "repo": the exam is every countable test case (ADR 0006). */
  exam_scope?: "repo" | "domain";
}

const configPath = resolve(process.argv[2] ?? join(ROOT, "backtest/saleor/config.yaml"));
const outDir = dirname(configPath);

/** Hand labels that override the rules; every title has been read when the file exists. */
async function loadManual(
  path: string,
): Promise<Map<string, { class: RevertReason["class"]; note: string }>> {
  let raw: unknown;
  try {
    raw = YAML.parse(await readFile(path, "utf8"));
  } catch {
    return new Map();
  }
  const out = new Map<string, { class: RevertReason["class"]; note: string }>();
  for (const [id, v] of Object.entries(
    (raw ?? {}) as Record<string, { class?: string; note?: string }>,
  )) {
    const cls = v.class as RevertReason["class"];
    if (!/^github-fix-\w+$/.test(id) || !REASON_CLASSES.includes(cls) || typeof v.note !== "string")
      throw new Error(`bad manual label for ${id}`);
    out.set(id, { class: cls, note: v.note });
  }
  return out;
}

async function main(): Promise<void> {
  const config = YAML.parse(await readFile(configPath, "utf8")) as Config;
  if (config.code_host !== "github") throw new Error("harvest-fixes supports code_host: github");
  const start = new Date(`${config.window_start}T00:00:00Z`);
  const end = new Date(`${config.window_end}T00:00:00Z`);
  const git = new LocalGitRepo({
    repo: config.repo,
    cacheDir: join(ROOT, ".backtest-cache/repos"),
  });
  await git.sync(start);
  const host = new GitHubCodeHost({ repo: config.repo, git });
  const commits = await host.load(start, end);
  const manual = await loadManual(join(outDir, "fix-reasons.yaml"));

  const cases: Array<Record<string, unknown>> = [];
  const skips: Array<{ sha: string; title: string; reason: string }> = [];
  for (const c of commits) {
    if (!/^\s*(?:\[?fix|fixe[sd]\b|bug ?fix)/i.test(c.subject)) continue;
    const skip = (reason: string): void => {
      skips.push({ sha: c.sha.slice(0, 10), title: c.subject, reason });
    };
    if (/^revert/i.test(c.subject)) continue;
    if (!c.parent || !(await git.commitExists(c.parent))) {
      skip("parent commit not available");
      continue;
    }
    const files = await git.changedFiles(c.sha);
    const prod = files.filter(isProductionPath);
    const tests = files.filter(isTestFile);
    if (prod.length === 0) {
      skip("no production code changed");
      continue;
    }
    if (tests.length === 0) {
      skip("no test changed: no reference behavior");
      continue;
    }
    const domains = [
      ...new Set(
        prod.map((p) => domainOf(p, config.domain_by_app)).filter((d): d is string => d !== null),
      ),
    ].sort();
    const n = prNumber(c.subject);
    const date = c.date.slice(0, 10);
    const ruleReason = classifyFix(c.subject);
    const caseId = `github-fix-${n !== null ? String(n) : c.sha.slice(0, 12)}`;
    const m = manual.get(caseId);
    const reason: RevertReason = m
      ? { class: m.class, source: "manual", basis: m.note }
      : manual.size > 0
        ? { ...ruleReason, source: "manual", basis: `title read by hand; ${ruleReason.basis}` }
        : ruleReason;
    cases.push({
      id: caseId,
      date,
      split: date < config.cutoff ? "train" : "test",
      source:
        n !== null
          ? `https://github.com/${config.repo}/pull/${String(n)}`
          : `https://github.com/${config.repo}/commit/${c.sha}`,
      fix_kind: "forward_fix",
      confidence: "high",
      buggy_commit: c.parent,
      fix_commit: c.sha,
      files,
      production_files: prod,
      test_files: tests,
      domains,
      domain_source: "app_folder",
      cross_domain: domains.length > 1,
      linked_documents: [
        ...(n !== null ? [host.changeId(n)] : []),
        ...(n !== null ? (await host.closedIssues(n)).map((i) => host.issueId(i)) : []),
      ],
      revert_reason: reason,
      revert_reason_rule: ruleReason.class,
      notes: c.subject.slice(0, 200),
    });
  }

  // Duplicate ids (a fix cherry-picked twice under one PR number) keep the first.
  const seen = new Set<string>();
  const unique = cases.filter((c) => {
    const id = String(c["id"]);
    if (seen.has(id)) {
      skips.push({
        sha: String(c["fix_commit"]).slice(0, 10),
        title: String(c["notes"]),
        reason: "duplicate case id",
      });
      return false;
    }
    seen.add(id);
    return true;
  });

  const dir = join(outDir, "cases");
  await mkdir(dir, { recursive: true });
  for (const f of await readdir(dir))
    if (/^github-fix-[\w]+\.yaml$/.test(f)) await rm(join(dir, f));
  for (const c of unique)
    await writeFile(
      join(dir, `${String(c["id"])}.yaml`),
      `# Generated by scripts/backtest/harvest-fixes.ts from public GitHub data (git only).\n${YAML.stringify(c, { lineWidth: 0 })}`,
    );

  const scope = new Set([config.domain, ...config.neighbors]);
  const countable = unique.filter((c) =>
    config.countable_reasons.includes((c["revert_reason"] as { class: string }).class),
  );
  const count = (xs: string[]): Record<string, number> => {
    const o: Record<string, number> = {};
    for (const x of xs) o[x] = (o[x] ?? 0) + 1;
    return Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]));
  };
  const split = (xs: Array<Record<string, unknown>>) => ({
    train: xs.filter((c) => c["split"] === "train").length,
    test: xs.filter((c) => c["split"] === "test").length,
  });
  const perDomain: Record<string, unknown> = {};
  for (const d of [...Object.keys(config.domain_by_app), "(none)"]) {
    const inD = countable.filter((c) => {
      const ds = c["domains"] as string[];
      return d === "(none)" ? ds.length === 0 : ds.includes(d);
    });
    perDomain[d] = split(inD);
  }
  const summary = {
    repo: config.repo,
    window: `${config.window_start} to ${config.window_end}`,
    cutoff: config.cutoff,
    fix_commits_seen: unique.length + skips.length,
    cases: unique.length,
    by_split: split(unique),
    by_revert_reason: count(unique.map((c) => (c["revert_reason"] as { class: string }).class)),
    countable_reasons: config.countable_reasons,
    countable_cases: split(countable),
    countable_per_domain: perDomain,
    exam_scope: config.exam_scope ?? "domain",
    exam_cases:
      config.exam_scope === "repo"
        ? countable.filter((c) => c["split"] === "test").map((c) => String(c["id"]))
        : [],
    countable_in_scope: split(
      countable.filter((c) => (c["domains"] as string[]).some((d) => scope.has(d))),
    ),
    manual_overrides: manual.size,
    skipped_by_reason: count(skips.map((s) => s.reason)),
  };
  await writeFile(
    join(outDir, "summary.yaml"),
    `# Generated by scripts/backtest/harvest-fixes.ts. ${manual.size > 0 ? "Every title read by hand; fix-reasons.yaml overrides the rule labels." : "Revert reasons are rule labels, not yet checked by hand."}\n${YAML.stringify(summary)}`,
  );
  await writeFile(
    join(outDir, "skipped.md"),
    [
      "# Skipped fix commits",
      "",
      "Generated by scripts/backtest/harvest-fixes.ts. Titles are untrusted text from public commits.",
      "",
      "| Commit | Reason | Title |",
      "| ------ | ------ | ----- |",
      ...skips.map(
        (s) => `| ${s.sha} | ${s.reason} | ${s.title.replace(/[|\n]/g, " ").slice(0, 120)} |`,
      ),
      "",
    ].join("\n"),
  );
  process.stdout.write(`${JSON.stringify(summary, null, 1)}\n`);
}

await main();
