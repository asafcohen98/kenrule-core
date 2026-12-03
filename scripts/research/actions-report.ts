// What happens to "add a test so this doesn't happen again" after an incident or a fixed bug.
//
//   node scripts/research/fetch-actions.ts     # once; public APIs, no tokens
//   node scripts/research/actions-report.ts    # writes reports/postmortem-actions.md
//
// Reads only the cache written by fetch-actions.ts. The report holds counts and links, no issue text.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifyAction,
  countable,
  daysBetween,
  gitlabOutcome,
  median,
  mozillaOutcome,
  mozillaTestDelayDays,
  pct,
  type ActionKind,
  type GitLabIssue,
  type GitLabOutcome,
  type MozillaBug,
} from "./action-items.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const CACHE = join(ROOT, ".backtest-cache/postmortems");
const OUT = join(ROOT, "reports/postmortem-actions.md");

const gl = JSON.parse(await readFile(join(CACHE, "gitlab.json"), "utf8")) as {
  fetchedAt: string;
  issues: Array<GitLabIssue & { project: string }>;
};
const mz = JSON.parse(await readFile(join(CACHE, "mozilla.json"), "utf8")) as {
  fetchedAt: string;
  bugs: Array<MozillaBug & { product: string }>;
};
const now = gl.fetchedAt;
const L: string[] = [
  "# What happens to the test promised after an incident",
  "",
  `Generated ${now.slice(0, 10)} by \`scripts/research/actions-report.ts\` from public data (GitLab ${gl.fetchedAt.slice(0, 10)}, Mozilla Bugzilla ${mz.fetchedAt.slice(0, 10)}). Counts only; rerun the fetch to refresh.`,
  "",
];

// ---- Mozilla
const bugs = mz.bugs;
const settled = bugs.filter(
  (b) => b.cf_last_resolved !== null && daysBetween(b.cf_last_resolved, now) >= 365,
);
const outcome = (xs: typeof bugs, o: string): number =>
  xs.filter((b) => mozillaOutcome(b) === o).length;
const delays = settled.flatMap((b) => {
  const d = mozillaTestDelayDays(b);
  return d === null ? [] : [d];
});
const owedAges = settled
  .filter((b) => mozillaOutcome(b) === "test_owed" && b.cf_last_resolved)
  .map((b) => daysBetween(b.cf_last_resolved ?? now, now) / 365);
const landedLate = (b: MozillaBug, max: number): boolean => {
  const d = mozillaTestDelayDays(b);
  return d !== null && d <= max;
};

L.push(
  "## Mozilla: fixed bugs where the test was left for later",
  "",
  "Firefox's tracker marks a fixed bug `in-testsuite?` when the fix lands without its test and the test is still owed. `+` means the test landed; `-` means the team decided no test is needed. These are all fixed bugs (2019–2025) whose flag was set to `?` at some point.",
  "",
  "Bugs fixed at least a year ago, so each one had time to get its test:",
  "",
  "| Year filed | Bugs | Test landed | ...within 30 days | Still owed | Not needed |",
  "| ---------- | ---- | ----------- | ----------------- | ---------- | ---------- |",
);
for (const y of [...new Set(settled.map((b) => b.creation_time.slice(0, 4)))].sort()) {
  const xs = settled.filter((b) => b.creation_time.startsWith(y));
  const landed = outcome(xs, "test_landed");
  L.push(
    `| ${y} | ${String(xs.length)} | ${String(landed)} (${pct(landed, xs.length)}) | ${String(xs.filter((b) => landedLate(b, 30)).length)} | ${String(outcome(xs, "test_owed"))} (${pct(outcome(xs, "test_owed"), xs.length)}) | ${String(outcome(xs, "not_needed"))} |`,
  );
}
const sLanded = outcome(settled, "test_landed");
const sOwed = outcome(settled, "test_owed");
L.push(
  `| **All** | **${String(settled.length)}** | **${String(sLanded)} (${pct(sLanded, settled.length)})** | **${String(settled.filter((b) => landedLate(b, 30)).length)}** | **${String(sOwed)} (${pct(sOwed, settled.length)})** | **${String(outcome(settled, "not_needed"))}** |`,
  "",
  `- When the test does land, it lands fast: median ${String(median(delays) ?? "–")} days after the fix; ${pct(delays.filter((d) => d <= 30).length, delays.length)} within 30 days, ${pct(delays.filter((d) => d > 180).length, delays.length)} after six months.`,
  `- When it doesn't land within a month or two, it mostly never does: the ${String(sOwed)} still-owed tests have waited a median ${(median(owedAges) ?? 0).toFixed(1)} years.`,
  `- Bugs fixed in the last year (${String(bugs.length - settled.length)}) are left out above; ${String(
    outcome(
      bugs.filter((b) => !settled.includes(b)),
      "test_owed",
    ),
  )} of them still owe a test.`,
  "",
);

