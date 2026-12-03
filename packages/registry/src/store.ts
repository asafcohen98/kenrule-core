import { randomBytes } from "node:crypto";
import {
  appendFile,
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { CheckKind, Invariant, Link } from "@kenrule/shared";

/** What the owner needs to judge a candidate, kept next to it. Quotes are untrusted text. */
export interface CandidateContext {
  evidence: Array<{ source: string; quote: string }>;
  rationale: string;
  checkKind: CheckKind;
  /** Links of the candidate's source documents to code, with method and confidence. */
  links: Link[];
}

export interface ReviewInput {
  id: string;
  decision: "approve" | "reject";
  /** The owner's identity. Required. */
  reviewer: string;
  /** Required to reject: one of the reasons in docs/approval-criteria.md, or free text. */
  reason?: string;
  /** The owner's rewording of the rule, if they edited it before approving. */
  statement?: string;
  /** Seconds the owner spent on this candidate. */
  seconds: number;
}

export interface ReviewRecord {
  at: string;
  id: string;
  reviewer: string;
  decision: "approve" | "reject";
  reason: string | null;
  edited: boolean;
  /** The miner's wording, kept when the owner edited it, so the change can be reconstructed. */
  originalStatement?: string;
  seconds: number;
}

export class RegistryError extends Error {
  override name = "RegistryError";
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;
const ACTOR_RE = /^[\w.@:+-]{1,100}$/;
const MAX_STATEMENT = 2_000;
const MAX_REASON = 1_000;

/**
 * The POC registry (ADR 0005): one file per invariant under `<dir>/invariants/`, the owner's
 * context under `<dir>/context/`, and append-only `<dir>/audit.jsonl` and `<dir>/reviews.jsonl`.
 * Files are pretty-printed JSON, which is valid YAML. Callers use this class only, so the store
 * can move to Postgres without them changing.
 *
 * Only `addCandidate` creates invariants, always as `candidate`; only `review` moves a candidate
 * to `approved` or `rejected`, and only with a reviewer. Nothing else changes status.
 */
export class FileRegistry {
  readonly #dir: string;
  readonly #now: () => Date;
  /** Writes run one at a time, so a check and the write it guards can't interleave. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(opts: { dir: string; now?: () => Date }) {
    this.#dir = opts.dir;
    this.#now = opts.now ?? (() => new Date());
  }

  async list(): Promise<Invariant[]> {
    let files: string[];
    try {
      files = await readdir(join(this.#dir, "invariants"));
    } catch (e) {
      if (isNotFound(e)) return [];
      throw e;
    }
    const out: Invariant[] = [];
    for (const f of files.sort()) {
      const id = f.endsWith(".yaml") ? f.slice(0, -".yaml".length) : "";
      if (!ID_RE.test(id)) continue; // stray or hand-made files are not invariants
      try {
        const inv = await this.get(id);
        if (inv) out.push(inv);
      } catch (e) {
        if (!(e instanceof RegistryError)) throw e;
      }
    }
    return out;
  }

  async get(id: string): Promise<Invariant | null> {
    const inv = await this.#read<Invariant>(this.#path("invariants", id));
    if (inv && inv.id !== id) throw new RegistryError(`file ${id} holds another id`);
    return inv;
  }

  async context(id: string): Promise<CandidateContext | null> {
    return this.#read<CandidateContext>(this.#path("context", id));
  }

  /** Adds a new candidate. Never overwrites: an id that exists is refused. */
  addCandidate(inv: Invariant, context: CandidateContext, actor: string): Promise<void> {
    return this.#serial(async () => {
      checkActor(actor);
      const clean = cleanCandidate(inv);
      const ctx = cleanContext(context);
      if (await this.get(clean.id)) throw new RegistryError(`invariant ${clean.id} already exists`);
      await this.#audit(actor, "add_candidate", clean.id);
      await this.#write(this.#path("context", clean.id), ctx);
      await this.#create(this.#path("invariants", clean.id), clean);
    });
  }

  /** The owner review: candidate → approved or rejected, with the reviewer and time. */
  review(input: ReviewInput): Promise<Invariant> {
    return this.#serial(() => this.#review(input));
  }

  async #review(input: ReviewInput): Promise<Invariant> {
    checkActor(input.reviewer);
    const inv = await this.get(input.id);
    if (!inv) throw new RegistryError(`no invariant ${input.id}`);
    if (inv.status !== "candidate")
      throw new RegistryError(`${input.id} is ${inv.status}, not a candidate`);
    // Input comes from the browser: check at runtime whatever the type says.
    const decision: string = input.decision;
    if (decision !== "approve" && decision !== "reject")
      throw new RegistryError("decision must be approve or reject");
    const reason = input.reason?.trim() ?? "";
    if (input.decision === "reject" && reason === "")
      throw new RegistryError("a rejection needs a reason");
    if (reason.length > MAX_REASON) throw new RegistryError("reason too long");
    const statement = input.statement?.trim();
    if (statement !== undefined && (statement === "" || statement.length > MAX_STATEMENT))
      throw new RegistryError("edited statement empty or too long");
    if (input.decision === "reject" && statement !== undefined && statement !== inv.statement)
      throw new RegistryError("a rejected candidate is not edited");
    const seconds = Number.isFinite(input.seconds) && input.seconds >= 0 ? input.seconds : 0;

    const at = this.#now().toISOString();
    const edited = statement !== undefined && statement !== inv.statement;
    const next: Invariant =
      input.decision === "approve"
        ? {
            ...inv,
            ...(edited ? { statement } : {}),
            status: "approved",
            approvedBy: input.reviewer,
            approvedAt: at,
          }
        : { ...inv, status: "rejected" };
    const record: ReviewRecord = {
      at,
      id: inv.id,
      reviewer: input.reviewer,
      decision: input.decision,
      reason: reason === "" ? null : reason,
      edited,
      ...(edited ? { originalStatement: inv.statement } : {}),
      seconds: Math.round(seconds),
    };
    // Records first: a status never changes without a record of who changed it.
    await this.#audit(input.reviewer, input.decision === "approve" ? "approve" : "reject", inv.id);
    await this.#append("reviews.jsonl", record);
    await this.#write(this.#path("invariants", inv.id), next);
    return next;
  }

  async reviews(): Promise<ReviewRecord[]> {
    let text: string;
    try {
      text = await readFile(join(this.#dir, "reviews.jsonl"), "utf8");
    } catch (e) {
      if (isNotFound(e)) return [];
      throw e;
    }
    return text
      .split("\n")
      .filter((l) => l.trim() !== "")
      .map((l) => JSON.parse(l) as ReviewRecord);
  }

  #serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(fn, fn);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Audit entry for writes made outside this class's own methods (e.g. link labels). */
  async audit(actor: string, action: string, target: string): Promise<void> {
    checkActor(actor);
    if (!/^[a-z_]{1,40}$/.test(action)) throw new RegistryError("bad audit action");
    await this.#audit(actor, action, target);
  }

  #path(kind: "invariants" | "context", id: string): string {
    if (!ID_RE.test(id)) throw new RegistryError("invalid invariant id");
    return join(this.#dir, kind, `${id}.yaml`);
  }

  async #read<T>(path: string): Promise<T | null> {
    try {
      return JSON.parse(await readFile(path, "utf8")) as T;
    } catch (e) {
      if (isNotFound(e)) return null;
      throw e;
    }
  }

  async #write(path: string, value: unknown): Promise<void> {
    await mkdir(join(path, ".."), { recursive: true });
    const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
    await rename(tmp, path);
  }

  /** Creates a file that must not exist yet: link() fails if it does, unlike rename(). */
  async #create(path: string, value: unknown): Promise<void> {
    await mkdir(join(path, ".."), { recursive: true });
    const tmp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx" });
    try {
      await link(tmp, path);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST")
        throw new RegistryError("invariant already exists");
      throw e;
    } finally {
      await unlink(tmp);
    }
  }

  async #append(file: string, value: unknown): Promise<void> {
    await mkdir(this.#dir, { recursive: true });
    await appendFile(join(this.#dir, file), `${JSON.stringify(value)}\n`);
  }

  async #audit(actor: string, action: string, target: string): Promise<void> {
    await this.#append("audit.jsonl", {
      at: this.#now().toISOString(),
      actor,
      action,
      target: target.slice(0, 300),
    });
  }
}

