import { randomBytes } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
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
      if (!f.endsWith(".yaml")) continue;
      const inv = await this.get(f.slice(0, -".yaml".length));
      if (inv) out.push(inv);
    }
    return out;
  }

  async get(id: string): Promise<Invariant | null> {
    return this.#read<Invariant>(this.#path("invariants", id));
  }

  async context(id: string): Promise<CandidateContext | null> {
    return this.#read<CandidateContext>(this.#path("context", id));
  }

  /** Adds a new candidate. Never overwrites: an id that exists is refused. */
  async addCandidate(inv: Invariant, context: CandidateContext, actor: string): Promise<void> {
    checkActor(actor);
    if (inv.status !== "candidate" || inv.approvedBy !== undefined || inv.approvedAt !== undefined)
      throw new RegistryError("only candidates can be added; approval happens in review");
    if (typeof inv.statement !== "string" || inv.statement.length > MAX_STATEMENT)
      throw new RegistryError("statement missing or too long");
    if (await this.get(inv.id)) throw new RegistryError(`invariant ${inv.id} already exists`);
    await this.#write(this.#path("context", inv.id), context);
    await this.#write(this.#path("invariants", inv.id), inv);
    await this.#audit(actor, "add_candidate", inv.id);
  }

  /** The owner review: candidate → approved or rejected, with the reviewer and time. */
  async review(input: ReviewInput): Promise<Invariant> {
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
    await this.#write(this.#path("invariants", inv.id), next);
    const record: ReviewRecord = {
      at,
      id: inv.id,
      reviewer: input.reviewer,
      decision: input.decision,
      reason: reason === "" ? null : reason,
      edited,
      seconds: Math.round(seconds),
    };
    await this.#append("reviews.jsonl", record);
    await this.#audit(input.reviewer, input.decision === "approve" ? "approve" : "reject", inv.id);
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
  if (!ACTOR_RE.test(actor)) throw new RegistryError("reviewer or actor id is missing or invalid");
}

function isNotFound(e: unknown): boolean {
  return e instanceof Error && (e as NodeJS.ErrnoException).code === "ENOENT";
}
