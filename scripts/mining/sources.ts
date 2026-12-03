// Builds the miner's sources for a backtest case from public GitLab data: the buggy change's diff,
// the fix's diff (forward fixes only), both MR descriptions, and the linked public issues and
// incidents. All text is untrusted; the miner sends it to the gateway as data only.
import { join } from "node:path";
import { GitLabClient, projectPath, stderrLogger } from "../../packages/harvester/dist/index.js";
import type { MineSource } from "../../packages/miner/dist/index.js";
import { cachingFetch } from "../backtest/cache-fetch.ts";

const MAX_DIFF_FILES = 60;

export interface MiningCase {
  id: string;
  date: string;
  split: string;
  fix_kind: string;
  buggy_mr: string;
  fix_mr: string;
  linked_documents: string[];
  notes: string;
  domains: string[];
  revert_reason: { class: string };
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

/** Explicitly no token: mining reads public data only, whatever the environment holds. */
export function publicClient(root: string): GitLabClient {
  return new GitLabClient({
    token: undefined,
    fetch: cachingFetch(join(root, ".backtest-cache/http")),
    logger: stderrLogger,
  });
}

/** Only the diffs: the ablation arm that measures what linked text adds (hypothesis 5). */
export function diffOnly(sources: MineSource[]): MineSource[] {
  return sources.filter((s) => s.kind === "diff");
}

export async function sourcesFor(
  client: GitLabClient,
  c: MiningCase,
  repo: string,
): Promise<MineSource[]> {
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
    text: await mrDiff(client, api, buggyIid),
  });
  // A revert's diff is the buggy diff inverted; only forward fixes add new information.
  if (c.fix_kind !== "revert") {
    out.push({
      id: "diff:fix",
      kind: "diff",
      label: "diff of the fix",
      text: await mrDiff(client, api, fixIid),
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

async function mrDiff(client: GitLabClient, api: string, iid: number): Promise<string> {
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