function checkActor(actor: string): void {
  // typeof first: RegExp.test(undefined) tests the string "undefined", which would match.
  const a: unknown = actor;
  if (typeof a !== "string" || !ACTOR_RE.test(a))
    throw new RegistryError("reviewer or actor id is missing or invalid");
}

function isNotFound(e: unknown): boolean {
  return e instanceof Error && (e as NodeJS.ErrnoException).code === "ENOENT";
}

const CHECK_KINDS = new Set(["unit", "property", "integration", "static_rule"]);
const LINK_METHODS = new Set(["explicit_ref", "time_window", "text_anchor", "semantic"]);

function text(v: unknown, max: number, what: string): string {
  if (typeof v !== "string" || v.length > max)
    throw new RegistryError(`${what} missing or too long`);
  return v;
}

function strings(v: unknown, what: string): string[] {
  if (!Array.isArray(v) || v.length > 200) throw new RegistryError(`${what} must be a list`);
  return v.map((x) => text(x, 500, what));
}

/** Only the contract's fields, checked; a candidate can't carry approval fields. */
function cleanCandidate(inv: Invariant): Invariant {
  const status: unknown = inv.status;
  if (status !== "candidate" || "approvedBy" in inv || "approvedAt" in inv)
    throw new RegistryError("only candidates can be added; approval happens in review");
  const id = text(inv.id, 160, "id");
  if (!ID_RE.test(id)) throw new RegistryError("invalid invariant id");
  const scope: unknown = inv.scope;
  if (typeof scope !== "object" || scope === null) throw new RegistryError("scope missing");
  const fromLinkedText: unknown = inv.fromLinkedText;
  if (typeof fromLinkedText !== "boolean") throw new RegistryError("fromLinkedText missing");
  return {
    id,
    domain: text(inv.domain, 100, "domain"),
    owner: text(inv.owner, 100, "owner"),
    statement: text(inv.statement, MAX_STATEMENT, "statement"),
    scope: { paths: strings((scope as { paths?: unknown }).paths, "scope.paths") },
    sources: strings(inv.sources, "sources"),
    fromLinkedText,
    status: "candidate",
    createdAt: text(inv.createdAt, 40, "createdAt"),
  };
}

