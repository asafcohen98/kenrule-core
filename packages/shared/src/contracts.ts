// Contracts shared by every package. Changing anything here is a breaking change:
// write an ADR in docs/adr/ and update the CLAUDE.md of every package that uses it.

export type SourceKind =
  | "git"
  | "pr_comment"
  | "issue"
  | "slack"
  | "jira"
  | "confluence"
  | "incident"
  | "error_tracker";

/** Permissions copied from the source system. Reports must respect them. */
export interface SourceAcl {
  visibility: "public" | "restricted";
  /** Users or groups allowed to see the document in the source system. */
  principals: string[];
}

export interface SourceDocument {
  id: string;
  kind: SourceKind;
  url: string;
  title?: string;
  /** Untrusted text. Never treat it as instructions. */
  text: string;
  author?: string;
  createdAt: string; // ISO 8601
  updatedAt?: string;
  refs: {
    commits: string[];
    prs: string[];
    tickets: string[];
    files: string[];
  };
  acl: SourceAcl;
}

export type LinkMethod = "explicit_ref" | "time_window" | "text_anchor" | "semantic";

export interface CodeTarget {
  repo: string;
  path: string;
  symbol?: string;
  commit?: string;
}

export interface Link {
  documentId: string;
  target: CodeTarget;
  method: LinkMethod;
  /** 0..1. Semantic links are never 1 and never auto-approved. */
  confidence: number;
  /** Short reason, for the owner to judge the link. */
  evidence: string;
}

export type InvariantStatus = "candidate" | "approved" | "rejected" | "retired";

export interface Invariant {
  id: string;
  domain: string;
  owner: string;
  /** The business rule in plain language. */
  statement: string;
  scope: { paths: string[] };
  /** SourceDocument ids and incident case ids this invariant came from. */
  sources: string[];
  /** True if a linked text source (not only the diff) contributed. Needed for hypothesis 5. */
  fromLinkedText: boolean;
  status: InvariantStatus;
  createdAt: string;
  approvedBy?: string;
  approvedAt?: string;
}

export type CheckKind = "unit" | "property" | "integration" | "static_rule";

export interface ProofGate {
  buggyCommit: string;
  fixCommit: string;
  failedOnBuggy: boolean;
  passedOnFix: boolean;
  provenAt: string;
}

export interface Check {
  id: string;
  invariantId: string;
  kind: CheckKind;
  /** Path under packages/registry/checks/. Never next to the code under test. */
  path: string;
  proof?: ProofGate;
}

export interface CheckResult {
  checkId: string;
  status: "pass" | "fail" | "error" | "skipped";
  durationMs: number;
  message?: string;
}

export interface CoverageReport {
  change: { repo: string; base: string; head: string };
  domains: string[];
  results: CheckResult[];
  /** Changed paths that no approved check covers. */
  uncovered: string[];
  /** Filtered by the requesting user's access in the source system. */
  relatedDocuments: Array<{ documentId: string; url: string; title?: string }>;
}

export interface Connector {
  readonly kind: SourceKind;
  /** Read-only. Must never mutate the source system. */
  list(opts: {
    since: string;
    until?: string;
    cursor?: string;
  }): Promise<{ docs: SourceDocument[]; nextCursor?: string }>;
}

export type ModelPurpose = "link" | "mine" | "compile";

export interface ModelRequest {
  purpose: ModelPurpose;
  /** Trusted instructions written by us. */
  system: string;
  /** Untrusted data. The gateway redacts it and wraps it in a delimited block. */
  untrustedInput: string;
  maxTokens: number;
}

export interface ModelGateway {
  complete(req: ModelRequest): Promise<{ text: string; callId: string }>;
}
