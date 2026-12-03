import type { CheckKind, Invariant } from "@kenrule/shared";

/** One piece of evidence the miner may read. All `text` is untrusted. */
export interface MineSource {
  /** Stable id the model cites, e.g. "diff:buggy" or "gitlab:gitlab-org/gitlab!123". */
  id: string;
  /**
   * diff: code or test changes. message: the change's own commit message or title, part of the
   * change itself. document: linked text (issues, incidents, discussions). Only citing a
   * document makes `fromLinkedText` true (hypothesis 5).
   */
  kind: "diff" | "message" | "document";
  /** Short label: "buggy change diff", "fix MR description", "incident". */
  label: string;
  /** Untrusted. Code, descriptions, incident text. */
  text: string;
}

export interface MineInput {
  caseId: string;
  /** Case date (YYYY-MM-DD). Must be before `cutoff`: test cases are never mined. */
  date: string;
  /** YYYY-MM-DD from backtest/config.yaml. */
  cutoff: string;
  domain: string;
  /**
   * "revert" or "forward_fix", from the case. "fix_with_test": the evidence is a fix and the test
   * it added, with no separate breaking change (Saleor).
   */
  fixKind: string;
  /** At most this many candidates (1 to MAX_CANDIDATES); default MAX_CANDIDATES. */
  maxCandidates?: number;
  sources: MineSource[];
}

/** A candidate invariant plus what the owner needs to judge it. */
export interface MinedCandidate {
  invariant: Invariant;
  /** Quotes from the cited sources, each tagged with its source id. */
  evidence: Array<{ source: string; quote: string }>;
  rationale: string;
  checkKind: CheckKind;
}

export interface MineResult {
  caseId: string;
  callId: string;
  candidates: MinedCandidate[];
  /** Candidates dropped for failing validation, with the reason. Never the model text. */
  dropped: Array<{ index: number; reason: string }>;
  /** True if a source was shortened to fit the input budget. */
  truncated: boolean;
}
