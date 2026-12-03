// What the backtest harvest needs from a code host (GitLab, GitHub, ...). Each host gets one
// adapter under hosts/; harvest.ts only talks to this interface. All methods are read-only GETs.

/** A merged (or not) merge request / pull request, in host-neutral form. */
export interface ChangeRequest {
  /** Host number: GitLab MR iid, GitHub PR number. */
  number: number;
  title: string;
  description: string;
  /** ISO 8601, or null if never merged. */
  mergedAt: string | null;
  /** The commit that landed the change on the default branch (merge or squash commit). */
  landedCommit: string | null;
  url: string;
  labels: string[];
}

export interface CodeHost {
  /** Short lowercase prefix for case ids and document ids, e.g. "gitlab". */
  readonly idPrefix: string;
  /** Human name for generated file headers, e.g. "GitLab". */
  readonly displayName: string;
  /** owner/name of the repository under study. */
  readonly repo: string;

  /** Changes merged in [start, end). Either filter narrows the listing. */
  listMergedChanges(
    start: Date,
    end: Date,
    filter: { titleContains?: string; label?: string },
  ): Promise<ChangeRequest[]>;
  getChange(n: number): Promise<ChangeRequest | null>;
  /** The change that a revert undid, or null if it can't be identified. */
  revertedChange(revert: ChangeRequest): Promise<ChangeRequest | null>;
  /** Issue numbers the change closes. */
  closedIssues(n: number): Promise<number[]>;
  issueDescription(n: number): Promise<string | null>;
  /** All paths the change touched (old and new names), sorted. */
  changedFiles(n: number): Promise<string[]>;
  commitExists(sha: string): Promise<boolean>;
  /** Raw CODEOWNERS text at a commit, or null if not readable. */
  codeownersAt(sha: string): Promise<string | null>;

  /** Change numbers in this repo that untrusted text names as the cause ("introduced by !N"). */
  causeChangeNumbers(text: string): number[];
  /** The change number if a `SourceDocument.refs.prs` entry points at this repo. */
  changeNumberFromRef(ref: string): number | null;
  /** Document ids of tickets referenced in untrusted text, e.g. "gitlab:group/project#12". */
  ticketIds(text: string): string[];
  /** Document id for a change or an issue in this repo. */
  changeId(n: number): string;
  issueId(n: number): string;
}
