// GitHub adapter for the backtest harvest, backed by a local clone of a public repository (no API
// calls, so no token). Squash merges put the PR number at the end of the subject: "Fix x (#123)".
// A change's description is its squash commit body, not the PR description. What needs the API
// (PR descriptions, labels, issue text) is empty here, and says so.
import type { ChangeRequest, CodeHost } from "../code-host.ts";
import type { GitCommit, LocalGitRepo } from "./local-git.ts";

const REVERT_COMMIT_RE = /this reverts commit ([0-9a-f]{40})/i;

export class GitHubCodeHost implements CodeHost {
  readonly idPrefix = "github";
  readonly displayName = "GitHub";
  readonly repo: string;
  readonly #git: LocalGitRepo;
  readonly #byNumber = new Map<number, GitCommit>();
  readonly #ref: string;

  constructor(opts: { repo: string; git: LocalGitRepo }) {
    this.repo = opts.repo;
    this.#git = opts.git;
    const r = this.repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    this.#ref = `(?:https:\\/\\/github\\.com\\/${r}\\/(?:pull|issues)\\/(\\d+)|${r}#(\\d+)|(?<![\\w/])#(\\d+))`;
  }

  /** Loads the window's commits; call before the other methods. */
  async load(start: Date, end: Date): Promise<GitCommit[]> {
    const commits = await this.#git.commits(start, end);
    for (const c of commits) {
      const n = prNumber(c.subject);
      if (n !== null && !this.#byNumber.has(n)) this.#byNumber.set(n, c);
    }
    return commits;
  }

  listMergedChanges(
    start: Date,
    end: Date,
    filter: { titleContains?: string; label?: string },
  ): Promise<ChangeRequest[]> {
    // Labels need the API: a label filter matches nothing here.
    if (filter.label !== undefined) return Promise.resolve([]);
    const out: ChangeRequest[] = [];
    for (const [n, c] of this.#byNumber) {
      const t = Date.parse(c.date);
      if (t < start.getTime() || t >= end.getTime()) continue;
      if (
        filter.titleContains !== undefined &&
        !c.subject.toLowerCase().includes(filter.titleContains.toLowerCase())
      )
        continue;
      out.push(this.#change(n, c));
    }
    return Promise.resolve(out);
  }

  getChange(n: number): Promise<ChangeRequest | null> {
    const c = this.#byNumber.get(n);
    return Promise.resolve(c ? this.#change(n, c) : null);
  }

  async revertedChange(revert: ChangeRequest): Promise<ChangeRequest | null> {
    const sha = REVERT_COMMIT_RE.exec(revert.description)?.[1];
    if (sha) {
      for (const [n, c] of this.#byNumber) if (c.sha === sha) return this.#change(n, c);
    }
    // 'Revert "Title (#123)" (#124)': the inner number is the reverted change.
    const inner = /\(#(\d+)\)"/.exec(revert.title)?.[1];
    return inner ? this.getChange(Number(inner)) : null;
  }

  closedIssues(n: number): Promise<number[]> {
    const c = this.#byNumber.get(n);
    if (!c) return Promise.resolve([]);
    const re = new RegExp(
      `\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\\s*:?\\s*${this.#ref}`,
      "gi",
    );
    const out = new Set<number>();
    for (const m of c.body.matchAll(re)) {
      const v = Number(m[1] ?? m[2] ?? m[3]);
      if (Number.isInteger(v) && v > 0 && v !== n) out.add(v);
    }
    return Promise.resolve([...out].sort((a, b) => a - b));
  }

  /** Issue text needs the API; not available from git. */
  issueDescription(): Promise<string | null> {
    return Promise.resolve(null);
  }

  async changedFiles(n: number): Promise<string[]> {
    const c = this.#byNumber.get(n);
    return c ? this.#git.changedFiles(c.sha) : [];
  }

  commitExists(sha: string): Promise<boolean> {
    return this.#git.commitExists(sha);
  }

  async codeownersAt(sha: string): Promise<string | null> {
    for (const p of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
      const t = await this.#git.fileAt(sha, p);
      if (t !== null) return t;
    }
    return null;
  }

  causeChangeNumbers(text: string): number[] {
    const re = new RegExp(
      `(?:introduced|caused|regress(?:ed|ion)|broke|broken|root cause)[^.\\n]{0,120}?${this.#ref}`,
      "gi",
    );
    const out: number[] = [];
    for (const m of text.matchAll(re)) {
      const v = Number(m[1] ?? m[2] ?? m[3]);
      if (Number.isInteger(v) && v > 0 && !out.includes(v)) out.push(v);
    }
    return out;
  }

  changeNumberFromRef(ref: string): number | null {
    const m = new RegExp(`^${this.repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}#(\\d+)$`).exec(ref);
    return m?.[1] ? Number(m[1]) : null;
  }

  ticketIds(text: string): string[] {
    const out = new Set<string>();
    for (const m of text.matchAll(new RegExp(this.#ref, "g"))) {
      const v = m[1] ?? m[2] ?? m[3];
      if (v) out.add(this.issueId(Number(v)));
    }
    return [...out];
  }

  changeId(n: number): string {
    return `github:${this.repo}#${String(n)}`;
  }

  issueId(n: number): string {
    // GitHub numbers PRs and issues in one sequence, so the same id form serves both.
    return `github:${this.repo}#${String(n)}`;
  }

  #change(n: number, c: GitCommit): ChangeRequest {
    return {
      number: n,
      title: c.subject,
      description: c.body,
      mergedAt: c.date,
      landedCommit: c.sha,
      url: `https://github.com/${this.repo}/pull/${String(n)}`,
      labels: [],
    };
  }
}

/** The PR number a squash merge appends: the last "(#N)" in the subject. */
export function prNumber(subject: string): number | null {
  const all = [...subject.matchAll(/\(#(\d+)\)/g)];
  const last = all.at(-1)?.[1];
  return last ? Number(last) : null;
}
