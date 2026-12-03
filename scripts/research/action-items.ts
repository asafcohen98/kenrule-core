// What happens to "prevent it next time" work after an incident or a fixed bug, from public
// trackers. Pure functions; the fetch and the report are in fetch-actions.ts and actions-report.ts.
//
// Two sources:
//   GitLab    issues labeled "corrective action" (follow-ups from GitLab.com incident reviews)
//   Mozilla   fixed Bugzilla bugs whose in-testsuite flag was set to "?" at some point: the fix
//             landed and a test was owed. "+" means the test landed, "-" means none is needed.

export type ActionKind = "test" | "monitoring" | "docs_process" | "other";
export type GitLabOutcome = "open" | "closed_with_mr" | "cancelled" | "closed_no_evidence";
export type MozillaOutcome = "test_landed" | "test_owed" | "not_needed" | "unknown";

// Automated tests, specs and QA suites. Drills (load, restore, failover) are not tests of code.
const TEST_RE =
  /\b(?:regression|unit|integration|e2e|end-to-end|feature|qa|smoke|automated|rspec|jest|system)[- ](?:tests?|testing|specs?)\b|\btest (?:coverage|cases?|suite)\b|\b(?:add|writ|creat|improv|extend|expand|missing|need|inject|enhanc)\w*\b[^.]{0,40}\b(?:tests?|testing|specs?|e2e)\b|\bspecs?\b|\bcoverage\b|\bQA\b/i;
const DRILL_RE =
  /\b(?:load|restore|failover|dr|chaos|game ?day|backup|stress|performance|capacity)[- ]test|\btest (?:plan|environment)\b/i;
const MONITORING_RE =
  /\b(?:alert(?:s|ing)?|monitor(?:s|ing)?|metrics?|sli|slo|dashboards?|observability|log(?:s|ging)?|paging|pager)\b/i;
const DOCS_RE =
  /\b(?:runbooks?|docs?|documentation|document|playbook|process(?:es)?|procedures?|handbook|training|checklist|communicat\w*)\b/i;

/** The kind of a follow-up action, from its title. A test item wins over the others. */
export function classifyAction(title: string): ActionKind {
  if (TEST_RE.test(title) && !DRILL_RE.test(title)) return "test";
  if (MONITORING_RE.test(title)) return "monitoring";
  if (DOCS_RE.test(title)) return "docs_process";
  return "other";
}

export interface GitLabIssue {
  web_url: string;
  title: string;
  state: string; // "opened" | "closed"
  created_at: string;
  closed_at: string | null;
  closed_by: { username: string } | null;
  labels: string[];
  merge_requests_count: number;
  moved_to_id: number | null;
  /** Merged MRs related to the issue (closing or mentioning it), when fetched. */
  merged_mrs?: number;
}

const CANCEL_LABEL_RE =
  /won'?t[ -]?(?:do|fix)|wontfix|cancel+ed|duplicate|obsolete|declined|auto closed|stale/i;

/**
 * What became of a corrective action. "closed_with_mr" (a related merged MR, or, when that wasn't
 * fetched, any MR the issue lists) is the only outcome with evidence of work in the tracker; infrastructure changes often land in other repositories, so
 * "closed_no_evidence" is unknown, not undone.
 */
export function gitlabOutcome(i: GitLabIssue): GitLabOutcome {
  if (i.state !== "closed") return "open";
  if (i.closed_by?.username === "gitlab-bot" || i.labels.some((l) => CANCEL_LABEL_RE.test(l)))
    return "cancelled";
  const mrs = i.merged_mrs ?? i.merge_requests_count;
  return mrs > 0 ? "closed_with_mr" : "closed_no_evidence";
}

/** Moved issues are counted once, at their new place. */
export function countable(i: GitLabIssue): boolean {
  return i.moved_to_id === null;
}

export interface MozillaBug {
  id: number;
  creation_time: string;
  cf_last_resolved: string | null;
  flags: Array<{ name: string; status: string; modification_date: string }>;
}

export function mozillaOutcome(b: MozillaBug): MozillaOutcome {
  const f = b.flags.find((x) => x.name === "in-testsuite");
  if (!f) return "unknown";
  if (f.status === "+") return "test_landed";
  if (f.status === "?") return "test_owed";
  if (f.status === "-") return "not_needed";
  return "unknown";
}

/**
 * Days from the fix to the test, for a bug whose test landed: the in-testsuite flag's last change
 * minus the resolution date. Never negative (tests that landed with or before the fix count as 0).
 */
export function mozillaTestDelayDays(b: MozillaBug): number | null {
  const f = b.flags.find((x) => x.name === "in-testsuite");
  if (f?.status !== "+" || !b.cf_last_resolved) return null;
  return Math.max(0, daysBetween(b.cf_last_resolved, f.modification_date));
}

export function daysBetween(from: string, to: string): number {
  return Math.floor((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

export function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] ?? null) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}

/** Share as a whole percent, or "–" for an empty denominator. */
export function pct(n: number, d: number): string {
  return d ? `${String(Math.round((100 * n) / d))}%` : "–";
}
