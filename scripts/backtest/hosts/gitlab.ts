// GitLab adapter for the backtest harvest. All calls are GETs through GitLabClient (cached by the
// caller's fetch). API values go into request paths and file names, so their shape is checked.
import {
  extractRefs,
  projectPath,
  type GitLabClient,
  type GitLabCommit,
  type GitLabDiff,
  type GitLabMergeRequest,
} from "../../../packages/harvester/dist/index.js";
import type { ChangeRequest, CodeHost } from "../code-host.ts";

const REVERT_COMMIT_RE = /this reverts commit ([0-9a-f]{40})/i;

export class GitLabCodeHost implements CodeHost {
  readonly idPrefix = "gitlab";
  readonly displayName = "GitLab";
  readonly repo: string;
  readonly #client: GitLabClient;
  readonly #api: string;
  readonly #mrRef: string;
  readonly #causeRe: RegExp;
  readonly #revertRefRe: RegExp;
  readonly #mrCache = new Map<number, Promise<GitLabMergeRequest | null>>();
  readonly #filesCache = new Map<number, Promise<string[]>>();

  constructor(opts: { repo: string; client: GitLabClient }) {
    this.repo = opts.repo;
    this.#client = opts.client;
    this.#api = projectPath(opts.repo);
    const r = escapeRe(opts.repo);
    this.#mrRef = `(?:https:\\/\\/gitlab\\.com\\/${r}\\/-\\/merge_requests\\/(\\d+)|${r}!(\\d+)|(?<![\\w/])!(\\d+))`;
    this.#causeRe = new RegExp(
      `(?:introduced|caused|regress(?:ed|ion)|broke|broken|root cause)[^.\\n]{0,120}?${this.#mrRef}`,
      "gi",
    );
    this.#revertRefRe = new RegExp(`revert(?:s|ing|ed)?\\b[^\\n]{0,80}?${this.#mrRef}`, "i");
  }

  async listMergedChanges(
    start: Date,
    end: Date,
    filter: { titleContains?: string; label?: string },
  ): Promise<ChangeRequest[]> {
    const extra: Record<string, string> = {};
    if (filter.titleContains !== undefined) {
      extra["search"] = filter.titleContains;
      extra["in"] = "title";
    }
    if (filter.label !== undefined) extra["labels"] = filter.label;
    // Created up to a month before the window can still merge inside it.
    const createdAfter = new Date(start);
    createdAfter.setUTCMonth(createdAfter.getUTCMonth() - 1);
    const out: ChangeRequest[] = [];
    let page: number | undefined = 1;
    while (page) {
      const res: { items: GitLabMergeRequest[]; nextPage?: number } =
        await this.#client.getPage<GitLabMergeRequest>(`${this.#api}/merge_requests`, {
          state: "merged",
          created_after: createdAfter.toISOString(),
          created_before: end.toISOString(),
          order_by: "created_at",
          sort: "asc",
          per_page: 100,
          page,
          ...extra,
        });
      for (const m of res.items) {
        if (this.#wellFormed(m) && m.merged_at && inWindow(m.merged_at, start, end))
          out.push(toChange(m));
      }
      page = res.nextPage;
    }
    return out;
  }

  async getChange(n: number): Promise<ChangeRequest | null> {
    const mr = await this.#getMr(n);
    return mr ? toChange(mr) : null;
  }

  async revertedChange(revert: ChangeRequest): Promise<ChangeRequest | null> {
    const mr = await this.#revertedMr(revert);
    return mr ? toChange(mr) : null;
  }

  async closedIssues(n: number): Promise<number[]> {
    const issues = await this.#client.tryGet<Array<{ iid: number; project_id: number }>>(
      `${this.#api}/merge_requests/${n}/closes_issues`,
    );
    return (issues ?? []).map((i) => i.iid);
  }

  async issueDescription(n: number): Promise<string | null> {
    const issue = await this.#client.tryGet<{ description: string | null }>(
      `${this.#api}/issues/${n}`,
    );
    return issue?.description ?? null;
  }

  changedFiles(n: number): Promise<string[]> {
    let p = this.#filesCache.get(n);
    if (!p) {
      p = (async () => {
        const out = new Set<string>();
        let page: number | undefined = 1;
        while (page) {
          const res: { items: GitLabDiff[]; nextPage?: number } =
            await this.#client.getPage<GitLabDiff>(`${this.#api}/merge_requests/${n}/diffs`, {
              per_page: 100,
              page,
            });
          for (const d of res.items) {
            out.add(d.new_path);
            if (d.old_path !== d.new_path) out.add(d.old_path);
          }
          page = res.nextPage;
        }
        return [...out].sort();
      })();
      this.#filesCache.set(n, p);
    }
    return p;
  }

  async commitExists(sha: string): Promise<boolean> {
    if (!/^[0-9a-f]{40}$/.test(sha)) return false;
    return (
      (await this.#client.tryGet<GitLabCommit>(`${this.#api}/repository/commits/${sha}`)) !== null
    );
  }

  codeownersAt(sha: string): Promise<string | null> {
    return this.#client.tryGetText(
      `${this.#api}/repository/files/${encodeURIComponent(".gitlab/CODEOWNERS")}/raw`,
      { ref: sha },
    );
  }

  causeChangeNumbers(text: string): number[] {
    const out: number[] = [];
    for (const m of text.matchAll(this.#causeRe)) {
      const n = Number(m[1] ?? m[2] ?? m[3]);
      if (Number.isInteger(n) && !out.includes(n)) out.push(n);
    }
    return out;
  }

  changeNumberFromRef(ref: string): number | null {
    if (!ref.startsWith(`${this.repo}!`)) return null;
    const n = Number(ref.slice(this.repo.length + 1));
    return Number.isInteger(n) && n > 0 ? n : null;
  }

  ticketIds(text: string): string[] {
    return extractRefs(text, this.repo).tickets.map((t) => `gitlab:${t}`);
  }

  changeId(n: number): string {
    return `gitlab:${this.repo}!${n}`;
  }

  issueId(n: number): string {
    return `gitlab:${this.repo}#${n}`;
  }

  // -------------------------------------------------------------------------------------------

  #getMr(iid: number): Promise<GitLabMergeRequest | null> {
    if (!Number.isInteger(iid) || iid <= 0) return Promise.resolve(null);
    let p = this.#mrCache.get(iid);
    if (!p) {
      p = this.#client
        .tryGet<GitLabMergeRequest>(`${this.#api}/merge_requests/${iid}`)
        .then((mr) => (mr && this.#wellFormed(mr) ? mr : null));
      this.#mrCache.set(iid, p);
    }
    return p;
  }

  async #revertedMr(revert: ChangeRequest): Promise<GitLabMergeRequest | null> {
    const desc = revert.description;
    const m = this.#revertRefRe.exec(desc);
    const iid = m ? Number(m[1] ?? m[2] ?? m[3]) : NaN;
    if (Number.isInteger(iid) && iid !== revert.number) {
      const mr = await this.#getMr(iid);
      if (mr) return mr;
    }
    // "This reverts commit <sha>" in the description or in the revert MR's commit messages.
    const commits =
      (await this.#client.tryGet<GitLabCommit[]>(
        `${this.#api}/merge_requests/${revert.number}/commits`,
        { per_page: 100 },
      )) ?? [];
    for (const text of [desc, ...commits.map((c) => c.message)]) {
      const commit = REVERT_COMMIT_RE.exec(text)?.[1];
      if (!commit) continue;
      const mrs = await this.#client.tryGet<GitLabMergeRequest[]>(
        `${this.#api}/repository/commits/${commit}/merge_requests`,
      );
      const merged = mrs?.find((x) => x.state === "merged" && x.iid !== revert.number);
      if (merged) return merged;
    }
    // Revert "Merge branch 'X' into 'master'": the merged MR whose source branch is X.
    const revertedAt = revert.mergedAt ?? "";
    const branch = /^revert\s+["“]merge branch '([^']+)' into '(?:master|main)'["”]/i.exec(
      revert.title.trim(),
    )?.[1];
    if (branch) {
      const byBranch = await this.#client.get<GitLabMergeRequest[]>(`${this.#api}/merge_requests`, {
        state: "merged",
        source_branch: branch,
        per_page: 20,
      });
      const hit = byBranch
        .filter((x) => x.iid !== revert.number && (x.merged_at ?? "") < revertedAt)
        .sort((a, b) => (b.merged_at ?? "").localeCompare(a.merged_at ?? ""))[0];
      if (hit) return hit;
    }
    // Exactly one other MR of this repo linked in the description ("Original MR: <url>").
    const linked = extractRefs(desc, this.repo)
      .prs.map((r) => this.changeNumberFromRef(r))
      .filter((n): n is number => n !== null && n !== revert.number);
    if (linked.length === 1) {
      const mr = await this.#getMr(linked[0] ?? 0);
      if (mr?.merged_at && mr.merged_at < revertedAt) return mr;
    }
    // Fall back to an exact title match: Revert "Original title".
    const title = /^revert\s+["“](.+)["”]\s*$/i.exec(revert.title.trim())?.[1];
    if (!title) return null;
    const found = await this.#client.get<GitLabMergeRequest[]>(`${this.#api}/merge_requests`, {
      state: "merged",
      search: title,
      in: "title",
      per_page: 20,
    });
    return (
      found
        .filter(
          (x) =>
            x.title.trim() === title && x.iid !== revert.number && (x.merged_at ?? "") < revertedAt,
        )
        .sort((a, b) => (b.merged_at ?? "").localeCompare(a.merged_at ?? ""))[0] ?? null
    );
  }

  #wellFormed(m: GitLabMergeRequest): boolean {
    const sha = (x: string | null): boolean => x === null || /^[0-9a-f]{40}$/.test(x);
    return (
      Number.isInteger(m.iid) &&
      m.iid > 0 &&
      sha(m.merge_commit_sha) &&
      sha(m.squash_commit_sha) &&
      typeof m.web_url === "string" &&
      m.web_url.startsWith(`https://gitlab.com/${this.repo}/-/merge_requests/`)
    );
  }
}

function toChange(m: GitLabMergeRequest): ChangeRequest {
  return {
    number: m.iid,
    title: m.title,
    description: m.description ?? "",
    mergedAt: m.merged_at,
    landedCommit: m.merge_commit_sha ?? m.squash_commit_sha,
    url: m.web_url,
    labels: m.labels,
  };
}

function inWindow(iso: string, start: Date, end: Date): boolean {
  const t = new Date(iso).getTime();
  return t >= start.getTime() && t < end.getTime();
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}
