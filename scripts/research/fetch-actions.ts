// Fetches the public data for actions-report.ts into .backtest-cache/postmortems/ (not committed).
//
//   node scripts/research/fetch-actions.ts
//
// No tokens: both APIs are read anonymously. Only the fields the report needs are kept; names,
// e-mail addresses and issue text are dropped before anything is written.
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { GitLabIssue, MozillaBug } from "./action-items.ts";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../..");
const OUT = join(ROOT, ".backtest-cache/postmortems");
const UA = { "User-Agent": "kenrule-research/0.1" };

// Projects with "corrective action" issues. Found by counting the label in every gitlab-com/gl-infra
// project, plus gitlab-org/gitlab; projects with fewer than 5 are left out. The group-wide query
// times out on gitlab.com, so the projects are queried one by one.
const GITLAB_PROJECTS = [
  "gitlab-com/gl-infra/production-engineering",
  "gitlab-com/gl-infra/delivery",
  "gitlab-com/gl-infra/observability/team",
  "gitlab-com/gl-infra/production",
  "gitlab-com/gl-infra/data-access/dbo/dbo-issue-tracker",
  "gitlab-com/gl-infra/tenant-scale/tenant-services/team",
  "gitlab-com/gl-infra/platform/runway/team",
  "gitlab-com/gl-infra/tenant-scale/cells-infrastructure/team",
  "gitlab-org/gitlab",
];
const MOZILLA_YEARS = [2019, 2020, 2021, 2022, 2023, 2024, 2025];

async function getJson(url: string): Promise<{ body: unknown; next: string | null }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: UA });
    if (res.ok) return { body: await res.json(), next: res.headers.get("x-next-page") };
    if (attempt >= 4 || (res.status < 500 && res.status !== 429))
      throw new Error(`${String(res.status)} from ${new URL(url).host}`);
    await new Promise((r) => setTimeout(r, 5_000 * (attempt + 1)));
  }
}

async function gitlab(): Promise<Array<GitLabIssue & { project: string; iid: number }>> {
  const out: Array<GitLabIssue & { project: string; iid: number }> = [];
  for (const project of GITLAB_PROJECTS) {
    let page: string | null = "1";
    while (page) {
      const url =
        `https://gitlab.com/api/v4/projects/${encodeURIComponent(project)}/issues` +
        `?labels=corrective%20action&state=all&per_page=100&order_by=created_at&sort=asc&page=${page}`;
      const { body, next } = await getJson(url);
      for (const i of body as Array<GitLabIssue & { iid: number }>)
        out.push({
          project,
          iid: i.iid,
          web_url: i.web_url,
          title: i.title,
          state: i.state,
          created_at: i.created_at,
          closed_at: i.closed_at,
          // Only the bot matters (auto-closed as stale); people's names are not kept.
          closed_by: i.closed_by?.username === "gitlab-bot" ? { username: "gitlab-bot" } : null,
          labels: i.labels,
          merge_requests_count: i.merge_requests_count,
          moved_to_id: i.moved_to_id,
        });
      page = next || null;
    }
    process.stderr.write(`gitlab ${project}\n`);
  }
  return out;
}

async function mozilla(): Promise<Array<MozillaBug & { product: string; component: string }>> {
  const out: Array<MozillaBug & { product: string; component: string }> = [];
  for (const y of MOZILLA_YEARS) {
    const q = new URLSearchParams({
      resolution: "FIXED",
      chfield: "[Bug creation]",
      chfieldfrom: `${String(y)}-01-01`,
      chfieldto: `${String(y)}-12-31`,
      f1: "flagtypes.name",
      o1: "changedto",
      v1: "in-testsuite?",
      include_fields: "id,product,component,creation_time,cf_last_resolved,flags",
      limit: "0",
    });
    const { body } = await getJson(`https://bugzilla.mozilla.org/rest/bug?${q.toString()}`);
    type Raw = MozillaBug & { product: string; component: string };
    for (const b of (body as { bugs: Raw[] }).bugs)
      out.push({
        id: b.id,
        product: b.product,
        component: b.component,
        creation_time: b.creation_time,
        cf_last_resolved: b.cf_last_resolved,
        // Flag setters are e-mail addresses; keep only name, status and date.
        flags: b.flags.map((f) => ({
          name: f.name,
          status: f.status,
          modification_date: f.modification_date,
        })),
      });
    process.stderr.write(`mozilla ${String(y)}\n`);
    await new Promise((r) => setTimeout(r, 2_000));
  }
  return out;
}

/**
 * Counts merged MRs related to each closed issue. The list endpoint's merge_requests_count misses
 * MRs that only mention the issue, which is how most corrective actions are closed.
 */
async function addMergedMrs(
  issues: Array<GitLabIssue & { project: string; iid: number }>,
): Promise<void> {
  const todo = issues.filter((i) => i.state === "closed" && i.moved_to_id === null);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < todo.length) {
      const i = todo[next++];
      if (!i) return;
      // web_url can be /-/issues/N or /-/work_items/N; the API path always takes the iid.
      if (!Number.isInteger(i.iid)) throw new Error(`no iid for ${i.web_url}`);
      const url = `https://gitlab.com/api/v4/projects/${encodeURIComponent(i.project)}/issues/${String(i.iid)}/related_merge_requests?per_page=100`;
      const { body } = await getJson(url);
      i.merged_mrs = (body as Array<{ state: string }>).filter((x) => x.state === "merged").length;
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  process.stderr.write(`gitlab related MRs for ${String(todo.length)} closed issues\n`);
}

await mkdir(OUT, { recursive: true });
const fetchedAt = new Date().toISOString();
const issues = await gitlab();
await addMergedMrs(issues);
await writeFile(join(OUT, "gitlab.json"), JSON.stringify({ fetchedAt, issues }));
await writeFile(join(OUT, "mozilla.json"), JSON.stringify({ fetchedAt, bugs: await mozilla() }));
process.stdout.write(`Wrote ${OUT}/gitlab.json and mozilla.json\n`);