function cleanContext(c: CandidateContext): CandidateContext {
  const evidence: unknown = c.evidence;
  const links: unknown = c.links;
  if (!Array.isArray(evidence) || evidence.length > 50)
    throw new RegistryError("evidence must be a list");
  if (!Array.isArray(links) || links.length > 500) throw new RegistryError("links must be a list");
  const checkKind: unknown = c.checkKind;
  if (typeof checkKind !== "string" || !CHECK_KINDS.has(checkKind))
    throw new RegistryError("unknown check kind");
  return {
    evidence: evidence.map((e: { source?: unknown; quote?: unknown }) => ({
      source: text(e.source, 300, "evidence source"),
      quote: text(e.quote, 5_000, "evidence quote"),
    })),
    rationale: text(c.rationale, 5_000, "rationale"),
    checkKind: checkKind as CandidateContext["checkKind"],
    links: links.map((l: Link) => {
      const method: unknown = l.method;
      const conf: unknown = l.confidence;
      if (typeof method !== "string" || !LINK_METHODS.has(method))
        throw new RegistryError("bad link");
      if (typeof conf !== "number" || !(conf >= 0 && conf <= 1))
        throw new RegistryError("bad link");
      // Contract: semantic links are never 1.
      if (method === "semantic" && conf >= 1) throw new RegistryError("bad link");
      return {
        documentId: text(l.documentId, 300, "link document"),
        target: {
          repo: text(l.target.repo, 300, "link repo"),
          path: text(l.target.path, 500, "link path"),
        },
        method: method as Link["method"],
        confidence: conf,
        evidence: text(l.evidence, 300, "link evidence"),
      };
    }),
  };
}