// ---- GitLab
const issues = gl.issues.filter(countable);
const KINDS: ActionKind[] = ["test", "monitoring", "docs_process", "other"];
const OUTCOMES: GitLabOutcome[] = ["open", "closed_with_mr", "cancelled", "closed_no_evidence"];
const table = (rows: Array<[string, typeof issues]>): void => {
  L.push(
    "| Kind | Items | Open | Open > 1 year | Closed with MR | Cancelled | Closed, no evidence | Median days to close |",
    "| ---- | ----- | ---- | ------------- | -------------- | --------- | ------------------- | -------------------- |",
  );
  for (const [name, xs] of rows) {
    const by = (o: GitLabOutcome): number => xs.filter((i) => gitlabOutcome(i) === o).length;
    const oldOpen = xs.filter(
      (i) => gitlabOutcome(i) === "open" && daysBetween(i.created_at, now) > 365,
    ).length;
    const days = xs
      .filter((i) => i.closed_at && gitlabOutcome(i) !== "cancelled")
      .map((i) => daysBetween(i.created_at, i.closed_at ?? now));
    L.push(
      `| ${name} | ${String(xs.length)} | ${OUTCOMES.map((o) => (o === "open" ? `${String(by(o))} (${pct(by(o), xs.length)}) | ${String(oldOpen)}` : `${String(by(o))} (${pct(by(o), xs.length)})`)).join(" | ")} | ${String(median(days) ?? "–")} |`,
    );
  }
  L.push("");
};
const product = issues.filter((i) => i.project === "gitlab-org/gitlab");
const infra = issues.filter((i) => i.project !== "gitlab-org/gitlab");

L.push(
  "## GitLab: corrective actions from incident reviews",
  "",
  `GitLab.com files each follow-up from an incident review as an issue labeled \`corrective action\`. ${String(issues.length)} such issues (${String(gl.issues.length - issues.length)} moved issues counted once), ${
    issues.map((i) => i.created_at.slice(0, 4)).sort()[0] ?? ""
  }–${now.slice(0, 4)}. Kinds come from the title (\`scripts/research/action-items.ts\`).`,
  "",
  '"Closed with MR" means a merged merge request closes or mentions the issue: the only outcome with evidence of work in the tracker. Infrastructure changes often land in other repositories, so "closed, no evidence" means unknown, not undone. "Cancelled" is won\'t do, duplicate, obsolete, or closed by the triage bot as stale.',
  "",
  "### All projects",
  "",
);
table(KINDS.map((k) => [k, issues.filter((i) => classifyAction(i.title) === k)]));
L.push(
  "### The product repository only (gitlab-org/gitlab)",
  "",
  'Code changes here link their merge request, so "closed with MR" is a fair measure of done.',
  "",
);
table(KINDS.map((k) => [k, product.filter((i) => classifyAction(i.title) === k)]));
L.push(
  `Infrastructure projects: ${String(infra.length)} items, of which ${String(infra.filter((i) => classifyAction(i.title) === "test").length)} are test items.`,
  "",
  "## Caveats",
  "",
  "- Kinds are a keyword classifier over titles, not a reading of each issue. A code fix often ships with a test its title doesn't mention, so the test share counts tests asked for, not tests written.",
  '- Mozilla\'s flag is set by people; some tests land without the flag being updated, so "still owed" is an upper bound. Mozilla is a browser, not a business application; it is here because it is the one large public tracker that records "the test is owed" as data.',
  '- GitLab\'s related merge requests only include those that reference the issue; work done without a reference counts as "no evidence".',
  "",
);

// Findings first, computed from the same numbers as the tables below.
const tests = issues.filter((i) => classifyAction(i.title) === "test");
const productTests = product.filter((i) => classifyAction(i.title) === "test");
const productTestsDone = productTests.filter((i) => gitlabOutcome(i) === "closed_with_mr").length;
L.splice(
  4,
  0,
  "## Findings",
  "",
  `1. **When a fix ships without its test, the test usually never comes.** Mozilla: of ${String(settled.length)} fixed bugs marked "test owed", ${pct(sOwed, settled.length)} still owe it after at least a year (median wait ${(median(owedAges) ?? 0).toFixed(1)} years). Tests that do land, land within days (median ${String(median(delays) ?? "–")}).`,
  `2. **Incident reviews rarely ask for a test at all.** GitLab: ${String(tests.length)} of ${String(issues.length)} corrective actions (${pct(tests.length, issues.length)}) are about tests. Most are monitoring, process and code changes.`,
  `3. **A disciplined team does close the test items it files.** GitLab's product repository: ${String(productTestsDone)} of ${String(productTests.length)} test items (${pct(productTestsDone, productTests.length)}) closed with a merged MR. The gap there is in what gets asked for, not in follow-through.`,
  "",
  "Together: the rule an incident taught is turned into a test only if someone files it as one and does it in the same few days. Otherwise it lives only in the incident write-up.",
  "",
);

await mkdir(join(OUT, ".."), { recursive: true });
await writeFile(OUT, L.join("\n"));
process.stdout.write(`Wrote ${OUT}\n`);
